// src/app/api/mail/ouvrir/route.ts
//
// GET /api/mail/ouvrir?imid=<identifiant de message>&id=<identifiant Outlook>&boite=<boîte>
// Retrouve le mail là où il est AUJOURD'HUI (déplacé, classé, archivé) et ouvre Outlook dessus.
// Olivier 03/12/2026. Voir src/lib/mail-ouvrir.ts.

import { NextResponse }     from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions }      from '@/lib/auth'
import { retrouverMail }    from '@/lib/mail-ouvrir'

export const dynamic = 'force-dynamic'

const page = (titre: string, texte: string) => new NextResponse(
  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titre}</title></head>`
  + `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 16px;color:#1f2937">`
  + `<h1 style="font-size:1.3rem">${titre}</h1><p style="line-height:1.5">${texte}</p></body></html>`,
  { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
)

export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.redirect(new URL(`/login?callbackUrl=${encodeURIComponent(new URL(req.url).pathname + new URL(req.url).search)}`, req.url))
  const q = new URL(req.url).searchParams
  const mail = await retrouverMail({ internetMessageId: q.get('imid'), id: q.get('id'), boite: q.get('boite') }).catch(() => null)
  if (mail) return NextResponse.redirect(mail.webLink)
  return page('Mail introuvable', 'Ce mail n’est plus dans les boîtes info@, fourriere@ ni administration@ : il a été supprimé, ou la corbeille a été vidée.')
}
