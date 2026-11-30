// GET /api/missions/[id]/requisitoire/document → le réquisitoire de la fiche, affiché dans le navigateur (pas téléchargé).
// Sert la visionneuse du panneau Saisie (Olivier 30/11/2026 : « possible d'avoir accès au document dans une visionneuse ? »).
// Tous les chemins (fiche, mail, dépôt police, reprise) sont rangés dans l'espace « mission-remarks ».
import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sb = createAdminClient()
  const { data: m } = await sb.from('incoming_missions').select('requisitoire_doc_path').eq('id', params.id).maybeSingle()
  const path = (m as any)?.requisitoire_doc_path as string | null
  if (!path) return NextResponse.json({ error: 'Aucun document de réquisitoire sur cette fiche' }, { status: 404 })
  const { data: signed, error } = await sb.storage.from('mission-remarks').createSignedUrl(path, 300)
  if (error || !signed) return NextResponse.json({ error: 'Document introuvable' }, { status: 404 })
  return NextResponse.redirect(signed.signedUrl)
}
