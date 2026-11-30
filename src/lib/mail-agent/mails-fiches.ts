// src/lib/mail-agent/mails-fiches.ts
//
// Mails rattachés aux fiches (Olivier 30/11/2026 : « dès qu'un mail est détecté concernant le véhicule ou le dossier,
// il viendrait s'attacher dans la fiche »). Les mails reçus ou envoyés dans info@, administration@ et fourriere@ qui
// citent la plaque, le n° de dossier d'assistance ou le n° de PV d'une fiche deviennent une interaction « E-mail »
// de cette fiche (objet, expéditeur, lien vers le mail). On ne touche pas aux mails : rien n'est déplacé ni marqué.
// Écartés : les avis automatiques des assistances (ils ont créé la fiche), les lettres d'info, et les mails internes
// (de nous vers nous : alertes, rapports, transferts), les paiements et relevés des assistances. Un même mail vu dans
// deux boîtes n'est rattaché qu'une fois.

import { getAppOnlyToken, SEARCH_MAILBOXES } from '@/lib/graph-mail-search'

const G = 'https://graph.microsoft.com/v1.0'
const NOUS = /@(verviersdepannage\.(com|be)|hoos\.cloud)$/i
const AUTOMATIQUE = /no-?reply|donotreply|ri@touring|imamobile|assistance@imabenelux|microsoftexchange|notifications@|newsletter|nouvelles@|news\./i
const STATUTS_EXCLUS = '(cancelled,ignored,parse_error)'
/** Paiements et relevés des assistances (Olivier 30/11 : « paiement et relevé assistance à éviter dans les attachements ») :
 *  ils citent des dizaines de dossiers et ne disent rien du véhicule. Les réponses (RE:, TR:) aussi. */
export const OBJET_EXCLU = /paiement|payement|betaling|remittance|avis de r[eè]glement|relev[ée] des dossiers|relev[ée] de compte|extrait de compte|rekeninguittreksel/i

const norm = (s: string) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** La référence écrite avec ou sans séparateurs (1-SVC-136, 1 SVC 136), jamais au milieu d'un autre mot. */
const motif = (cle: string) => new RegExp(`(?<![A-Z0-9])${cle.split('').map(esc).join('[\\s.\\-/]?')}(?![A-Z0-9])`, 'i')

type Genre = 'plaque' | 'dossier' | 'pv'
type Cle = { genre: Genre; valeur: string; re: RegExp; ids: string[] }
const LIBELLE: Record<Genre, string> = { plaque: 'plaque', dossier: 'n° de dossier', pv: 'n° de PV' }

async function clesDesFiches(sb: any): Promise<Cle[]> {
  const depuis = new Date(Date.now() - 180 * 86_400_000).toISOString()
  const cles = new Map<string, Cle>()
  const ajoute = (genre: Genre, brut: string, min: number, id: string) => {
    const v = norm(brut)
    // Une clé doit mêler lettres et chiffres (plaque) ou porter un chiffre (dossier, PV) : « MEHMET » ou
    // « ENCODAGE AUTOMATIQUE » ne rattachent rien.
    if (v.length < min || !/\d/.test(v) || (genre === 'plaque' && !/[A-Z]/.test(v))) return
    const k = `${genre}:${v}`
    const c = cles.get(k) || { genre, valeur: v, re: motif(v), ids: [] }
    c.ids.push(id); cles.set(k, c)
  }
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('incoming_missions')
      .select('id, vehicle_plate, dossier_number, police_pv_number')
      .not('status', 'in', STATUTS_EXCLUS)
      .or(`created_at.gte.${depuis},status.in.(parked,gardiennage)`)
      .order('id').range(from, from + 999)
    if (error) throw new Error(`fiches : ${error.message}`)
    for (const f of data || []) {
      if (f.vehicle_plate) ajoute('plaque', f.vehicle_plate, 5, f.id)
      if (f.dossier_number) ajoute('dossier', f.dossier_number, 6, f.id)
      if (f.police_pv_number) ajoute('pv', f.police_pv_number, 8, f.id)
    }
    if (!data || data.length < 1000) break
  }
  return [...cles.values()]
}

