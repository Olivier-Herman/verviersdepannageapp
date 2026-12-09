// src/app/api/huissier/[token]/route.ts — portail des saisies d'huissier (Olivier 09/12/2026).
//
// PUBLIC : le jeton du lien EST l'autorisation (cf src/lib/huissier/portail.ts).
//   GET  → { titre, chauffeurs, vehicules }
//   POST { mission_id, driver_id | null } → attribue (ou retire) le chauffeur, exactement comme le Dispatch
//        (même route, au nom de l'utilisateur du portail : statut, notification au chauffeur, journal de la fiche).
//   POST { action: 'ajouter', vehicule: {…} } → ajoute un véhicule à enlever (même création que le Dispatch).

import { NextResponse }      from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { verifierJeton, chargerPortail, ajouterVehicule, ATTRIBUABLE } from '@/lib/huissier/portail'

export const dynamic = 'force-dynamic'

const refus = () => NextResponse.json({ error: 'Lien non valable. Demandez un nouveau lien à Verviers Dépannage.' }, { status: 403 })

export async function GET(_req: Request, { params }: { params: { token: string } }) {
  const sb = createAdminClient()
  const r = await verifierJeton(sb, params.token)
  if (!r) return refus()
  return NextResponse.json(await chargerPortail(sb, r), { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: Request, { params }: { params: { token: string } }) {
  const sb = createAdminClient()
  const r = await verifierJeton(sb, params.token)
  if (!r) return refus()
  const body = await req.json().catch(() => ({}))
  if (body.action === 'ajouter') {
    const a = await ajouterVehicule(sb, r, body.vehicule || {})
    if (!a.ok) return NextResponse.json({ error: a.erreur }, { status: 400 })
    return NextResponse.json({ ok: true, ajoute: a.id, ...(await chargerPortail(sb, r)) })
  }
  const missionId = String(body.mission_id || '')
  const driverId = body.driver_id ? String(body.driver_id) : null
  if (!missionId) return NextResponse.json({ error: 'Véhicule manquant' }, { status: 400 })

  // Le jeton ne donne accès qu'aux fiches de ses sources, et seulement tant que rien n'a commencé.
  const { data: m } = await sb.from('incoming_missions').select('id, source, status, dossier_leg').eq('id', missionId).maybeSingle()
  if (!m || m.dossier_leg || !r.sources.includes(m.source)) return NextResponse.json({ error: 'Véhicule introuvable' }, { status: 404 })
  if (!ATTRIBUABLE.includes(m.status)) return NextResponse.json({ error: 'Le chauffeur est déjà en route : pour changer, appelez le dispatch.' }, { status: 409 })
  if (driverId) {
    const { data: d } = await sb.from('users').select('id, active, role, roles').eq('id', driverId).maybeSingle()
    const estChauffeur = d && d.active !== false && (d.role === 'driver' || (Array.isArray(d.roles) && d.roles.includes('driver')))
    if (!estChauffeur) return NextResponse.json({ error: 'Chauffeur introuvable' }, { status: 400 })
  }

  const baseUrl = process.env.NEXTAUTH_URL || 'https://app.verviersdepannage.com'
  const res = await fetch(`${baseUrl}/api/missions/assign`, {
    method: 'POST', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'x-internal-secret': process.env.NEXTAUTH_SECRET || '' },
    body: JSON.stringify({ mission_id: missionId, driver_id: driverId, actor_user_id: r.actor_user_id }),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok || !j.ok) return NextResponse.json({ error: j.error || 'Attribution impossible, réessayez.' }, { status: res.status >= 400 ? res.status : 502 })
  return NextResponse.json({ ok: true, ...(await chargerPortail(sb, r)) })
}
