// src/lib/text/caracteres-interdits.ts — caractères que Postgres refuse dans un texte / un JSON (« unsupported Unicode
// escape sequence ») : le caractère nul U+0000 et les demi-caractères UTF-16 isolés. Depuis le 05/12/2026, des mails
// en contenaient : l'enregistrement de la fiche échouait (et sa relance aussi), la fiche d'attente était jetée comme
// orpheline et le mail ne devenait jamais une mission (9 le 08/12). On nettoie tout texte avant de l'enregistrer.
const INTERDITS = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export function texteSansInterdits(s: string): string {
  return s.replace(INTERDITS, '')
}

/** Nettoie récursivement toutes les chaînes d'un objet (copie). Les autres valeurs sont gardées telles quelles. */
export function sansInterdits<T>(v: T): T {
  if (typeof v === 'string') return texteSansInterdits(v) as any
  if (Array.isArray(v)) return v.map(sansInterdits) as any
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const o: any = {}
    for (const [k, x] of Object.entries(v as any)) o[k] = sansInterdits(x)
    return o
  }
  return v
}
