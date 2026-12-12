// src/app/api/missions/driver-action/route.ts
import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { rpcFsm, getFsmStageId, FLEET_STATES, updateVehicleState, FSM_FIELDS, attachPhotosToFsmTask } from '@/lib/odoo-fsm'
import { updateOdooDossierForMission } from '@/lib/missions/odoo-dossier'
import { withOdooActor }       from '@/lib/odoo'
import { isRelEligibleSource } from '@/lib/missions/rel-eligible'
import { isRemorquage }        from '@/lib/missions/mission-types'
import { getDefaultParcZone }  from '@/lib/missions/parc-default'
import { releaseParcAndShift } from '@/lib/parc/release'
import { flux2Enabled }        from '@/lib/cloture/gating'

export const maxDuration = 60   // hook PDF via waitUntil peut prendre 30s+

// Mapping action chauffeur → stage FSM Odoo. null = pas de changement de stage.
const ACTION_TO_FSM_STAGE: Record<string, string | null> = {
  accept:            'Assigné',
  on_way:            'En route',
  on_site:           'Sur place',
  load_vehicle:      'En route vers destination',
  depart_stop:       'En route vers destination',
  arrive_stop:       'Arrivé à destination',
  start_delivery:    'En route vers destination',
  complete_delivery: 'Terminé',
  park:              'Mise en parc',
  completed:         'Terminé',
}

const ACTION_MAP: Record<string, { status?: string; timestampField?: string; logMessage: string }> = {
  accept:           { status: 'accepted',    timestampField: 'accepted_at',   logMessage: 'Mission acceptée par le chauffeur' },
  on_way:           { status: 'in_progress', timestampField: 'on_way_at',     logMessage: 'Chauffeur en route' },
  on_site:          { status: 'in_progress', timestampField: 'on_site_at',    logMessage: 'Chauffeur sur place' },
  // REM : chargement du véhicule sur le camion. Déclenche le passage au statut
  // 'delivering' (= en route vers destination) et l'état fleet "Chargé sur camion".
  load_vehicle:     { status: 'delivering',  timestampField: 'loaded_at',     logMessage: 'Véhicule chargé sur le camion' },
  // completed / complete_delivery : mission cloturee cote chauffeur, en attente
  // validation par l'employe facturation (statut 'to_invoice').
  completed:        { status: 'to_invoice',  timestampField: 'completed_at',  logMessage: 'Mission terminée — à facturer' },
  park:             { status: 'parked',      timestampField: 'parked_at',     logMessage: 'Véhicule mis en dépôt' },
  start_delivery:   { status: 'delivering',  timestampField: 'delivering_at', logMessage: 'Livraisons en cours' },
  arrive_stop:      {                                                          logMessage: 'Arrivée à un stop' },
  depart_stop:      {                                                          logMessage: 'En route vers un stop' },
  complete_delivery:{ status: 'to_invoice',  timestampField: 'completed_at',  logMessage: 'Livraisons terminées — à facturer' },
  // Relivraison refusée par le garage / garage fermé : le véhicule revient au parc, le dossier y reste (Olivier 28/10/2026).
  rel_refused:      { status: 'to_invoice',  timestampField: 'completed_at',  logMessage: 'Livraison refusée — véhicule ramené au parc' },
  change_type:      {                                                          logMessage: 'Type de mission modifié' },
  save_photos:      {                                                          logMessage: 'Photos sauvegardées' },
  update_address:   {                                                          logMessage: 'Adresse modifiée' },
  update_stops:     {                                                          logMessage: 'Stops mis à jour' },
  mark_photo_category: {                                                       logMessage: 'Categorie photo couverte' },
  set_amount_to_collect: {                                                     logMessage: 'Montant à encaisser défini par le chauffeur' },
}

const ALLOWED: Record<string, string[]> = {
  assigned:    ['accept', 'set_amount_to_collect'],
  accepted:    ['on_way', 'mark_photo_category', 'set_amount_to_collect'],
  in_progress: ['on_site', 'completed', 'park', 'start_delivery', 'load_vehicle', 'change_type', 'update_address', 'update_stops', 'save_photos', 'arrive_stop', 'depart_stop', 'mark_photo_category', 'set_amount_to_collect'],
  // Olivier 2026-07-03 : une mission mise en parc n'est PLUS clôturable/modifiable
  // par le chauffeur (elle attend la relivraison / la reprise par le bureau).
  // 'completed' retiré → évite le cas "mise en parc → saute en terminé" (double
  // action / bouton Terminer resté accessible). La relivraison passe par
  // start_delivery → complete_delivery, pas par 'completed' depuis parked.
  parked:      ['start_delivery', 'change_type', 'save_photos', 'mark_photo_category', 'set_amount_to_collect', 'park'],   // 'park' = complément (clé, roulant, photos) — voir isParkUpdate
  // Olivier 2026-06-18 : update_address autorisé en livraison (REL). Le chauffeur
  // doit pouvoir corriger l'adresse de relivraison une fois en route (ex: client
  // change de garage). Avant : "Action 'update_address' non permise depuis 'delivering'".
  // `load_vehicle` accepté depuis 'delivering' : le véhicule Y EST DÉJÀ. Le
  // couloir déclenche le chargement tout seul après une transformation en
  // remorquage, et le chauffeur qui retape sur « Chargé sur camion » — parce que
  // l'écran n'a pas encore fini de se rafraîchir — recevait « Action non permise
  // depuis delivering » en pleine nuit, sur une mission qu'il venait de faire.
  // Redire une chose déjà vraie n'est pas une erreur : c'est sans effet.
  // Cas 1BIL216, Fred, 28/08 22h35 (Olivier 2026-08-31).
  delivering:  ['load_vehicle', 'arrive_stop', 'depart_stop', 'complete_delivery', 'completed', 'park', 'rel_refused', 'update_address', 'update_stops', 'save_photos', 'change_type', 'mark_photo_category', 'set_amount_to_collect'],
}

interface Stop {
  id: string; type: string; label: string; address: string
  lat: number | null; lng: number | null; arrived_at: string | null; sort_order: number
}

