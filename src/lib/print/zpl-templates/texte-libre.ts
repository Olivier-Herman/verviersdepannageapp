// src/lib/print/zpl-templates/texte-libre.ts
//
// Étiquette « Texte libre » (Olivier 08/12/2026, après AXEL : « vas-y pour le texte libre ») : une ou deux lignes
// tapées dans Réglages › Étiquettes, le plus grand possible sur toute l'étiquette, comme SCRATCH et AXEL.
// Zebra ZD421, 8 dpmm, ~101×76 mm (812×609 points). La quantité est ajoutée à l'impression (^PQ).

export const TEXTE_LIBRE_MAX_LIGNES = 2
export const TEXTE_LIBRE_MAX_CARACTERES = 20

export interface TexteLibreData { lignes: string[] }

/** Nettoie la saisie : 1 ou 2 lignes non vides, 20 caractères chacune, sans caractères de commande de l'imprimante. */
export function lignesTexteLibre(texte: string): string[] {
  return String(texte || '').split(/\r?\n/)
    .map(l => l.replace(/[\^~\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TEXTE_LIBRE_MAX_CARACTERES))
    .filter(Boolean).slice(0, TEXTE_LIBRE_MAX_LIGNES)
}

/** Taille de police pour qu'une ligne de n caractères tienne sur la largeur (même rapport que SCRATCH : 7 lettres en 140). */
export function tailleTexteLibre(n: number, nbLignes: number): { hauteur: number; largeur: number } {
  const hauteurMax = nbLignes > 1 ? 250 : 340
  const largeur = Math.max(40, Math.min(Math.round(hauteurMax * 0.56), Math.floor(760 / (Math.max(1, n) * 0.8))))
  const hauteur = Math.min(hauteurMax, Math.round(largeur * 1.8))
  return { hauteur, largeur }
}

export function buildTexteLibreLabelZPL(d: TexteLibreData): string {
  const lignes = (d?.lignes || []).filter(Boolean).slice(0, TEXTE_LIBRE_MAX_LIGNES)
  if (!lignes.length) throw new Error('Tape le texte à imprimer.')
  const tailles = lignes.map(l => tailleTexteLibre(l.length, lignes.length))
  const total = tailles.reduce((t, x) => t + x.hauteur, 0) + (lignes.length - 1) * 30
  let y = Math.max(10, Math.round((609 - total) / 2))
  const champs = lignes.map((l, i) => {
    const { hauteur, largeur } = tailles[i]
    const out = `^FO10,${y}\n^A0N,${hauteur},${largeur}\n^FB792,1,0,C,0\n^FD${l}^FS`
    y += hauteur + 30
    return out
  }).join('\n')
  return `^XA\n^CI28\n^PW812\n^LL609\n^LH0,0\n^PR2\n~SD30\n${champs}\n^XZ`
}
