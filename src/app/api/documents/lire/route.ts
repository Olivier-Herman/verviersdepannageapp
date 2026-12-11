// POST /api/documents/lire — lit les dates d'une carte du chauffeur sur ses deux photos (recto, verso).
// Rien n'est enregistré ici : le chauffeur relit et corrige, puis valide (/api/documents/enregistrer).
import { NextRequest, NextResponse } from 'next/server'
import { getServerSession }          from 'next-auth'
import { authOptions }               from '@/lib/auth'
import sharp                         from 'sharp'
import { lireCarte, type Carte }     from '@/lib/documents/lecture-cartes'
import { withAiContext }             from '@/lib/ai/usage'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const CARTES: Carte[] = ['id_card', 'driving_license', 'driver_card']

async function image(url: string) {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
  if (!base || !url.startsWith(base)) throw new Error('Photo inconnue')
  const r = await fetch(url, { cache: 'no-store' })
  if (!r.ok) throw new Error('Photo introuvable')
  const buf = await sharp(Buffer.from(await r.arrayBuffer())).rotate().resize({ width: 1600, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer()
  return { base64: buf.toString('base64'), mimeType: 'image/jpeg' }
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!(session?.user as any)?.id) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  const { carte, recto, verso } = await req.json().catch(() => ({}))
  if (!CARTES.includes(carte) || !recto || !verso) return NextResponse.json({ error: 'Il faut la photo du recto et celle du verso.' }, { status: 400 })
  try {
    const images = [await image(recto), await image(verso)]
    const lecture = await withAiContext({ declencheur: 'documents:lire' }, () => lireCarte(carte, images))
    return NextResponse.json(lecture)
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Lecture impossible' }, { status: 500 })
  }
}
