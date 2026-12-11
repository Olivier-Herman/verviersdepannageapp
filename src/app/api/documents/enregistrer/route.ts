// POST /api/documents/enregistrer — enregistre une carte relue par le chauffeur.
// Le permis renseigne trois échéances suivies séparément : le permis (4b), la sélection médicale (colonne 11)
// et le CAP (code 95, colonne 12). Les alertes d'échéance repartent de zéro pour chaque date renouvelée.
import { NextRequest, NextResponse } from 'next/server'
import { getServerSession }          from 'next-auth'
import { authOptions }               from '@/lib/auth'
import { createAdminClient }         from '@/lib/supabase'
import { CARTES }                    from '@/lib/obligations/ouverture'

export const dynamic = 'force-dynamic'

const ISO = /^\d{4}-\d{2}-\d{2}$/

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const userId = (session?.user as any)?.id
  if (!userId) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const { carte, recto, verso, dates, categories, numero, lecture } = body || {}
  const types = (CARTES as any)[carte] as string[] | undefined
  if (!types) return NextResponse.json({ error: 'Carte inconnue' }, { status: 400 })
  if (!recto || !verso) return NextResponse.json({ error: 'Il faut la photo du recto et celle du verso.' }, { status: 400 })
  for (const t of types) {
    if (!dates?.[t] || !ISO.test(dates[t])) return NextResponse.json({ error: 'Une date manque : complète-la avant de valider.', champ: t }, { status: 400 })
  }

  const sb = createAdminClient()
  const maintenant = new Date().toISOString()
  const { data: avant } = await sb.from('driver_documents').select('doc_type, expires_at').eq('user_id', userId).in('doc_type', types)
  const ancien = new Map((avant || []).map((d: any) => [d.doc_type, d.expires_at]))
  const lignes = types.map(t => ({
    user_id: userId, doc_type: t, expires_at: dates[t], file_url: recto, file_url_verso: verso,
    numero: numero || null, categories: carte === 'driving_license' && Array.isArray(categories) ? categories : null,
    lecture: lecture || null, updated_at: maintenant, absent: false,
    // Nouvelle date = nouvelles alertes ; même date (simple nouvelle photo) = on ne renvoie pas les alertes déjà parties.
    ...(ancien.get(t) !== dates[t] ? { alert_6m_sent: false, alert_3m_sent: false, alert_1m_sent: false } : {}),
  }))
  const { error } = await sb.from('driver_documents').upsert(lignes, { onConflict: 'user_id,doc_type' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
