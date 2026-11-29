// /api/users/me/espace — espace chauffeur (Olivier 29/11/2026, chantier « Vice »).
// chauffeur : la personne voit l'app comme un chauffeur (chauffeur seul, ou mode Chauffeur du bouton Chauffeur / Dispatch).
// pilote : la personne essaie les nouveautés de l'espace chauffeur (préversion `chauffeur_v2` : Franck, Olivier Herman, Mobi).
// Lecture seule : ne change rien, sert à poser le style et à montrer ou non les nouveautés.
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { readWorkMode } from '@/lib/work-mode'
import { isPreviewOn } from '@/lib/feature-flags'

export const dynamic = 'force-dynamic'

const ROLES_BUREAU = ['admin', 'superadmin', 'dispatcher', 'facturation', 'fourriere']

export async function GET() {
  const session = await getServerSession(authOptions)
  const u = session?.user as any
  if (!u?.id) return NextResponse.json({ chauffeur: false, pilote: false, bureauVice: false })
  const roles: string[] = [u.role, ...(Array.isArray(u.roles) ? u.roles : [])].filter(Boolean)
  // Même définition que PwaNativeGuard : chauffeur sans casquette bureau.
  const chauffeurSeul = u.role === 'driver' || (roles.includes('driver') && !roles.some(r => ROLES_BUREAU.includes(r)))
  const [work, pilote, bureauVice] = await Promise.all([
    chauffeurSeul ? Promise.resolve({ available: false, mode: 'dispatch' as const }) : readWorkMode(u),
    isPreviewOn('chauffeur_v2', u.role, u.id),
    // Bureau revu en allure Vice (préversion bureau_v2 : Olivier Herman, Mobi, Jona — 29/11/2026).
    isPreviewOn('bureau_v2', u.role, u.id),
  ])
  return NextResponse.json({ chauffeur: chauffeurSeul || work.mode === 'chauffeur', pilote, bureauVice })
}
