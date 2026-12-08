// src/lib/missions/odoo-dossier.ts
//
// Crée le dossier Odoo (Helpdesk ticket + FSM Task) pour une mission incoming.
// Idempotent : si le dossier est déjà créé (odoo_helpdesk_id présent), on retourne
// les IDs existants sans recréer.
//
// Appelé depuis :
//   - POST /api/missions/confirm  (création auto à la confirmation dispatch)
//   - POST /api/fsm/create-mission (fallback / re-création manuelle via bouton)
//   - PATCH /api/missions/[id]    (sync des modifications dispatcher vers Odoo)

import {
  findOrCreateFsmPartner,
  findOrCreateFsmVehicle,
  updateVehicleState,
  FLEET_STATES,
  rpcFsm,
  HELPDESK_FIELDS,
  FSM_FIELDS,
} from '@/lib/odoo-fsm'
import { createAdminClient } from '@/lib/supabase'

export interface OdooDossierResult {
  ticketId:  number
  ticketUrl: string
  taskId:    number
  taskUrl:   string
  /** Véhicule du parc ERP relié à la mission (0 si aucun). */
  vehicleId: number
  /** True si le véhicule vient d'être relié, false s'il l'était déjà (ou pas de plaque). */
  created:   boolean
}

// Équipe Helpdesk dédiée au dispatch assistance (FSM activé, créée le 2026-05-05).
// Police continue d'utiliser team 12 ("Mission Créée par Chauffeur") via /api/towsoft/create.
const HELPDESK_TEAM_ID = 14  // Dispatch Assistance

// Mapping source mission → ID partner Odoo (= compagnie d'assistance qui FACTURE).
// Le client physiquement dépanné (mission.client_name) devient le bénéficiaire,
// stocké dans la description du ticket pour traçabilité.
// IDs récupérés via API Odoo le 2026-05-05.
const ASSISTANCE_PARTNER_BY_SOURCE: Record<string, number> = {
  touring:  14,   // Touring SA
  ethias:   16,   // Ethias
  vab:      32,   // VAB
  mondial:  45,   // AWP P&C S.A. - Belgian Branch (Allianz/Mondial Assistance Belgique)
  ima:      20,   // Ima Benelux
  ipa:      34,   // Inter Partner Assistance
  // À compléter quand les partners Odoo auront été créés/identifiés :
  // vivium:   ?,
  // axa:      ?,  (#286 AXA ASSISTANCE FRANCE — vérifier si correct pour BE)
  // ardenne:  ?,
}

/**
 * Crée (ou récupère) le dossier Odoo pour une mission.
 * Lecture en autonome depuis Supabase à partir du missionId — pas besoin de passer les champs.
 */
