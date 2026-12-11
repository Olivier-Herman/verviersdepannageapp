// src/app/api/cron/vab-close-retry/route.ts
//
// LE FILET (Olivier 2026-08-14).
//
// Une clôture VAB peut échouer en silence : le compte est partagé, la session
// casse, un écran met dix secondes de trop. Personne ne le voit — c'est ainsi
// que treize dossiers sont restés ouverts chez eux pendant dix jours.
//
// Ce cron part de la SEULE source qui ne ment pas : la liste des dossiers encore
// ouverts chez VAB. Tout ce qui y traîne alors que la mission est terminée chez
// nous est repris. Nos propres compteurs ne servent qu'à ne pas rejouer.
//
// Complément du 13/10/2026 : la liste peut mentir par omission (dossier retiré de la liste
// mais page encore ouverte, 2EVV422). Voir « HORS LISTE ≠ SOLDÉ » plus bas.
//
// ⚠️ Les dossiers sont traités UN PAR UN, jamais en parallèle : le compte VAB est
// partagé et la séquence pilote un Chromium. Mais plusieurs peuvent passer dans
// le MÊME appel, à la file, tant qu'il reste du temps — un seul par quart d'heure
// mettait deux heures à rattraper huit dossiers (Olivier 2026-08-26).
//
// ⚠️ TOUS les dossiers, quel que soit le parcours du chauffeur (Olivier
// 2026-08-16 : « tout ce que tu peux clôturer doit l'être »). Un dossier ouvert
// chez VAB alors que la mission est finie chez nous doit être soldé, que le
// chauffeur soit en flux 2 ou non.

export const dynamic     = 'force-dynamic'
export const maxDuration = 300

import { NextResponse }      from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { withAiContext } from '@/lib/ai/usage'

/** Statuts qui signifient « l'intervention est finie chez nous ». */
const TERMINÉES = ['to_invoice', 'completed', 'parked']


/**
 * Trace de passage, écrite qu'il réussisse ou qu'il échoue.
 *
 * Le 31/08 ce cron échouait depuis deux jours sans que rien ne le dise : 37 des
 * 40 derniers essais en échec, 112 dossiers en attente, et aucun moyen de
 * distinguer « ne se déclenche pas » de « se déclenche et échoue » sans aller
 * lire les mission_logs un par un. Même leçon que payment-advices.
 */
async function trace(payload: Record<string, unknown>) {
  try {
    const sb = createAdminClient()
    await sb.from('app_settings').upsert(
      { key: 'vab_close_retry_last_run', value: JSON.stringify({ at: new Date().toISOString(), ...payload }) },
      { onConflict: 'key' },
    )
  } catch { /* la trace ne doit jamais faire échouer le cron */ }
}

