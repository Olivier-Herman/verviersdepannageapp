// src/lib/allianz/heures-reelles.ts — pointages d'une fiche VD Soft pour la clôture Allianz (Olivier 09/12/2026).
//
// Allianz suit l'heure d'arrivée sur place (mail du 08/12/2026). En plus des pointages du chauffeur, on reprend
// l'heure à laquelle son téléphone est arrivé à moins de 200 m du lieu d'intervention (positions envoyées toutes
// les 30 s pendant la mission, table mission_position_pings) : c'est l'heure exacte, même s'il pointe en retard.

import type { RealTimes } from '@/lib/allianz/closure'

const RAYON_SUR_PLACE_M = 200   // même rayon que l'arrivée proposée au chauffeur (api/users/ping-location)

function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, rad = (d: number) => d * Math.PI / 180
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

/** Pointages du chauffeur + première position GPS sur le lieu (null si la fiche n'existe pas). */
export async function lirePointagesCloture(sb: any, missionId: string): Promise<RealTimes | null> {
  const { data: m } = await sb.from('incoming_missions')
    .select('on_way_at, on_site_at, completed_at, parked_at, received_at, created_at, incident_lat, incident_lng')
    .eq('id', missionId).maybeSingle()
  if (!m) return null
  const real: RealTimes = { on_way_at: m.on_way_at, on_site_at: m.on_site_at, completed_at: m.completed_at, parked_at: m.parked_at, gps_on_site_at: null }
  if (m.incident_lat == null || m.incident_lng == null) return real
  const lieu = { lat: Number(m.incident_lat), lng: Number(m.incident_lng) }
  // Fenêtre : de la réception jusqu'au pointage « sur place » (ou la fin). Pas du pointage « en route » : un chauffeur
  // qui pointe tout en arrivant doit justement être rattrapé par le GPS.
  const debut = m.received_at || m.created_at
  const finFenetre = m.on_site_at || m.completed_at || m.parked_at
  let q = sb.from('mission_position_pings').select('lat, lng, recorded_at').eq('mission_id', missionId).order('recorded_at').limit(3000)
  if (debut) q = q.gte('recorded_at', debut)
  if (finFenetre) q = q.lte('recorded_at', finFenetre)
  const { data: pings } = await q
  // Le camion doit d'abord être vu LOIN du lieu, puis dedans : sinon (lieu = notre dépôt, camion déjà sur place à
  // l'attribution) le GPS ne prouve aucune arrivée.
  let vuLoin = false
  for (const p of pings || []) {
    const dedans = distanceM({ lat: Number(p.lat), lng: Number(p.lng) }, lieu) <= RAYON_SUR_PLACE_M
    if (!dedans) { vuLoin = true; continue }
    if (vuLoin) { real.gps_on_site_at = p.recorded_at; break }
  }
  return real
}
