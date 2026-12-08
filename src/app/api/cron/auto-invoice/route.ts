// src/app/api/cron/auto-invoice/route.ts
//
// Facturation AUTOMATIQUE (cron roulant). Toutes les 30 min : scanne les missions
// clôturées (to_invoice) depuis > délai (défaut 2h), éligibles (règle source+type
// DSP/REM activée), SÈCHES (pas de parent ni d'enfant relivraison), pas encore
// facturées, et crée la facture brouillon Odoo si un VRAI tarif est présent.
//
// Idempotent (skip si odoo_quote_id/invoice_odoo_id déjà là) → jamais de doublon,
// pas de conflit avec la facturation manuelle. Olivier 2026-07-27.

import { NextResponse }      from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { getAutoInvoiceRules, getAutoInvoiceDelayHours, checkAutoInvoiceEligible, AUTO_INVOICE_TYPES } from '@/lib/facturation/auto-invoice'
import { facturationAutoSuspendue, SKIP_SUSPENDUE } from '@/lib/facturation/suspension'
import { getValidAllianzToken, listAllianzToAssign } from '@/lib/allianz/closure'
import { sourcesWithTag } from '@/lib/missions/source-catalog'
import { withAiContext } from '@/lib/ai/usage'

export const dynamic     = 'force-dynamic'
export const maxDuration = 120

const BATCH = 25   // borne par passe (chaque facture = ~2-3s Odoo)

// Sources gérées via Hexalite (Allianz). Une mission encore présente dans la liste
// Hexalite "à clôturer" NE doit PAS être auto-facturée par nous : elle sera
// auto-facturée à la clôture Hexalite (onglet "Clôture Allianz"). Olivier 2026-07-27.
let HEXALITE_SOURCES = new Set<string>()   // tag « hexalite » du catalogue, posé à chaque appel
const assignNo = (v: string | null | undefined) => String(v || '').split('/')[0].trim()

// Garde-fou : empêche un appel externe lent (Hexalite) de faire timeout tout le cron.
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms)),
  ])
}