async function handleGET(req: Request) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (process.env.DISABLE_VAB_POLL === 'true') {
    await trace({ ok: true, disabled: true })
    return NextResponse.json({ ok: true, disabled: true })
  }

  try {
    const { loginVab, listVabMissions, vabTaskTypes, estVehiculeRemplacementVab, vabDossierOuvert } = await import('@/lib/vab/scraper')
    const session = await loginVab()
    const { missions } = await listVabMissions(session)
    // Demandes de remorquage pas encore visibles chez VAB juste après l'envoi : seconde vérification (10/12/2026).
    try {
      const { recontrolerRemorquagesVab } = await import('@/lib/cloture/transform/vab')
      await recontrolerRemorquagesVab(missions as any[])
    } catch (e: any) { console.warn('[cron vab-close-retry] recontrôle remorquages', e?.message) }
    const tous = (missions as any[])
      .map(m => String(m.detailHref || '').replace(/.*AssignmentId=/, '').trim())
      .filter(Boolean)

    // Les livraisons de véhicule de remplacement demandent les informations du
    // conducteur : elles se clôturent à la main (Olivier 2026-08-26). Les laisser
    // dans la file leur ferait consommer un créneau sur deux pour rien, et la
    // rotation les ramènerait indéfiniment.
    const types = await vabTaskTypes(session).catch(() => ({} as Record<string, string>))
    const vr = tous.filter(a => estVehiculeRemplacementVab(types[a]))
    const ouverts = tous.filter(a => !vr.includes(a))
    const sb = createAdminClient()
    const COLS = 'id, vehicle_plate, external_id, status, assigned_to, mission_type, panne_motif, vab_assignment_ids, vab_closed_at, source, destination_address, redelivery_address'

    // ── HORS LISTE ≠ SOLDÉ (Olivier 13/10/2026) ──────────────────────────────
    // VAB retire parfois un dossier de sa liste alors que sa page reste ouverte (2EVV422,
    // 56628600 : « Fin lieu de la panne » toujours là). Partir de la liste seule le rendait
    // orphelin pour toujours. On regarde donc aussi les fiches terminées depuis moins de
    // 14 jours, jamais soldées, dont aucune action n'est dans la liste : si la page du dossier
    // est vivante (vrai numéro, pas « à accepter »), on la clôture comme les autres.
    const aidHorsListe = new Map<string, string>()
    const { data: nonSoldées } = await sb.from('incoming_missions').select(COLS)
      .not('vab_assignment_ids', 'is', null).is('vab_closed_at', null).in('status', TERMINÉES)
      .gte('received_at', new Date(Date.now() - 14 * 864e5).toISOString())
      .order('received_at', { ascending: false }).limit(20)
    for (const f of (nonSoldées || []) as any[]) {
      const aids: string[] = (f.vab_assignment_ids || []).filter(Boolean)
      if (!aids.length || aids.some(a => ouverts.includes(a))) continue   // une livraison VR encore listée ne bloque pas le remorquage
      for (const a of [...aids].reverse()) {
        if (await vabDossierOuvert(session, a)) { aidHorsListe.set(f.id, a); break }
      }
    }

    if (ouverts.length === 0 && aidHorsListe.size === 0) {
      await trace({ ok: true, ouverts: 0, vrIgnorés: vr.length })
      return NextResponse.json({ ok: true, ouverts: 0, vrIgnorés: vr.length })
    }

    const { data: dansLaListe } = ouverts.length ? await sb.from('incoming_missions')
      .select(COLS)
      .overlaps('vab_assignment_ids', ouverts)
      .in('status', TERMINÉES)
      // ⚠️ PAS de filtre sur vab_closed_at : une fiche porte plusieurs actions VAB
      // (dépannage puis remorquage). Clôturer la première posait vab_closed_at et
      // la fiche sortait du filet alors que la seconde restait OUVERTE chez VAB
      // (2KAX587 : dépannage 56361254 clos le 07/09 21h07, remorquage 56362042
      // ouvert jusqu'au 09/09). La liste ouverte de VAB est la seule vérité.
      .order('id', { ascending: true }) : { data: [] as any[] }
    const fiches = [...((dansLaListe || []) as any[]), ...((nonSoldées || []) as any[]).filter(f => aidHorsListe.has(f.id))]
    /** L'action à clôturer : celle de la liste ouverte, sinon celle dont la page est vivante hors liste. */
    const aidCible = (c: any): string | null =>
      (c.vab_assignment_ids || []).find((a: string) => ouverts.includes(a)) || aidHorsListe.get(c.id) || c.external_id || null

    // ⚠️ PLUS de filtre flux 2 (Olivier 2026-08-16 : « tout ce que tu peux
    // clôturer doit l'être »). La clôture ne dépend pas du parcours du chauffeur :
    // elle lit le type et la destination sur la fiche, qui sont là dans les deux
    // cas. Le 16/08, 2HDJ908 est resté ouvert chez VAB parce que son chauffeur
    // venait d'être sorti du flux 2 — le filet l'ignorait alors qu'il savait le
    // traiter. Garde-fou inchangé : une destination illisible laisse le dossier
    // OUVERT plutôt que de partir de travers.
    // ── FICHE REQUALIFIÉE (VAB → Siabis…) : VAB S'EN OCCUPE ─────────────────
    // Olivier 2026-09-09 (2JPR337) : quand un dépannage VAB est requalifié chez
    // nous (Siabis couvert…), VAB clôture lui-même sa fiche dépannage et nous
    // envoie ensuite le remorquage — que le poll rattache et que le filet solde
    // comme d'habitude. On ne touche donc pas à leur dépannage : le filet
    // tournait dans le vide toutes les 15 min (70 échecs en une nuit).
    // Olivier 12/09/2026 : une fiche requalifiée Siabis couvert garde sa panne
    // OUVERTE chez VAB (1YEN885, 2JPR337 : VAB ne la clôture pas lui-même).
    // On la clôture donc comme les autres.
    // Trajet vide sans issue VAB connue : clôture à la main (voir runVabTowClose), inutile de le représenter tous les quarts d'heure.
    const { isTrajetVide } = await import('@/lib/missions/mission-types')
    const { vabSolutionTrajetVide } = await import('@/lib/cloture/transform/vab')
    const candidats: any[] = ((fiches || []) as any[]).filter(f => !isTrajetVide(f.mission_type) || vabSolutionTrajetVide(f.panne_motif))
      // …et jamais un trajet vide qui est un REMORQUAGE chez VAB : sa fin le déclarerait livré (Olivier 25/11/2026).
      .filter(f => !(isTrajetVide(f.mission_type) && /remorquage/i.test(types[aidCible(f) || ''] || '')))
    if (candidats.length === 0) {
      await trace({ ok: true, ouverts: ouverts.length, vrIgnorés: vr.length, aTraiter: 0 })
      return NextResponse.json({ ok: true, ouverts: ouverts.length, vrIgnorés: vr.length, aTraiter: 0 })
    }

    // ── ROTATION : UN DOSSIER BLOQUÉ NE DOIT PAS AFFAMER LES AUTRES ──────────
    // Le filet ne traite qu'un dossier par passage et prenait toujours le plus
    // ancien. Un dossier qui ne peut pas aboutir — destination illisible, écran
    // qui refuse — se represente donc tous les quarts d'heure et les suivants
    // n'ont jamais leur tour. Vu le 24/08 : dix dossiers en attente pendant que
    // le filet rejouait le même. On passe donc au moins tenté récemment, et le
    // jamais tenté d'abord.
    const { data: essais } = await sb.from('mission_logs')
      .select('mission_id, created_at, action, metadata')
      .in('mission_id', candidats.map(c => c.id))
      .in('action', ['vab_close_failed', 'vab_close_skipped', 'vab_onsite_failed'])
      .order('created_at', { ascending: false })
    const dernierEssai = new Map<string, string>()
    const nbEssais = new Map<string, number>()
    // Dernier échec « adresse de livraison sans rue » : l'adresse alors refusée.
    const adresseRefusée = new Map<string, string>()
    // Déplacement pour rien sur un remorquage VAB : laissé à la main une fois pour toutes (Olivier 25/11/2026).
    const aLaMain = new Set<string>()
    for (const l of (essais || []) as any[]) {
      if (l.metadata?.trajetVideRemorquage) aLaMain.add(l.mission_id)
      // Formulaire de remorquage refusé par VAB : le rejouer donne le même refus, le dispatch le crée dans Comet (08/12/2026).
      if (l.metadata?.remorquageALaMain) aLaMain.add(l.mission_id)
      if (!dernierEssai.has(l.mission_id)) {
        dernierEssai.set(l.mission_id, l.created_at)
        if (l.action === 'vab_close_failed' && typeof l.metadata?.adresseIllisible === 'string') adresseRefusée.set(l.mission_id, l.metadata.adresseIllisible)
      }
      nbEssais.set(l.mission_id, (nbEssais.get(l.mission_id) || 0) + 1)
    }
    for (let i = candidats.length - 1; i >= 0; i--) if (aLaMain.has(candidats[i].id)) candidats.splice(i, 1)
    // Adresse de livraison sans rue : rejouer avec la MÊME adresse échoue à coup sûr (2JXX385 : 46 essais
    // du 06 au 09/11/2026). Le chauffeur a été prévenu ; on attend qu'elle change (Olivier 09/11/2026).
    for (let i = candidats.length - 1; i >= 0; i--) {
      const c = candidats[i]
      if (adresseRefusée.has(c.id) && [String(c.destination_address || ''), String((c as any).redelivery_address || '')].includes(adresseRefusée.get(c.id)!)) candidats.splice(i, 1)
    }
    // Recul : après 3 échecs, on n'insiste qu'une fois par heure (le compte VAB
    // était mobilisé toutes les 15 min pour rien, 12/09/2026).
    const RECUL_MS = 60 * 60 * 1000
    for (let i = candidats.length - 1; i >= 0; i--) {
      const c = candidats[i]
      const dernier = dernierEssai.get(c.id)
      if ((nbEssais.get(c.id) || 0) >= 3 && dernier && Date.now() - Date.parse(dernier) < RECUL_MS) candidats.splice(i, 1)
    }
    candidats.sort((a, b) => (dernierEssai.get(a.id) || '').localeCompare(dernierEssai.get(b.id) || ''))

    // ── LE WORKER DU VPS, S'IL BAT, FAIT LE TRAVAIL ──────────────────────────
    // Olivier 27/09/2026 : la clôture pilote un Chromium ; sur Vercel c'est un
    // Chromium serverless dans une fonction bornée, et la BMW 1LRN341 a fait
    // échouer le filet 130 fois. Le VPS porte le même code avec un vrai Chrome
    // et sans limite de temps. Ici on ne fait que POSER les demandes ; la
    // décision (quoi clôturer, recul après 3 échecs) reste celle d'au-dessus.
    // Worker silencieux → on continue en dessous, exactement comme avant.
    const { workerHeartbeat, enqueueJob, reclaimForLocal } = await import('@/lib/worker/queue')
    const hb = await workerHeartbeat(sb)
    if (hb.alive) {
      const enfilés: { plaque: string; assignmentId: string; nouveau: boolean }[] = []
      for (const cible of candidats) {
        const aidOuvert = aidCible(cible)
        if (!aidOuvert) continue
        const r = await enqueueJob(sb, {
          kind: 'vab_close', dedupeKey: `vab_close:${aidOuvert}`, missionId: cible.id,
          payload: { missionId: cible.id, externalId: aidOuvert, actorId: null },
          createdBy: 'cron:vab-close-retry',
        })
        enfilés.push({ plaque: cible.vehicle_plate, assignmentId: aidOuvert, nouveau: r.queued })
      }
      console.log(`[cron vab-close-retry] worker ${hb.host} vivant → ${enfilés.filter(e => e.nouveau).length} demande(s) posée(s), ${enfilés.filter(e => !e.nouveau).length} déjà en file`)
      const bilan = { ok: true, mode: 'vps', worker: hb.host, ouverts: ouverts.length, horsListe: aidHorsListe.size, vrIgnorés: vr.length, aTraiter: candidats.length, enfilés }
      await trace(bilan)
      return NextResponse.json(bilan)
    }
    // Worker mort : ce qu'il avait en file ne sera pas fait, on le solde pour
    // qu'il ne rejoue pas à son retour ce que Vercel va faire maintenant.
    const repris = await reclaimForLocal(sb, 'vab_close')
    if (repris.cancelled || repris.lost) console.log(`[cron vab-close-retry] worker silencieux → ${repris.cancelled} demande(s) annulée(s), ${repris.lost} perdue(s) ; Vercel reprend`)

    // ── PLUSIEURS DOSSIERS PAR PASSAGE, À LA FILE ────────────────────────────
    // Une clôture prend 80 à 110 s. À un dossier par quart d'heure, huit dossiers
    // en retard demandaient deux heures. On enchaîne donc tant qu'il reste de
    // quoi en faire une de plus dans le budget de la fonction — jamais deux en
    // même temps, le compte VAB est partagé.
    const { runVabTowClose } = await import('@/lib/cloture/transform/vab')
    const DÉBUT = Date.now()
    const BUDGET_MS = (maxDuration - 45) * 1000   // marge pour la réponse HTTP
    const DURÉE_TYPE_MS = 175_000                 // une clôture observée, majorée, + vérification du remorquage chez VAB (29/11/2026)
    const résultats: { plaque: string; abouti: boolean }[] = []

    for (const cible of candidats) {
      if (Date.now() - DÉBUT + DURÉE_TYPE_MS > BUDGET_MS) break
      // ⚠️ CLÔTURER L'ACTION OUVERTE, PAS LA PREMIÈRE DE LA FICHE. Une fiche
      // porte plusieurs AssignmentId depuis qu'on rattache la jambe remorquage
      // au lieu d'en faire un doublon (1CNE792 : 56302008 le dépannage, déjà
      // soldé, puis 56303780 le remorquage). `external_id` garde le PREMIER —
      // viser celui-là reviendrait à travailler sur un dossier déjà fermé
      // pendant que l'autre reste ouvert. On prend celui qui figure dans la
      // liste ouverte de VAB. Olivier 2026-09-02.
      const aidOuvert = aidCible(cible)
      if (!aidOuvert) continue
      await runVabTowClose({ missionId: cible.id, externalId: aidOuvert, actorId: null })
      const { data: après } = await sb.from('incoming_missions')
        .select('vab_closed_at').eq('id', cible.id).maybeSingle()
      const abouti = !!(après as any)?.vab_closed_at
      résultats.push({ plaque: cible.vehicle_plate, abouti })
      console.log(`[cron vab-close-retry] ${cible.vehicle_plate} → ${abouti ? 'soldé' : 'échec'}`)
    }

    const soldés = résultats.filter(r => r.abouti).length
    console.log(`[cron vab-close-retry] ${résultats.length} traité(s), ${soldés} soldé(s) · reste ${candidats.length - résultats.length}`)
    const bilan = {
      ok: true, mode: 'local', ouverts: ouverts.length, horsListe: aidHorsListe.size, vrIgnorés: vr.length, aTraiter: candidats.length,
      traités: résultats, soldés, reste: candidats.length - résultats.length,
    }
    await trace(bilan)
    return NextResponse.json(bilan)
  } catch (e: any) {
    console.error('[cron vab-close-retry]', e?.message)
    await trace({ ok: false, error: e?.message || 'erreur' })
    return NextResponse.json({ error: e?.message || 'erreur' }, { status: 500 })
  }
}


// Les appels d'IA de ce passage sont comptés sous « cron:vab-close-retry » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  return withAiContext({ declencheur: 'cron:vab-close-retry' }, () => handleGET(...args))
}
