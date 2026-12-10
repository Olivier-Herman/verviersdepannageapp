// src/lib/dispatch/rayon-tachygraphe.ts — mission hors du rayon de 100 km du dépôt (Olivier 10/12/2026).
//
// Les dépanneuses sont dispensées de tachygraphe tant qu'elles restent dans un rayon de 100 km de leur base
// (règlement CE 561/2006, art. 3, « véhicules spécialisés de dépannage »). Au-delà, la carte de conducteur est
// théoriquement obligatoire : le Dispatch affiche un petit repère discret sur la ligne. Rayon à vol d'oiseau, mesuré
// depuis le dépôt par défaut (table depots), sur le point le plus éloigné entre le lieu d'intervention et la destination.

export const RAYON_TACHYGRAPHE_KM = 100   // fixé par le règlement européen, pas un réglage métier

type Pt = { lat: number; lng: number }
let base: { pt: Pt | null; lu: number } = { pt: null, lu: 0 }

async function depotBase(sb: any): Promise<Pt | null> {
  if (base.pt && Date.now() - base.lu < 10 * 60_000) return base.pt
  const { data } = await sb.from('depots').select('lat, lng, is_default').eq('active', true).order('is_default', { ascending: false }).limit(1)
  const d = (data || [])[0]
  base = { pt: d?.lat != null && d?.lng != null ? { lat: Number(d.lat), lng: Number(d.lng) } : null, lu: Date.now() }
  return base.pt
}

function km(a: Pt, b: Pt): number {
  const r = (x: number) => x * Math.PI / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

const pt = (lat: any, lng: any): Pt | null => (lat != null && lng != null && isFinite(Number(lat)) && isFinite(Number(lng))) ? { lat: Number(lat), lng: Number(lng) } : null

/** Ajoute `hors_rayon_km` (distance arrondie) aux missions qui sortent du rayon ; ne touche pas aux autres. */
export async function marquerHorsRayon<T extends Record<string, any>>(sb: any, missions: T[]): Promise<T[]> {
  if (!missions?.length) return missions
  const depot = await depotBase(sb).catch(() => null)
  if (!depot) return missions
  for (const m of missions) {
    const pts = [pt(m.incident_lat, m.incident_lng), pt(m.destination_lat, m.destination_lng)].filter(Boolean) as Pt[]
    if (!pts.length) continue
    const loin = Math.max(...pts.map(p => km(depot, p)))
    if (loin > RAYON_TACHYGRAPHE_KM) (m as any).hors_rayon_km = Math.round(loin)
  }
  return missions
}

export const libelleHorsRayon = (k: number) =>
  `À ${k} km du dépôt à vol d’oiseau, hors du rayon de ${RAYON_TACHYGRAPHE_KM} km : carte de conducteur (tachygraphe) théoriquement obligatoire`
