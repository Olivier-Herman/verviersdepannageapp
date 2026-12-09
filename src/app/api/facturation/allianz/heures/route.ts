// GET /api/facturation/allianz/heures?missionId=…&receivedIso=…
//
// Olivier 09/12/2026 : avant de clôturer une mission Allianz, le bureau voit les trois heures qui partiront
// (en route, sur place, fin), leur origine (pointé, GPS, calculé, inventé) et les alertes. Rien n'est envoyé.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { sessionAccess }     from '@/lib/access'
import { createAdminClient } from '@/lib/supabase'
import { resolveClosureTimes } from '@/lib/allianz/closure'
import { lirePointagesCloture } from '@/lib/allianz/heures-reelles'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!sessionAccess(session, { modules: ['facturation'] }).ok) return NextResponse.json({ error: 'Accès réservé à la facturation.' }, { status: 403 })
  const u = new URL(req.url)
  const missionId = String(u.searchParams.get('missionId') || '').trim()
  if (!missionId) return NextResponse.json({ error: 'missionId requis' }, { status: 400 })
  const real = await lirePointagesCloture(createAdminClient(), missionId)
  if (!real) return NextResponse.json({ error: 'Fiche introuvable' }, { status: 404 })
  const receivedIso = String(u.searchParams.get('receivedIso') || '').trim() || new Date().toISOString()
  return NextResponse.json({ ok: true, ...resolveClosureTimes(receivedIso, real) })
}
