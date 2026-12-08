// src/lib/mail-lien.ts
//
// Lien vers l'ouvreur de mail (/api/mail/ouvrir), utilisable côté navigateur : aucun accès serveur ici.
// L'ouvreur retrouve le mail même déplacé ou classé (Olivier 03/12/2026). Voir src/lib/mail-ouvrir.ts.

export function lienOuvrirMail(opts: { internetMessageId?: string | null; id?: string | null; boite?: string | null }): string {
  const p = new URLSearchParams()
  if (opts.internetMessageId) p.set('imid', opts.internetMessageId)
  if (opts.id) p.set('id', opts.id)
  if (opts.boite) p.set('boite', opts.boite)
  return `/api/mail/ouvrir?${p.toString()}`
}