export async function POST(req: Request) {
  // Auth INTERNE (Live Activity → /api/missions/live-action) : header secret +
  // id chauffeur, au lieu du cookie de session. Réutilise toute la logique ci-dessous.
  const internalSecret = req.headers.get('x-internal-secret')
  const internalActor  = req.headers.get('x-internal-actor')
  const isInternal = !!internalSecret && !!internalActor
    && !!process.env.NEXTAUTH_SECRET && internalSecret === process.env.NEXTAUTH_SECRET

  const session = isInternal ? null : await getServerSession(authOptions)
  if (!isInternal && !session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json() as {
    mission_id:    string
    action:        string
    new_type?:     string
    field?:        string
    value?:        string
    lat?:          number | null
    lng?:          number | null
    stops?:        Stop[]
    category?:     string    // pour action 'mark_photo_category'
    closing_data?: {
      final_mission_type?:    string
      mileage?:               number
      destination_address?:   string
      stops?:                 Stop[]
      photo_urls?:            string[]
      signature?:             string
      signature_data?:        string
      signature_name?:        string
      recipient_signature?:   string         // REM : signature destinataire (optionnelle)
      signer_last_name?:      string         // rapport client (EBAC, Centracar) : nom du signataire
      signer_first_name?:     string         //   … et son prénom
      signer_lat?:            number         //   … lieu de la signature (position du téléphone)
      signer_lng?:            number
      signer_place?:          string
      closing_notes?:         string
      payment_method?:        string
      amount_collected?:      number
      closing_mode?:          string
      depot?:                 { id?: string; name?: string } | null
      discharge_motif?:       string
      discharge_name?:        string
      discharge_sig?:         string
      discharge_data?:        { motif: string; name: string; sig: string }[]
      dpr_motif?:             string         // DPR : id du motif typé
      dpr_motif_label?:       string         // DPR : libellé human-readable (ou texte libre si "autre")
      dpr_converted_from_rem?: boolean       // DPR issu d un refus REM (avant chargement)
      garage_reopen_date?:    string         // Garage fermé : date de réouverture (YYYY-MM-DD)
    }
    park_data?: {
      stage_id?:   number
      stage_name?: string
      notes?:      string
      // Zone suggeree par le chauffeur lors de la depose. Pour Police Accident,
      // selon les reponses Roulant + Bon sens, on suggere 'A' ou 'Transit'.
      // Le personnel parc affecte ensuite la rangee + slot precis a l inventaire.
      zone_key?:        string         // ex 'A', 'Transit', 'K1', ...
      is_rollable?:     boolean
      is_right_direction?: boolean
      key_location?:    string         // emplacement de la clé (Olivier 2026-06-18)
    }
    park_address?:       string
    park_lat?:           number | null
    park_lng?:           number | null
    redelivery_address?: string
    stop_id?:            string
    photo_urls?:         string[]
    amount?:             number | string
  }

  const { mission_id, action, closing_data, park_data } = body

  if (!mission_id || !action || !ACTION_MAP[action]) {
    return NextResponse.json({ error: 'Paramètres invalides' }, { status: 400 })
  }

  const supabase = createAdminClient()

  const { data: actor } = isInternal
    ? await supabase.from('users').select('id, name, current_truck_id, verify_pin_hash').eq('id', internalActor!).single()
    : await supabase.from('users').select('id, name, current_truck_id, verify_pin_hash').eq('email', session!.user.email!).single()
  if (!actor) return NextResponse.json({ error: 'Utilisateur introuvable' }, { status: 401 })

  const { data: mission, error: fetchError } = await supabase
    .from('incoming_missions')
    .select('id, status, assigned_to, external_id, vehicle_plate, vehicle_vin, vehicle_mileage, vehicle_brand, vehicle_model, amount_to_collect, source, source_format, saisie_motif_code, extra_addresses, driver_photos, odoo_task_id, odoo_vehicle_id, mission_type, photo_categories_covered, kaze_job_id, axa_mission_order_id, dossier_number, client_signature, snc_scenario, snc_requires_balisage, snc_remorque, snc_supplements, incident_lat, incident_lng, destination_address, destination_lat, destination_lng, billed_to_id, billed_to_name, redelivery_address, truck_id, intervention_date, received_at, completed_at, invoice_number, invoice_odoo_id, odoo_quote_id, parent_mission_id')
    .eq('id', mission_id).single()

  if (fetchError || !mission) return NextResponse.json({ error: 'Mission introuvable' }, { status: 404 })

  if (mission.assigned_to !== actor.id) {
    return NextResponse.json({ error: 'Accès refusé' }, { status: 403 })
  }

  // Pointer une étape pendant une pause = la reprise (Olivier 18/10/2026) : le chrono repart, c'est noté.
  {
    const { data: pz } = await supabase.from('incoming_missions').select('paused_at').eq('id', mission_id).maybeSingle()
    if ((pz as any)?.paused_at) { try { const { resumeMission } = await import('@/lib/missions/pause-transfer'); await resumeMission(supabase as any, mission_id, { id: actor.id, name: (actor as any).name || 'Chauffeur' }) } catch {} }
  }

  // SNC / Siabis couvert : le SCÉNARIO doit être choisi avant la clôture. Au
  // dispatch, « Laisser le chauffeur choisir » laisse snc_scenario = null → on
  // refuse la clôture tant qu'aucun scénario n'est sélectionné. Exception : DPR
  // (trajet à vide, aucune intervention). Garde serveur en miroir de l'UI
  // (DriverClient.doClose). Olivier 2026-08-09.
  if (['completed', 'complete_delivery'].includes(action)
      && (mission.source === 'police_snc' || mission.source === 'sia_couvert')
      && closing_data?.final_mission_type !== 'trajet_vide'
      && !(mission as any).snc_scenario) {
    return NextResponse.json({ error: 'Scénario SNC / Siabis couvert requis avant clôture (DSP / REM…).' }, { status: 400 })
  }

  // Clôture DÉFINITIVE (Olivier 09/09/2026). Du 01/07 au 09/09, le chauffeur
  // pouvait rejouer 'completed' pendant 6 h. Depuis les synchros en direct
  // (Touring, VAB, Allianz, AXA), la clôture externe part une seule fois : une
  // correction chez nous ne repartait pas chez l'assisteur, la fenêtre promettait
  // donc une correction qui n'en était pas une. Et les garde-fous à la clôture
  // (photos, champs obligatoires) font que tout est déjà là. Une vraie erreur se
  // corrige par le dispatch (annuler le dernier pointage, superadmin).
  // Rapport d'intervention joint à la facture (tag de source `rapport_facture`, EBAC et
  // Centracar — Olivier 29/09/2026) : pas de clôture DSP/REM/REL sans 4 photos, la
  // signature, le nom et le prénom du signataire, et l'adresse de livraison si REM/REL.
  // Le chauffeur ne peut pas y déroger. DPR (trajet à vide) : pas d'intervention, pas de rapport.
  if (action === 'completed' && closing_data && closing_data.final_mission_type !== 'trajet_vide' && !['to_invoice', 'completed'].includes(mission.status)) {
    const { sourceHasTag } = await import('@/lib/missions/source-catalog')
    if (await sourceHasTag(mission.source, 'rapport_facture')) {
      const photos = new Set([...(Array.isArray(mission.driver_photos) ? mission.driver_photos : []), ...(closing_data.photo_urls || [])])
      const missing: string[] = []
      if (photos.size < 4) missing.push(`4 photos du véhicule (${photos.size} arrivée${photos.size > 1 ? 's' : ''} au bureau ; si ton écran en montre plus, les autres ne sont pas encore parties : attends la coche verte ✓ et réessaie)`)
      if (!closing_data.signature && !closing_data.signature_data && !closing_data.recipient_signature && !(mission as any).client_signature) missing.push('la signature')
      if (!String(closing_data.signer_last_name || '').trim()) missing.push('le nom du signataire')
      if (!String(closing_data.signer_first_name || '').trim()) missing.push('le prénom du signataire')
      const t = String(closing_data.final_mission_type || mission.mission_type || '')
      if (/remorquage|relivraison/.test(t) && !String(closing_data.destination_address || mission.destination_address || '').trim()) missing.push('l’adresse de livraison')
      if (missing.length) return NextResponse.json({ error: `Rapport client obligatoire : il manque ${missing.join(', ')}.` }, { status: 422 })
    }
  }

  const isReclose = action === 'completed' && ['to_invoice', 'completed'].includes(mission.status)
  if (isReclose) {
    return NextResponse.json({ error: 'Cette mission est clôturée : la clôture n’est plus modifiable. Pour une correction, préviens le dispatch.' }, { status: 422 })
  }

  // Une mission déjà mise en parc ne se clôture pas côté chauffeur (message clair
  // plutôt que « action non permise »). La suite du workflow (relivraison /
  // facturation) est reprise par le dispatch / le bureau.
  if (['completed', 'complete_delivery'].includes(action) && mission.status === 'parked') {
    return NextResponse.json({ error: 'Mission déjà mise en parc — la clôture se fait après relivraison, pas ici.' }, { status: 422 })
  }

  // Mission clôturée = définitive, photos comprises (Olivier 09/09/2026 : « comment
  // veux-tu qu'ils ajoutent des photos si on les masque ? » → on ferme aussi ce
  // chemin ; le minimum de 3 photos est déjà bloquant à la clôture, une photo à
  // ajouter après coup passe par le dispatch). Avant, save_photos restait permis
  // quel que soit le statut.
  if (action === 'save_photos' && ['completed', 'to_invoice'].includes(mission.status)) {
    return NextResponse.json({ error: 'Mission clôturée : les photos ne se modifient plus. Pour en ajouter une, préviens le dispatch.' }, { status: 422 })
  }
  // save_photos reste permis sur une mission active ou en parc (pas de changement de statut).
  if (action !== 'save_photos') {
    const allowed = ALLOWED[mission.status] ?? []
    // Pointage déjà fait (double tap, ou pointage hors réseau parti juste avant — Matthieu 1ERU757, 28/10/2026) :
    // pas d'erreur, on renvoie la fiche telle qu'elle est.
    const DEJA: Record<string, string> = { accept: 'accepted_at', on_way: 'on_way_at', on_site: 'on_site_at', load_vehicle: 'loaded_at' }
    if (!allowed.includes(action) && DEJA[action]) {
      const { data: full } = await supabase.from('incoming_missions').select('*').eq('id', mission_id).maybeSingle()
      if (full && (full as any)[DEJA[action]] && full.assigned_to === actor?.id) return NextResponse.json({ ok: true, deja: true, mission: full })
    }
    if (!allowed.includes(action)) {
      return NextResponse.json({ error: `Action '${action}' non permise depuis '${mission.status}'` }, { status: 422 })
    }
  }

  const mapping = ACTION_MAP[action]
  // Pointage fait sans réseau puis envoyé au retour (Olivier 28/10/2026) : l'heure réelle du téléphone, seulement
  // pour les pointages simples, dans les 12 dernières heures et jamais dans le futur.
  const clientAt = (() => {
    const v = (body as any).client_at
    if (!v || !['on_way', 'on_site', 'load_vehicle'].includes(action)) return null
    const t = Date.parse(String(v))
    return Number.isFinite(t) && t <= Date.now() + 2 * 60_000 && t >= Date.now() - 12 * 3600_000 ? new Date(Math.min(t, Date.now())).toISOString() : null
  })()
  const now     = new Date().toISOString()

  // Mise en parc IMMÉDIATE à la clôture Flux 2 (Olivier 10/09/2026, 2EMF957) :
  // l'app enregistre le parc dès la clôture assisteur « mise en parc » ; l'écran
  // parc qui suit ne fait que COMPLÉTER (dépôt/zone, clé, roulant, photos). Un
  // 'park' sur une fiche déjà en parc est donc un complément : mêmes champs,
  // pas de nouvelle transition, pas de 2e étiquette ni de 2e journal « mis en dépôt ».
  const isParkUpdate = action === 'park' && mission.status === 'parked'

  const updatePayload: Record<string, unknown> = { updated_at: now }
  if (mapping.status && !isParkUpdate)         updatePayload.status     = mapping.status
  if (mapping.timestampField && !isParkUpdate) updatePayload[mapping.timestampField] = clientAt || now
  // Ré-clôture : garder la date de clôture d'origine (fenêtre 6h non réinitialisée).

  // Sources internes sans facturation (ex. Car Parts & Recycling) : la mission
  // clôturée par le chauffeur est archivée directement (completed), pas envoyée
  // en facturation. Olivier 2026-06-29.
  if (updatePayload.status === 'to_invoice') {
    const { sourceSkipsFacturation } = await import('@/lib/missions/source-flags')
    if (await sourceSkipsFacturation(mission.source, supabase)) {
      updatePayload.status = 'completed'
    }
  }

  // Olivier 2026-06-01 : copie automatique de la depanneuse en service du
  // chauffeur sur la mission, dès l'acceptation ou la première action. C'est
  // ce truck_id qui sert au matching amendes plus tard. On le copie une fois,
  // jamais ecrase (les changements de truck en cours de mission gardent la
  // valeur d'origine — c'est avec ce camion qu'on a roule).
  if (!mission.truck_id && (actor as any).current_truck_id
      && ['accept', 'on_way', 'on_site', 'load_vehicle', 'park'].includes(action)) {
    updatePayload.truck_id = (actor as any).current_truck_id
  }

  // ── Sauvegarder photos en DB ────────────────────────────────────────────
  // Array.isArray (et pas .length) : une liste VIDE doit persister aussi, sinon
  // supprimer la DERNIÈRE photo ne l'enlevait pas de la fiche. Olivier 2026-07-14.
  if (action === 'save_photos' && Array.isArray(body.photo_urls)) {
    updatePayload.driver_photos = body.photo_urls
  }

  // ── Changer type DSP↔REM ────────────────────────────────────────────────
  if (action === 'change_type' && body.new_type) {
    updatePayload.mission_type = body.new_type
  }

  // ── Modifier adresse ─────────────────────────────────────────────────────
  // Olivier 2026-06-17 : on écrit TOUJOURS lat/lng (même à null) quand l'adresse
  // change. Avant, lat/lng n'étaient mis à jour que si fournis → si le chauffeur
  // tapait une nouvelle adresse sans choisir de suggestion Google, les ANCIENNES
  // coordonnées restaient et la navigation y renvoyait (gUrl privilégie lat/lng).
  // En mettant null, gUrl retombe sur l'adresse texte (géocodée par Waze/Maps).
  if (action === 'update_address' && body.field && body.value) {
    if (body.field === 'incident') {
      updatePayload.incident_address = body.value
      updatePayload.incident_lat = body.lat ?? null
      updatePayload.incident_lng = body.lng ?? null
    } else if (body.field === 'destination') {
      updatePayload.destination_address = body.value
      updatePayload.destination_lat = body.lat ?? null
      updatePayload.destination_lng = body.lng ?? null
    }
  }

  // ── Mettre à jour les stops ──────────────────────────────────────────────
  if (action === 'update_stops' && body.stops) {
    updatePayload.extra_addresses = body.stops
  }

  // ── Recalcul auto du montant à encaisser (SNC non couvert) quand le chauffeur
  // change une adresse ou les stops → il voit le bon montant SANS sortir/rentrer.
  if ((action === 'update_address' || action === 'update_stops') && (mission as any).source === 'police_snc') {
    try {
      const { computeSncAmountToCollect } = await import('@/lib/snc/amount')
      const pick = (k: string) => (k in updatePayload ? (updatePayload as any)[k] : (mission as any)[k])
      const sc = String((mission as any).snc_scenario || '')
      // Pas de scénario choisi → pas de montant (Olivier 16/09/2026, 2JWT144).
      const scenario = ['dsp', 'rem_client', 'rem_direct', 'rem_depot'].includes(sc) ? sc : null
      if (!scenario) throw new Error('scenario_missing')
      const amt = await computeSncAmountToCollect({
        source:                'police_snc',
        incident_lat:          pick('incident_lat'),
        incident_lng:          pick('incident_lng'),
        destination_lat:       pick('destination_lat'),
        destination_lng:       pick('destination_lng'),
        snc_requires_balisage: (mission as any).snc_requires_balisage,
        snc_remorque:          (mission as any).snc_remorque,
        snc_supplements:       (mission as any).snc_supplements,
        intervention_date:     (mission as any).intervention_date,
        received_at:           (mission as any).received_at,
        extra_addresses:       pick('extra_addresses'),
        billed_to_id:          (mission as any).billed_to_id,
        billed_to_name:        (mission as any).billed_to_name,
        vehicle_plate:         pick('vehicle_plate'),
      }, scenario as any)
      if (amt != null && amt > 0) updatePayload.amount_to_collect = amt
    } catch { /* best-effort : ne bloque pas la mise à jour d'adresse */ }
  }

  // ── Definir/modifier le montant a encaisser (geste 5-taps cache sur dossier)
  // Cas : mission envoyee sans paiement mais le client doit finalement payer
  // (decouverte sur place). Le chauffeur ajoute le montant via UI cachee.
  if (action === 'set_amount_to_collect' && body.amount !== undefined && body.amount !== null) {
    const n = typeof body.amount === 'string' ? parseFloat(body.amount) : Number(body.amount)
    if (Number.isNaN(n) || n < 0) {
      return NextResponse.json({ error: 'Montant invalide' }, { status: 400 })
    }
    // Règle Olivier 2026-08-03 : si le chauffeur encaisse MOINS que le montant
    // prévu (tarif convenu/estimé, TVAC), il doit confirmer avec son code PIN
    // (il prend la responsabilité). ≥ prévu → on adapte sans confirmation.
    const expected = Number((body as any).expected_tvac)
    const below = Number.isFinite(expected) && expected > 0 && n < expected - 0.01
    ;(updatePayload as any).__below = below   // marqueur interne (retiré avant write)
    if (below) {
      const pin = (body as any).pin
      if (!(actor as any).verify_pin_hash) {
        return NextResponse.json({ error: 'Aucun code de validation défini sur ton profil', code: 'no_pin' }, { status: 409 })
      }
      if (!pin || String(pin).length !== 4) {
        return NextResponse.json({ error: 'Montant inférieur au prévu — code requis', code: 'pin_required', expected_tvac: expected }, { status: 409 })
      }
      const bcrypt = (await import('bcryptjs')).default
      const ok = await bcrypt.compare(String(pin), (actor as any).verify_pin_hash)
      if (!ok) return NextResponse.json({ error: 'Code incorrect', code: 'pin_invalid' }, { status: 403 })
    }
    updatePayload.amount_to_collect = n
  }
  // Retire le marqueur interne avant l'écriture (colonne inexistante)
  const belowConfirmed = (updatePayload as any).__below === true
  delete (updatePayload as any).__below

  // ── Marquer une categorie photo comme couverte (multi-device) ───────────
  // Persiste en BDD (text[]) au lieu de localStorage local au device.
  if (action === 'mark_photo_category' && body.category) {
    const current = Array.isArray((mission as any).photo_categories_covered)
      ? (mission as any).photo_categories_covered as string[]
      : []
    if (!current.includes(body.category)) {
      updatePayload.photo_categories_covered = [...current, body.category]
    } else {
      // Categorie deja couverte : pas de write inutile, on retourne OK.
      return NextResponse.json({ mission, ok: true, noop: true })
    }
  }

  // ── Dépôt en parc ────────────────────────────────────────────────────────
  if (action === 'park') {
    if (park_data?.stage_id)   updatePayload.park_stage_id   = park_data.stage_id
    if (park_data?.stage_name) updatePayload.park_stage_name = park_data.stage_name
    // Olivier 2026-06-22 « catalog strict » : la zone de mise en parc vient du
    // parc par défaut de la source (Administration → Sources de mission), source
    // de vérité unique. Repli sur la zone envoyée par l'app si le catalog n'en
    // définit pas. (Serveur autoritaire → correct même sur d'anciens builds.)
    const catalogZone = await getDefaultParcZone(mission.source, supabase)
    let parkZone = catalogZone || park_data?.zone_key || null
    // Saisie JUDICIAIRE : le chauffeur choisit entre le parking fourrière (J)
    // et la zone LABO — un véhicule qui part au labo ne se range pas en J. Le
    // choix vient d'un modal une touche dans l'app ; tout autre zone envoyée
    // reste ignorée, le catalogue garde la main. Olivier 15/09/2026.
    const { isJudicialSaisie } = await import('@/lib/missions/judicial')
    const zoneChoice = String(park_data?.zone_key || '').toUpperCase()
    if (isJudicialSaisie(mission as any) && (zoneChoice === 'J' || zoneChoice === 'LABO')) parkZone = zoneChoice
    // Écran « Où déposes-tu le véhicule ? » (Olivier 18/10/2026) : Verviers, Labo et cyclos (zone S) imposent leur
    // zone ; « Dépôt Pepinster » garde la zone du catalogue (J pour une saisie judiciaire).
    const depotChoice = ['police_accident', 'accident'].includes(String(mission.source)) ? '' : String((park_data as any)?.depot_choice || '').toUpperCase()
    // Accident : toujours en zone Transit (Olivier 18/10/2026).
    if (['police_accident', 'accident'].includes(String(mission.source))) parkZone = 'Transit'
    if (depotChoice === 'VERVIERS') parkZone = 'Verviers'
    else if (depotChoice === 'LABO') parkZone = 'LABO'
    else if (depotChoice === 'S') parkZone = 'S'
    if (parkZone) updatePayload.parc_zone_key = parkZone
    if (park_data?.key_location) updatePayload.key_location  = park_data.key_location
    // Téléphone à un AUTRE dépôt que celui choisi : le chauffeur a confirmé lequel (Olivier 11/12/2026).
    // Trace visible du dispatch sur la fiche, sans notification.
    const ecart = (park_data as any)?.depot_ecart
    if (ecart?.proche && ecart?.retenu) {
      const maintenu = ecart.retenu !== ecart.proche
      try {
        await supabase.from('mission_logs').insert({
          mission_id, actor_id: actor.id, action: 'park_depot_ecart',
          notes: maintenu
            ? `⚠️ Mise au parc : le téléphone du chauffeur était au dépôt ${ecart.proche} (${ecart.distance_m} m), il a maintenu « ${ecart.retenu} ». À vérifier.`
            : `Mise au parc : le chauffeur avait choisi ${ecart.choisi} ; localisé au dépôt ${ecart.proche}, il a corrigé en « ${ecart.retenu} ».`,
          metadata: ecart,
        })
      } catch { /* trace non bloquante */ }
    }
    // Roulant / non roulant — obligatoire (demande Axel 2026-07-05).
    if (park_data?.is_rollable != null) updatePayload.is_rollable = park_data.is_rollable
    // Note : la bascule destination<->relivraison + adresse du parc est faite
    // de maniere centralisee plus bas (cf bloc "mise en parc" avant la
    // conversion REM+REL), pour couvrir aussi le depot via complete_delivery.
    if (closing_data) {
      if (closing_data.final_mission_type) updatePayload.mission_type    = closing_data.final_mission_type
      if (closing_data.mileage != null)    updatePayload.vehicle_mileage = closing_data.mileage
      if (closing_data.photo_urls?.length) updatePayload.driver_photos   = closing_data.photo_urls
      if (closing_data.closing_notes)      updatePayload.closing_notes   = closing_data.closing_notes
      if (closing_data.signature)          updatePayload.client_signature = closing_data.signature
      if (closing_data.recipient_signature) updatePayload.recipient_signature = closing_data.recipient_signature
      if (closing_data.discharge_data?.length) updatePayload.discharge_data = closing_data.discharge_data
      if (closing_data.discharge_motif)    updatePayload.discharge_motif = closing_data.discharge_motif
      if (closing_data.discharge_name)     updatePayload.discharge_name  = closing_data.discharge_name
      if (closing_data.discharge_sig)      updatePayload.discharge_sig   = closing_data.discharge_sig
      if (closing_data.dpr_motif)          updatePayload.dpr_motif       = closing_data.dpr_motif
      if (closing_data.dpr_motif_label)    updatePayload.dpr_motif_label = closing_data.dpr_motif_label
      // Garage fermé → date de réouverture (info + rappel dispatch le jour J).
      if (closing_data.garage_reopen_date) updatePayload.garage_reopen_date = closing_data.garage_reopen_date
      if (closing_data.dpr_converted_from_rem) updatePayload.dpr_converted_from_rem = closing_data.dpr_converted_from_rem
    }
  }

  // ── Démarrage livraisons ─────────────────────────────────────────────────
  if (action === 'start_delivery' && closing_data) {
    if (closing_data.final_mission_type)  updatePayload.mission_type        = closing_data.final_mission_type
    if (closing_data.mileage != null)     updatePayload.vehicle_mileage     = closing_data.mileage
    if (closing_data.destination_address) updatePayload.destination_address = closing_data.destination_address
    if (closing_data.photo_urls?.length)  updatePayload.driver_photos       = closing_data.photo_urls
    if (closing_data.signature)           updatePayload.client_signature    = closing_data.signature
    if (closing_data.signature_data)      updatePayload.client_signature    = closing_data.signature_data
    if (closing_data.signature_name)      updatePayload.client_signature_name = closing_data.signature_name
    if (closing_data.closing_notes)       updatePayload.closing_notes       = closing_data.closing_notes
    if (closing_data.closing_mode)        updatePayload.dispatch_mode       = closing_data.closing_mode
    if (closing_data.discharge_motif)     updatePayload.discharge_motif     = closing_data.discharge_motif
    if (closing_data.discharge_name)      updatePayload.discharge_name      = closing_data.discharge_name
    if (closing_data.discharge_sig)       updatePayload.discharge_sig       = closing_data.discharge_sig
    if (closing_data.stops?.length)       updatePayload.extra_addresses     = closing_data.stops
  }

  // ── En route vers un stop ────────────────────────────────────────────────
  if (action === 'depart_stop' && body.stop_id) {
    const currentStops: Stop[] = (mission.extra_addresses as Stop[]) || []
    updatePayload.extra_addresses = currentStops.map(s =>
      s.id === body.stop_id ? { ...s, on_way_at: now } : s
    )
    // Pas de changement de statut automatique
  }

  // ── Arrivée à un stop ────────────────────────────────────────────────────
  if (action === 'arrive_stop' && body.stop_id) {
    const currentStops: Stop[] = (mission.extra_addresses as Stop[]) || []
    updatePayload.extra_addresses = currentStops.map(s => s.id === body.stop_id ? { ...s, arrived_at: now } : s)
    // Pas de changement de statut automatique — le chauffeur décide via Terminer
  }

  // ── Fin des livraisons ───────────────────────────────────────────────────
  if (action === 'complete_delivery' && closing_data) {
    if (closing_data.closing_notes) updatePayload.closing_notes = closing_data.closing_notes
    if (closing_data.closing_mode === 'depot' && closing_data.depot) {
      updatePayload.status = 'parked'; updatePayload.parked_at = now
      updatePayload.park_stage_name = closing_data.depot.name || 'Dépôt'
      delete updatePayload.completed_at
    }
  }

  // ── Relivraison refusée (garage refusé / fermé) ─────────────────────────
  // Seulement une relivraison partie du parc : le dossier principal reste au parc (le trigger SQL ne le fait plus
  // passer « à facturer » quand la relivraison porte un motif de refus, migration 202610281700). Le trajet reste
  // facturable à l'assistance (Olivier 28/10/2026).
  if (action === 'rel_refused') {
    const estRel = !!(mission as any).parent_mission_id && /\bREL\b|relivraison/i.test(String((mission as any).mission_type || ''))
    if (!estRel) return NextResponse.json({ error: 'Seule une relivraison partie du parc peut être « refusée à destination ». Pour un remorquage, utilise « Garage refusé / fermé ».' }, { status: 422 })
    const motif = ['garage_refuse', 'garage_ferme', 'autre'].includes(String(closing_data?.dpr_motif)) ? String(closing_data!.dpr_motif) : 'garage_refuse'
    updatePayload.dpr_motif = motif
    updatePayload.dpr_motif_label = closing_data?.dpr_motif_label || (motif === 'garage_ferme' ? 'Garage fermé' : motif === 'garage_refuse' ? 'Garage a refusé le véhicule' : 'Autre')
    updatePayload.dpr_converted_from_rem = true
    if (closing_data?.garage_reopen_date) updatePayload.garage_reopen_date = closing_data.garage_reopen_date
    updatePayload.closing_notes = [closing_data?.closing_notes, `Livraison refusée (${updatePayload.dpr_motif_label}) : véhicule ramené au parc.`].filter(Boolean).join('\n')
  }

  // ── Clôture directe (DSP/DPR) ────────────────────────────────────────────
  if (action === 'completed' && closing_data) {
    if (closing_data.final_mission_type)      updatePayload.mission_type          = closing_data.final_mission_type
    if (closing_data.mileage != null)         updatePayload.vehicle_mileage       = closing_data.mileage
    if (closing_data.destination_address)     updatePayload.destination_address   = closing_data.destination_address
    if (closing_data.photo_urls?.length)      updatePayload.driver_photos         = closing_data.photo_urls
    if (closing_data.signature)               updatePayload.client_signature      = closing_data.signature
    if (closing_data.signature_data)          updatePayload.client_signature      = closing_data.signature_data
    if (closing_data.signature_name)          updatePayload.client_signature_name = closing_data.signature_name
    if (closing_data.signer_last_name)        updatePayload.signer_last_name      = String(closing_data.signer_last_name).trim().slice(0, 80)
    if (closing_data.signer_first_name)       updatePayload.signer_first_name     = String(closing_data.signer_first_name).trim().slice(0, 80)
    if (Number.isFinite(Number(closing_data.signer_lat)) && Number.isFinite(Number(closing_data.signer_lng)) && closing_data.signer_lat != null && closing_data.signer_lng != null) {
      updatePayload.signer_lat = Number(closing_data.signer_lat); updatePayload.signer_lng = Number(closing_data.signer_lng)
    }
    if (closing_data.signer_place)            updatePayload.signer_place          = String(closing_data.signer_place).slice(0, 300)
    if (closing_data.closing_notes)           updatePayload.closing_notes         = closing_data.closing_notes
    if (closing_data.payment_method)          updatePayload.payment_method        = closing_data.payment_method
    if (closing_data.amount_collected != null) updatePayload.amount_collected     = closing_data.amount_collected
    if (closing_data.discharge_data?.length)  updatePayload.discharge_data        = closing_data.discharge_data
    if (closing_data.discharge_motif)         updatePayload.discharge_motif       = closing_data.discharge_motif
    if (closing_data.discharge_name)          updatePayload.discharge_name        = closing_data.discharge_name
    if (closing_data.discharge_sig)           updatePayload.discharge_sig         = closing_data.discharge_sig
  }

  // Olivier 2026-06-12 : regle metier mise en parc.
  //   - L adresse du parc devient la destination de la mission.
  //   - Si une destination etait prevue, elle bascule en adresse de relivraison
  //     (sauf si une relivraison est deja definie).
  // Robuste cote serveur : si le client n envoie pas park_address, on resout
  // l adresse du parc via le depot choisi puis le depot par defaut.
  if (updatePayload.status === 'parked') {
    let parcAddress = (body.park_address || '').trim() || null
    if (!parcAddress) {
      const depotId = (park_data as any)?.depot_id
                   || (closing_data as any)?.depot?.id
                   || (mission as any).depot_depart_id
      if (depotId) {
        const { data: d } = await supabase.from('depots').select('address').eq('id', depotId).maybeSingle()
        parcAddress = (d?.address || '').trim() || null
      }
      if (!parcAddress) {
        const { data: d } = await supabase.from('depots').select('address').eq('is_default', true).eq('active', true).maybeSingle()
        parcAddress = (d?.address || '').trim() || null
      }
    }
    // Destination prevue (avant ecrasement) : explicite du client, sinon celle de la mission
    const plannedDest  = (body.redelivery_address || '').trim() || ((mission as any).destination_address || '').trim()
    const alreadyReliv = ((mission as any).redelivery_address || '').trim()
    // Jamais un de nos dépôts en adresse de relivraison (UN5122, 12/12/2026 : VAB annonçait « Lefin 18 », pris pour
    // l'adresse finale car différent de « Rue Lefin 12 » à la lettre → remorquage déclaré chez VAB vers notre dépôt).
    if (!alreadyReliv && plannedDest && (!parcAddress || plannedDest !== parcAddress)) {
      const { isRealRedelivery } = await import('@/lib/parc/relivraison-zone')
      if (await isRealRedelivery(supabase as any, plannedDest)) updatePayload.redelivery_address = plannedDest
    }
    if (parcAddress) updatePayload.destination_address = parcAddress
  }

  // Olivier 2026-05-28 : auto-conversion REM -> REM+REL au moment du parked
  // si :
  //   - source eligible a la relivraison
  //   - ET adresse de relivraison deja connue (destination_address ou
  //     redelivery_address). Sans adresse, on attend qu elle soit saisie
  //     (au prochain PATCH /api/missions/[id], la conversion sera faite la).
  if (updatePayload.status === 'parked' && isRemorquage(mission.mission_type)) {
    const hasAddr = !!((mission as any).redelivery_address || (mission as any).destination_address || updatePayload.redelivery_address)
    if (hasAddr && isRelEligibleSource(mission.source, (mission as any).snc_scenario)) {
      updatePayload.mission_type = 'REM+REL'
    }
  }

  // Olivier 2026-06-14 : pour une SAISIE, l'entrée parc = date d'intervention
  // (le gardiennage saisie est compté depuis l'intervention, pas la mise en
  // dépôt). On cale donc parked_at sur intervention_date dès qu'on passe en parc.
  if (updatePayload.status === 'parked' && mission.source === 'police_saisie') {
    const interv = (mission as any).intervention_date || (mission as any).received_at
    if (interv) updatePayload.parked_at = interv
  }

  // ── SIABIS : le scénario tarifaire se déduit de la fin de mission ──────────
  // Le flux 2 le posait, l'ancien parcours non — donc une fiche Siabis clôturée
  // par un chauffeur qui n'y est pas encore arrivait en facturation SANS
  // scénario, et Olivier devait le poser à la main pour pouvoir facturer (vu le
  // 16/08 sur 2HDJ908). Le scénario n'est pas une préférence : il découle de ce
  // qui s'est passé. On ne l'écrase jamais s'il existe déjà.
  {
    const src = (mission as any).source
    const siabis = src === 'police_snc' || src === 'sia_couvert'
    const fin = ['completed', 'complete_delivery'].includes(action)
    if (siabis && fin && !(mission as any).snc_scenario) {
      const typeFinal  = String(updatePayload.mission_type || (mission as any).mission_type || '')
      const estRem     = /remorquage|rem\b|REM/i.test(typeFinal)
      const destination = updatePayload.destination_address || (mission as any).destination_address
      // `rem_direct` = Siabis COUVERT (formule assistance) · `rem_client` = non
      // couvert (dépôt → intervention → destination → dépôt).
      updatePayload.snc_scenario = action === 'park' ? 'rem_depot'
        : estRem && destination ? (src === 'sia_couvert' ? 'rem_direct' : 'rem_client')
        : 'dsp'
    }
  }

  const { data: updated, error: updateError } = await supabase
    .from('incoming_missions').update(updatePayload).eq('id', mission_id).select().single()

  if (updateError) {
    console.error('[driver-action]', updateError)
    return NextResponse.json({ error: 'Erreur mise à jour' }, { status: 500 })
  }

  // VD Assistance (Olivier 10/10/2026) : le client en panne est prévenu (acceptée, en route, arrivé).
  if ((updated as any)?.espace_client_id && ['accept', 'on_way', 'on_site'].includes(action)) {
    const { prevenirClient } = await import('@/lib/espace/client-notif')
    await prevenirClient(mission_id, action === 'accept' ? 'acceptee' : action === 'on_way' ? 'en_route' : 'sur_place')
  }
  if ((updated as any)?.espace_client_id && ['completed', 'complete_delivery'].includes(action)) {
    const { majActiviteClient } = await import('@/lib/espace/client-notif')
    await majActiviteClient(mission_id, 'terminee')
  }
  // Relivraison liée à COMEX : Touring attend sa clôture (Olivier 13/10/2026). En tâche de fond : le chauffeur a fini.
  if (['completed', 'complete_delivery'].includes(action) && (updated as any)?.source_format === 'comex') {
    const run = (async () => {
      const { closeComexRelivraison } = await import('@/lib/touring/close-relivraison')
      const rel = await closeComexRelivraison(mission_id, actor?.id ?? null).catch(e => { console.warn('[driver-action] clôture relivraison Touring', e?.message); return null })
      // Filet (1CTN270, 27/11/2026) : une mission Touring qui n'est pas une relivraison se termine ici sans qu'aucune
      // clôture ne soit partie chez Touring (ni envoyée, ni refusée, ni en file) → le dispatch le sait tout de suite.
      if (rel && rel.note === 'pas une relivraison') {
        try {
          const { count } = await supabase.from('mission_logs').select('id', { count: 'exact', head: true }).eq('mission_id', mission_id)
            .in('action', ['touring_closed', 'flux2_closed', 'flux2_close_failed', 'flux2_retry_ok'])
          if (!count) {
            await supabase.from('mission_logs').insert({ mission_id, actor_id: actor?.id ?? null, action: 'assistance_close_error',
              notes: 'Mission terminée sans clôture chez Touring : aucun code n’est parti. À clôturer à la main dans COMEX.' }).then(() => {}, () => {})
            const { sendNotificationToRoles } = await import('@/lib/notifications/send')
            await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'touring_close_failed', {
              title: `Touring : ${(updated as any)?.vehicle_plate || 'mission'} terminée sans clôture dans COMEX`,
              body: `Fiche ${(updated as any)?.mission_number || ''} : le chauffeur a terminé sans passer par la clôture Touring. Touring la voit encore en cours.`,
              action_url: `/dispatch/${mission_id}`,
            })
          }
        } catch (e: any) { console.warn('[driver-action] filet clôture Touring', e?.message) }
      }
    })()
    try { const { waitUntil } = await import('@vercel/functions'); waitUntil(run) } catch { await run }
  }
  // Remorquage hors créneau du garage : mis en parc chez nous, puis relivré. Le client suit jusqu'à la livraison.
  if ((updated as any)?.espace_client_id && action === 'park') {
    const { prevenirClient } = await import('@/lib/espace/client-notif')
    await prevenirClient(mission_id, 'au_depot')
  }
  if (['completed', 'complete_delivery'].includes(action) && (updated as any)?.parent_mission_id) {
    const { data: parent } = await supabase.from('incoming_missions').select('id, espace_client_id').eq('id', (updated as any).parent_mission_id).maybeSingle()
    if (parent?.espace_client_id) {
      const { prevenirClient } = await import('@/lib/espace/client-notif')
      await prevenirClient(parent.id, 'livre')
    }
  }

  // Client d'un garage sans assistance (Olivier 10/10/2026) : le montant à encaisser suit la mission
  // (adresse corrigée, transformée en remorquage, déplacement pour rien).
  if ((updated as any)?.espace_client_id && ['mission_type', 'incident_lat', 'destination_lat', 'extra_addresses'].some(k => k in updatePayload)) {
    const { recalcMontantClient } = await import('@/lib/espace/clients')
    const amt = await recalcMontantClient(mission_id).catch(() => null)
    if (amt != null) (updated as any).amount_to_collect = amt
  }

  // ── RELIVRAISON TERMINÉE = LE VÉHICULE N'EST PLUS AU PARC (Olivier 14/09/2026) ──
  // Le trigger dossier_gardiennage_rel_exit ferme le gardiennage et passe la
  // fiche principale à facturer ; la PLACE de parc, elle, se libère ici (JS).
  // 2JPR337, 2FFB195 : fiche « au parc » et place occupée alors que la REL
  // était livrée. On remonte les parents (une REL peut avoir une REL pour parent).
  if (['completed', 'complete_delivery'].includes(action) && (mission as any).parent_mission_id) {
    try {
      let rootId: string | null = (mission as any).parent_mission_id
      for (let i = 0; i < 3 && rootId; i++) {
        const { data: p } = await supabase.from('incoming_missions').select('id, parent_mission_id, status, parc_zone_key').eq('id', rootId).maybeSingle()
        if (!p) break
        if (!p.parent_mission_id) {
          // Parent jamais au parc (DSP clôturé + 2e intervention chaînée, HL617PH
          // 20/09/2026) : rien à libérer, et pas de faux « sorti du parc » au journal.
          if (!p.parc_zone_key && p.status !== 'parked') break
          const { data: encore } = await supabase.from('incoming_missions').select('id').eq('parent_mission_id', p.id).eq('dossier_leg', true).is('parc_exit_at', null).limit(1)
          if (!encore?.length) {
            const released = await releaseParcAndShift(supabase, p.id).catch(() => null)
            await supabase.from('mission_logs').insert({
              mission_id: p.id, actor_id: (session?.user as any)?.id || null, action: 'parc_released_after_rel',
              notes: `Relivraison ${mission.external_id || mission.dossier_number || ''} livrée : véhicule sorti du parc${p.parc_zone_key ? ` (zone ${p.parc_zone_key})` : ''}, place libérée.`,
              metadata: { rel_id: mission_id, released },
            }).then(() => {}, () => {})
          }
          break
        }
        rootId = p.parent_mission_id
      }
    } catch (e: any) { console.warn('[driver-action] libération parc après REL KO (non bloquant):', e?.message) }
  }

  // Montant à encaisser fixé/modifié par le chauffeur (geste 5-tap sur dossier) :
  // le montant s'applique immédiatement (le chauffeur doit encaisser sur place),
  // mais on notifie TOUS les dispatchers pour vérification/correction éventuelle.
  if (action === 'set_amount_to_collect' && updated) {
    const oldAmt = Number(mission.amount_to_collect) || 0
    const newAmt = Number(updated.amount_to_collect) || 0
    const expected = Number((body as any).expected_tvac) || 0
    const label  = `${mission.dossier_number || mission.external_id || mission_id.slice(0, 8)}${updated.client_name ? ' — ' + updated.client_name : ''}`
    const change = oldAmt > 0 ? `${oldAmt} € → ${newAmt} €` : `${newAmt} €`
    // Audit : montant réduit confirmé par le code du chauffeur.
    if (belowConfirmed) {
      const manque = Math.round((expected - newAmt) * 100) / 100
      await supabase.from('mission_logs').insert({
        mission_id, actor_id: actor.id, action: 'amount_below_expected_confirmed',
        notes: `Montant réduit confirmé par code : prévu ${expected} € TVAC, encaissé ${newAmt} € (manque ${manque} €)`,
        metadata: { expected_tvac: expected, collected_tvac: newAmt, shortfall: manque },
      })
    }
    try {
      const { sendNotificationToRoles } = await import('@/lib/notifications/send')
      const warn = belowConfirmed ? `⚠️ SOUS le prévu (${expected} €, confirmé par code) — ` : ''
      await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'driver_amount_set', {
        title:      `💶 Montant à encaisser ${oldAmt > 0 ? 'modifié' : 'ajouté'} par ${actor.name}`,
        body:       `${warn}${label} : ${change}`,
        action_url: `/dispatch/${mission_id}`,
        mission_id,
      })
    } catch (e: any) {
      console.error('[driver-action] notif set_amount echouee:', e?.message)
    }
  }

  // Parc automobile Odoo : dès que la fiche atteint un statut terminal
  // (to_invoice / completed), on passe le véhicule en "Terminé" — mais seulement
  // si TOUT le dossier est bouclé (dernière fiche enfant en to_invoice pour un
  // dossier avec relivraison). Idempotent, non bloquant. Olivier 2026-07-28.
  if (updated && ['to_invoice', 'completed'].includes(updated.status)) {
    const { syncParcVehicleTerminated } = await import('@/lib/missions/parc-fleet-state')
    await syncParcVehicleTerminated(supabase, mission_id)
  }

  // Rapport d'intervention (EBAC, Centracar) : plus d'envoi par mail à la clôture (Olivier 10/10/2026) ;
  // le client le télécharge dans son espace client, et il reste joint à la facture.

  // ── Encaissement automatique ─────────────────────────────────────────────
  if (action === 'completed' && closing_data?.amount_collected && closing_data.amount_collected > 0) {
    await supabase.from('interventions').insert({
      driver_id: actor.id, plate: mission.vehicle_plate || '',
      brand_text: mission.vehicle_brand || '', model_text: mission.vehicle_model || '',
      amount: closing_data.amount_collected, payment_mode: closing_data.payment_method || 'cash',
      client_name: updated.client_name || '',
      notes: `Mission ${mission.external_id || mission_id.slice(0, 8)} — ${mission.source || ''}`,
      mission_id, auto_created: true, synced_to_odoo: false,
    })
  }

  // Mesure Flux 2 (Olivier 09/09/2026, 30 jours avant de retirer l'ancien écran) :
  // chaque clôture dit par où elle est passée. « flux2 » = un journal Flux 2
  // (flux2_closed / flux2_close_failed / flux2_retry_ok) précède la clôture ;
  // « legacy » = l'ancien écran seul. `flux2_gate` dit si la grille chauffeur ×
  // assistance était ouverte : legacy + grille ouverte = un trou de gating à
  // comprendre, legacy + grille fermée = simple déploiement pas encore fait.
  let closure: Record<string, any> = {}
  if (['completed', 'complete_delivery'].includes(action)) {
    try {
      const [{ data: f2 }, gate] = await Promise.all([
        supabase.from('mission_logs').select('id').eq('mission_id', mission_id)
          .in('action', ['flux2_closed', 'flux2_close_failed', 'flux2_retry_ok']).limit(1),
        flux2Enabled(actor as any, mission as any),
      ])
      closure = { closure_path: (f2 || []).length ? 'flux2' : 'legacy', flux2_gate: gate ? 'on' : 'off' }
    } catch { closure = { closure_path: 'unknown' } }
  }
  await supabase.from('mission_logs').insert({
    mission_id, actor_id: actor.id, action: isParkUpdate ? 'park_completed' : action,
    notes: isParkUpdate ? 'Mise en parc complétée (dépôt / clé / roulant / photos)'
      : clientAt ? `${mapping.logMessage} — pointé sans réseau à ${new Date(clientAt).toLocaleTimeString('fr-BE', { timeZone: 'Europe/Brussels', hour: '2-digit', minute: '2-digit' })}, envoyé au retour du réseau`
      : mapping.logMessage,
    metadata: { action, status: mapping.status || mission.status, ...closure, ...(clientAt ? { client_at: clientAt } : {}) },
  })

  // ── Live Activity : synchro à CHAQUE transition ───────────────────────────
  // Statut terminal → on TERMINE la LA ; statut actif (accepté/sur place/chargé…)
  // → on MET À JOUR la bannière. Couvre TOUS les chemins (bouton Live Activity,
  // acceptation in-app…) sans dépendre du client. Best-effort. Olivier 2026-07-26.
  const finalStatus = (updated as any)?.status || updatePayload.status
  const TERMINAL = ['to_invoice', 'completed', 'invoiced', 'parked', 'cancelled', 'no_charge']
  const ACTIVE   = ['assigned', 'accepted', 'on_way', 'on_site', 'in_progress', 'delivering']
  try {
    const { pushMissionLiveActivity } = await import('@/lib/native/pushLiveActivity')
    // Borné à 6s : le push LA ne doit JAMAIS ralentir/bloquer l'action chauffeur.
    const bounded = <T,>(p: Promise<T>) => Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), 6000))])
    if (TERMINAL.includes(finalStatus)) {
      await bounded(pushMissionLiveActivity(mission_id, { event: 'end' }))
      await supabase.from('incoming_missions').update({ live_activity_push_token: null }).eq('id', mission_id).then(() => {}, () => {})
    } else if (action === 'accept' && ACTIVE.includes(finalStatus)) {
      // La carte de l'écran verrouillé a démarré « verrouillée » (sans plaque, client ni téléphone :
      // règle du 14/10). Ses informations sont figées au démarrage : à l'acceptation on la ferme et
      // on en démarre une complète — marque, plaque, client, bouton Appeler (Franck, 15/10/2026).
      const { pushStartLiveActivity } = await import('@/lib/native/pushLiveActivity')
      await bounded(pushMissionLiveActivity(mission_id, { event: 'end' }))
      await supabase.from('incoming_missions').update({ live_activity_push_token: null }).eq('id', mission_id).then(() => {}, () => {})
      await bounded(pushStartLiveActivity(mission_id, { silent: true }))
    } else if (ACTIVE.includes(finalStatus)) {
      await bounded(pushMissionLiveActivity(mission_id))   // event auto → 'update'
    }
  } catch (e: any) { console.error('[driver-action] LA sync KO:', e?.message) }
  // NB : la facturation AUTOMATIQUE se fait par le cron /api/cron/auto-invoice
  // (délai roulant après clôture), pas ici. Olivier 2026-07-27.

  // ── Lieu de pointage GPS ──────────────────────────────────────────────────
  // Olivier 2026-06-16 : si le chauffeur a transmis sa position au moment du
  // pointage, on l'enregistre comme marqueur sur la carte trajet (kind=action).
  // Le point d'acceptation (kind='accept') en fait partie. Best-effort.
  if (typeof body.lat === 'number' && typeof body.lng === 'number'
      && ['accept', 'on_way', 'on_site', 'load_vehicle', 'park', 'completed',
          'start_delivery', 'complete_delivery'].includes(action)) {
    try {
      await supabase.from('mission_position_pings').insert({
        mission_id, driver_id: actor.id, lat: body.lat, lng: body.lng, kind: action,
      })
    } catch { /* télémétrie non critique */ }
  }

  // ── Filet OCR VIN/plaque à la MISE EN PARC **et à la CLÔTURE** (background) ──
  // Le chauffeur redirige aussitôt : pas de moment de confirmation fiable (le
  // modal OCR client est facile à rater). On OCR les photos côté serveur (Claude
  // Haiku) et on COMPLÈTE uniquement les champs VIDES (jamais d'écrasement) → la
  // fiche part complète (inventaire + facturation). Repli plaque = 5 derniers du
  // VIN si aucune plaque lisible. Olivier 2026-07-13 / clôture 2026-07-14 (cas
  // 10064044 : clôturée sans VIN alors que le VIN est sur les photos).
  // Olivier 21/09/2026 (2JDX629, Fred Bovy) : « pourquoi ça ne se complète pas
  // sur sa mise en parc ? » — la lecture ne partait qu'à la mise en parc / clôture
  // et ne lisait jamais le COMPTEUR ; entre le chargement et la clôture la fiche
  // restait sans châssis ni km pendant plus d'une heure. Désormais : dès que des
  // photos arrivent (save_photos, chargement, mise en parc, clôture), on lit
  // châssis + plaque + kilométrage et on complète UNIQUEMENT ce qui manque.
  if (['save_photos', 'load_vehicle', 'park', 'completed', 'complete_delivery'].includes(action)) {
    const plateEmpty = !((mission.vehicle_plate || '').trim())
    // VIN absent OU incomplet / mal formé (Olivier 03/10/2026) : on relit aussi.
    const vinBad     = !/^[A-HJ-NPR-Z0-9]{17}$/.test((((mission as any).vehicle_vin || '') as string).trim().toUpperCase())
    const kmEmpty    = (mission as any).vehicle_mileage == null && updatePayload.vehicle_mileage == null
    const ocrPhotos: string[] = (closing_data?.photo_urls?.length ? closing_data.photo_urls
      : (action === 'save_photos' && Array.isArray(body.photo_urls) && body.photo_urls.length) ? body.photo_urls
      : mission.driver_photos) || []
    if ((plateEmpty || vinBad || kmEmpty) && ocrPhotos.length > 0) {
      const ctx = action === 'park' ? 'mise en parc' : action === 'save_photos' ? 'photos' : action === 'load_vehicle' ? 'chargement' : 'clôture'
      const ocrBg = (async () => {
        try {
          const { detectVehicleFromImages } = await import('@/lib/ocr/vehicle-detect')
          // Les dernières photos d'abord (compteur et châssis sont souvent pris en dernier), 12 max.
          const { plate, vin, mileage } = await detectVehicleFromImages([...ocrPhotos].reverse().slice(0, 12), { needVin: vinBad })
          // Relecture juste avant d'écrire : un autre passage (clôture flux 2) a pu remplir entre-temps.
          const { data: fresh } = await supabase.from('incoming_missions').select('vehicle_plate, vehicle_vin, vehicle_mileage').eq('id', mission_id).maybeSingle()
          const upd: Record<string, any> = {}
          // Un VIN valide lu remplace un VIN absent OU incomplet (jamais un VIN déjà valide).
          if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(((fresh?.vehicle_vin || '') as string).trim().toUpperCase()) && vin?.value) upd.vehicle_vin = vin.value
          if (!((fresh?.vehicle_plate || '').trim()) && plate?.value)    upd.vehicle_plate   = plate.value
          if (fresh?.vehicle_mileage == null && mileage?.value != null)  upd.vehicle_mileage = mileage.value
          // Repli : aucune plaque lisible mais VIN connu → 5 derniers du châssis.
          if (!((fresh?.vehicle_plate || '').trim()) && !upd.vehicle_plate) {
            const knownVin = (vin?.value || fresh?.vehicle_vin || '').trim()
            if (knownVin.length >= 5) upd.vehicle_plate = knownVin.slice(-5)
          }
          if (Object.keys(upd).length > 0) {
            upd.updated_at = new Date().toISOString()
            await supabase.from('incoming_missions').update(upd).eq('id', mission_id)
            await supabase.from('mission_logs').insert({
              mission_id, actor_id: actor.id, action: 'vehicle_ocr_autofill',
              notes: `Lu sur les photos (${ctx}) : ${[
                upd.vehicle_vin ? `châssis ${upd.vehicle_vin}` : null,
                upd.vehicle_plate ? `plaque ${upd.vehicle_plate}` : null,
                upd.vehicle_mileage != null ? `${upd.vehicle_mileage} km` : null,
              ].filter(Boolean).join(' · ')}`,
              metadata: { source: `${action}_ocr`, filled: upd },
            }).then(() => {}, () => {})
          }
        } catch (e: any) {
          console.warn('[driver-action] OCR exception:', e?.message)
        }
      })()
      try { const { waitUntil } = await import('@vercel/functions'); waitUntil(ocrBg) }
      catch { await ocrBg }
    }
  }

  // ── Propagation Kaze : note + avancement workflow ─────────────────────────
  // BACKGROUND via waitUntil : on ne bloque PAS la reponse HTTP de driver-action
  // pour que l UI chauffeur reagisse instantanement (les operations Kaze
  // prennent 2-10s, donc inacceptable en synchrone).
  //
  // waitUntil garde la fonction Vercel alive jusqu a ce que la Promise
  // resolve, meme apres le NextResponse.json() au caller.
  if ((mission as any).kaze_job_id) {
    // Donnees envoyees au hook Kaze : on inclut driver_photos + client_signature
    // pour la v3 (upload des vrais fichiers cote Kaze au lieu de PNG blanc).
    // Pour les actions terminales (completed/complete_delivery/park), on prend
    // aussi les URLs eventuellement mises a jour dans le payload de cloture.
    const photosFromBody = (closing_data?.photo_urls?.length
      ? closing_data.photo_urls
      : null) || mission.driver_photos || []
    const sigFromBody = closing_data?.signature
                     || closing_data?.signature_data
                     || (mission as any).client_signature
                     || null

    const missionLite = {
      id:               mission.id,
      kaze_job_id:      (mission as any).kaze_job_id,
      vehicle_plate:    mission.vehicle_plate,
      vehicle_brand:    mission.vehicle_brand,
      vehicle_model:    mission.vehicle_model,
      dossier_number:   (mission as any).dossier_number,
      driver_photos:    Array.isArray(photosFromBody) ? photosFromBody : null,
      client_signature: sigFromBody,
    }

    const kazeBackground = (async () => {
      try {
        const { notifyKazeOfAction, advanceKazeMissionForAction } = await import('@/lib/kaze/outbound')

        // 1) Note temps reel (rapide, ~200ms)
        const noteResult = await notifyKazeOfAction(missionLite, action)
        if (!noteResult.ok) {
          console.warn('[driver-action] kaze note failed:', noteResult.error)
        }

        // 2) Avancement progressif workflow Kaze
        // - on_way        → navigation_to (status=started)
        // - on_site       → photo_arrival
        // - load_vehicle  → cri
        // - park / complete_delivery / completed → workshop_signature (full close)
        const advanceResult = await advanceKazeMissionForAction(missionLite, action)
        if (!advanceResult.ok) {
          console.warn('[driver-action] kaze advance failed:', advanceResult.error)
        }

        // Olivier 2026-06-18 : tracer le résultat Kaze dans l'historique de la
        // fiche (visible au dispatch) — sinon les échecs d'avancement Kaze sont
        // silencieux (console only) et impossibles à diagnostiquer sans les logs.
        const ok = (advanceResult.ok !== false)
        await supabase.from('mission_logs').insert({
          mission_id: mission_id,
          actor_id:   actor.id,
          action:     ok ? 'kaze_synced' : 'kaze_sync_error',
          notes:      ok
            ? `Kaze ↗ ${action} : workflow avancé${advanceResult.status ? ` (statut ${advanceResult.status})` : ''}${noteResult.ok ? '' : ' · note KO'}`
            : `Kaze ↗ ${action} : échec avancement workflow — ${advanceResult.error || 'erreur inconnue'}`,
          metadata:   { action, advance_ok: advanceResult.ok, advance_status: advanceResult.status ?? null, advance_error: advanceResult.error ?? null, note_ok: noteResult.ok, note_error: noteResult.error ?? null },
        }).then(() => {}, () => {})
      } catch (e: any) {
        console.warn('[driver-action] kaze hooks exception:', e?.message)
        await supabase.from('mission_logs').insert({
          mission_id: mission_id,
          actor_id:   actor.id,
          action:     'kaze_sync_error',
          notes:      `Kaze ↗ ${action} : exception — ${e?.message || 'inconnue'}`,
          metadata:   { action, exception: e?.message ?? null },
        }).then(() => {}, () => {})
      }
    })()

    // Utilise waitUntil de Vercel pour que la fonction reste alive
    // pendant que le background tourne, sans bloquer la response HTTP.
    try {
      const { waitUntil } = await import('@vercel/functions')
      waitUntil(kazeBackground)
    } catch {
      // Hors Vercel (local dev) : on attend quand meme pour ne pas perdre
      // l execution. En prod Vercel waitUntil est dispo.
      await kazeBackground
    }
  }

  // ── Clôture AXA go&assist (background, gaté flux 2 chauffeur × assistance) ────
  // Même patron que Kaze juste au-dessus : le chauffeur clôture chez nous, on
  // déroule la séquence d'intervention restante chez AXA puis on envoie le rapport
  // final qui SOLDE la mission. Best-effort : un échec n'empêche jamais la clôture
  // VD Soft, il laisse une trace `axa_sync_error` exploitable au dispatch.
  // Gate : la case (chauffeur, axa) de /admin/flux2 — activation progressive.
  // Olivier 2026-08-11.
  // Olivier 13/09/2026 : « à partir du moment où la fiche a un id de liaison,
  // que la source soit A ou B, elle est liée : l'acceptation et le déroulé
  // doivent se passer ». Le lien fait foi, pas la source du moment.
  if (((mission as any).source === 'axa' || !!(mission as any).axa_mission_order_id) && ['completed', 'park', 'complete_delivery'].includes(action)) {
    const axaBg = (async () => {
      try {
        const { isFlux2Enabled } = await import('@/lib/cloture/gating')
        const driverId = (mission as any).assigned_to || null
        if (!(await isFlux2Enabled(driverId, 'axa'))) return

        const { closeAxaBg, axaMissionOrderId } = await import('@/lib/axa/close-bg')
        // La colonne dediee prime : sur une fiche RATTACHEE (mail parse puis lie
        // au poll), external_id porte le n° de dossier du mail, PAS l'identifiant
        // go&assist. Le pousser reviendrait a viser une autre mission.
        const mo = axaMissionOrderId((mission as any).axa_mission_order_id || (mission as any).external_id)
        // Pas d'identifiant go&assist (relivraison créée chez nous) → rien à
        // pousser : ce n'est pas une erreur, c'est une mission qui n'existe pas
        // chez AXA. On ne pollue donc pas le journal avec une fausse alerte.
        if (!mo) return
        await closeAxaBg(mission.id, mo, (mission as any).assigned_to || null, supabase)
      } catch (e) {
        console.error('[driver-action] axa close failed:', e)
      }
    })()
    try { const { waitUntil } = await import('@vercel/functions'); waitUntil(axaBg) } catch { await axaBg }
  }

  // ── Propagation Touring COMEX : en route / sur place (background, gaté) ────────
  // on_way  → onRoad (05) · on_site → onSpot (06), avec l'HEURE RÉELLE du pointage.
  // Idempotent + SLA gérés dans lib/touring/sync. Gaté par TOURING_COMEX_MODE=import
  // (sinon no-op → on reste sur le mail/parse actuel). Olivier 2026-07-06.
  // Gate = source_format 'comex', PAS source='touring' : une mission COMEX
  // couverte Siabis est auto-reclassée sia_couvert / police_snc (client = Touring)
  // mais son pointage en route / sur place doit continuer à partir dans COMEX.
  // Aligne le call-site sur lib/touring/sync (comexKeys). Olivier 2026-08-09.
  if (mission.source_format === 'comex' && (action === 'on_way' || action === 'on_site')) {
    const touringBackground = (async () => {
      try {
        const { syncTouringOnRoad, syncTouringOnSpot } = await import('@/lib/touring/sync')
        const now = new Date()
        if (action === 'on_way') await syncTouringOnRoad(supabase, mission_id, { at: now, actorId: actor.id })
        else                     await syncTouringOnSpot(supabase, mission_id, { at: now, actorId: actor.id })
      } catch (e: any) {
        console.warn('[driver-action] touring sync exception:', e?.message)
      }
    })()
    try {
      const { waitUntil } = await import('@vercel/functions')
      waitUntil(touringBackground)
    } catch { await touringBackground }
  }

  // ── Propagation VAB Comet : accept / en route / sur place (background) ────────
  // Comme Touring : le pointage chauffeur déclenche l'étape Comet correspondante,
  // en fire-and-forget (ne bloque pas la réponse). accept→Accepter, on_way→Départ
  // domicile, on_site→Arrivé. Transitions simples = fiables headless. La CLÔTURE
  // (on-site→codes) n'est PAS encore auto (à cracker). Olivier 2026-08-09.
  if ((String(mission.source).toLowerCase() === 'vab' || (Array.isArray((mission as any).vab_assignment_ids) && (mission as any).vab_assignment_ids.length > 0)) && ['accept', 'on_way', 'on_site'].includes(action)) {
    const vabBackground = (async () => {
      try {
        const { syncVabStep } = await import('@/lib/vab/sync')
        const step = action === 'accept' ? 'accept' : action === 'on_way' ? 'depart' : 'arrive'
        await syncVabStep(supabase, mission_id, step)
      } catch (e: any) { console.warn('[driver-action] vab sync exception:', e?.message) }
    })()
    try {
      const { waitUntil } = await import('@vercel/functions')
      waitUntil(vabBackground)
    } catch { await vabBackground }
  }

  // ── Propagation Odoo : stage FSM + état véhicule (best effort, non bloquant) ──
  if (mission.odoo_task_id) {
    const stageName = ACTION_TO_FSM_STAGE[action]
    try {
      const odooUpdate: Record<string, any> = {}
      if (stageName) {
        const stageId = await getFsmStageId(stageName)
        if (stageId) odooUpdate.stage_id = stageId
      }
      // Sécurité : à la 1re action chauffeur (accept), on (re)pousse son nom et son id Supabase
      // sur le task. Couvre le cas où /api/missions/assign aurait été skippé ou échoué.
      if (action === 'accept') {
        odooUpdate[FSM_FIELDS.chauffeur_name] = actor.name || ''
        odooUpdate[FSM_FIELDS.chauffeur_id]   = actor.id
      }
      // Cas particuliers : chauffeur a chargé le véhicule → "Chargé sur camion"
      if (action === 'load_vehicle' || action === 'depart_stop' || action === 'start_delivery') {
        if (mission.odoo_vehicle_id) {
          await updateVehicleState(mission.odoo_vehicle_id, FLEET_STATES.charge_sur_camion).catch(() => {})
        }
      }
      // Mise en parc → état véhicule = TRANSIT (zone de relivraison) quel que soit
      // le parc physique choisi par le chauffeur. Le dispatcher pourra ensuite
      // déclencher la REL via le bouton Relivrer sur la fiche.
      if (action === 'park' && mission.odoo_vehicle_id) {
        await updateVehicleState(mission.odoo_vehicle_id, FLEET_STATES.transit).catch(() => {})
      }
      // NB : le passage en "Terminé" n'est plus déclenché ici. Il l'est désormais
      // au passage en to_invoice/completed (dossier complet) via
      // syncParcVehicleTerminated — cf plus haut. Couvre DSP, REM directe et
      // dossiers avec relivraison (dernière fiche enfant), toutes sources.
      if (Object.keys(odooUpdate).length > 0) {
        await rpcFsm('project.task', 'write', [[mission.odoo_task_id], odooUpdate])
      }
      console.log(`[FSM] Action chauffeur ${action} → stage "${stageName || '(inchangé)'}" sur task #${mission.odoo_task_id}`)
    } catch (e: any) {
      console.error('[FSM] Propagation action chauffeur échouée (non bloquant):', e.message)
    }

    // Upload photos vers la FSM en pièces jointes (idempotent grâce au dédup par filename)
    if (action === 'save_photos' || action === 'completed' || action === 'complete_delivery') {
      const photoUrls: string[] = action === 'save_photos'
        ? (body.photo_urls || [])
        : (closing_data?.photo_urls || updated.driver_photos || [])
      if (photoUrls.length > 0) {
        attachPhotosToFsmTask(mission.odoo_task_id, photoUrls).catch(e => {
          console.error('[FSM] Upload photos échoué (non bloquant):', e.message)
        })
      }
    }
  }

  // Sync Odoo des modifs métier (best effort, non bloquant)
  // Les actions chauffeur qui changent des données réutilisées dans Odoo
  // (adresses, stops, véhicule) doivent se propager au helpdesk + task FSM.
  // Olivier 2026-06-04 : wrap dans withOdooActor pour utiliser la cle API
  // personnelle du chauffeur (tracabilite Odoo).
  if (['update_address', 'update_stops', 'change_type'].includes(action)) {
    withOdooActor(actor.id, () => updateOdooDossierForMission(mission_id)).catch(e => {
      console.error('[Odoo sync] driver-action échoué:', e.message)
    })
  }

  // Mission cloturee → genere et attache le PDF resume aux cibles Odoo dispo
  // (helpdesk + vehicle ; invoice viendra a la facturation).
  // waitUntil garantit que la promise survit au return de la fonction Vercel.
  if (action === 'completed' || action === 'complete_delivery') {
    const { waitUntil } = await import('@vercel/functions')
    waitUntil(
      import('@/lib/missions/attach-mission-pdf').then(({ attachMissionPdf }) =>
        attachMissionPdf(mission_id, { targets: ['helpdesk', 'vehicle'] })
      ).catch(e => {
        console.error('[mission-pdf] driver-action attach échoué (non bloquant):', e.message)
      })
    )
  }

  // Plus aucun mail au client garage sur l'avancement (Olivier 10/10/2026) : il suit dans son espace client.

  // ── TOUTE ENTRÉE EN PARC SORT UNE ÉTIQUETTE ───────────────────────────────
  // « Une entrée zone J et zone L crée une étiquette aussi. Ainsi qu'une entrée
  // en transit » (Olivier 2026-09-02). Depuis le 06/2026, seule la zone K —
  // la file de relivraison — en déclenchait une : les saisies en J, les entrées
  // en L, en Transit ou en SNC repartaient sans rien. Le 01/09, cinq véhicules
  // sont entrés en parc sans étiquette pour cette seule raison.
  //
  // L'étiquette elle-même n'a pas à changer : le helper choisit déjà le bon
  // modèle — REL pour la zone K (avec l'adresse de relivraison et son QR),
  // parc-entrée pour toutes les autres. Il suffisait de l'appeler.
  if (action === 'park' && !isParkUpdate && (updated as any)?.parc_zone_key) {
    try {
      const { reprintLabelForMission } = await import('@/lib/missions/reprint-label-helper')
      await reprintLabelForMission({ kind: 'uuid', value: mission_id })
    } catch (e: any) {
      console.warn(`[driver-action] REL print KO mission=${mission_id}:`, e?.message)
    }
  }

  // Relivraison refusée : trace sur le dossier et le dispatch prévu une nouvelle relivraison (28/10/2026).
  if (action === 'rel_refused' && (mission as any).parent_mission_id) {
    try {
      const raison = String((updated as any)?.dpr_motif_label || 'refus')
      await supabase.from('mission_logs').insert({ mission_id: (mission as any).parent_mission_id, actor_id: actor.id, action: 'delivery_refused',
        notes: `Relivraison ${mission.external_id || ''} refusée (${raison}) à ${(mission as any).destination_address || 'destination'} : véhicule ramené au parc par ${actor.name || 'le chauffeur'}, à relivrer.` })
      const { sendNotificationToRoles } = await import('@/lib/notifications/send')
      await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'relivraison_refusee', {
        title: `Relivraison refusée : ${mission.vehicle_plate || ''}`,
        body: `${raison} — ${(mission as any).destination_address || ''}. Le véhicule revient au parc : nouvelle relivraison à prévoir.`,
        action_url: `/dispatch/${(mission as any).parent_mission_id}`, mission_id: (mission as any).parent_mission_id,
      })
    } catch (e: any) { console.warn('[driver-action] rel_refused suivi', e?.message) }
  }

  // Mission terminée = problème réglé (Olivier 29/10/2026) : conversations Sam / Sonic et alertes de la
  // mission closes sans rien demander au chauffeur. En arrière-plan.
  if (['to_invoice', 'completed'].includes((updated as any)?.status)) {
    try {
      const { samMissionClosed } = await import('@/lib/sam/cloture')
      const p = samMissionClosed(actor.id, mission_id)
      try { const { waitUntil } = await import('@vercel/functions'); waitUntil(p) } catch { await p }
    } catch { /* jamais bloquant */ }
  }

  return NextResponse.json({ ok: true, mission: updated })
}
