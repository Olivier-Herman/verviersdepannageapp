// GET /api/missions/[id]/levee-saisie/document → la levée de saisie de la fiche, affichée dans le navigateur (pas téléchargée).
// Sert la visionneuse du panneau Saisie, comme pour le réquisitoire (Olivier 02/12/2026 : « pourquoi je n'ai pas le
// visionneur sur la levée de saisie ? »). Document saisi sur la fiche ou rattaché depuis un mail : espace « mission-remarks ».
import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sb = createAdminClient()
  const { data: m } = await sb.from('incoming_missions').select('levee_saisie_doc_path').eq('id', params.id).maybeSingle()
  const path = (m as any)?.levee_saisie_doc_path as string | null
  if (!path) return NextResponse.json({ error: 'Aucun document de levée sur cette fiche' }, { status: 404 })
  const { data: signed, error } = await sb.storage.from('mission-remarks').createSignedUrl(path, 300)
  if (error || !signed) return NextResponse.json({ error: 'Document introuvable' }, { status: 404 })
  return NextResponse.redirect(signed.signedUrl)
}
