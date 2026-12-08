// Types et libellés de l'accueil du bureau revu, sans accès à la base (utilisables par l'écran).
export const ETAPES_ROUTE = ['Assignée', 'Acceptée', 'En route', 'Sur place', 'Chargé', 'Livraison'] as const

export interface MissionRoute {
  id: string; plaque: string | null; vehicule: string | null; ville: string | null
  chauffeur: string | null; source: string; couleur: string | null; etape: number; depuis: string | null
}
export interface AccueilBureau {
  enRoute: MissionRoute[]
  aAttribuer: { id: string; titre: string; detail: string }[]
  retenus: number; libres: number; aFacturer: number; aAttribuerNb: number
}