export async function createOdooDossierForMission(
  missionId: string
): Promise<OdooDossierResult> {
  // Olivier 08/12/2026 : plus de ticket « Dispatch Assistance » ni de tâche d'intervention dans l'ERP (861 tickets +
  // 856 tâches par mois que personne ne lisait : étiquettes = n° de mission, facture = véhicule, aucune automatisation
  // ERP). On garde UNIQUEMENT le véhicule du parc ERP : recherche ou création, état « Intervention en cours », lien
  // odoo_vehicle_id sur la fiche (facturation, PDF de mission joint au véhicule, états du parc).
  // Les missions plus anciennes gardent leur ticket et leur tâche (les envois vers la tâche restent gardés par odoo_task_id).
  const sb = createAdminClient()

  const { data: mission, error } = await sb
    .from('incoming_missions')
    .select('id, status, vehicle_plate, vehicle_brand, vehicle_model, vehicle_vin, vehicle_fuel, vehicle_gearbox, odoo_vehicle_id, odoo_helpdesk_id, odoo_ticket_url, odoo_task_id, odoo_task_url')
    .eq('id', missionId)
    .maybeSingle()
  if (error)   throw new Error(`Erreur lecture mission ${missionId}: ${error.message}`)
  if (!mission) throw new Error(`Mission ${missionId} introuvable`)

  const existant = {
    ticketId:  mission.odoo_helpdesk_id || 0,
    ticketUrl: mission.odoo_ticket_url  || '',
    taskId:    mission.odoo_task_id     || 0,
    taskUrl:   mission.odoo_task_url    || '',
  }
  // Idempotence : véhicule déjà relié, ou rien pour le chercher (pas de plaque).
  if (mission.odoo_vehicle_id || !mission.vehicle_plate) return { ...existant, vehicleId: mission.odoo_vehicle_id || 0, created: false }

  const vehicleId = await findOrCreateFsmVehicle({
    licensePlate: mission.vehicle_plate,
    brandName:    mission.vehicle_brand   || '',
    modelName:    mission.vehicle_model   || '',
    vin:          mission.vehicle_vin     || '',
    fuel:         mission.vehicle_fuel    || '',
    gearbox:      mission.vehicle_gearbox || '',
  })
  if (!vehicleId) return { ...existant, vehicleId: 0, created: false }
  // Sortir le véhicule de « Terminé » seulement si la mission est réellement en cours (ce que faisait la création du
  // ticket au dispatch). Mission déjà terminée, annulée ou au parc : on ne touche pas à l'état (le parc a ses propres états).
  const FINIS = ['completed', 'to_invoice', 'cancelled', 'ignored', 'refused', 'parked', 'delivering', 'unlocated', 'awaiting_payment']
  if (!FINIS.includes(String(mission.status || ''))) {
    await updateVehicleState(vehicleId, FLEET_STATES.intervention_en_cours).catch((e: any) => console.warn(`[ERP] état véhicule #${vehicleId} non mis à jour : ${e?.message}`))
  }
  await sb.from('incoming_missions').update({ odoo_vehicle_id: vehicleId }).eq('id', missionId)
  console.log(`[ERP] Véhicule #${vehicleId} relié à la mission ${missionId} (sans ticket ni tâche)`)
  return { ...existant, vehicleId, created: true }
}

/**
 * Synchronise les modifications d'une mission vers son helpdesk + task FSM Odoo.
 * Appelé après chaque PATCH dispatcher pour garder Odoo à jour avec les modifs
 * (adresses, bénéficiaire, dépôt, partner, description, etc.).
 *
 * Best effort : ne plante pas si une partie échoue.
 * No-op si la mission n'a pas encore de dossier Odoo créé.
 */
