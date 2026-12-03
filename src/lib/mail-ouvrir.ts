// src/lib/mail-ouvrir.ts
//
// Ouvrir un mail OÙ QU'IL SOIT (Olivier 03/12/2026 : « il faut absolument qu'on puisse ouvrir le mail
// quel que soit l'emplacement où il se trouve et s'il bouge »).
//
// Outlook change l'identifiant d'un mail (et donc son lien) dès qu'on le range dans un autre dossier :
// un lien enregistré la veille mène à « Ce message a peut-être été déplacé ou supprimé ». On ne garde
// donc plus le lien : on garde l'identifiant de MESSAGE (internetMessageId, posé par l'expéditeur,
// identique dans tous les dossiers et toutes les boîtes) et on retrouve le mail au moment du clic.

import { getAppOnlyToken, SEARCH_MAILBOXES } from '@/lib/graph-mail-search'

const G = 'https://graph.microsoft.com/v1.0'

export interface MailRetrouve { mailbox: string; id: string; webLink: string; subject: string | null }

/** Boîte par adresse ou par libellé (« Info », « Fourrière »…). */
export function boiteMail(v?: string | null): string | null {
  if (!v) return null
  const s = String(v).trim().toLowerCase()
  const b = SEARCH_MAILBOXES.find(x => x.email.toLowerCase() === s || x.label.toLowerCase() === s)
  return b ? b.email : null
}

async function graph(path: string): Promise<Response> {
  let tok = await getAppOnlyToken()
  let r = await fetch(`${G}${path}`, { headers: { Authorization: `Bearer ${tok}` }, cache: 'no-store' })
  if (r.status === 401) {
    tok = await getAppOnlyToken(true)
    r = await fetch(`${G}${path}`, { headers: { Authorization: `Bearer ${tok}` }, cache: 'no-store' })
  }
  return r
}

const CHAMPS = '$select=id,subject,webLink'

/** Retrouve le mail : d'abord par son identifiant Outlook (s'il n'a pas bougé), puis par son
 *  identifiant de message dans sa boîte, puis dans toutes les boîtes suivies. */
export async function retrouverMail(opts: { internetMessageId?: string | null; id?: string | null; boite?: string | null }): Promise<MailRetrouve | null> {
  const premiere = boiteMail(opts.boite)
  const boites = [premiere, ...SEARCH_MAILBOXES.map(b => b.email).filter(e => e !== premiere)].filter(Boolean) as string[]

  // 1. Identifiant Outlook : valable tant que le mail n'a pas changé de dossier.
  if (opts.id && !opts.id.includes('@')) {
    for (const b of boites) {
      const r = await graph(`/users/${encodeURIComponent(b)}/messages/${encodeURIComponent(opts.id)}?${CHAMPS}`)
      if (r.ok) { const m = await r.json(); if (m?.webLink) return { mailbox: b, id: m.id, webLink: m.webLink, subject: m.subject ?? null } }
    }
  }
  // 2. Identifiant de message : le même dans tous les dossiers.
  const imid = opts.internetMessageId || (opts.id && opts.id.includes('@') ? opts.id : null)
  if (imid) {
    const filtre = encodeURIComponent(`internetMessageId eq '${imid.replace(/'/g, "''")}'`)
    for (const b of boites) {
      const r = await graph(`/users/${encodeURIComponent(b)}/messages?$filter=${filtre}&${CHAMPS}&$top=1`)
      if (!r.ok) continue
      const m = (await r.json())?.value?.[0]
      if (m?.webLink) return { mailbox: b, id: m.id, webLink: m.webLink, subject: m.subject ?? null }
    }
  }
  return null
}

export { lienOuvrirMail } from '@/lib/mail-lien'
