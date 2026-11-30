// Tuiles d'accueil cachées pour un compte (réglage « accueil_fonctions_masquees », entrées « idCompte=idTuile »).
// Olivier 30/11/2026 : Momo n'a pas besoin de Relevé sans étiquette, Faire un check camion ni Véhicule apporté.
import { getBusinessList } from '@/lib/settings/business'

export async function fonctionsMasquees(userId: string | undefined | null): Promise<string[]> {
  if (!userId) return []
  const liste = await getBusinessList('accueil_fonctions_masquees').catch(() => [] as string[])
  return liste.map(e => e.split('=')).filter(([u, t]) => u === userId && !!t).map(([, t]) => t)
}
