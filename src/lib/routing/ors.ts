// src/lib/routing/ors.ts
//
// Routage via OpenRouteService (OSM) — remplace Google Routes API (qui coûtait
// ~450 €/mois, sur-utilisée par l'ETA chauffeur). Google était en TRAFFIC_UNAWARE
// (pas de trafic) → ORS donne la même qualité, gratuitement.
//
// getDrivingRoute  : 1 origine → 1 destination (temps + distance routière).
// getDrivingMatrix : N origines → 1 destination en UNE requête (idéal driver-eta).
// Repli haversine si ORS indisponible / pas de clé / quota dépassé.
//
// Env : ORS_API_KEY. Olivier 2026-07-01.
//
// 02/10/2026 — facture Google de 1 330 € en septembre. Deux garde-fous :
//   1. Mémoire des trajets en base (table route_cache) : un trajet A → B n'est
//      calculé qu'une fois, par coordonnées à 4 décimales. Une adresse qui
//      change donne d'autres coordonnées, donc un nouveau calcul.
//   2. Google seulement sur un geste humain (src/lib/routing/mode.ts) : bouton
//      « Calculer », facturation, encaissement. Jamais pour un robot ni un
//      écran qui s'affiche seul.

import { createAdminClient } from '@/lib/supabase'
import { routingMode, markRoutePending } from '@/lib/routing/mode'
import { countRoutingCall } from '@/lib/routing/usage'

export interface Coord { lat: number; lng: number }
/** `pending` : trajet inconnu de la mémoire en mode 'cache' (à calculer). */
export interface RouteResult { minutes: number; km: number; approx: boolean; pending?: boolean }

const ORS_KEY  = process.env.ORS_API_KEY
const ORS_BASE = 'https://api.openrouteservice.org'
const GMAPS_KEY = process.env.GOOGLE_MAPS_SERVER_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY

// Circuit breaker ORS : si ORS échoue 2× d'affilée, on bascule sur Google
// pendant un moment (au lieu de retomber sur le haversine approximatif). Google
// = routing précis, coûteux → on n'y va que quand ORS lâche.
let orsFails = 0
let orsBreakerUntil = 0
const ORS_BREAKER_MS = 3 * 60 * 1000

/** Routing précis via Google Routes API (coords). null si indispo/échec. */
// Tarifs = trajet le plus COURT. Google renvoie par défaut son trajet le plus rapide : pour un tarif on lui demande
// en plus son trajet de référence « distance la plus courte » (SHORTER_DISTANCE) et on garde le plus court des deux
// (Olivier 02/12/2026, 10239541 : 54,3 km comptés sur le trajet le plus rapide). Si Google refuse l'option, on
// redemande sans elle et on le signale (shortestOk = false) pour ne pas mémoriser ce trajet comme le plus court.
async function googleDrivingRoute(a: Coord, b: Coord, pref: 'fastest' | 'shortest' = 'fastest'): Promise<(RouteResult & { shortestOk: boolean }) | null> {
  if (!GMAPS_KEY) return null
  const court = pref === 'shortest'
  let r = court ? await googleRoutes(a, b, true) : null
  const shortestOk = !!r
  if (!r) r = await googleRoutes(a, b, false)
  return r ? { ...r, shortestOk } : null
}

async function googleRoutes(a: Coord, b: Coord, court: boolean): Promise<RouteResult | null> {
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method:  'POST',
      headers: {
        'Content-Type':     'application/json',
        'X-Goog-Api-Key':   GMAPS_KEY as string,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.routeLabels',
        // La clé est celle du navigateur, restreinte par domaine (referrer) :
        // sans cet en-tête, Google répond 403 « Requests from referer <empty>
        // are blocked » et le repli n'a JAMAIS marché (09/09/2026 : dossiers
        // « à calculer » dès qu'ORS ratait). Vérifié en curl : avec le Referer
        // de l'app, 200.
        'Referer':          `${(process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || 'https://app.verviersdepannage.com').replace(/\/$/, '')}/`,
      },
      body: JSON.stringify({
        origin:      { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
        destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
        travelMode:  'DRIVE',
        routingPreference: 'TRAFFIC_UNAWARE',
        ...(court ? { requestedReferenceRoutes: ['SHORTER_DISTANCE'] } : {}),
      }),
      signal: AbortSignal.timeout(6000),
    })
    void countRoutingCall('google', 'itineraire', !res.ok)
    if (!res.ok) throw new Error(`Google Routes ${res.status}`)
    const j = await res.json()
    const routes = ((j.routes || []) as any[]).filter(x => x?.distanceMeters != null)
    // Google ne renvoie pas toujours un 2e trajet (quand son trajet habituel est déjà le plus court) : on garde le plus
    // court de ce qu'il renvoie.
    const r = court ? routes.reduce((m, x) => (x.distanceMeters < m.distanceMeters ? x : m), routes[0]) : routes[0]
    if (!r) return null
    const durSec = parseInt(String(r.duration || '0s').replace('s', '')) || 0
    return { minutes: Math.max(1, Math.round(durSec / 60)), km: Math.round(r.distanceMeters / 100) / 10, approx: false }
  } catch (e: any) {
    console.warn('[routing] google fallback KO:', e?.message)
    return null
  }
}

