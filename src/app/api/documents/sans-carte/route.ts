// POST /api/documents/sans-carte — le chauffeur indique qu'il n'a pas de carte de conducteur (tachygraphe).
// Le bureau est prévenu une seule fois, par mail et par notification au dispatch, pour faire le nécessaire.
// Pas de carte = document périmé (Olivier 11/12/2026) : le chauffeur doit l'avoir sur lui pour rouler, même dans
// les 100 km du dépôt où il ne l'introduit pas dans le tachygraphe. L'app continue donc à la lui demander.
import { NextResponse }              from 'next/server'
import { getServerSession }          from 'next-auth'
import { authOptions }               from '@/lib/auth'
import { createAdminClient }         from '@/lib/supabase'
import { sendEmail }                 from '@/lib/emails'
import { sendNotificationToRoles }   from '@/lib/notifications/send'
import { getBusinessList }           from '@/lib/settings/business'

export const dynamic = 'force-dynamic'

export async function POST() {
  const session = await getServerSession(authOptions)
  const userId = (session?.user as any)?.id
  if (!userId) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  const sb = createAdminClient()
  const { data: avant } = await sb.from('driver_documents').select('absent').eq('user_id', userId).eq('doc_type', 'driver_card').maybeSingle()
  const { error } = await sb.from('driver_documents').upsert({
    user_id: userId, doc_type: 'driver_card', absent: true, expires_at: null, file_url: '', file_url_verso: null,
    numero: null, lecture: null, updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,doc_type' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (avant?.absent) return NextResponse.json({ ok: true })

  const nom = (session?.user as any)?.name || 'Un chauffeur'
  const texte = `${nom} a indiqué qu'il n'a pas de carte de conducteur (tachygraphe). Il doit l'avoir sur lui pour rouler, même dans les 100 km du dépôt où il ne l'introduit pas : à régler avec lui.`
  const erreurs: string[] = []
  try {
    const a = await getBusinessList('documents_echeance_destinataires')
    await sendEmail(a[0], `Pas de carte de conducteur — ${nom}`,
      `<div style="font-family:Arial,sans-serif;max-width:600px;color:#1f2937"><h2 style="color:#b91c1c;margin:0 0 12px">Chauffeur sans carte de conducteur</h2><p>${texte}</p><p style="color:#6b7280;font-size:13px">Une fois la carte reçue, il la photographie dans l'app : Mes documents, « Mettre à jour avec des photos ».</p></div>`,
      undefined, a.slice(1))
  } catch (e: any) { erreurs.push(`mail : ${e?.message || e}`) }
  try {
    await sendNotificationToRoles(['dispatcher', 'superadmin'], 'chauffeur_sans_carte_tachygraphe', {
      title: `Pas de carte de conducteur — ${nom}`, body: texte, action_url: '/admin/documents', data: { user_id: userId },
    })
  } catch (e: any) { erreurs.push(`notification : ${e?.message || e}`) }
  if (erreurs.length) console.error('[documents/sans-carte]', erreurs.join(' · '))
  return NextResponse.json({ ok: true, prevenu: erreurs.length < 2 })
}
