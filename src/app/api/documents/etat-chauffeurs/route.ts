// GET /api/documents/etat-chauffeurs — état des documents de chaque chauffeur, pour le Dispatch (11/12/2026).
import { NextResponse }              from 'next/server'
import { getServerSession }          from 'next-auth'
import { authOptions }               from '@/lib/auth'
import { sessionAccess }             from '@/lib/access'
import { etatDocumentsChauffeurs }   from '@/lib/documents/etat-chauffeurs'

export const dynamic = 'force-dynamic'

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!sessionAccess(session, { roles: ['admin', 'superadmin', 'dispatcher'] }).ok) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 })
  try { return NextResponse.json(await etatDocumentsChauffeurs()) }
  catch (e: any) { return NextResponse.json({ error: e?.message || String(e) }, { status: 500 }) }
}
