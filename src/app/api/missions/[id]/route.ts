// src/app/api/missions/[id]/route.ts

import { NextResponse }      from 'next/server'
import { sncDepotEstFinal } from '@/lib/snc/depot-final'
const pickPlate = (u: any, b: any): string | null => ('vehicle_plate' in (u || {}) ? u.vehicle_plate : b?.vehicle_plate) ?? null
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { sendPushToUser }    from '@/lib/push'
import { updateOdooDossierForMission } from '@/lib/missions/odoo-dossier'
import { withOdooActor }       from '@/lib/odoo'
import { isRelEligibleSource } from '@/lib/missions/rel-eligible'
import { isRemorquage }        from '@/lib/missions/mission-types'
import { KEY_LOCATION_LABELS }  from '@/lib/key-location'
import { lockedFieldsIn }        from '@/lib/touring/tariff-lock'
import { sourcesWithTag } from '@/lib/missions/source-catalog'
import { isTransportVehicleCategory } from '@/lib/tarifs/transport-gabarits'

// Le PATCH peut calculer un tarif SNC (routing dépôt) → marge de temps.
export const maxDuration = 30

export async function GET(
  req: Request,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createAdminClient()

  const { data: mission, error } = await supabase
    .from('incoming_missions')
    .select(`
      *,
      assigned_user:users!assigned_to(id, name, avatar_url),
      logs:mission_logs(id, action, notes, created_at, actor:users!actor_id(name))
    `)
    .eq('id', params.id)
    .single()

  if (error || !mission) {
    return NextResponse.json({ error: 'Mission introuvable' }, { status: 404 })
  }

  return NextResponse.json({ mission })
}

const CLOSED_STATUSES = ['completed', 'to_invoice', 'invoiced']

