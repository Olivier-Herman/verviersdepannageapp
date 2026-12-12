// src/app/api/missions/[id]/force-status/route.ts
//
// POST /api/missions/[id]/force-status { status }
//
// Action dispatcher : force le statut d'une mission sans passer par le
// pointage chauffeur. Utile pour debloquer une mission abandonnee, la
// reinitialiser, ou la cloturer sans photos.
//
// Reserve admin/superadmin/dispatcher.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { isRelEligibleSource } from '@/lib/missions/rel-eligible'
import { isRemorquage }        from '@/lib/missions/mission-types'
import { assertExitAllowed }   from '@/lib/missions/exit-control'
import { sourceSkipsFacturation } from '@/lib/missions/source-flags'

export const dynamic     = 'force-dynamic'
export const maxDuration = 60   // clôture Kaze en arrière-plan peut prendre ~10s

const ALLOWED_STATUS = ['new', 'dispatching', 'assigned', 'in_progress', 'parked', 'delivering', 'completed', 'to_invoice'] as const

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const role = (session.user as any).role || ''
  if (!['admin', 'superadmin', 'dispatcher'].includes(role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const userId = (session.user as any).id

  // ⚠️ Le garde-fou « flux 2 = superadmin seulement » (16/08) est RETIRÉ :
  // « URGENT : il faut réactiver la réinitialisation possible par le dispatch »,
  // puis « réactive également le Forcer clôture » (Olivier 2026-08-20).
  // Le risque reste réel — forcer un statut ne dit rien à l'assistance, qui
  // continue d'attendre sa clôture — mais un dispatch bloqué coûte plus cher
  // qu'une resynchronisation. Le filet VAB et le journal rattrapent derrière.

  const body = await req.json() as {
    status?:           string
    reset_assignment?: boolean; cancel_rel?: boolean; override_rel?: boolean
    // Olivier 2026-05-28 : pour "Forcer en parc", le dispatcher choisit
    // explicitement le depot de depart et la zone du parc.
    depot_depart_id?:  string | null
    parc_zone_key?:    string | null
    parc_row_number?:  number | null
    parc_slot_index?:  number | null
    // Scénario Siabis choisi dans la fenêtre « Forcer la clôture » quand il manque (Olivier 01/11/2026, Momo bloqué
    // 4 fois sur X222VJ).
    snc_scenario?:     string | null
    // R6 (Olivier 11/11/2026) : pourquoi la fiche est forcée « à facturer ».
    raison?:           string | null
    // Motif de panne choisi par le bureau quand il force « au parc » un remorquage Touring (Olivier 28/11/2026).
    touring_motif?:    string | null
    // Clôture forcée d'une mission Touring jamais clôturée chez eux : issue + motif donnés par le bureau.
    touring_cloture?:  { outcome?: string; motifKey?: string | null; dprCode?: string | null } | null
  }
  if (!body.status || !(ALLOWED_STATUS as readonly string[]).includes(body.status)) {
    return NextResponse.json({ error: `Status invalide. Allowed: ${ALLOWED_STATUS.join(', ')}` }, { status: 400 })
  }

  const sb = createAdminClient()
  const now = new Date().toISOString()

  // Personne ne force la clôture de SA PROPRE mission (Olivier 20/10/2026 : Matthieu a forcé K024FP, Siabis non
  // couvert jamais encaissé) : la clôture passe par l'app chauffeur (encaissement, photos) ou par le bureau.
  // Seul le superadmin garde la main. Réinitialiser ou remettre en dispatch reste permis.
  if (role !== 'superadmin' && ['completed', 'to_invoice', 'parked', 'delivering'].includes(body.status)) {
    const { data: own } = await sb.from('incoming_missions').select('assigned_to').eq('id', params.id).maybeSingle()
    if (own?.assigned_to && own.assigned_to === userId) {
      return NextResponse.json({ error: 'Tu ne peux pas forcer la clôture de ta propre mission : clôture-la depuis l’app chauffeur (encaissement, photos) ou demande au bureau.' }, { status: 403 })
    }
  }

  // Fiche « gardiennage » miroir (Vue dossier, dossier_leg) : ce n'est pas un
  // véhicule, c'est un reflet de facturation. La forcer en parc crée un
  // fantôme (compteur À Relivrer à 1, relivraison Kaze raccrochée dessus —
  // 2GWE880, 07/09/2026). On refuse et on renvoie vers la vraie fiche.
  {
    const { data: leg } = await sb.from('incoming_missions').select('dossier_leg, parent_mission_id').eq('id', params.id).maybeSingle()
    if (leg?.dossier_leg) {
      const { data: root } = leg.parent_mission_id
        ? await sb.from('incoming_missions').select('mission_number').eq('id', leg.parent_mission_id).maybeSingle()
        : { data: null }
      return NextResponse.json({
        error: `Cette fiche est le volet gardiennage du dossier (facturation), pas le véhicule. Agis sur la fiche principale${root?.mission_number ? ` #${root.mission_number}` : ''}.`,
      }, { status: 409 })
    }
  }

  // Remorquage Touring forcé « au parc » par le bureau (Olivier 28/11/2026) : le chauffeur n'est pas passé par l'écran
  // de clôture, donc aucun code de panne n'existe et la relivraison n'a rien à reprendre (6 relivraisons restées
  // ouvertes chez Touring). Le bureau choisit le motif ici ; il servira à la clôture de la relivraison.
  let motifBureau: { key: string; label: string; touring: { cause: string; desc: string; result: string } } | null = null
  if (body.status === 'parked') {
    const { data: tm } = await sb.from('incoming_missions').select('status, source_format, raw_content, mission_type').eq('id', params.id).maybeSingle()
    const { comexKeysOf } = await import('@/lib/touring/sync')
    const { isRelivraison } = await import('@/lib/missions/mission-types')
    if (tm && tm.status !== 'parked' && comexKeysOf(tm as any) && !isRelivraison((tm as any).mission_type)) {
      const { MOTIF_BUREAU } = await import('@/lib/cloture/prefill')
      const { count } = await sb.from('mission_logs').select('id', { count: 'exact', head: true }).eq('mission_id', params.id).in('action', ['touring_closed', MOTIF_BUREAU])
      if (!count) {
        const { findMotif, motifsForBranch } = await import('@/lib/cloture/motifs')
        const motif = body.touring_motif ? findMotif('remorquage', String(body.touring_motif)) : undefined
        if (!motif) {
          return NextResponse.json({
            error: 'Mission Touring : choisis le motif de la panne avant de mettre au parc. Le chauffeur n’a pas clôturé, Touring attend ce motif pour la relivraison.',
            motif_required: true,
            motifs: motifsForBranch('remorquage').map(x => ({ key: x.key, label: x.label, icon: x.icon })),
          }, { status: 409 })
        }
        motifBureau = { key: motif.key, label: motif.label, touring: motif.touring }
      }
    }
  }

  // Mission Touring en cours forcée « terminée / à facturer » (Olivier 28/11/2026 : « il faut que tout se clôture »,
  // 1PBJ687 restée « sur place » chez Touring) : le bureau dit ce qui s'est passé (réparé, livré, déplacement pour
  // rien) et le motif, et la clôture part chez Touring comme si le chauffeur l'avait faite. Seulement pour une
  // mission en cours jamais clôturée chez eux ; une relivraison a sa propre clôture plus bas.
  let clotureBureau: { outcome: 'dsp' | 'delivered' | 'dpr'; motifKey: string | null; dprCode: string | null } | null = null
  if (body.status === 'to_invoice' || body.status === 'completed') {
    const { data: tm } = await sb.from('incoming_missions').select('status, source_format, raw_content, mission_type').eq('id', params.id).maybeSingle()
    const { comexKeysOf } = await import('@/lib/touring/sync')
    const { isRelivraison } = await import('@/lib/missions/mission-types')
    if (tm && ['assigned', 'accepted', 'in_progress', 'delivering'].includes(String(tm.status)) && comexKeysOf(tm as any) && !isRelivraison((tm as any).mission_type)) {
      const { clotureTouringConnue } = await import('@/lib/touring/close-bureau')
      if (!(await clotureTouringConnue(sb, params.id))) {
        const { findMotif, motifsForBranch } = await import('@/lib/cloture/motifs')
        const { DPR_END_CODES } = await import('@/lib/cloture/outcomes')
        const tc = body.touring_cloture || {}
        const o = String(tc.outcome || '')
        const ok = (o === 'dsp' && !!findMotif('mobilite', String(tc.motifKey || '')))
          || (o === 'delivered' && !!findMotif('remorquage', String(tc.motifKey || '')))
          || (o === 'dpr' && DPR_END_CODES.some(x => x.code === String(tc.dprCode || '')))
        if (!ok) {
          const court = (l: any[]) => l.map(x => ({ key: x.key, label: x.label, icon: x.icon }))
          return NextResponse.json({
            error: 'Mission Touring : dis ce qui s’est passé et choisis le motif. La clôture partira chez Touring en même temps.',
            touring_cloture_required: true,
            motifs_dsp: court(motifsForBranch('mobilite')),
            motifs_rem: court(motifsForBranch('remorquage')),
            motifs_dpr: DPR_END_CODES.map(x => ({ key: x.code, label: x.label })),
          }, { status: 409 })
        }
        clotureBureau = { outcome: o as any, motifKey: o === 'dpr' ? null : String(tc.motifKey), dprCode: o === 'dpr' ? String(tc.dprCode) : null }
      }
    }
  }

  // Contrôle de sortie (épave gérée par un bureau d'expertise) : forcer une
  // fiche EN PARC vers clôturée / à facturer = la faire sortir du parc.
  // Olivier 2026-09-05.
  if (body.status === 'completed' || body.status === 'to_invoice') {
    const { data: cur } = await sb.from('incoming_missions').select('status').eq('id', params.id).maybeSingle()
    if (cur?.status === 'parked') {
      const gate = await assertExitAllowed(sb, params.id)
      if (!gate.ok) return NextResponse.json({ error: gate.error, exit_control_blocked: true }, { status: 409 })
    }
  }

  // Source jamais facturée (Car Parts & Recycling) : « à facturer » devient « terminée », comme à la clôture chauffeur.
  // 3 fiches Car Parts forcées « à facturer » le 05/11/2026 (Olivier 09/11/2026, sans prévenir le dispatcher).
  if (body.status === 'to_invoice') {
    const { data: src } = await sb.from('incoming_missions').select('source').eq('id', params.id).maybeSingle()
    if (await sourceSkipsFacturation(src?.source, sb)) body.status = 'completed'
  }

  const update: any = {
    status:     body.status,
    updated_at: now,
  }
  // Forcer une fiche EN PARC vers clôturée : elle sort du parc pour de bon. La
  // place est libérée par le contrôle de sortie, mais la zone restait sur la
  // fiche — et une réimpression d'étiquette repartait en modèle relivraison
  // (zone K). 2HMM525, 15/09/2026 : le chauffeur avait parqué au lieu de
  // clôturer, le bureau a forcé, la fiche gardait « K ».
  if ((body.status === 'completed' || body.status === 'to_invoice') && body.parc_zone_key === undefined) {
    const { data: cur2 } = await sb.from('incoming_missions').select('status, parc_exit_at').eq('id', params.id).maybeSingle()
    if (cur2?.status === 'parked') {
      update.parc_zone_key   = null
      update.parc_row_number = null
      update.parc_slot_index = null
      if (!cur2.parc_exit_at) update.parc_exit_at = now
    }
  }

  // Si on réinitialise à "dispatching" ou "new" → désassigner le chauffeur
  if (body.status === 'dispatching' || body.status === 'new' || body.reset_assignment) {
    update.assigned_to = null
    update.assigned_at = null
    update.accepted_at = null
    update.on_way_at   = null
    update.on_site_at  = null
    update.loaded_at   = null
    update.parked_at   = null
    update.completed_at = null
  }

  // Si on force "completed" ou "to_invoice" → set completed_at si pas déjà.
  // GARDE : une clôture forcée doit quand même avoir le SCÉNARIO (SNC), sinon la
  // mission est incomplète / non facturable. Olivier 2026-08-10 (cas 2ENY965).
  if (body.status === 'completed' || body.status === 'to_invoice') {
    const { data: m } = await sb.from('incoming_missions').select('*').eq('id', params.id).maybeSingle()
    const siabis = ['police_snc', 'sia_couvert'].includes(m?.source || '')
    const permis = m?.source === 'sia_couvert' ? ['dsp', 'rem_direct', 'rem_depot'] : ['dsp', 'rem_client', 'rem_depot']
    if (siabis && !m?.snc_scenario && body.snc_scenario && permis.includes(body.snc_scenario)) {
      // Même effet que le choix sur la fiche : scénario + type, montant à encaisser recalculé pour un non couvert.
      update.snc_scenario = body.snc_scenario
      update.mission_type = body.snc_scenario === 'dsp' ? 'depannage' : 'remorquage'
      if (m?.source === 'police_snc') {
        try {
          const { computeSncAmountToCollect } = await import('@/lib/snc/amount')
          const amt = await computeSncAmountToCollect({ ...(m as any), mission_type: update.mission_type }, body.snc_scenario as any)
          if (amt != null && amt > 0) update.amount_to_collect = amt
        } catch { /* le montant se recalculera à la facturation */ }
      }
      await sb.from('mission_logs').insert({ mission_id: params.id, actor_id: userId, action: 'snc_scenario', notes: `Scénario Siabis choisi en forçant la clôture : ${body.snc_scenario}`, metadata: { scenario: body.snc_scenario, via: 'force_status' } }).then(() => {}, () => {})
    } else if (siabis && !m?.snc_scenario) {
      return NextResponse.json({ error: 'Scénario Siabis requis avant de clôturer : choisis-le (dépannage sur place, remorquage…) puis réessaie.', scenario_required: true, source: m?.source }, { status: 400 })
    }
    update.completed_at = now
  }

  // Garde (Olivier 09/09/2026) : on ne remet PAS « en parc » une fiche dont la
  // relivraison existe déjà. Mesuré sur 138 forçages depuis juin : 133 usages
  // normaux (le chauffeur a clôturé au lieu de parquer, le bureau corrige puis
  // crée la relivraison — aucune relivraison n'existe encore) et 5 cas où la
  // relivraison existait déjà : la voiture est partie, la fiche mère reste
  // comptée « en parc » pendant des semaines (2JEM405, 2DEA702, 1KRB589…).
  // Les fiches annulées ou en réserve (ignored) ne comptent pas.
  if (body.status === 'parked') {
    const { data: rels } = await sb.from('incoming_missions')
      .select('mission_number, status, mission_type')
      .eq('parent_mission_id', params.id).eq('dossier_leg', false)
      .not('status', 'in', '("cancelled","ignored")')
      .order('created_at', { ascending: false }).limit(1)
    const rel = (rels || [])[0] as any
    if (rel) {
      const DONE = ['completed', 'to_invoice', 'invoiced'].includes(String(rel.status))
      const BACK = String(rel.status) === 'parked'   // « relivraison impossible » : le véhicule est revenu, sous la fiche de relivraison
      // Olivier 09/09 : « on le propose au dispatch » — l'écran pose la question
      // et renvoie avec cancel_rel (annuler la relivraison en cours) ou
      // override_rel (le véhicule est bien revenu : remettre en parc quand même).
      if (body.cancel_rel && !DONE && !BACK) {
        const nowIso = new Date().toISOString()
        await sb.from('incoming_missions').update({ status: 'cancelled', cancelled_at: nowIso, cancelled_reason: 'Remise en parc par le dispatch (relivraison annulée)', cancelled_by: (session.user as any)?.id ?? null, updated_at: nowIso })
          .eq('parent_mission_id', params.id).eq('dossier_leg', false).eq('mission_number', rel.mission_number)
        await sb.from('mission_logs').insert([
          { mission_id: params.id, actor_id: (session.user as any)?.id ?? null, action: 'rel_cancelled_for_park', notes: `Relivraison #${rel.mission_number ?? ''} annulée pour remettre le véhicule au parc (choix du dispatch).`, metadata: { rel_mission_number: rel.mission_number } },
        ]).then(() => {}, () => {})
      } else if (body.override_rel) {
        await sb.from('mission_logs').insert({
          mission_id: params.id, actor_id: (session.user as any)?.id ?? null, action: 'force_status_parked_override',
          notes: `Remise en parc CONFIRMÉE malgré la relivraison #${rel.mission_number ?? ''} (${DONE ? 'terminée' : BACK ? 'véhicule revenu sous la relivraison' : rel.status}) — choix du dispatch.`,
          metadata: { rel_mission_number: rel.mission_number, rel_status: rel.status },
        }).then(() => {}, () => {})
      } else {
        return NextResponse.json({
          error: `Cette fiche a déjà une relivraison #${rel.mission_number ?? ''} (${DONE ? 'terminée' : BACK ? 'véhicule revenu au parc sous la relivraison' : 'en cours : ' + rel.status}).`,
          rel_exists: true,
          rel: { mission_number: rel.mission_number, status: rel.status, done: DONE, back: BACK },
        }, { status: 409 })
      }
    }
  }

  // Si on force "parked" → set parked_at + (optionnel) depot + zone parc
  let m: any = null
  if (body.status === 'parked') {
    update.parked_at = now

    // Olivier 2026-05-28 : depot et zone parc obligatoires pour "Forcer en parc".
    if (body.depot_depart_id !== undefined) {
      update.depot_depart_id = body.depot_depart_id || null
    }
    if (body.parc_zone_key !== undefined) {
      update.parc_zone_key = body.parc_zone_key || null
    }
    if (body.parc_row_number !== undefined) {
      update.parc_row_number = body.parc_row_number != null ? Number(body.parc_row_number) : null
    }
    if (body.parc_slot_index !== undefined) {
      update.parc_slot_index = body.parc_slot_index != null ? Number(body.parc_slot_index) : null
    }

    // Auto-conversion REM -> REM+REL si source eligible ET adresse de
    // relivraison deja connue. Sans adresse, attente saisie.
    const { data: mRow } = await sb
      .from('incoming_missions')
      .select('source, mission_type, snc_scenario, destination_address, redelivery_address, depot_depart_id')
      .eq('id', params.id)
      .maybeSingle()
    m = mRow

    // Olivier 2026-06-18 : si aucun depot/zone n'a ete choisi explicitement, on
    // applique le parc + zone par defaut configures pour la source (admin /sources).
    if ((!update.depot_depart_id || !update.parc_zone_key) && m?.source) {
      const { data: cat } = await sb
        .from('mission_source_catalog')
        .select('default_depot_id, default_parc_zone_key')
        .eq('key', m.source)
        .maybeSingle()
      if (!update.depot_depart_id && cat?.default_depot_id) update.depot_depart_id = cat.default_depot_id
      if (!update.parc_zone_key && cat?.default_parc_zone_key) update.parc_zone_key = cat.default_parc_zone_key
    }
    const hasAddr = !!((m as any)?.redelivery_address || (m as any)?.destination_address)
    if (m && hasAddr && isRemorquage(m.mission_type) && isRelEligibleSource(m.source, (m as any).snc_scenario)) {
      update.mission_type = 'REM+REL'
    }

    // Olivier 2026-07-05 : appliquer la règle métier « véhicule en parc » comme le
    // pointage chauffeur (driver-action) — que le forcing dispatch oubliait :
    //   - destination = adresse du PARC (dépôt où le véhicule est déposé),
    //   - l'ancienne destination (garage) devient l'adresse de RELIVRAISON
    //     (sauf si une relivraison est déjà définie).
    let parcAddress: string | null = null
    const depotForAddr = update.depot_depart_id || (m as any)?.depot_depart_id || null
    if (depotForAddr) {
      const { data: d } = await sb.from('depots').select('address').eq('id', depotForAddr).maybeSingle()
      parcAddress = (d?.address || '').trim() || null
    }
    if (!parcAddress) {
      const { data: d } = await sb.from('depots').select('address').eq('is_default', true).eq('active', true).maybeSingle()
      parcAddress = (d?.address || '').trim() || null
    }
    const plannedDest  = ((m as any)?.destination_address || '').trim() || null
    const alreadyReliv = ((m as any)?.redelivery_address  || '').trim() || null
    // Jamais un de nos dépôts en adresse de relivraison (UN5122, 12/12/2026).
    if (!alreadyReliv && plannedDest && (!parcAddress || plannedDest !== parcAddress)) {
      const { isRealRedelivery } = await import('@/lib/parc/relivraison-zone')
      if (await isRealRedelivery(sb as any, plannedDest)) update.redelivery_address = plannedDest
    }
    if (parcAddress) update.destination_address = parcAddress
  }

  const { error } = await sb.from('incoming_missions').update(update).eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Parc Odoo : véhicule → Terminé si le dossier est bouclé (idempotent, non bloquant).
  if (body.status === 'to_invoice' || body.status === 'completed') {
    const { syncParcVehicleTerminated } = await import('@/lib/missions/parc-fleet-state')
    await syncParcVehicleTerminated(sb, params.id)
  }

  // Log
  await sb.from('mission_logs').insert({
    mission_id: params.id,
    actor_id:   userId,
    action:     `force_status_${body.status}`,
    notes:      `Statut force par dispatcher → ${body.status}${body.raison ? ` · ${String(body.raison).slice(0, 200)}` : ''}`,
    metadata:   { forced_by_role: role, ...(body.raison ? { raison: String(body.raison).slice(0, 200) } : {}), ...(update.assigned_to === null ? { assignment_reset: true } : {}) },
  })

  if (motifBureau) {
    const { MOTIF_BUREAU } = await import('@/lib/cloture/prefill')
    await sb.from('mission_logs').insert({
      mission_id: params.id, actor_id: userId, action: MOTIF_BUREAU,
      notes: `Motif de panne choisi par le bureau à la mise au parc forcée : ${motifBureau.label} (codes Touring ${motifBureau.touring.cause}/${motifBureau.touring.desc}/${motifBureau.touring.result}). Il servira à clôturer la relivraison chez Touring.`,
      metadata: { ...motifBureau.touring, motifKey: motifBureau.key, label: motifBureau.label },
    }).then(() => {}, () => {})
    await sb.from('incoming_missions').update({ panne_motif: motifBureau.key, panne_motif_label: motifBureau.label }).eq('id', params.id).is('panne_motif', null)
  }

  // « Il faut que tout se clôture » (Olivier 28/11/2026) : la mise au parc ou la clôture forcée par le bureau part
  // aussi chez Touring, en tâche de fond. Un refus de Touring est tracé sur la fiche et signalé au dispatch.
  if (motifBureau || clotureBureau) {
    const tBg = (async () => {
      try {
        const { closeComexPourFiche } = await import('@/lib/touring/close-bureau')
        if (motifBureau) await closeComexPourFiche(params.id, userId, { outcome: 'park', motifKey: motifBureau.key, contexte: 'mise au parc par le bureau' })
        else if (clotureBureau) await closeComexPourFiche(params.id, userId, { outcome: clotureBureau.outcome, motifKey: clotureBureau.motifKey, dprCode: clotureBureau.dprCode, contexte: 'clôture forcée par le bureau' })
      } catch (e: any) { console.warn('[force-status] clôture Touring par le bureau', e?.message) }
    })()
    try { const { waitUntil } = await import('@vercel/functions'); waitUntil(tBg) } catch { await tBg }
  }

  // Olivier 2026-06-18 : clôture FORCÉE par le dispatch d'une mission Kaze →
  // clôturer AUSSI le job Kaze automatiquement (étapes + photos), comme le ferait
  // le pointage chauffeur. Sans ça, une mission Kaze "forcée à facturer" restait
  // "pas encore commencé" côté Kaze. En arrière-plan, non bloquant.
  if (body.status === 'completed' || body.status === 'to_invoice') {
    const { data: km } = await sb
      .from('incoming_missions')
      .select('kaze_job_id, driver_photos, client_signature')
      .eq('id', params.id)
      .maybeSingle()
    if (km?.kaze_job_id) {
      const kazeBg = (async () => {
        try {
          const { advanceKazeMissionForAction } = await import('@/lib/kaze/outbound')
          const r = await advanceKazeMissionForAction({
            id:               params.id,
            kaze_job_id:      km.kaze_job_id,
            driver_photos:    Array.isArray((km as any).driver_photos) ? (km as any).driver_photos : null,
            client_signature: (km as any).client_signature || null,
          } as any, 'completed')
          await sb.from('mission_logs').insert({
            mission_id: params.id, actor_id: userId,
            action: r.ok !== false ? 'kaze_synced' : 'kaze_sync_error',
            notes:  r.ok !== false
              ? `Kaze ↗ clôture forcée : workflow avancé${r.status ? ` (statut ${r.status})` : ''}`
              : `Kaze ↗ clôture forcée : échec — ${r.error || 'inconnue'}`,
            metadata: { forced: true, advance_ok: r.ok, advance_status: r.status ?? null, advance_error: r.error ?? null },
          }).then(() => {}, () => {})
        } catch (e: any) {
          await sb.from('mission_logs').insert({
            mission_id: params.id, actor_id: userId, action: 'kaze_sync_error',
            notes: `Kaze ↗ clôture forcée : exception — ${e?.message || 'inconnue'}`,
            metadata: { forced: true },
          }).then(() => {}, () => {})
        }
      })()
      try { const { waitUntil } = await import('@vercel/functions'); waitUntil(kazeBg) }
      catch { await kazeBg }
    }
  }

  // Relivraison liée à COMEX forcée « terminée / à facturer » par le dispatch : Touring attend sa clôture comme si le
  // chauffeur l'avait terminée (2GGJ679 vers Embourg, 10/11/2026 : restée « en route » chez Touring). En arrière-plan.
  if (body.status === 'completed' || body.status === 'to_invoice') {
    const { data: rm } = await sb.from('incoming_missions').select('source_format, mission_type').eq('id', params.id).maybeSingle()
    const { isRelivraison } = await import('@/lib/missions/mission-types')
    if (rm?.source_format === 'comex' && isRelivraison((rm as any).mission_type)) {
      const relBg = (async () => {
        const { closeComexRelivraison } = await import('@/lib/touring/close-relivraison')
        await closeComexRelivraison(params.id, userId).catch(e => console.warn('[force-status] clôture relivraison Touring', e?.message))
      })()
      try { const { waitUntil } = await import('@vercel/functions'); waitUntil(relBg) }
      catch { await relBg }
    }
  }

  return NextResponse.json({ ok: true, new_status: body.status })
}