function haversineKm(a: Coord, b: Coord): number {
  const R = 6371, toRad = (x: number) => (x * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

// Repli : distance à vol d'oiseau × 1.3 (détour routier), ~70 km/h moyen.
function haversineRoute(a: Coord, b: Coord): RouteResult {
  const km = Math.round(haversineKm(a, b) * 1.3 * 10) / 10
  return { minutes: Math.max(1, Math.round((km / 70) * 60)), km, approx: true }
}

// Cache mémoire court : déduplique les paires répétées (réouvertures du picker,
// même dépôt→incident…) → moins d'appels ORS, respecte le quota gratuit.
const routeCache = new Map<string, { r: RouteResult; exp: number }>()
const CACHE_TTL_MS = 5 * 60 * 1000
// La préférence fait partie de la clé : « fastest » (ETA) et « shortest » (tarif)
// donnent des trajets différents pour la même paire → ne pas les confondre.
// 4 décimales (~11 m) : deux adresses distinctes ne partagent pas un trajet.
const cacheKey = (a: Coord, b: Coord, pref: string) =>
  `${pref}:${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}`

// Mémoire durable (table route_cache). Un trajet routier ne change pas d'un
// jour à l'autre ; on le garde 180 jours pour suivre travaux et déviations.
const STORED_TTL_MS = 180 * 24 * 3600 * 1000

async function readStoredRoute(key: string): Promise<RouteResult | null> {
  try {
    const { data } = await createAdminClient()
      .from('route_cache').select('km, minutes, created_at').eq('key', key).maybeSingle()
    if (!data) return null
    if (Date.now() - new Date(data.created_at).getTime() > STORED_TTL_MS) return null
    return { km: Number(data.km), minutes: Number(data.minutes), approx: false }
  } catch {
    return null
  }
}

async function storeRoute(key: string, pref: string, r: RouteResult, provider: 'ors' | 'google'): Promise<void> {
  if (r.approx) return
  try {
    await createAdminClient().from('route_cache').upsert({
      key, preference: pref, km: r.km, minutes: r.minutes, provider, created_at: new Date().toISOString(),
    }, { onConflict: 'key' })
  } catch { /* la mémoire est un bonus : un échec d'écriture ne bloque pas le calcul */ }
}

/**
 * Trajet routier 1→1 (temps min + distance km).
 * ORS d'abord (gratuit) ; après 2 échecs consécutifs → Google (précis) pendant
 * 3 min ; haversine seulement si Google échoue aussi.
 */
export async function getDrivingRoute(
  a: Coord,
  b: Coord,
  opts: { googleFallback?: boolean; preference?: 'fastest' | 'shortest' } = {},
): Promise<RouteResult> {
  // Préférence d'itinéraire :
  //   'fastest'  = le plus RAPIDE (comme le chauffeur/Waze) → ETA (le client
  //                doit attendre le moins longtemps).
  //   'shortest' = le plus COURT en distance → TARIFS/facturation (Olivier
  //                2026-08-13 : le prix se calcule sur le chemin le plus court).
  // Défaut = fastest (préserve l'ETA et la rétro-compat).
  const pref = opts.preference || 'fastest'
  const k = cacheKey(a, b, pref)
  const hit = routeCache.get(k)
  if (hit && hit.exp > Date.now()) return hit.r
  const cache = (r: RouteResult) => { routeCache.set(k, { r, exp: Date.now() + CACHE_TTL_MS }); if (routeCache.size > 2000) routeCache.clear(); return r }

  // 0) Mémoire durable : un trajet déjà calculé ne se paie plus jamais.
  const stored = await readStoredRoute(k)
  if (stored) { void countRoutingCall('memoire', 'itineraire'); return cache(stored) }

  // Affichage seul (ouverture de fiche) : aucun appel réseau. Le prix dira
  // « à calculer » et le bouton Calculer fera le calcul.
  const mode = routingMode()
  if (mode === 'cache') {
    markRoutePending()
    return { ...haversineRoute(a, b), pending: true }
  }

  // 1) ORS, sauf si le breaker est ouvert (2 échecs récents).
  const orsAllowed = ORS_KEY && Date.now() >= orsBreakerUntil
  if (orsAllowed) {
    try {
      const res = await fetch(`${ORS_BASE}/v2/directions/driving-car`, {
        method:  'POST',
        headers: { Authorization: ORS_KEY as string, 'Content-Type': 'application/json' },
        body:    JSON.stringify({ coordinates: [[a.lng, a.lat], [b.lng, b.lat]], preference: pref }),
        signal:  AbortSignal.timeout(2500),
      })
      const j = res.ok ? await res.json() : null
      const s = j?.routes?.[0]?.summary
      void countRoutingCall('ors', 'itineraire', !res.ok || !s)
      if (!res.ok) throw new Error(`ORS ${res.status}`)
      if (!s || s.distance == null) throw new Error('no route')
      orsFails = 0
      const r: RouteResult = { minutes: Math.max(1, Math.round(s.duration / 60)), km: Math.round(s.distance / 100) / 10, approx: false }
      await storeRoute(k, pref, r, 'ors')
      return cache(r)
    } catch (e: any) {
      orsFails++
      if (orsFails >= 2) { orsBreakerUntil = Date.now() + ORS_BREAKER_MS; orsFails = 0 }
      console.warn('[ors] échec, bascule Google:', e?.message)
    }
  }

  // 2) Google (payant) quand ORS lâche — seulement si l'appelant l'accepte
  //    (opt-in) ET si la requête vient d'un geste humain (mode 'paid').
  //    Un robot ou un écran qui s'affiche seul ne paie jamais Google.
  if (opts.googleFallback && mode === 'paid') {
    const g = await googleDrivingRoute(a, b, pref)
    if (g) {
      // Un trajet « le plus rapide » donné faute de mieux n'est jamais mémorisé comme « le plus court » : il resservirait
      // 180 jours aux tarifs (Olivier 02/12/2026, 10239541). Le prochain calcul retentera ORS.
      const { shortestOk, ...r } = g
      if (pref === 'fastest' || shortestOk) await storeRoute(k, pref, r, 'google')
      return cache(r)
    }
  }

  // 3) Dernier recours : estimation à vol d'oiseau.
  return haversineRoute(a, b)
}

/** Matrice N origines → 1 destination, en UNE requête. Repli haversine par point. */
export async function getDrivingMatrix(origins: Coord[], dest: Coord): Promise<RouteResult[]> {
  if (!ORS_KEY || origins.length === 0) return origins.map(o => haversineRoute(o, dest))
  try {
    const locations = [...origins.map(o => [o.lng, o.lat]), [dest.lng, dest.lat]]
    const destIdx = origins.length
    const res = await fetch(`${ORS_BASE}/v2/matrix/driving-car`, {
      method:  'POST',
      headers: { Authorization: ORS_KEY, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ locations, sources: origins.map((_, i) => i), destinations: [destIdx], metrics: ['duration', 'distance'] }),
      signal:  AbortSignal.timeout(10000),
    })
    void countRoutingCall('ors', 'matrice', !res.ok)
    if (!res.ok) throw new Error(`ORS matrix ${res.status}`)
    const j = await res.json()
    return origins.map((o, i) => {
      const dur = j.durations?.[i]?.[0], dist = j.distances?.[i]?.[0]
      if (dur == null || dist == null) return haversineRoute(o, dest)
      return { minutes: Math.max(1, Math.round(dur / 60)), km: Math.round(dist / 100) / 10, approx: false }
    })
  } catch (e: any) {
    console.warn('[ors] matrix fallback:', e?.message)
    return origins.map(o => haversineRoute(o, dest))
  }
}