export async function PATCH(
  req: Request,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const supabase = createAdminClient()

  const allowed = [
    'source',
    'dossier_number',
    'mission_type', 'incident_type', 'incident_description',
    'billed_to_name', 'billed_to_id',
    'odoo_vehicle_id',
    'client_name', 'client_phone', 'client_address', 'client_email',
    'assisted_name', 'assisted_phone',
    'vehicle_plate', 'vehicle_brand', 'vehicle_model', 'vehicle_vin',
    'vehicle_fuel', 'vehicle_gearbox', 'vehicle_mileage',
    'incident_address', 'incident_city', 'incident_country',
    'incident_lat', 'incident_lng',
    'incident_borne_km', 'incident_sens',
    'destination_name', 'destination_address',
    'destination_lat', 'destination_lng',
    'destination_borne_km', 'destination_sens',
    // Olivier 2026-06-12 : adresse de relivraison editable seule (sans creer la
    // REL). Permet d enregistrer l adresse pour qu elle apparaisse sur l etiquette
    // parc K (sinon "En attente d info adresse de relivraison").
    'redelivery_address',
    // Olivier 2026-06-22 : coords de l'adresse de relivraison (géocodées côté
    // navigateur par le dispatch) → tri par tournée de l'onglet À Relivrer.
    'redelivery_lat', 'redelivery_lng',
    // Olivier 18/11/2026 : assistance qui reprend la relivraison, gardée avec l'adresse.
    'redelivery_source', 'redelivery_driver_comments', 'redelivery_imposed_htva',
    'depot_depart_id', 'depot_depart_locked',
    'extra_addresses',
    'amount_guaranteed', 'amount_to_collect', 'amount_currency', 'special_tarif_htva',
    // « Pas de gardiennage » : le champ existait et TOUT le lisait — devis,
    // facture partielle, estimation, fiche fourrière — mais seul l'abandon
    // volontaire pouvait le poser. Aucun écran ne permettait de dire simplement
    // « ce dossier-là, on ne compte pas le parc ». Olivier 2026-08-31.
    'storage_waived',
    // « Relivraison en attente » : l'adresse connue n'arrête pas le gardiennage (Olivier 21/10/2026).
    'redelivery_wait',
    // Forfait « livraison de véhicule de remplacement » VAB forcé (true) ou retiré (false) par le
    // dispatch ; NULL = détection automatique (vab_vr). Olivier 13/10/2026.
    'vr_forfait',
    // Forfait de gardiennage (accident police repris par Ethias/Kaze) : le
    // montant remplace le comptage au jour. NULL = comptage normal.
    'storage_flat_htva',
    'incident_at', 'intervention_date', 'remarks_general',
    // Olivier 2026-07-07 : « Remarque de facturation » éditable par le dispatch,
    // rappelée en haut de la fiche + blocage à la facturation.
    'remarks_billing',
    'incident_info', 'destination_info', 'redelivery_info',
    // Olivier 2026-06-02 PM : dates parc modifiables (correction gardiennage post-coup).
    'parked_at', 'delivering_at',
    // Olivier 2026-06-02 : snc_scenario doit etre modifiable cote dispatch.
    // Bug rapporte : changer source vers police_snc ne propageait pas le
    // comportement SNC car snc_scenario restait NULL → quote, REL eligibility
    // etc. retombaient sur les defauts de l ancienne source.
    'snc_scenario', 'snc_requires_balisage', 'snc_remorque', 'snc_supplements',
    // Olivier 2026-06-14 : bloc police éditable depuis la fiche dispatch.
    'police_zone', 'officer_name', 'officer_partner_id',
    // Olivier 30/11/2026 : n° de PV modifiable dans le bloc Police du dossier revu.
    'police_pv_number',
    // Olivier 2026-06-18 : clés (emplacement chauffeur + crochet boîte saisie bureau).
    'key_location', 'saisie_key_hook',
    // Olivier 2026-07-14 : date de réouverture d'un garage fermé (éditable dispatch).
    'garage_reopen_date',
    // Olivier 2026-07-05 : roulant / non roulant modifiable depuis la fiche (picto).
    'is_rollable',
    // Chantier Siabis : le dispatch a tranché la question autoroute → lève le drapeau.
    'needs_siabis_decision', 'siabis_reviewed',
    // Olivier 21/09/2026 (grille par gabarit, préalable robot transports) :
    // gabarit du véhicule + prix/km HTVA manuel (gabarit « autre »).
    'transport_vehicle_category', 'transport_price_per_km_htva',
  ]

  // On charge l etat actuel pour comparer (source avant change + verrou tarifaire).
  const { data: before } = await supabase
    .from('incoming_missions')
    .select('redelivery_address, status, source, external_id, snc_scenario, mission_type, incident_type, amount_to_collect, amount_to_collect_manual, amount_guaranteed, special_tarif_htva, incident_lat, incident_lng, incident_address, incident_city, incident_country, incident_borne_km, incident_sens, incident_at, destination_lat, destination_lng, destination_name, destination_address, destination_borne_km, destination_sens, redelivery_address, redelivery_lat, redelivery_lng, depot_depart_id, depot_depart_locked, snc_requires_balisage, snc_remorque, snc_supplements, intervention_date, parked_at, delivering_at, received_at, extra_addresses, billed_to_id, billed_to_name, vehicle_plate, tariff_locked, transport_vehicle_category, transport_price_per_km_htva, awaiting_payment, payment_amount, client_name, client_phone, parc_zone_key, vehicle_vin, vehicle_brand, vehicle_model, dossier_number, assigned_to')
    .eq('id', params.id)
    .maybeSingle()

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
  for (const key of allowed) {
    if (key in body) {
      // Convertir les strings vides en null pour les champs numériques
      if (['amount_guaranteed', 'amount_to_collect', 'special_tarif_htva', 'incident_lat', 'incident_lng', 'destination_lat', 'destination_lng', 'billed_to_id', 'odoo_vehicle_id', 'transport_price_per_km_htva'].includes(key)) {
        updates[key] = body[key] === '' || body[key] == null ? null : Number(body[key]) || null
      } else {
        updates[key] = body[key] === '' ? null : body[key]
      }
    }
  }

  // Transport / rapatriement (Olivier 21/09/2026, grille par gabarit) : le
  // gabarit doit être une valeur connue ; le prix/km manuel n'existe que pour
  // « Autre » (remis à NULL sinon, pour qu'aucun vieux prix ne traîne).
  if ('transport_vehicle_category' in updates) {
    const cat = updates.transport_vehicle_category == null ? null : String(updates.transport_vehicle_category).toLowerCase().trim()
    if (cat && !isTransportVehicleCategory(cat)) {
      return NextResponse.json({ error: `Gabarit transport inconnu : ${cat} (voiture, monospace, l1h1, l2h2, autre)` }, { status: 400 })
    }
    updates.transport_vehicle_category = cat || null
    if (cat !== 'autre') updates.transport_price_per_km_htva = null
  } else if ('transport_price_per_km_htva' in updates && (before as any)?.transport_vehicle_category !== 'autre') {
    updates.transport_price_per_km_htva = null   // prix manuel réservé au gabarit « autre »
  }
  if (updates.transport_price_per_km_htva != null && Number(updates.transport_price_per_km_htva) < 0) {
    return NextResponse.json({ error: 'Prix au km transport invalide' }, { status: 400 })
  }
  // « Touché » = la valeur CHANGE vraiment. La fiche dispatch envoie tout son
  // formulaire à chaque « Enregistrer » (gabarit vide inclus, sur n'importe quelle
  // mission) : comparer à l'état d'avant évite de remettre à zéro le montant figé
  // d'une REM à chaque sauvegarde.
  const numOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v))
  const beforeCat   = (before as any)?.transport_vehicle_category ?? null
  const beforePrice = numOrNull((before as any)?.transport_price_per_km_htva)
  const finalCat    = 'transport_vehicle_category'  in updates ? (updates.transport_vehicle_category ?? null) : beforeCat
  const finalPrice  = 'transport_price_per_km_htva' in updates ? numOrNull(updates.transport_price_per_km_htva) : beforePrice
  const transportTouched = finalCat !== beforeCat || finalPrice !== beforePrice
  // Le montant figé à la clôture (estimated_htva) ne vaut plus rien si le
  // gabarit change : remis à zéro ici, recalculé juste après l'UPDATE.
  if (transportTouched) { updates.estimated_htva = null; updates.estimated_htva_at = null }

  // Verrou tarifaire : si Touring a répondu, on refuse toute modif d'un champ qui
  // ferait bouger le tarif (adresses, dates, type, source, montant, scénario…).
  // Note, véhicule, client, facturation restent libres. Déverrouillage = superadmin + code.
  if ((before as any)?.tariff_locked) {
    const changed = lockedFieldsIn(updates).filter(k =>
      JSON.stringify(updates[k]) !== JSON.stringify((before as any)[k]))
    if (changed.length) {
      return NextResponse.json({
        error: 'Fiche verrouillée : Touring a répondu. Déverrouille (superadmin + code) pour modifier le tarif.',
        locked_fields: changed,
      }, { status: 423 })
    }
  }

  // Olivier 2026-06-02 : coherence source ↔ snc_scenario.
  // Si la nouvelle source N EST PAS SNC (police_snc / sia_couvert), on reset
  // snc_scenario a null pour que les helpers (quote, REL, snc-calc) repartent
  // proprement. Sinon le scenario d une ancienne SNC contaminait la nouvelle
  // source.
  // Olivier 2026-06-02 PM : si la nouvelle source EST SNC (police_snc seul,
  // pas SC), on retire AUSSI billed_to_name + billed_to_id. En SNC c est le
  // client final qui paie en direct, pas l assurance/assistance d origine.
  // SC garde billed_to (l assistance facture).
  const SNC_SOURCES = new Set(await sourcesWithTag('siabis'))
  // Olivier 20/09/2026 : non couvert → couvert n'est JAMAIS un clic chauffeur (sans
  // mission reçue de l'assistance, la facture est refusée). Le chauffeur DEMANDE
  // (bouton sur la fiche) et le dispatch confirme via popup. Le bureau garde la main.
  if ('source' in updates && updates.source === 'sia_couvert' && before?.source === 'police_snc') {
    const sRole = String((session.user as any).role || '')
    const sRoles: string[] = Array.isArray((session.user as any).roles) ? (session.user as any).roles : []
    const office = ['dispatcher', 'admin', 'superadmin'].some(r => r === sRole || sRoles.includes(r))
    if (!office) return NextResponse.json({ error: 'Passage en Siabis couvert : demande-le au dispatch depuis la fiche (bouton « Demander Siabis couvert »).' }, { status: 403 })
  }
  if ('source' in updates) {
    const newSource = updates.source as string | null
    if (!newSource || !SNC_SOURCES.has(newSource)) {
      updates.snc_scenario        = null
      updates.snc_requires_balisage = false
    } else if (newSource === 'police_snc' && before?.source !== 'police_snc') {
      // Transformation VERS police_snc : on efface le client facture car
      // l ancienne assistance (Touring, IMA, etc.) n est plus le payeur.
      updates.billed_to_name = null
      updates.billed_to_id   = null
    }
  }

  // Olivier 12/09/2026 (1YEN885) : « le scénario doit être obligatoire — comment
  // arrive-t-il en facturation non sélectionné ? » Réponse : fiche VAB clôturée
  // par le chauffeur, puis requalifiée Siabis après coup — personne n'a choisi.
  // Sur une fiche CLÔTURÉE, un Siabis sans scénario est refusé ; quand la
  // clôture le dit sans ambiguïté, on le déduit (dépannage → DSP, passée au
  // dépôt → REM dépôt), sinon il faut choisir.
  {
    const fSource   = ('source' in updates ? updates.source : before?.source) as string | null
    const fScenario = ('snc_scenario' in updates ? updates.snc_scenario : before?.snc_scenario) as string | null
    const closed    = CLOSED_STATUSES.includes(String((before as any)?.status || ''))
    if (fSource && SNC_SOURCES.has(fSource) && closed && !fScenario && ('source' in updates || 'snc_scenario' in updates)) {
      // Olivier 12/09 : « c'est de la logique » — dépannage = DSP ; remorquage
      // passé par le dépôt = REM dépôt ; remorquage livré sans dépôt = REM
      // directe (couvert) / REM client (non couvert). Modale seulement si
      // le type ne dit rien (trajet à vide, autre…).
      const fType = String(('mission_type' in updates ? updates.mission_type : before?.mission_type) || '').toLowerCase()
      const isDep = ['depannage', 'dsp', 'reparation_place'].includes(fType)
      const isRem = /remorquage|rem/.test(fType) && !/trajet|vide/.test(fType)
      const inferred = isDep ? 'dsp'
        : isRem && (before as any)?.parked_at ? 'rem_depot'
        : isRem ? (fSource === 'police_snc' ? 'rem_client' : 'rem_direct')
        : null
      if (inferred) updates.snc_scenario = inferred
      else return NextResponse.json({ error: 'Scénario Siabis obligatoire sur une fiche clôturée : choisis REM directe / REM client / REM dépôt.', need_scenario: true }, { status: 400 })
    }
  }

  // AUTO-FILL « Réclamer le paiement au client » pour un Siabis NON COUVERT
  // (police_snc). Dès que la source est police_snc, on remplit amount_to_collect
  // avec le montant TVAC de la fiche (tarif SNC), et on le RECALCULE à chaque
  // changement impactant le prix (type, scénario, adresses, balisage…). Ainsi le
  // champ est > 0 → le bandeau de paiement apparaît tout seul, y compris pour une
  // mission convertie depuis une assistance (cas 10062195 & suivant).
  // Exceptions :
  //   - rem_depot (passage par le dépôt) → paiement au bureau → montant NUL.
  //   - saisie MANUELLE du dispatcher (amount_to_collect_manual) → gèle l'auto.
  // Olivier 2026-07-14.
  {
    // Le dispatcher a édité le champ à la main → override permanent.
    if (body.amount_to_collect_manual === true) updates.amount_to_collect_manual = true

    const finalSource   = ('source' in updates ? updates.source : before?.source) as string | null
    const finalScenario = ('snc_scenario' in updates ? updates.snc_scenario : before?.snc_scenario) as string | null
    const finalType     = ('mission_type' in updates ? updates.mission_type : before?.mission_type) as string | null
    const lockedManual  = updates.amount_to_collect_manual === true || before?.amount_to_collect_manual === true

    // extra_addresses = les STOPS, qui entrent dans les kilomètres facturés : les
    // oublier ici laissait un montant périmé après l'ajout d'un passage par le
    // dispatch (le chemin chauffeur, lui, recalculait déjà). Olivier 2026-08-13.
    const PRICING_FIELDS = ['source', 'snc_scenario', 'mission_type', 'incident_lat', 'incident_lng', 'destination_lat', 'destination_lng', 'snc_requires_balisage', 'snc_remorque', 'snc_supplements', 'extra_addresses']
    const pricingTouched  = PRICING_FIELDS.some(f => f in updates)
    const sourceBecameSnc = 'source' in updates && updates.source === 'police_snc' && before?.source !== 'police_snc'
    // Olivier 16/09/2026 : « on efface l'assistance quand on passe en SNC, et dès
    // qu'on remet un client dans le client facturé, on le conserve ». L'effacement
    // se fait ICI, au passage — plus jamais après coup (build.ts ne filtre plus).
    if (sourceBecameSnc && !('billed_to_id' in updates) && !('billed_to_name' in updates)) {
      updates.billed_to_id = null
      updates.billed_to_name = null
    }

    if (finalSource === 'police_snc' && !lockedManual && (pricingTouched || sourceBecameSnc)) {
      if (finalScenario === 'rem_depot' && !sncDepotEstFinal(pickPlate(updates, before))) {
        // Passage par le dépôt puis relivraison → pas d'encaissement immédiat (réglé au bureau). Plaque étrangère :
        // le dépôt est le stop final, on calcule le montant comme un remorquage (Olivier 17/10/2026).
        updates.amount_to_collect = null
      } else {
        try {
          const { computeSncAmountToCollect } = await import('@/lib/snc/amount')
          const pick = (k: string) => (k in updates ? (updates as any)[k] : (before as any)?.[k])
          // Olivier 16/09/2026 (2JWT144) : « impossible de calculer un montant si on
          // n'a pas de scénario défini ». Plus d'inférence depuis le type : sans
          // scénario choisi, pas de montant à réclamer (le chauffeur le choisit sur place).
          const scenario = ['dsp', 'rem_client', 'rem_direct', 'rem_depot'].includes(String(finalScenario || '')) ? (finalScenario as any) : null
          if (!scenario) { updates.amount_to_collect = null; throw new Error('scenario_missing') }
          const amt = await computeSncAmountToCollect({
            source:                'police_snc',
            incident_lat:          pick('incident_lat'),
            incident_lng:          pick('incident_lng'),
            destination_lat:       pick('destination_lat'),
            destination_lng:       pick('destination_lng'),
            snc_requires_balisage: pick('snc_requires_balisage'),
            snc_remorque:          pick('snc_remorque'),
            snc_supplements:       pick('snc_supplements'),
            intervention_date:     before?.intervention_date,
            received_at:           before?.received_at,
            extra_addresses:       before?.extra_addresses,
            billed_to_id:          before?.billed_to_id,
            billed_to_name:        before?.billed_to_name,
            vehicle_plate:         pickPlate(updates, before),
          }, scenario)
          if (amt != null && amt > 0) updates.amount_to_collect = amt
        } catch (e: any) {
          if (e?.message === 'scenario_missing') { /* pas de scénario choisi : pas de montant */ } else {
          console.warn('[mission PATCH] auto-calcul montant SNC KO (non bloquant):', e?.message)
        }}
      }
    }
  }

  const { data, error } = await supabase
    .from('incoming_missions')
    .update(updates)
    .eq('id', params.id)
    .select()
    .single()
  // VD Assistance : mission annulée par le dispatch → la Dynamic Island du client se ferme.
  if (!error && (data as any)?.espace_client_id && updates.status === 'cancelled') {
    const { majActiviteClient } = await import('@/lib/espace/client-notif')
    await majActiviteClient(params.id, 'annulee')
  }
  // Client d'un garage sans assistance (Olivier 10/10/2026) : le montant à encaisser suit les changements
  // de la fiche (type, adresses), sauf montant fixé à la main.
  if (!error && (data as any)?.espace_client_id && !('amount_to_collect' in updates)
      && ['mission_type', 'incident_lat', 'destination_lat', 'extra_addresses', 'source'].some(k => k in updates)) {
    const { recalcMontantClient } = await import('@/lib/espace/clients')
    const amt = await recalcMontantClient(params.id).catch(() => null)
    if (amt != null) (data as any).amount_to_collect = amt
  }
  // Changement de source qui heurte (source, external_id) : une AUTRE fiche porte
  // déjà cette référence sous la source cible — presque toujours un doublon
  // (Mondial 10143710 vs sa jumelle requalifiée Siabis 10143620, 13/09/2026).
  // On le dit avec les numéros au lieu du texte brut de la contrainte.
  if (error && 'source' in updates && (/(23505)/.test(String((error as any).code || '')) || /source_external_id_key|duplicate key/i.test(error.message || ''))) {
    const { data: twin } = await supabase.from('incoming_missions')
      .select('mission_number, status, source').eq('source', String(updates.source)).eq('external_id', before?.external_id || '').neq('id', params.id).maybeSingle()
    return NextResponse.json({
      error: twin
        ? `La référence ${before?.external_id} est déjà portée par la fiche #${twin.mission_number} (${twin.source}, ${twin.status}). Cette fiche-ci est un doublon : ignore-la ou fusionne-la, plutôt que de la basculer.`
        : `Une autre fiche porte déjà la référence ${before?.external_id} sous la source ${updates.source}.`,
      duplicate_of: twin?.mission_number ?? null,
    }, { status: 409 })
  }

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Transport : recalcul immédiat du montant figé sur une fiche clôturée (le
  // gabarit se choisit souvent au moment de facturer, après la clôture). Meilleur
  // effort : si le moteur ne répond pas, le cron fill-estimated-htva reprendra
  // (estimated_htva remis à NULL plus haut). Olivier 21/09/2026.
  if (transportTouched && data && CLOSED_STATUSES.includes(String((data as any).status || ''))) {
    try {
      const { actionLines, linesTotal } = await import('@/lib/dossier/lines')
      const built = await actionLines(data as any, undefined, false)
      if (built.has_tariff && built.lines.length) {
        await supabase.from('incoming_missions')
          .update({ estimated_htva: linesTotal(built.lines), estimated_htva_at: new Date().toISOString() })
          .eq('id', params.id)
      }
    } catch (e: any) { console.warn('[mission PATCH] recalcul transport KO (non bloquant):', e?.message) }
  }

  // Volet gardiennage (Vue dossier, dossier_leg) : il n'a pas de données véhicule
  // propres. Une correction plaque / marque / modèle / châssis faite depuis le
  // volet est propagée à la fiche RACINE — le 09/09/2026, Olivier a corrigé
  // 407 → 307 sur le volet #10135238 et l'état de frais (lu sur la fiche
  // #10069724) restait faux.
  {
    const VEHICLE_FIELDS = ['vehicle_plate', 'vehicle_brand', 'vehicle_model', 'vehicle_vin', 'vehicle_color', 'vehicle_class', 'vehicle_fuel', 'vehicle_gearbox', 'vehicle_mileage']
    // Un champ VIDE du volet n'efface jamais la fiche racine (le volet n'a pas de châssis : la mise en épave de la Doblo
    // 1WGX587 depuis le volet a effacé son châssis, 30/11/2026).
    const changed = Object.fromEntries(VEHICLE_FIELDS.filter(k => k in updates && updates[k] != null && String(updates[k]).trim() !== '').map(k => [k, updates[k]]))
    if ((data as any)?.dossier_leg && (data as any)?.parent_mission_id && Object.keys(changed).length) {
      const rootId = (data as any).parent_mission_id as string
      const { error: pErr } = await supabase.from('incoming_missions').update({ ...changed, updated_at: new Date().toISOString() }).eq('id', rootId)
      if (!pErr) {
        await supabase.from('mission_logs').insert({
          mission_id: rootId, actor_id: (session.user as any)?.id || null, action: 'updated',
          notes: `Véhicule mis à jour depuis le volet gardiennage #${(data as any).mission_number} : ${Object.entries(changed).map(([k, v]) => `${k.replace('vehicle_', '')}=${v ?? '—'}`).join(', ')}`,
          metadata: { from_leg: params.id, ...changed },
        }).then(() => {}, () => {})
      }
    }
  }

  // Qui a changé quoi sur la fiche (Olivier 01/12/2026, 1WDU335 : une adresse de relivraison saisie puis effacée
  // sans aucune trace de l'auteur). Champs qui pèsent sur le dossier : ancienne → nouvelle valeur, avec l'auteur.
  {
    const SUIVIS: Record<string, string> = {
      redelivery_address: 'Adresse de relivraison', destination_address: 'Destination', incident_address: 'Lieu d’intervention',
      vehicle_plate: 'Plaque', vehicle_vin: 'Châssis', vehicle_brand: 'Marque', vehicle_model: 'Modèle',
      client_name: 'Client', client_phone: 'Téléphone client', billed_to_name: 'Facturé à', parc_zone_key: 'Zone du parc',
      status: 'Statut', mission_type: 'Type', dossier_number: 'N° de dossier', external_id: 'N° externe',
      amount_to_collect: 'Montant à encaisser', special_tarif_htva: 'Tarif spécial', assigned_to: 'Chauffeur',
      storage_waived: 'Pas de gardiennage', redelivery_wait: 'Relivraison en attente',
    }
    const norm = (v: unknown) => (v === true ? 'oui' : v === false ? 'non' : v == null ? '' : String(v).trim())
    const changes = Object.keys(SUIVIS).filter(k => k in updates && norm((before as any)?.[k]) !== norm(updates[k]))
      .map(k => ({ champ: k, libelle: SUIVIS[k], avant: (before as any)?.[k] ?? null, apres: updates[k] ?? null }))
    if (changes.length) {
      const qui = (session.user as any)?.name || (session.user as any)?.email || 'inconnu'
      const court = (v: unknown) => { const t = norm(v); return t ? `« ${t.slice(0, 80)} »` : '(vide)' }
      await supabase.from('mission_logs').insert({
        mission_id: params.id, actor_id: (session.user as any)?.id || null, action: 'fields_changed',
        notes: `Modifié par ${qui} : ${changes.map(c => `${c.libelle} ${court(c.avant)} → ${court(c.apres)}`).join(' ; ')}`.slice(0, 1500),
        metadata: { changes, actor: (session.user as any)?.email || null },
      }).then(() => {}, () => {})
    }
  }

  // Olivier 2026-06-18 : historiser les modifications de clés.
  const keyActorId = (session.user as any)?.id as string | undefined
  if ('key_location' in updates) {
    await supabase.from('mission_logs').insert({
      mission_id: params.id, actor_id: keyActorId || null, action: 'key_location',
      notes: `Emplacement clé : ${KEY_LOCATION_LABELS[String(updates.key_location)] || updates.key_location || '—'}`,
      metadata: { key_location: updates.key_location, actor: (session.user as any)?.email || null },
    })
  }
  if ('saisie_key_hook' in updates) {
    await supabase.from('mission_logs').insert({
      mission_id: params.id, actor_id: keyActorId || null, action: 'key_hook',
      notes: updates.saisie_key_hook ? `Crochet boîte à clés : n° ${updates.saisie_key_hook}` : 'Crochet boîte à clés retiré',
      metadata: { saisie_key_hook: updates.saisie_key_hook ?? null, actor: (session.user as any)?.email || null },
    })
  }

  // Olivier 2026-06-02 : trace explicite quand la source change. Permet de
  // remonter au dispatcher qui a recategorise une mission (ex: Touring →
  // Siabis non couvert).
  if (before?.source && 'source' in updates && updates.source !== before.source) {
    await supabase.from('mission_logs').insert({
      mission_id: params.id,
      action:     'source_changed',
      notes:      `Source changée : ${before.source} → ${updates.source}${updates.snc_scenario ? ` (scénario ${updates.snc_scenario})` : ''}`,
      metadata:   {
        from_source:   before.source,
        to_source:     updates.source,
        snc_scenario:  updates.snc_scenario ?? null,
        actor:         (session.user as any)?.email || null,
      },
    })
  }

  // Paiement immédiat levé quand le dispatch change la source (Olivier 30/11/2026, 10240330 : appel privé créé par le
  // chauffeur, passé en garage Car Avenue, « Franck a toujours mission en attente de paiement »). Une mission créée en
  // « paiement sur place » (appel privé, Siabis non couvert, mal garée payée) ne bloque plus le chauffeur dès que sa
  // source change : le payeur est alors décidé par le dispatch. Rien n'est levé si un encaissement a déjà commencé.
  if (before?.awaiting_payment && before?.source && 'source' in updates && updates.source !== before.source && !Number(before.payment_amount || 0)) {
    const { error: apErr } = await supabase.from('incoming_missions').update({ awaiting_payment: false, updated_at: new Date().toISOString() }).eq('id', params.id).eq('awaiting_payment', true)
    if (!apErr) await supabase.from('mission_logs').insert({
      mission_id: params.id, action: 'paiement_immediat_leve',
      notes: `Paiement sur place levé : source changée (${before.source} → ${updates.source}), le chauffeur n'encaisse plus`,
      metadata: { from_source: before.source, to_source: updates.source, actor: (session.user as any)?.email || null },
    })
  }

  // Olivier 2026-05-28 : auto-conversion REM -> REM+REL si on vient de saisir
  // une adresse de relivraison sur une mission parquee + REM + source eligible.
  // (Le mecanisme se declenche au update : pas besoin de bouton manuel pour la
  // plupart des cas, il suffit de saisir l adresse.)
  // Seulement pour une VRAIE adresse de relivraison (Olivier 02/12/2026, 2HUE579 : la destination corrigée en « Rue Lefin
  // 12, 4860 Pepinster » — notre dépôt, la destination normale d'un remorquage police — avait converti la fiche en
  // REM+REL avec une relivraison vide). Ni vide, ni « à définir », ni un de nos dépôts.
  const { isRealRedelivery } = await import('@/lib/parc/relivraison-zone')
  const adresseSaisie = 'redelivery_address' in body ? (data as any).redelivery_address : ('destination_address' in body ? data.destination_address : null)
  const justGotAddress = ('destination_address' in body || 'redelivery_address' in body)
    && await isRealRedelivery(supabase as any, adresseSaisie)
  if (
    justGotAddress
    && data.status === 'parked'
    && isRemorquage(data.mission_type)
    && isRelEligibleSource(data.source, (data as any).snc_scenario)
  ) {
    await supabase
      .from('incoming_missions')
      .update({ mission_type: 'REM+REL', updated_at: new Date().toISOString() })
      .eq('id', params.id)
    await supabase.from('mission_logs').insert({
      mission_id: params.id,
      action:     'auto_convert_to_rem_rel', actor_id: (session.user as any)?.id || null,
      notes:      `Conversion auto REM -> REM+REL apres saisie adresse de relivraison (« ${String(adresseSaisie ?? '').slice(0, 80)} »)`,
      metadata:   { trigger: 'address_set', previous_type: data.mission_type },
    })
    ;(data as any).mission_type = 'REM+REL'
  }

  // Olivier 2026-06-22 / 2026-07-13 : quand l'adresse de relivraison change sur une
  // fiche en parc, on route vers la BONNE zone de relivraison :
  //   - K1 « En attente d'adresse » : pas d'adresse OU adresse = un de nos dépôts.
  //   - K  : vraie destination connue.
  // Se déclenche si la fiche est déjà en zone relivraison (K/K1 → recalcul) OU si
  // une adresse non vide est saisie sur une fiche en parc (hors zones relivraison).
  {
    const REL_SET = new Set(['K', 'K1'])
    const curZone = (data as any).parc_zone_key
    const addrInBody = 'redelivery_address' in body
    if (
      addrInBody
      && data.status === 'parked'
      && curZone
      && (REL_SET.has(curZone) || !!(data as any).redelivery_address)
    ) {
      const { relivraisonZoneFor } = await import('@/lib/parc/relivraison-zone')
      const target = await relivraisonZoneFor(supabase, (data as any).redelivery_address)
      // Olivier 08/09/2026 : l'adresse de relivraison change sur un véhicule déjà en
      // zone K → l'étiquette est réimprimée (l'ancienne porte l'ancienne adresse).
      // 16/09/2026 (4838H) : « change » = VRAIMENT différente de l'ancienne. Le
      // formulaire d'affectation renvoie l'adresse inchangée à chaque PATCH →
      // une étiquette partait à chaque affectation de chauffeur sur la REL.
      const normAddr = (v: any) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
      // 08/10/2026 (2EXG520) : même lieu écrit autrement (« Av. Reine Astrid 124, 4900 Spa » /
      // « Avenue Reine Astrid 124, SPA, BEL ») = pas de changement, pas d'étiquette.
      const { samePlace } = await import('@/lib/parc/relivraison-zone')
      const addrChanged = normAddr((data as any).redelivery_address) !== normAddr((before as any)?.redelivery_address)
        && !samePlace((data as any).redelivery_address, (before as any)?.redelivery_address)
      if (target === 'K' && curZone === 'K' && addrChanged && String((data as any).redelivery_address || '').trim()) {
        try {
          const { reprintLabelForMission } = await import('@/lib/missions/reprint-label-helper')
          await reprintLabelForMission({ kind: 'uuid', value: params.id })
          await supabase.from('mission_logs').insert({ mission_id: params.id, action: 'label_reprinted', notes: `Étiquette réimprimée : nouvelle adresse de relivraison (${String((data as any).redelivery_address).slice(0, 80)})` }).then(() => {}, () => {})
        } catch (e: any) { console.warn(`[mission PATCH] réimpression étiquette KO mission=${params.id}:`, e?.message) }
      }
      if (target !== curZone) {
        await supabase
          .from('incoming_missions')
          .update({
            parc_zone_key:   target,
            parc_row_number: null,
            parc_slot_index: null,
            updated_at:      new Date().toISOString(),
          })
          .eq('id', params.id)
        ;(data as any).parc_zone_key = target
        await supabase.from('mission_logs').insert({
          mission_id: params.id,
          action:     'auto_transfer_zone_k',
          notes:      target === 'K1'
            ? `Bascule auto en K1 (en attente d'adresse) — depuis ${curZone}`
            : `Bascule auto en zone K (relivraison) après saisie de l'adresse — depuis ${curZone}`,
          metadata:   { from_zone: curZone, to_zone: target, trigger: 'redelivery_address_set' },
        })
        // Étiquette relivraison uniquement pour K (vraie destination). En K1 il n'y
        // a pas encore d'adresse → pas d'étiquette REL. Non bloquant.
        if (target === 'K') {
          try {
            const { reprintLabelForMission } = await import('@/lib/missions/reprint-label-helper')
            await reprintLabelForMission({ kind: 'uuid', value: params.id })
          } catch (e: any) {
            console.warn(`[mission PATCH] impression étiquette relivraison KO mission=${params.id}:`, e?.message)
          }
        }
      }
    }
  }

  // Notification push au chauffeur si demandé (modifications dispatcher après assignation).
  // Ne pas spammer pour les changements automatiques (ping silencieux d'adresse, etc).
  // Skippé aussi si la mission n est plus dans le flux du chauffeur : statuts
  // 'parked' / 'to_invoice' / 'completed' / 'cancelled' / 'ignored' = ajustements
  // post-execution (souvent pour facturation) qui ne concernent plus le chauffeur.
  const DRIVER_ACTIVE_STATUSES = ['assigned', 'accepted', 'in_progress', 'delivering']
  if (body._notify_driver && data.assigned_to && DRIVER_ACTIVE_STATUSES.includes(data.status)) {
    sendPushToUser(data.assigned_to, {
      title: '✏️ Mission modifiée',
      body:  `${data.client_name || 'Mission'} — vérifie les nouvelles infos`,
      url:   `/mission/${params.id}`,
      tag:   `mission-updated-${params.id}`,
    }).catch(() => {})
  }

  // Sync vers Odoo (helpdesk + task) : pousse les modifs dispatcher.
  // No-op si pas encore de dossier Odoo créé. Best effort, non bloquant.
  // Olivier 2026-06-04 : wrap dans withOdooActor pour que le sync utilise
  // la cle API personnelle du user (tracabilite Odoo) au lieu de tomber
  // sur le fallback VD App. Le contexte AsyncLocalStorage est propage aux
  // promises non-awaited par construction.
  if (body._notify_driver) {
    const actorId = (session.user as any)?.id as string | undefined
    withOdooActor(actorId, () => updateOdooDossierForMission(params.id)).catch(e => {
      console.error('[Mission PATCH] Sync Odoo échoué:', e.message)
    })
  }

  return NextResponse.json({ ok: true, mission: data })
}
