// src/app/api/cron/fill-estimated-htva/route.ts
//
// Calcule + fige le CA HTVA (tarif source : forfait + km) sur les missions
// clôturées SANS facture Odoo (auto-facturées Touring/Mondial…), pour que les
// stats « CA par chauffeur » les comptent. Petits lots (ORS = rate-limité).
// Idempotent : ne traite que estimated_htva IS NULL. Olivier 2026-07-27.

import { NextResponse }          from 'next/server'
import { createAdminClient }     from '@/lib/supabase'
import { actionLines, linesTotal } from '@/lib/dossier/lines'
import { withAiContext } from '@/lib/ai/usage'

export const dynamic     = 'force-dynamic'
export const maxDuration = 120

const BATCH = 15   // borné : ORS ~40 req/min, chaque estimate = quelques routes

async function handleGET(req: Request) {
  const auth = req.headers.get('authorization')
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const sb = createAdminClient()

  // Rattrapage des positions (Olivier 10/12/2026 : « il faut que les coordonnées soient bien présentes, sinon ça fausse
  // les calculs de tarif » — et le repère tachygraphe du Dispatch). Toute fiche active qui a une adresse mais pas de
  // position, quel que soit le chemin de création (mail, PDF, police, lien huissier…) : même géocodeur sûr que la
  // facturation (ensureMissionCoords). Une adresse introuvable n'est retentée qu'une fois par jour (quota).
  const geocode = { tried: 0, placed: 0 }
  try {
    const { ensureMissionCoords } = await import('@/lib/geocode/server')
    const depuis = new Date(Date.now() - 60 * 864e5).toISOString()
    const { data: sansPos } = await sb.from('incoming_missions')
      .select('id')
      .in('status', ['new', 'dispatching', 'assigned', 'accepted', 'in_progress', 'delivering', 'parked', 'to_invoice'])
      .eq('dossier_leg', false).is('archived_at', null).gte('created_at', depuis)
      .or('and(incident_lat.is.null,incident_address.not.is.null),and(destination_lat.is.null,destination_address.not.is.null)')
      .order('created_at', { ascending: false }).limit(40)
    const ids = (sansPos || []).map((m: any) => m.id)
    const { data: essais } = ids.length
      ? await sb.from('mission_logs').select('mission_id').eq('action', 'geocode_tentative').in('mission_id', ids).gte('created_at', new Date(Date.now() - 864e5).toISOString())
      : { data: [] as any[] }
    const dejaEssaye = new Set((essais || []).map((e: any) => e.mission_id))
    for (const m of (sansPos || []).filter((x: any) => !dejaEssaye.has(x.id)).slice(0, 10)) {
      geocode.tried++
      const r = await ensureMissionCoords(sb, m.id)
      if (r.incident || r.destination) geocode.placed++
      else await sb.from('mission_logs').insert({ mission_id: m.id, action: 'geocode_tentative', notes: 'Position introuvable pour l’adresse de la fiche (nouvel essai demain) : à préciser sur la fiche si elle reste sans position.' }).then(() => {}, () => {})
    }
  } catch (e: any) { console.error('[fill-estimated-htva] rattrapage des positions', e?.message) }

  // Missions clôturées, sans facture Odoo, sans CA figé → à calculer.
  const { data: missions } = await sb.from('incoming_missions')
    .select('*')   // les constructeurs de lignes lisent la fiche complète (forcés, Siabis, brouillons)
    .in('status', ['to_invoice', 'invoiced', 'completed'])
    .is('estimated_htva', null)
    .is('odoo_quote_id', null)
    .is('invoice_odoo_id', null)
    .order('completed_at', { ascending: false, nullsFirst: false })
    .limit(BATCH)

  let computed = 0, zero = 0, skipped = 0, deferred = 0
  const now = new Date().toISOString()
  for (const m of (missions || [])) {
    // Service de distance ou de géocodage saturé : inutile d'enchaîner les 14
    // autres fiches, chaque essai consomme du quota et rallonge la panne.
    // On rend la main, la passe suivante (10 min) reprendra. 15/09/2026.
    if (deferred) break
    // Mêmes lignes que la facturation (brouillon > montants forcés > moteur
    // Siabis > estimation) : avant, le moteur général seul figeait 0 sur les
    // Siabis et une tranche 0 km sur les destinations non géocodées (2ESG097,
    // 57 € figés pour 310 €). Olivier 07/09/2026.
    let htva = 0, unknown = false
    try {
      const built = await actionLines(m as any, undefined, false)
      if (built.has_tariff && built.lines.length) htva = linesTotal(built.lines)
      else {
        unknown = /kilom|géocod/i.test(String(built.reason || ''))
        if (unknown && /indisponible|quota|service/i.test(String(built.reason || ''))) { deferred++; continue }
      }
    } catch { htva = 0 }
    if (unknown) { skipped++; continue }   // km inconnus : on réessaiera quand la fiche aura ses coordonnées
    // On fige même 0 (estimated_htva_at) pour ne pas re-tenter en boucle.
    await sb.from('incoming_missions')
      .update({ estimated_htva: htva, estimated_htva_at: now })
      .eq('id', m.id).then(() => {}, () => {})
    if (htva > 0) computed++; else zero++
  }

  return NextResponse.json({ ok: true, geocode, processed: (missions || []).length, computed, zero, skipped, deferred, more: (missions || []).length >= BATCH })
}


// Les appels d'IA de ce passage sont comptés sous « cron:fill-estimated-htva » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  return withAiContext({ declencheur: 'cron:fill-estimated-htva' }, () => handleGET(...args))
}