export type MailRattache = { mission_id: string; mail_id: string; boite: string; de: string; objet: string; recu: string; lien: string | null; par: string }

/** Lit les mails des `heures` dernières heures et rattache chacun aux fiches qu'il cite. `dryRun` : rien n'est écrit. */
export async function rattacherMailsAuxFiches(sb: any, opts: { heures?: number; dryRun?: boolean } = {}): Promise<{ lus: number; mails: number; lignes: MailRattache[]; ecrits: number; erreur?: string }> {
  const out = { lus: 0, mails: 0, lignes: [] as MailRattache[], ecrits: 0 } as { lus: number; mails: number; lignes: MailRattache[]; ecrits: number; erreur?: string }
  const tok = await getAppOnlyToken()
  if (!tok) return { ...out, erreur: 'pas de jeton Microsoft' }
  const cles = await clesDesFiches(sb)
  const depuis = new Date(Date.now() - (opts.heures ?? 3) * 3_600_000).toISOString()
  const vus = new Set<string>()
  for (const box of SEARCH_MAILBOXES) {
    let url: string | null = `${G}/users/${encodeURIComponent(box.email)}/messages?$filter=receivedDateTime ge ${depuis}`
      + `&$select=id,internetMessageId,subject,from,toRecipients,ccRecipients,receivedDateTime,body,webLink&$top=50`
    while (url) {
      let r: Response = await fetch(url, { headers: { Authorization: `Bearer ${tok}`, Prefer: 'outlook.body-content-type="text"' }, cache: 'no-store' })
      if (r.status === 401) {
        const t2 = await getAppOnlyToken(true)
        r = await fetch(url, { headers: { Authorization: `Bearer ${t2}`, Prefer: 'outlook.body-content-type="text"' }, cache: 'no-store' })
      }
      if (!r.ok) { out.erreur = `${box.label} : ${r.status}`; break }
      const j: any = await r.json()
      for (const m of j.value || []) {
        out.lus++
        const mailId = String(m.internetMessageId || m.id)
        if (vus.has(mailId)) continue
        vus.add(mailId)
        const de = String(m.from?.emailAddress?.address || '').toLowerCase()
        if (!de || AUTOMATIQUE.test(de)) continue
        const dest = [...(m.toRecipients || []), ...(m.ccRecipients || [])].map((x: any) => String(x?.emailAddress?.address || '').toLowerCase())
        if (NOUS.test(de) && dest.every(d => NOUS.test(d))) continue        // de nous vers nous
        if (OBJET_EXCLU.test(String(m.subject || ''))) continue             // paiements et relevés
        const texte = `${m.subject || ''}\n${String(m.body?.content || '').slice(0, 20000)}`
        const parFiche = new Map<string, string[]>()
        for (const c of cles) if (c.re.test(texte)) for (const id of c.ids) parFiche.set(id, [...(parFiche.get(id) || []), `${LIBELLE[c.genre]} ${c.valeur}`])
        if (!parFiche.size) continue
        out.mails++
        for (const [mission_id, par] of parFiche) out.lignes.push({
          mission_id, mail_id: mailId, boite: box.label, de, objet: String(m.subject || '(sans objet)').slice(0, 300),
          recu: m.receivedDateTime, lien: typeof m.webLink === 'string' && m.webLink.startsWith('https://') ? m.webLink : null, par: [...new Set(par)].join(', '),
        })
      }
      url = j['@odata.nextLink'] || null
    }
  }
  if (opts.dryRun || !out.lignes.length) return out
  for (let i = 0; i < out.lignes.length; i += 200) {
    const lot = out.lignes.slice(i, i + 200).map(l => ({
      mission_id: l.mission_id, type: 'email', status: 'done', email: l.de, note: null,
      mail_id: l.mail_id, mail_link: l.lien, mail_subject: l.objet, mail_box: l.boite, mail_match: l.par,
      started_at: l.recu, created_at: l.recu,
    }))
    const { data, error } = await sb.from('fiche_interactions').upsert(lot, { onConflict: 'mission_id,mail_id', ignoreDuplicates: true }).select('id')
    if (error) { out.erreur = `écriture : ${error.message}`; break }
    out.ecrits += (data || []).length
  }
  return out
}
