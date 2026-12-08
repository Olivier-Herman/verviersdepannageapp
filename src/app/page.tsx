import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'

export const dynamic = 'force-dynamic'

// Point d'arrivée de l'app (ouverture de l'app mobile et retour de connexion) : le tableau de bord.
// Pour un chauffeur de l'espace revu, le tableau de bord EST le menu de jeu (Olivier 29/11/2026 : « c'est le dashboard
// qu'on adapte ») ; le passage direct sur « Mes missions » du midi est donc retiré.
export default async function Home() {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')
  redirect('/dashboard')
}
