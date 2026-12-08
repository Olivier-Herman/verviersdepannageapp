// Données du tableau de bord chauffeur « menu de jeu » (Olivier 29/11/2026, maquette 67K6qaBgPZhwTREYq7a9aW).
// Lecture seule. Chaque chiffre vient de la même source que l'écran qu'il annonce :
//  - missions : même filtre que « Mes missions » (src/app/mission/page.tsx) ;
//  - Momo Market : même filtre que /missions-dispo (missions libres reçues depuis le délai réglé) ;
//  - espèces en poche : même calcul que la caisse (/api/cash : encaissements + réceptions − remises) ;
//  - camion du moment : users.current_truck_id ;
//  - réussies aujourd'hui : missions du chauffeur terminées depuis minuit (heure de Bruxelles).
import { createAdminClient } from '@/lib/supabase'
import { getBusinessNumber } from '@/lib/settings/business'

export type MissionEnCours = {
  id: string; status: string; mission_type: string | null; incident_type: string | null; parent_mission_id: string | null
  source: string | null; sourceLabel: string | null; sourceHex: string | null
  vehicle_brand: string | null; vehicle_model: string | null; incident_city: string | null; destination_city: string | null
  on_site_at: string | null; loaded_at: string | null
  incident_address: string | null; message_client: boolean
}
export type TableauChauffeur = {
  prenom: string
  camion: string | null
  especes: number
  reussiesJour: number
  aAccepter: number
  enCoursNb: number
  enCours: MissionEnCours | null
  /** Toutes les missions attribuées, la plus avancée d'abord, celles à accepter ensuite (Olivier 29/11/2026). */
  liste: MissionEnCours[]
  marche: number
}

function minuitBruxelles(): string {
  const now = new Date()
  const jour = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now)
  const ecart = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Brussels' })).getTime()
              - new Date(now.toLocaleString('en-US', { timeZone: 'UTC' })).getTime()
  return new Date(Date.parse(`${jour}T00:00:00Z`) - ecart).toISOString()
}

// Étape la plus avancée d'abord : c'est la mission que le chauffeur est en train de faire.
const RANG: Record<string, number> = { delivering: 4, in_progress: 3, accepted: 2, assigned: 1 }

export async function lireTableauChauffeur(email: string): Promise<TableauChauffeur | null> {
  const sb = createAdminClient()
  const { data: u } = await sb.from('users')
    .select('id, name, current_truck:trucks!users_current_truck_id_fkey(name, plate)')
    .eq('email', email).maybeSingle()
  if (!u) return null
  const fraicheur = await getBusinessNumber('momo_market_fresh_minutes')
  const depuis = new Date(Date.now() - fraicheur * 60_000).toISOString()

  const [miss, caisse, jour, marche, cat] = await Promise.all([
    sb.from('incoming_missions')
      .select('id, status, mission_type, incident_type, parent_mission_id, source, vehicle_brand, vehicle_model, incident_city, incident_address, destination_address, on_site_at, loaded_at, assigned_at, driver_message, driver_message_ack_at')
      .eq('assigned_to', u.id).in('status', ['assigned', 'accepted', 'in_progress', 'delivering'])
      .order('assigned_at', { ascending: false }).limit(20),
    sb.from('cash_register').select('amount, type').eq('driver_id', u.id),
    sb.from('incoming_missions').select('id', { count: 'exact', head: true })
      .eq('assigned_to', u.id).in('status', ['completed', 'to_invoice', 'invoiced', 'parked']).gte('completed_at', minuitBruxelles()),
    sb.from('incoming_missions').select('id', { count: 'exact', head: true })
      .in('status', ['new', 'dispatching']).is('assigned_to', null).is('touring_missing_since', null).is('pause_released_at', null).is('attente_paiement_at', null)
      .gte('received_at', depuis),
    sb.from('mission_source_catalog').select('key, label, display_color_hex'),
  ])
  const missions = ((miss.data || []) as any[])
  const especesBrut = Math.round(((caisse.data || []) as any[]).reduce((s, e) =>
    e.type === 'encaissement' || e.type === 'reception' ? s + Number(e.amount || 0) : e.type === 'remise' ? s - Number(e.amount || 0) : s, 0) * 100) / 100
  const especes = Math.abs(especesBrut) < 0.005 ? 0 : especesBrut   // jamais « -0 »
  const actives = missions.filter(m => m.status !== 'assigned')
  const catalogue = (cat.data || []) as any[]
  const ville = (a?: string | null) => (String(a || '').split(',').map(x => x.trim()).filter(Boolean).pop() || '').replace(/^\d{4}\s+/, '') || null
  const vers = (x: any): MissionEnCours => {
    const src = catalogue.find(c => c.key === x.source)
    return {
      id: x.id, status: x.status, mission_type: x.mission_type, incident_type: x.incident_type, parent_mission_id: x.parent_mission_id,
      source: x.source, sourceLabel: src?.label || null, sourceHex: src?.display_color_hex || null,
      vehicle_brand: x.vehicle_brand, vehicle_model: x.vehicle_model, incident_city: x.incident_city,
      destination_city: ville(x.destination_address), on_site_at: x.on_site_at, loaded_at: x.loaded_at,
      incident_address: x.incident_address, message_client: !!x.driver_message && !x.driver_message_ack_at,
    }
  }
  const triees = [...missions].sort((a, b) => (RANG[b.status] || 0) - (RANG[a.status] || 0))
  const top = triees.find(m => m.status !== 'assigned') || null
  const camion = (u as any).current_truck as { name?: string; plate?: string } | null
  return {
    prenom: String(u.name || '').split(' ')[0] || '',
    camion: camion ? [camion.name, camion.plate].filter(Boolean).join(' · ') || null : null,
    especes,
    reussiesJour: jour.count || 0,
    aAccepter: missions.filter(m => m.status === 'assigned').length,
    enCoursNb: actives.length,
    enCours: top ? vers(top) : null,
    liste: triees.map(vers),
    marche: marche.count || 0,
  }
}
