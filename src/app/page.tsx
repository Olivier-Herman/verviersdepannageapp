import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { isPreviewOn } from '@/lib/feature-flags'

export const dynamic = 'force-dynamic'

const ROLES_BUREAU = ['admin', 'superadmin', 'dispatcher', 'facturation', 'fourriere']

// Point d'arrivée de l'app (ouverture de l'app mobile et retour de connexion).
// Espace chauffeur revu (Olivier 29/11/2026) : un chauffeur arrive directement sur « Mes missions ».
// Pour l'instant seulement les pilotes de `chauffeur_v2` ; les autres arrivent sur le tableau de bord comme avant.
// Le tableau de bord reste accessible par le menu.
export default async function Home() {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')
  const u = session.user as any
  const roles: string[] = [u.role, ...(Array.isArray(u.roles) ? u.roles : [])].filter(Boolean)
  const chauffeurSeul = u.role === 'driver' || (roles.includes('driver') && !roles.some(r => ROLES_BUREAU.includes(r)))
  if (chauffeurSeul && await isPreviewOn('chauffeur_v2', u.role, u.id)) redirect('/mission')
  redirect('/dashboard')
}
