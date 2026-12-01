// src/lib/missions/load-fiche-props.ts
//
// Charge les données PAR mission nécessaires à MissionDetailClient (la fiche
// existante), pour pouvoir la ré-afficher telle quelle dans un groupe de la vue
// dossier. Réplique la logique de src/app/dispatch/[id]/page.tsx (sans les
// données partagées drivers/sources qui sont chargées une seule fois).

import { createAdminClient } from '@/lib/supabase'
import { ensureTouringDepartDepot } from '@/lib/depots/nearest'

export interface MissionFicheData {
  mission:            any
  logs:               any[]
  linkedParent:       any
  linkedChild:        any
  autoDispatchStatus: string | null
  parcZoneType:       string | null
}

export async function loadMissionFiche(missionId: string): Promise<MissionFicheData | null> {
  const supabase = createAdminClient()

  const { data: mission } = await supabase
    .from('incoming_missions')
    .select(`*, assigned_user:users!assigned_to(id, name, avatar_url)`)
    .eq('id', missionId)
    .single()
  if (!mission) return null

  await ensureTouringDepartDepot(supabase, mission)

  const { data: logs0 } = await supabase
    .from('mission_logs')
    .select('*, actor:users!actor_id(name)')
    .eq('mission_id', missionId)
    .order('created_at', { ascending: false })
  // Notes écrites dans « Contacts, appels et interactions » : elles entrent dans l'historique de la fiche et du dossier
  // (Olivier 01/12/2026). Lues à part (table des interactions), mêlées aux événements par date.
  const { data: notesFiche } = await supabase.from('fiche_interactions')
    .select('id, note, started_at, created_at, handler:users!handled_by(name)')
    .eq('mission_id', missionId).eq('type', 'note').not('note', 'is', null).limit(200)
  const logs = [...(logs0 || []), ...((notesFiche || []) as any[]).map(n => ({
    id: `note-${n.id}`, mission_id: missionId, action: 'note_interaction', notes: `📝 Note : ${String(n.note).trim()}`,
    created_at: n.started_at || n.created_at, actor: n.handler ? { name: n.handler.name } : null,
  }))].sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))

  const { data: activeAttempt } = await supabase
    .from('dispatch_attempts_log')
    .select('driver_id, status, attempt_order, created_at, driver:users!dispatch_attempts_log_driver_id_fkey(name)')
    .eq('mission_id', missionId)
    .in('status', ['pending', 'push_sent', 'call_1_sent', 'call_2_sent'])
    .order('attempt_order', { ascending: false })
    .limit(1)
    .maybeSingle()
  let autoDispatchStatus: string | null = null
  if (activeAttempt) {
    const driverName = (activeAttempt.driver as any)?.name || '?'
    switch (activeAttempt.status) {
      case 'pending':
      case 'push_sent':   autoDispatchStatus = `En cours d'assignation à ${driverName}`; break
      case 'call_1_sent': autoDispatchStatus = `Tentative d'appel à ${driverName}`;      break
      case 'call_2_sent': autoDispatchStatus = `2e tentative d'appel à ${driverName}`;   break
    }
  }

  let linkedParent: any = null
  let linkedChild:  any = null
  if ((mission as any).parent_mission_id) {
    const { data: parent } = await supabase
      .from('incoming_missions')
      .select('id, mission_number, external_id, dossier_number, status, vehicle_plate, completed_at, parked_at, destination_address, redelivery_address')
      .eq('id', (mission as any).parent_mission_id)
      .maybeSingle()
    linkedParent = parent
  }
  {
    const { data: child } = await supabase
      .from('incoming_missions')
      .select('id, mission_number, external_id, dossier_number, status, vehicle_plate, assigned_to, received_at, intervention_date')
      .eq('parent_mission_id', (mission as any).id)
      .eq('dossier_leg', false)   // la fiche Gardiennage n'est pas une REL liée
      .not('status', 'in', '("cancelled","ignored")')
      .order('received_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    linkedChild = child
  }

  let parcZoneType: string | null = null
  if ((mission as any).parc_zone_key) {
    const { data: pz } = await supabase
      .from('parc_zones')
      .select('zone_type')
      .eq('key', (mission as any).parc_zone_key)
      .maybeSingle()
    parcZoneType = (pz?.zone_type as string) || null
  }

  return { mission, logs: logs || [], linkedParent, linkedChild, autoDispatchStatus, parcZoneType }
}