async function handleGET(req: Request) {
  const auth = req.headers.get('authorization')
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const sb = createAdminClient()
  // Interrupteur général sur off : rien ne part (factures ni commissions). Le passage est quand même noté, sinon
  // l'alerte « la facturation automatique ne tourne plus » s'allume ; l'arriéré repart à la reprise.
  if (await facturationAutoSuspendue(sb)) {
    await sb.from('app_settings').upsert({ key: 'auto_invoice_last_run', value: { at: new Date().toISOString(), suspendue: true, scanned: 0, invoiced: 0, details: [] } }, { onConflict: 'key' }).then(() => {}, () => {})
    return NextResponse.json(SKIP_SUSPENDUE)
  }
  const rules = await getAutoInvoiceRules(sb)
  const delayH = await getAutoInvoiceDelayHours(sb)

  // Sources ayant AU MOINS un type activé (n'importe lequel).
  const activeSources = Object.entries(rules)
    .filter(([, r]) => AUTO_INVOICE_TYPES.some(t => r?.[t.key]))
    .map(([s]) => s)
  if (activeSources.length === 0) {
    return NextResponse.json({ ok: true, delay_hours: delayH, invoiced: 0, note: 'aucune règle active' })
  }

  // Exclusion Hexalite : si une source Allianz (allianz/mondial) est active, on
  // récupère une fois la liste Hexalite "à clôturer" et on refuse d'auto-facturer
  // toute mission qui y figure encore (même filtre que l'onglet Clôture Allianz).
  HEXALITE_SOURCES = new Set(await sourcesWithTag('hexalite'))
  const needHexalite = activeSources.some(s => HEXALITE_SOURCES.has(s))
  let hexaliteNumbers: Set<string> | null = null
  let hexaliteUnavailable = false
  let hexaliteError: string | null = null
  if (needHexalite) {
    try {
      const token = await withTimeout(getValidAllianzToken(), 15_000)
      const listing = await withTimeout(listAllianzToAssign(token), 15_000)
      hexaliteNumbers = new Set(
        (listing.content || []).map((a: any) => assignNo(a.assignmentNumber)).filter(Boolean),
      )
    } catch (e: any) {
      // Hexalite injoignable (OTP expiré, 401/403, timeout…) → on NE peut PAS
      // vérifier : par sécurité on saute les sources Allianz cette passe.
      hexaliteUnavailable = true
      hexaliteError = String(e?.message || e)
    }
  }

  // IMPORTANT : base URL STABLE pour le self-fetch vers /quote. En cron Vercel,
  // `req.url` ne pointe PAS vers l'URL publique utilisable → le fetch échouait en
  // silence (cause : le cron ne facturait jamais en planifié, seulement en
  // déclenchement manuel sur l'URL publique). Même pattern que auto-dispatch-tick.
  const baseUrl = process.env.NEXTAUTH_URL || 'https://app.verviersdepannage.com'

  const cutoff = new Date(Date.now() - delayH * 3600_000).toISOString()

  // Missions clôturées depuis > délai, sources concernées, pas déjà facturées/devisées.
  const { data: candidates } = await sb.from('incoming_missions')
    .select('id, mission_number, external_id, source, mission_type, parent_mission_id, completed_at, odoo_quote_id, invoice_odoo_id, billed_to_name')
    .eq('status', 'to_invoice')
    .eq('needs_siabis_decision', false)   // pas d'auto-facture tant que la question autoroute n'est pas tranchée
    .in('source', activeSources)
    .lt('completed_at', cutoff)
    .is('odoo_quote_id', null)
    .is('invoice_odoo_id', null)
    .order('completed_at', { ascending: true })
    .limit(200)

  // Exclusion COMEX BKO : une fiche présente dans COMEX BKO sera validée via le
  // flux Touring COMEX (qui fait sa propre auto-facturation) → on ne l'auto-
  // facture PAS ici (sinon doublon / mauvaise voie). Olivier 2026-07-29.
  const comexMissionIds = new Set<string>()
  {
    const { data: comexRows } = await sb.from('touring_comex_dossiers').select('mission_id, mission_ids').eq('in_comex', true)
    for (const cr of (comexRows || [])) {
      if (cr.mission_id) comexMissionIds.add(cr.mission_id)
      if (Array.isArray(cr.mission_ids)) for (const id of cr.mission_ids) comexMissionIds.add(id)
    }
  }

  let eligible = 0, invoiced = 0, noTariff = 0, combined = 0, failed = 0, hexalite = 0, comex = 0
  const done: string[] = []
  // Détail PAR mission (outcome + raison) — indispensable pour diagnostiquer.
  const details: { mission: number | string; source: string | null; type: string | null; outcome: string; reason?: string }[] = []
  const ref = (m: any) => (m.mission_number ?? m.external_id ?? m.id.slice(0, 8))

  for (const m of (candidates || [])) {
    // Relivraison dont le remorquage est DÉJÀ facturé (clôture chez l'assistance ou facture) : rien ne la regroupera
    // plus, elle se facture seule, comme à la main (Olivier 01/12/2026 : 10240950 et 10240286, Allianz, restaient
    // « à facturer » — « mission liée (combinée) »).
    let relSeule = false
    if (m.parent_mission_id && /^(relivraison|rel)$/i.test(String(m.mission_type || '')) && !/^(touring|tgr)/i.test(String(m.source || ''))) {
      const { data: par } = await sb.from('incoming_missions').select('invoice_number, invoice_odoo_id, invoice_method, status').eq('id', m.parent_mission_id).maybeSingle()
      relSeule = !!par && (!!(par as any).invoice_number || !!(par as any).invoice_odoo_id || ((par as any).invoice_method === 'auto' && (par as any).status === 'completed'))
    }
    const check = checkAutoInvoiceEligible(relSeule ? { ...(m as any), parent_mission_id: null } : (m as any), rules)
    if (!check.eligible) { details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'not_eligible', reason: check.reason || undefined }); continue }
    eligible++
    if (relSeule) {
      if (comexMissionIds.has(m.id)) { comex++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'comex', reason: 'présente dans COMEX BKO (→ validation Touring COMEX)' }); continue }
      if (invoiced >= BATCH) { details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'batch_skipped' }); continue }
      try {
        const { invoiceDossierGroups } = await import('@/lib/dossier/invoice')
        const r: any = await invoiceDossierGroups({ anyMissionId: m.id, missionIds: [m.id], actorUserId: null })
        const mv = r?.invoices?.[0]
        if (!mv?.odoo_id) { failed++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'failed', reason: 'relivraison : aucune facture créée' }); continue }
        await sb.from('incoming_missions').update({ invoice_odoo_id: mv.odoo_id, invoice_created_at: new Date().toISOString(), auto_invoiced: true }).eq('id', m.id)
        // Même bande d'auto-comptabilisation que les autres factures automatiques.
        const { data: cfg } = await sb.from('app_settings').select('value').eq('key', 'auto_invoice_autopost_band').maybeSingle()
        let band = { min: 50, max: 300 }
        try { const v = cfg?.value ? (typeof cfg.value === 'string' ? JSON.parse(cfg.value) : cfg.value) : null; if (v && typeof v.min === 'number' && typeof v.max === 'number') band = v } catch {}
        const { odooRpc } = await import('@/lib/odoo')
        const [x]: any[] = await odooRpc('account.move', 'read', [[mv.odoo_id]], { fields: ['amount_untaxed', 'state'] })
        const amt = Number(x?.amount_untaxed || 0)
        if (x?.state === 'draft' && amt >= band.min && amt <= band.max) {
          await odooRpc('account.move', 'action_post', [[mv.odoo_id]])
          await sb.from('mission_logs').insert({ mission_id: m.id, actor_id: null, action: 'invoice_autoposted', notes: `Relivraison facturée seule, remorquage déjà facturé (${amt.toFixed(2)} € HTVA ∈ [${band.min},${band.max}])`, metadata: { source: 'auto_invoice', amount_untaxed: amt, band, move_id: mv.odoo_id } }).then(() => {}, () => {})
        }
        invoiced++; done.push(String(ref(m))); details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'invoiced', reason: 'relivraison seule (remorquage déjà facturé)' })
      } catch (e: any) { failed++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'failed', reason: `relivraison : ${String(e?.message || e).slice(0, 160)}` }) }
      continue
    }
    // Présente dans COMEX BKO → validée via Touring COMEX, jamais ici.
    if (comexMissionIds.has(m.id)) {
      comex++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'comex', reason: 'présente dans COMEX BKO (→ validation Touring COMEX)' }); continue
    }
    // Source Allianz : si la mission est encore "dans Hexalite" (liste à clôturer),
    // ou si Hexalite est injoignable, on ne la touche pas (auto-facturation Hexalite).
    if (HEXALITE_SOURCES.has(String(m.source || ''))) {
      if (hexaliteUnavailable || (hexaliteNumbers && hexaliteNumbers.has(assignNo(m.external_id)))) {
        hexalite++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'hexalite', reason: hexaliteUnavailable ? `Hexalite injoignable (${hexaliteError})` : 'dans la liste à clôturer' }); continue
      }
    }
    // Mission sèche : aucune fiche enfant (relivraison).
    // Vue dossier (Olivier 07/09/2026) : les fiches gardiennage sont des enfants
    // techniques, pas une chaîne REM+REL. Mais un gardiennage encore OUVERT
    // (véhicule au parc) ou une REL en attente = dossier « En cours » → jamais
    // d'auto-facturation ; ça partira groupé depuis le dossier à la sortie.
    const { data: kids } = await sb.from('incoming_missions')
      .select('id, dossier_leg, parc_exit_at, status, loaded_at').eq('parent_mission_id', m.id)
    // Une relivraison annulée ou écartée n'est plus une mission liée : la fiche redevient sèche
    // (2ALH325 restait « à facturer » depuis le 06/10 à cause d'une REL annulée — 14/10/2026).
    const realKids = (kids || []).filter((k: any) => !k.dossier_leg && !['cancelled', 'ignored'].includes(k.status))
    const dossierEnCours = (kids || []).filter((k: any) => !['cancelled', 'ignored'].includes(k.status)).some((k: any) => k.dossier_leg ? !k.parc_exit_at : (!k.loaded_at && !['cancelled', 'ignored', 'completed', 'to_invoice'].includes(k.status)))
    if (dossierEnCours) { combined++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'combined', reason: 'dossier en cours (véhicule au parc / relivraison en attente)' }); continue }
    if (realKids.length) { combined++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'combined' }); continue }
    if (invoiced >= BATCH) { details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'batch_skipped' }); continue }

    try {
      const url = `${baseUrl}/api/missions/${m.id}/quote`
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-secret': process.env.NEXTAUTH_SECRET || '' },
        body: JSON.stringify({ mode: 'invoice', requireTariff: true }),
      })
      const j = await r.json().catch(() => ({}))
      if (j?.ok && j.invoice) { invoiced++; done.push(String(ref(m))); details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'invoiced' }) }
      else if (j?.reason === 'no_tariff') { noTariff++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'no_tariff' }) }
      else { failed++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'failed', reason: (j?.error || j?.reason || `HTTP ${r.status}`) }) }
    } catch (e: any) { failed++; details.push({ mission: ref(m), source: m.source, type: m.mission_type, outcome: 'failed', reason: `fetch: ${String(e?.message || e)}` }) }
  }

  // Notes de commission des garages (Car Avenue Star, Olivier 14/10/2026) : une fois la facture envoyée,
  // automatique ou manuelle, la note de X % part à son tour, non lettrée.
  let commissions: { done: string[]; errors: string[] } = { done: [], errors: [] }
  try {
    const { notesCommissionDues } = await import('@/lib/facturation/commission-garage')
    commissions = await notesCommissionDues()
    // Facture extournée → sa note de commission est annulée (Olivier 21/10/2026).
    const { annulerCommissionsFacturesAnnulees } = await import('@/lib/facturation/commission-garage')
    const ann = await annulerCommissionsFacturesAnnulees()
    commissions.done.push(...ann.done); commissions.errors.push(...ann.errors)
    for (const e of commissions.errors) console.error('[auto-invoice] commission :', e)
  } catch (e: any) { commissions.errors.push(String(e?.message || e)); console.error('[auto-invoice] commissions KO :', e?.message) }

  // Compteur de couverture + DÉTAIL par mission (diagnostic). On garde aussi un
  // historique roulant des 20 derniers runs (auto_invoice_history).
  const summary = {
    at: new Date().toISOString(), delay_hours: delayH,
    scanned: (candidates || []).length,
    eligible, invoiced, noTariff, combined, failed, hexalite, comex,
    ...(hexaliteError ? { hexaliteError } : {}),
    done: done.slice(0, 30),
    commissions,
    details: details.slice(0, 60),
  }
  await sb.from('app_settings').upsert({ key: 'auto_invoice_last_run', value: summary }, { onConflict: 'key' }).then(() => {}, () => {})
  // Historique : ne garder que les runs "intéressants" (candidats scannés > 0)
  // pour ne pas noyer sous les passes à vide.
  if ((candidates || []).length > 0) {
    try {
      const { data: hist } = await sb.from('app_settings').select('value').eq('key', 'auto_invoice_history').maybeSingle()
      let arr: any[] = []
      try { arr = Array.isArray(hist?.value) ? hist!.value : (hist?.value ? JSON.parse(hist.value as any) : []) } catch { arr = [] }
      arr.unshift(summary)
      await sb.from('app_settings').upsert({ key: 'auto_invoice_history', value: arr.slice(0, 20) }, { onConflict: 'key' })
    } catch { /* best-effort */ }
  }
  console.log('[auto-invoice]', JSON.stringify(summary))

  return NextResponse.json({ ok: true, ...summary })
}


// Les appels d'IA de ce passage sont comptés sous « cron:auto-invoice » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  return withAiContext({ declencheur: 'cron:auto-invoice' }, () => handleGET(...args))
}