export async function updateOdooDossierForMission(missionId: string): Promise<{ updated: boolean }> {
  const sb = createAdminClient()
  const { data: mission } = await sb
    .from('incoming_missions').select('*').eq('id', missionId).maybeSingle()
  if (!mission) return { updated: false }
  // Missions sans ticket ni tâche (toutes celles depuis le 08/12/2026) : seule chose à suivre, le véhicule — relié
  // dès que la plaque est connue (mission confirmée sans plaque, plaque ajoutée ensuite par le dispatcher).
  if (!mission.odoo_helpdesk_id && !mission.odoo_task_id) {
    if (!mission.odoo_vehicle_id && mission.vehicle_plate) {
      const r = await createOdooDossierForMission(missionId).catch(() => null)
      return { updated: !!r?.created }
    }
    return { updated: false }
  }

  // Recalcul partner_id (lien explicite > mapping source > findOrCreate)
  const sourceLower = (mission.source || '').toLowerCase()
  let partnerId: number | undefined = mission.billed_to_id || ASSISTANCE_PARTNER_BY_SOURCE[sourceLower]
  if (!partnerId && mission.billed_to_name) {
    try {
      partnerId = await findOrCreateFsmPartner({ name: mission.billed_to_name, phone: mission.client_phone })
    } catch {}
  }

  // Détection [TEST] (réutilise la logique de la création)
  const rawTextForTestDetect = [
    mission.incident_description || '',
    mission.notes || '',
    mission.parsed_data?.notes || '',
  ].join(' ')
  const isTest = /\[TEST\]/i.test(rawTextForTestDetect)
  const testPrefix = isTest ? '[TEST] ' : ''

  // Bénéficiaire dans la description
  const beneficiaryParts: string[] = []
  if (mission.client_name)  beneficiaryParts.push(`Bénéficiaire : ${mission.client_name}`)
  if (mission.client_phone) beneficiaryParts.push(`Tél : ${mission.client_phone}`)
  if (mission.client_email) beneficiaryParts.push(`Email : ${mission.client_email}`)
  const beneficiaryLine = beneficiaryParts.length > 0
    ? beneficiaryParts.join(' — ') + '\n\n'
    : ''
  const enrichedDescription = beneficiaryLine + (mission.incident_description || '')

  // Filtrage destination pour DSP
  const noDestinationTypes = ['depannage', 'reparation_place', 'trajet_vide']
  const skipDestination = noDestinationTypes.includes((mission.mission_type || '').toLowerCase())

  // Adresse incident composée
  const incidentFull = [mission.incident_address, mission.incident_city].filter(Boolean).join(', ')

  // Dépôt label
  let depotDepartLabel = ''
  if (mission.depot_depart_id) {
    const { data: depot } = await sb
      .from('depots').select('name, address').eq('id', mission.depot_depart_id).maybeSingle()
    if (depot) depotDepartLabel = `${depot.name} — ${depot.address}`
  }

  // ── Update helpdesk ticket ───────────────────────────────────────────────
  if (mission.odoo_helpdesk_id) {
    try {
      const update: any = {
        name:        testPrefix + 'Etiquette automatique',
        description: enrichedDescription,
      }
      if (partnerId)             update.partner_id                       = partnerId
      if (mission.source)        update[HELPDESK_FIELDS.source]          = mission.source.toUpperCase()
      if (mission.dossier_number) update[HELPDESK_FIELDS.dossier_number] = mission.dossier_number
      await rpcFsm('helpdesk.ticket', 'write', [[mission.odoo_helpdesk_id], update])
      console.log(`[FSM] Helpdesk #${mission.odoo_helpdesk_id} synchronisé`)
    } catch (e: any) {
      console.error('[FSM] Update helpdesk échoué:', e.message)
    }
  }

  // ── Update FSM task ──────────────────────────────────────────────────────
  if (mission.odoo_task_id) {
    try {
      const taskName = (testPrefix) + [
        mission.vehicle_plate,
        mission.dossier_number,
        mission.incident_city,
      ].filter(Boolean).join(' - ')

      const update: any = {
        name: taskName || 'Mission',
        description: [
          mission.incident_description || '',
          incidentFull ? `📍 Prise en charge: ${incidentFull}` : '',
          !skipDestination && mission.destination_address ? `🏁 Destination: ${mission.destination_address}` : '',
        ].filter(Boolean).join('\n'),
      }
      if (partnerId)                          update.partner_id                       = partnerId
      if (mission.source)                     update[FSM_FIELDS.source]               = mission.source.toUpperCase()
      if (mission.dossier_number)             update[FSM_FIELDS.dossier_number]       = mission.dossier_number
      if (incidentFull)                       update[FSM_FIELDS.adresse_intervention] = incidentFull
      if (!skipDestination && mission.destination_address) {
        update[FSM_FIELDS.adresse_destination] = mission.destination_address
      } else if (skipDestination) {
        update[FSM_FIELDS.adresse_destination] = ''
      }
      if (mission.client_name)                update[FSM_FIELDS.beneficiaire_name]    = mission.client_name
      if (mission.client_phone)               update[FSM_FIELDS.beneficiaire_phone]   = mission.client_phone
      if (depotDepartLabel)                   update[FSM_FIELDS.depot_depart]         = depotDepartLabel

      await rpcFsm('project.task', 'write', [[mission.odoo_task_id], update])
      console.log(`[FSM] Task #${mission.odoo_task_id} synchronisée`)
    } catch (e: any) {
      console.error('[FSM] Update task échoué:', e.message)
    }
  }

  return { updated: true }
}
