// GET /api/documents/mon-etat — état des documents du chauffeur connecté, pour son alerte d'accueil (11/12/2026).
import { NextResponse }              from 'next/server'
import { getServerSession }          from 'next-auth'
import { authOptions }               from '@/lib/auth'
import { etatDocumentsChauffeurs }   from '@/lib/documents/etat-chauffeurs'

export const dynamic = 'force-dynamic'

export async function GET() {
  const session = await getServerSession(authOptions)
  const id = (session?.user as any)?.id
  if (!id) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  try { return NextResponse.json((await etatDocumentsChauffeurs([id]))[id] || null) }
  catch { return NextResponse.json(null) }
}
