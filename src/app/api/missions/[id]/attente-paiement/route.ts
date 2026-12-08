// POST /api/missions/[id]/attente-paiement { attendre: boolean } — relivraison en attente du paiement du client
// (Olivier 08/12/2026). attendre=true : hors de « à attribuer » ; attendre=false : « Paiement reçu », à attribuer.
import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { mettreEnAttentePaiement, leverAttentePaiement } from '@/lib/missions/attente-paiement'

export const dynamic = 'force-dynamic'
const ROLES = ['dispatcher', 'admin', 'superadmin']

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  const u = session?.user as any
  if (!u?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const roles: string[] = Array.isArray(u.roles) ? u.roles : (u.role ? [u.role] : [])
  if (!roles.some(r => ROLES.includes(r)) && !ROLES.includes(u.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  const sb = createAdminClient()
  const actor = { id: u.id as string, name: (u.name as string) || 'Dispatch' }
  try {
    const r = b.attendre ? await mettreEnAttentePaiement(sb, params.id, actor) : await leverAttentePaiement(sb, params.id, actor, 'manuel')
    return NextResponse.json({ ok: true, ...r })
  } catch (e: any) { return NextResponse.json({ error: e?.message || String(e) }, { status: 400 }) }
}
