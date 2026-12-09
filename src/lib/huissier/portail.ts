// src/lib/huissier/portail.ts — portail des saisies d'huissier (Olivier 09/12/2026).
//
// « Il faut une page pour qu'Axel ait accès en permanence à la liste et aux statuts et qu'il puisse attribuer un
// chauffeur. » Axel n'utilise pas l'app sur son téléphone : il reçoit un lien direct, sans connexion, permanent.
// Le jeton du lien est la clé (comme le portail police) : il vit dans app_settings (clé portail_huissier) et se
// change en un coup si le lien fuit. Réglage (texte JSON) :
//   { "token": "<aléatoire>", "actor_user_id": "<uuid de l'utilisateur au nom de qui on attribue>",
//     "sources": ["huissier"], "titre": "Saisies huissier — Maître Namur", "note": "Saisie Maître Namur",
//     "destination": { "label": "…", "address": "…", "lat": …, "lng": … } }   ← où l'on ramène les véhicules
// Le client facturé vient du catalogue des sources (default_billed_to_*), la facturation y est coupée (skip_facturation).

import crypto from 'crypto'

export const CLE_REGLAGE = 'portail_huissier'

export interface ReglagePortail { token: string; actor_user_id: string | null; sources: string[]; titre: string; note: string; destination: { label?: string; address?: string; lat?: number; lng?: number } | null }

export async function lireReglagePortail(sb: any): Promise<ReglagePortail | null> {
  const { data } = await sb.from('app_settings').select('value').eq('key', CLE_REGLAGE).maybeSingle()
  if (!data?.value) return null
  let v: any = data.value
  try { if (typeof v === 'string') v = JSON.parse(v) } catch { return null }
  if (!v?.token || String(v.token).length < 24) return null
  return {
    token: String(v.token),
    actor_user_id: v.actor_user_id ? String(v.actor_user_id) : null,
    sources: Array.isArray(v.sources) && v.sources.length ? v.sources.map(String) : ['huissier'],
    titre: String(v.titre || 'Saisies huissier'),
    note: String(v.note || 'Saisie huissier'),
    destination: v.destination && typeof v.destination === 'object' ? v.destination : null,
  }
}

/** Le réglage si le jeton est le bon (comparaison à temps constant), sinon null. */
export async function verifierJeton(sb: any, token: string): Promise<ReglagePortail | null> {
  const r = await lireReglagePortail(sb)
  if (!r || !token) return null
  const a = Buffer.from(r.token), b = Buffer.from(String(token))
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  return r
}

export const nouveauJeton = () => crypto.randomBytes(24).toString('base64url')

// Statuts où l'on peut encore (ré)attribuer : rien n'a commencé sur la route.
export const ATTRIBUABLE = ['new', 'dispatching', 'assigned', 'accepted']

export function etape(m: any): { cle: string; libelle: string } {
  switch (m.status) {
    case 'new': case 'dispatching': return { cle: 'a_attribuer', libelle: 'À attribuer' }
    case 'assigned':   return { cle: 'attribuee', libelle: 'Attribuée, pas encore acceptée' }
    case 'accepted':   return { cle: 'acceptee', libelle: 'Acceptée par le chauffeur' }
    case 'in_progress': return m.loaded_at ? { cle: 'chargee', libelle: 'Chargée' }
      : m.on_site_at ? { cle: 'sur_place', libelle: 'Sur place' }
      : { cle: 'en_route', libelle: 'En route' }
    case 'delivering': return { cle: 'chargee', libelle: 'Chargée, en route vers le dépôt' }
    case 'parked':     return { cle: 'au_parc', libelle: 'Au parc' }
    case 'to_invoice': case 'completed': return { cle: 'terminee', libelle: 'Terminée' }
    default:           return { cle: 'autre', libelle: String(m.status || '—') }
  }
}

