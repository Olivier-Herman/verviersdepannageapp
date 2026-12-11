// GET /api/obligations — écrans à compléter à l'ouverture de l'app (code de signature, documents).
import { NextResponse }     from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions }      from '@/lib/auth'
import { obligationsPour }  from '@/lib/obligations/ouverture'

export const dynamic = 'force-dynamic'

export async function GET() {
  const session = await getServerSession(authOptions)
  const id = (session?.user as any)?.id
  if (!id) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  try {
    return NextResponse.json(await obligationsPour(id))
  } catch (e: any) {
    // Jamais bloquant : en cas d'erreur, l'app s'ouvre normalement.
    return NextResponse.json({ code: false, documents: null, en_mission: false, erreur: e?.message || String(e) })
  }
}
