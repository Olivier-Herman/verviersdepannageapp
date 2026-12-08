// Cellule du parc « prison » (sans accès à la base : utilisable par l'écran).
export interface CelluleParc {
  id: string
  plaque: string | null
  nom: string
  etat: 'retenu' | 'libre'
  raison: string
  source: string
  place: string | null
  nuits: number
  remarque: string | null
  du: boolean
  montant: number | null
}