export async function chargerPortail(sb: any, r: ReglagePortail) {
  const depuis = new Date(Date.now() - 60 * 864e5).toISOString()
  const { data: ms } = await sb.from('incoming_missions')
    .select('id, mission_number, status, vehicle_plate, vehicle_brand, vehicle_model, vehicle_vin, incident_address, incident_city, client_name, client_phone, destination_address, remarks_general, assigned_to, assigned_at, on_way_at, on_site_at, loaded_at, parked_at, completed_at, created_at, updated_at')
    .in('source', r.sources).eq('dossier_leg', false)
    .in('status', ['new', 'dispatching', 'assigned', 'accepted', 'in_progress', 'delivering', 'parked', 'to_invoice', 'completed'])
    .order('created_at')
  // Terminées depuis plus de 60 jours : hors liste.
  const missions = (ms || []).filter((m: any) => !['to_invoice', 'completed'].includes(m.status) || (m.completed_at || m.updated_at) >= depuis)
  const { data: chauffeurs } = await sb.from('users').select('id, name')
    .or('role.eq.driver,roles.cs.{driver}').eq('active', true).order('name')
  const noms = new Map<string, string>((chauffeurs || []).map((c: any) => [c.id, c.name]))
  const ids = missions.map((m: any) => m.assigned_to).filter((id: string | null) => id && !noms.has(id))
  if (ids.length) {
    const { data: autres } = await sb.from('users').select('id, name').in('id', ids)
    for (const u of autres || []) noms.set(u.id, u.name)
  }
  return {
    titre: r.titre,
    chauffeurs: (chauffeurs || []).map((c: any) => ({ id: c.id, nom: c.name })),
    vehicules: missions.map((m: any) => ({
      id: m.id, numero: m.mission_number, plaque: m.vehicle_plate, marque: m.vehicle_brand, modele: m.vehicle_model, chassis: m.vehicle_vin,
      lieu: [m.incident_address, m.incident_city].filter(Boolean).join(', '), contact: m.client_name, telephone: m.client_phone,
      destination: m.destination_address, remarque: m.remarks_general,
      etape: etape(m), attribuable: ATTRIBUABLE.includes(m.status),
      chauffeur: m.assigned_to ? { id: m.assigned_to, nom: noms.get(m.assigned_to) || 'Chauffeur' } : null,
      heures: { attribuee: m.assigned_at, en_route: m.on_way_at, sur_place: m.on_site_at, chargee: m.loaded_at, au_parc: m.parked_at, terminee: m.completed_at },
    })),
  }
}

export interface NouveauVehicule {
  plaque?: string; chassis?: string; marque?: string; modele?: string; moto?: boolean
  lieu?: string; depanneur?: string; telephone?: string; remarque?: string
}

const propre = (v: any, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max)

/** Ajoute un véhicule à enlever : même création que le Dispatch (appel interne), au nom de l'utilisateur du portail. */
export async function ajouterVehicule(sb: any, r: ReglagePortail, n: NouveauVehicule): Promise<{ ok: true; id: string } | { ok: false; erreur: string }> {
  const plaque = propre(n.plaque, 20).toUpperCase().replace(/[\s.-]/g, '')
  const chassis = propre(n.chassis, 20).toUpperCase().replace(/\s/g, '')
  const lieu = propre(n.lieu, 300)
  if (!plaque && !chassis) return { ok: false, erreur: 'Indiquez la plaque ou le numéro de châssis.' }
  if (!lieu) return { ok: false, erreur: 'Indiquez où se trouve le véhicule.' }

  // Déjà dans la liste (même plaque ou même châssis) : on ne crée pas de doublon.
  const ou = [plaque && `vehicle_plate.eq.${plaque}`, chassis && `vehicle_vin.eq.${chassis}`].filter(Boolean).join(',')
  const { data: deja } = await sb.from('incoming_missions').select('id').in('source', r.sources).eq('dossier_leg', false)
    .not('status', 'in', '(cancelled,ignored)').or(ou).limit(1)
  if (deja?.length) return { ok: false, erreur: 'Ce véhicule est déjà dans la liste.' }

  const source = r.sources[0]
  const { data: cat } = await sb.from('mission_source_catalog').select('default_billed_to_id, default_billed_to_name').eq('key', source).maybeSingle()
  // Adresse « rue n°, CP Commune » : la commune est ce qui suit le code postal.
  const cp = lieu.match(/\b(\d{4})\s+([^,]+)$/)
  // Olivier 09/12/2026 : on ne reprend pas les dates de l'huissier (la fiche est datée du jour) ; une note
  // « Saisie Maître Namur » (réglage note) en tête des remarques.
  const remarques = [
    r.note,
    propre(n.depanneur, 120) ? `Gardé chez ${propre(n.depanneur, 120)}` : '',
    propre(n.remarque, 500),
  ].filter(Boolean).join(' · ')
  const body = {
    actor_user_id: r.actor_user_id,
    source, mission_type: 'REM',
    billed_to_id: cat?.default_billed_to_id || null, billed_to_name: cat?.default_billed_to_name || null,
    assisted_name: propre(n.depanneur, 120) || null, assisted_phone: propre(n.telephone, 40) || null,
    vehicle_plate: plaque || null, vehicle_vin: chassis || null,
    vehicle_brand: propre(n.marque, 60) || null, vehicle_model: propre(n.modele, 80) || null,
    vehicle_class: n.moto ? 'moto' : 'car',
    destinations: [
      { label: propre(n.depanneur, 120) || 'Lieu d’entreposage', address: lieu, city: cp ? cp[2].trim() : null },
      ...(r.destination ? [r.destination] : []),
    ],
    remarks_general: remarques || null,
  }
  const baseUrl = process.env.NEXTAUTH_URL || 'https://app.verviersdepannage.com'
  const res = await fetch(`${baseUrl}/api/missions/create`, {
    method: 'POST', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'x-internal-secret': process.env.NEXTAUTH_SECRET || '' },
    body: JSON.stringify(body),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok || !j.mission_id) return { ok: false, erreur: j.error ? `Ajout impossible : ${j.error}` : 'Ajout impossible, réessayez.' }
  return { ok: true, id: j.mission_id }
}
