// src/lib/requisitoire/intake.ts
//
// Capture des documents police reçus dans fourriere@ : poll la boîte → pour
// chaque mail non déjà traité :
//   - avec PJ PDF                     → Claude lit le PDF ;
//   - sans PJ mais qui ressemble à une levée (mots-clés) → Claude lit le CORPS,
//     et on annexe une CAPTURE HTML du mail comme preuve.
// → classification (réquisitoire / levée de saisie / autre) + matching multi-signal
// → ligne en file d'attente (requisitoire_intake).
//
// OPTION A : AUCUNE annexion automatique. Un humain rattache ensuite (attach.ts).
// Dedup : une ligne par source_email_id → on ne re-paie jamais l'appel Claude.
//
// Olivier 2026-07-01. Cf [[project_assistant_mail_module]].

import { randomUUID }        from 'crypto'
import { createAdminClient } from '@/lib/supabase'
import { listInboxMessages, searchMessages, getPdfAttachments, getPhotoAttachments, getMessageBody, type GraphMessage, type GraphMessageBody, INFO_FORWARD_MARK } from './graph'
import { extractRequisitoireFromPdf, extractRequisitoireFromImage, extractRequisitoireFromText } from './extract'
import { findRequisitoireCandidates } from './match'
import { sourcesWithTag } from '@/lib/missions/source-catalog'

export const FOURRIERE_MAILBOX = 'fourriere@verviersdepannage.be'
const BUCKET       = 'mission-remarks'
const MAX_PER_RUN  = 6

// Mots-clés qui déclenchent la lecture d'un mail SANS pièce jointe (levée).
const LEVEE_KEYWORDS = ['levée', 'levee', 'mainlevée', 'mainlevee', 'main levée', 'restitution', 'saisie', 'restitué', 'restitue']

export interface IntakeSummary {
  scanned:  number
  captured: number
  skipped:  number
  errors:   number
  autoAttached?: number
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Réponse à un mail (Re:/RE:/AW:/Antw:) : seul ce que l'expéditeur a écrit compte, pas l'historique cité dessous.
// Olivier 08/12/2026, Jumper VF7ZBRMNB17728340 : « je vois avec la personne qui a fait la levée et reviens vers vous »
// a été rattaché comme levée, la lecture ayant pris notre propre demande de levée citée sous la réponse.
// Un transfert (TR:/FW:) reste lu en entier : la levée est souvent dans le mail transféré.
const HISTORIQUE = /(?:^|\s)(?:-{2,}\s*(?:Original Message|Message d'origine|Ursprüngliche Nachricht|Oorspronkelijk bericht)\s*-{2,}|(?:From|De|Van|Von)\s?:\s.{0,300}?(?:Sent|Envoyé|Verzonden|Gesendet|Date)\s?:|Le .{4,120}? a écrit\s?:|On .{4,120}? wrote\s?:|Op .{4,120}? schreef\s?:|Am .{4,120}? schrieb\s?:)/i
export function sansHistorique(subject: string | null | undefined, text: string): string {
  if (!/^\s*(?:re|aw|antw|wg)\s*:/i.test(subject || '')) return text
  const m = HISTORIQUE.exec(text)
  if (!m) return text
  const propre = text.slice(0, m.index).trim()
  return propre.length >= 10 ? propre : text
}

// Convertit un corps HTML de mail en TEXTE lisible (sans balises/styles/disclaimer).
function htmlToReadableText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n──────────\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

// Échappe pour HTML ET convertit tout non-ASCII en entité numérique → fichier
// 100 % ASCII, donc rendu correct quel que soit le charset servi (fini les « Ã© »).
function toAsciiHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/[\u0080-\uffff]/g, c => `&#${c.charCodeAt(0)};`)
}

function fmtReceived(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** Capture LISIBLE et autoportante du mail (preuve annexée quand pas de document). */
function buildMailCaptureHtml(body: GraphMessageBody): string {
  const text = body.contentType === 'html' ? htmlToReadableText(body.content) : body.content
  // Note : labels accentués écrits en entités pour rester 100 % ASCII.
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><title>${toAsciiHtml(body.subject)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;max-width:760px;margin:24px auto;color:#111;line-height:1.55">
<div style="border:1px solid #ddd;border-radius:10px;padding:16px 20px;background:#f7f7f9;margin-bottom:20px">
  <div style="font-size:18px;font-weight:bold;margin-bottom:10px">${toAsciiHtml(body.subject) || '(sans objet)'}</div>
  <div style="color:#333;font-size:13px"><strong>De&nbsp;:</strong> ${toAsciiHtml(body.from)}</div>
  <div style="color:#333;font-size:13px"><strong>Re&#231;u&nbsp;:</strong> ${toAsciiHtml(fmtReceived(body.receivedDateTime))}</div>
  <div style="color:#888;font-size:11px;margin-top:10px">Copie du mail re&#231;u (aucun document joint).</div>
</div>
<div style="white-space:pre-wrap;font-size:14px">${toAsciiHtml(text)}</div>
</body></html>`
}

export async function pollRequisitoires(opts?: { top?: number }): Promise<IntakeSummary> {
  const sb = createAdminClient()
  const summary: IntakeSummary = { scanned: 0, captured: 0, skipped: 0, errors: 0, autoAttached: 0 }
  const messages = await listInboxMessages(FOURRIERE_MAILBOX, opts?.top ?? 25)
  const budget = { remaining: MAX_PER_RUN }
  for (const msg of messages) {
    await processMessage(sb, FOURRIERE_MAILBOX, msg, summary, budget)
  }
  return summary
}

// Traite UN message : dédup (source_email_id), classification, extraction Claude,
// matching, auto-attache. Mutualisé entre le cron (pollRequisitoires) et la
// réconciliation mailbox-wide (reconcileRequisitoires). `budget.remaining` borne
// les appels Claude sur le run.
/**
 * Réponse à NOTRE relance : le sujet porte la référence `SAI-<mission_number>`
 * qu'on a émise nous-mêmes ([[relance.ts]] : « Réquisitoire non reçu — … — réf
 * SAI-10011430 »). C'est la clé la plus fiable possible — impossible de se
 * tromper de dossier. Retourne l'id de la fiche si le sujet contient une réf
 * valide pointant vers une fiche existante (non archivée). Prime sur le matching
 * flou (VIN/adresse), qui reste inchangé pour les réquisitoires spontanés.
 * Olivier 2026-08-11.
 */
async function ficheIdFromOurRef(sb: any, subject: string | null | undefined): Promise<string | null> {
  const m = /SAI-0*(\d{3,})/i.exec(subject || '')
  if (!m) return null
  const num = Number(m[1])
  if (!Number.isFinite(num)) return null
  const { data } = await sb
    .from('incoming_missions')
    .select('id')
    .eq('mission_number', num)
    .eq('dossier_leg', false)
    .is('archived_at', null)
    .maybeSingle()
  return data?.id ?? null
}

async function processMessage(
  sb: any, mailbox: string, msg: GraphMessage, summary: IntakeSummary, budget: { remaining: number },
): Promise<void> {
  summary.scanned++

  const { data: existing } = await sb
    .from('requisitoire_intake').select('id').eq('source_email_id', msg.id).maybeSingle()
  if (existing) { summary.skipped++; return }

  // Avis de non-remise de la messagerie : jamais un réquisitoire ni une levée (06/10/2026).
  const { isBounce } = await import('./levee-auto')
  if (isBounce(msg.from, msg.subject)) { summary.skipped++; return }

  // Retour d'une de NOS factures (objet « Verviers Depannage Facture (Réf 2026/10/192) »), souvent renvoyée par le
  // Parquet avec notre propre réquisitoire joint : jamais un nouveau réquisitoire (Olivier 20/10/2026).
  if (/Verviers\s+D[ée]pannage\s+(Facture|Note de cr[ée]dit|Avoir)\s*\(R[ée]f/i.test(msg.subject || '')) {
    await sb.from('requisitoire_intake').insert({
      mailbox, source_email_id: msg.id, from_addr: msg.from, subject: msg.subject, received_at: msg.receivedDateTime,
      status: 'ignored', doc_type: 'autre', error: 'Retour d’une de nos factures : pas un nouveau réquisitoire.',
    })
    summary.skipped++; return
  }

  // Un mail d'une adresse police belge = à traiter systématiquement
  // (réquisitoire ou levée), même sans PJ ni mot-clé. Olivier 2026-07-01.
  // Idem pour un mail de police transféré d'info@ par VD Soft (marque en tête du
  // transfert, l'expéditeur devient info@) — Olivier 06/10/2026.
  const fromPolice = /@police\.belgium\.eu\s*>?\s*$/i.test((msg.from || '').trim()) || (msg.bodyPreview || '').includes(INFO_FORWARD_MARK)
  const looksLevee = fromPolice || LEVEE_KEYWORDS.some(k => `${msg.subject} ${msg.bodyPreview}`.toLowerCase().includes(k))

  try {
    const pdfs = msg.hasAttachments ? await getPdfAttachments(mailbox, msg.id) : []
    // Sans PDF, un mail de police peut porter le réquisitoire en PHOTO (téléphone du policier).
    const photos = pdfs.length === 0 && fromPolice && msg.hasAttachments ? await getPhotoAttachments(mailbox, msg.id) : []
    const hasDoc = pdfs.length > 0 || photos.length > 0

    // Ni PDF, ni indice de levée / police → on ne dépense pas d'appel Claude.
    if (pdfs.length === 0 && !looksLevee) {
      if (msg.hasAttachments) {
        await sb.from('requisitoire_intake').insert({
          mailbox, source_email_id: msg.id, from_addr: msg.from,
          subject: msg.subject, received_at: msg.receivedDateTime, status: 'not_requisitoire', doc_type: 'autre',
        })
      }
      summary.skipped++; return
    }

    if (budget.remaining <= 0) { summary.skipped++; return }
    budget.remaining--

    const intakeId = randomUUID()
    let docPath: string | null = null
    let fileName: string | null = null
    let ex

    if (pdfs.length > 0) {
      const pdf = pdfs[0]
      const safeName = pdf.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'document.pdf'
      docPath  = `_intake/${intakeId}/${safeName}`
      fileName = pdf.name
      const { error: upErr } = await sb.storage.from(BUCKET).upload(docPath, Buffer.from(pdf.contentBytes, 'base64'), {
        contentType: 'application/pdf', upsert: false,
      })
      if (upErr) throw new Error(`upload PDF: ${upErr.message}`)
      ex = await extractRequisitoireFromPdf(pdf.contentBytes)
    } else if (photos.length > 0) {
      const ph = photos[0]
      // Une photo JPEG est rangée en .jpg, quel que soit son nom (.jfif, .jpe…) : le juge des documents n'accepte que
      // PDF / JPG (Olivier 16/11/2026, BM242CK : réquisitoire « 26.11.14 - AUDI A4.jfif » resté sans fiche).
      const base = ph.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'requisitoire'
      const safeName = ph.contentType === 'image/jpeg' ? base.replace(/\.(jfif|jpe|jpeg|jpg)$/i, '') + '.jpg' : base
      docPath  = `_intake/${intakeId}/${safeName}`
      fileName = ph.name
      const { error: upErr } = await sb.storage.from(BUCKET).upload(docPath, Buffer.from(ph.contentBytes, 'base64'), { contentType: ph.contentType, upsert: false })
      if (upErr) throw new Error(`upload photo: ${upErr.message}`)
      ex = await extractRequisitoireFromImage(ph.contentBytes, ph.contentType)
    } else {
      // Levée probable sans document → lire le corps + annexer une capture HTML.
      const body = await getMessageBody(mailbox, msg.id)
      const text = sansHistorique(body.subject, body.contentType === 'html' ? stripHtml(body.content) : body.content)
      ex = await extractRequisitoireFromText(`Objet: ${body.subject}\n\n${text}`)
      docPath  = `_intake/${intakeId}/mail.html`
      fileName = 'mail.html'
      const { error: upErr } = await sb.storage.from(BUCKET).upload(docPath, Buffer.from(buildMailCaptureHtml(body), 'utf8'), {
        contentType: 'text/html; charset=utf-8', upsert: false,
      })
      if (upErr) throw new Error(`upload capture mail: ${upErr.message}`)
    }

    // Type 'autre' → trace, pas de matching.
    if (ex.doc_type === 'autre') {
      await sb.from('requisitoire_intake').insert({
        id: intakeId, mailbox, source_email_id: msg.id, from_addr: msg.from,
        subject: msg.subject, received_at: msg.receivedDateTime, file_name: fileName,
        doc_path: docPath, extracted: ex as any, status: 'not_requisitoire', doc_type: 'autre',
      })
      summary.skipped++; return
    }

    const match = await findRequisitoireCandidates(sb, ex)

    // Clé forte = plaque OU 5 derniers du VIN.
    const plateAlnum = (ex.plaque || '').replace(/[^A-Za-z0-9]/g, '')
    const vinAlnum   = (ex.vin || '').replace(/[^A-Za-z0-9]/g, '')
    const hasStrongKey = plateAlnum.length >= 4 || vinAlnum.length >= 5

    let status: string
    if (ex.doc_type === 'levee_saisie') {
      status = (hasStrongKey && ex.levee_date) ? 'pending' : 'to_verify'
    } else if (!hasDoc) {
      // Un « réquisitoire » lu dans le CORPS d'un mail sans pièce jointe n'est pas
      // un réquisitoire (document PDF/JPG requis) → jamais rattaché tel quel,
      // seulement signalé à vérifier. Olivier 2026-09-03.
      status = 'to_verify'
    } else {
      status = hasStrongKey ? 'pending' : 'to_verify'
    }

    // Réponse à notre relance : réf SAI-<n° fiche> dans le sujet = clé infaillible,
    // elle prime sur le matching flou. Olivier 2026-08-11.
    const refFicheId = await ficheIdFromOurRef(sb, msg.subject)

    await sb.from('requisitoire_intake').insert({
      id: intakeId, mailbox, source_email_id: msg.id, from_addr: msg.from,
      subject: msg.subject, received_at: msg.receivedDateTime, file_name: fileName,
      doc_path: docPath, extracted: ex as any, doc_type: ex.doc_type,
      candidates: match.candidates as any,
      matched_mission_id: refFicheId
        ?? ((status === 'pending' && match.confidence === 'high') ? match.best?.mission_id ?? null : null),
      confidence: refFicheId ? 'high' : match.confidence,
      status: refFicheId ? 'pending' : status,
    })
    summary.captured++

    // Levée de saisie : rattachée seule quand c'est sûr, sinon alarme fourrière (06/10/2026).
    if (ex.doc_type === 'levee_saisie') {
      const { handleLevee } = await import('./levee-auto')
      const r = await handleLevee(sb, intakeId).catch((e: any) => { console.error('[requisitoire] levée auto KO :', e?.message); return 'skip' as const })
      if (r === 'auto') summary.autoAttached = (summary.autoAttached || 0) + 1
    }

    // Auto-rattachement (saisie/enlèvement UNIQUEMENT — pas les levées) :
    //  - réf SAI- de NOTRE relance → rattache direct à cette fiche (infaillible) ;
    //  - sinon matching flou strict (clé forte + adresse précise + unique + date).
    if (ex.doc_type !== 'levee_saisie' && hasDoc) {
      const attachId = refFicheId ?? (match.autoAttach ? match.best?.mission_id ?? null : null)
      if (attachId) {
        try {
          const { attachRequisitoire } = await import('@/lib/requisitoire/attach')
          const res = await attachRequisitoire(sb, intakeId, attachId, null, {})
          if (res.ok) summary.autoAttached = (summary.autoAttached || 0) + 1
          else {
            console.warn(`[requisitoire] auto-attache ${intakeId} refusée : ${res.error}`)
            await sb.from('requisitoire_intake').update({ status: 'to_verify', error: res.error }).eq('id', intakeId)
          }
        } catch (e: any) {
          console.error(`[requisitoire] auto-attache ${intakeId} KO :`, e?.message)
        }
      }
    }
  } catch (err: any) {
    console.error(`[requisitoire] mail ${msg.id} KO:`, err?.message)
    summary.errors++
  }
}

// ── Réconciliation MAILBOX-WIDE (ciblée) ─────────────────────────────────────
// Pour chaque fiche de saisie EN PARC SANS réquisitoire, cherche sa plaque / VIN /
// n° PV dans les DEUX boîtes (info@ + fourriere@, $search couvre TOUS les dossiers)
// et laisse processMessage extraire + matcher + attacher. Olivier 2026-08-10.
export const RECONCILE_MAILBOXES = ['info@verviersdepannage.com', FOURRIERE_MAILBOX]

export interface ReconcileSummary extends IntakeSummary {
  fichesScanned: number; searchTerms: number; messagesFound: number; budgetLeft: number
}

export async function reconcileRequisitoires(opts?: { maxClaude?: number }): Promise<ReconcileSummary> {
  const sb = createAdminClient()
  const summary: ReconcileSummary = { scanned: 0, captured: 0, skipped: 0, errors: 0, autoAttached: 0, fichesScanned: 0, searchTerms: 0, messagesFound: 0, budgetLeft: 0 }
  const budget = { remaining: opts?.maxClaude ?? 80 }

  const { data: fiches } = await sb.from('incoming_missions')
    .select('id, vehicle_plate, vehicle_vin, police_pv_number')
    .in('source', await sourcesWithTag('requisitoire')).eq('status', 'parked').is('requisitoire_at', null).limit(3000)

  const seenMsg = new Set<string>()
  for (const f of (fiches || [])) {
    summary.fichesScanned++
    const terms = new Set<string>()
    if (f.vehicle_plate && f.vehicle_plate.replace(/[^A-Za-z0-9]/g, '').length >= 4) terms.add(f.vehicle_plate.trim())
    if (f.vehicle_vin && String(f.vehicle_vin).length >= 6) terms.add(String(f.vehicle_vin).trim())
    if (f.police_pv_number && String(f.police_pv_number).length >= 5) terms.add(String(f.police_pv_number).trim())

    for (const term of terms) {
      summary.searchTerms++
      for (const mb of RECONCILE_MAILBOXES) {
        let msgs: GraphMessage[] = []
        try { msgs = await searchMessages(mb, term, 25) } catch { summary.errors++; continue }
        for (const msg of msgs) {
          if (seenMsg.has(msg.id)) continue
          seenMsg.add(msg.id)
          summary.messagesFound++
          if (budget.remaining <= 0) { summary.skipped++; continue }
          await processMessage(sb, mb, msg, summary, budget)
        }
      }
    }
  }
  summary.budgetLeft = budget.remaining
  return summary
}

/**
 * Re-évalue les candidats des réquisitoires EN ATTENTE (pending / to_verify, non
 * encore attachés) avec la logique de matching COURANTE — sans re-extraire le PDF
 * (on réutilise `extracted`). Utile quand on améliore l'algo (ex : ciblage adresse
 * pour les réquisitoires sans plaque) : les anciens sont re-scorés et la bonne
 * fiche est enfin proposée. Olivier 2026-07-06.
 */
export async function rematchPendingRequisitoires(): Promise<{ scanned: number; updated: number; autoAttached: number }> {
  const sb = createAdminClient()
  // Toutes les lignes NON attachées (pending/to_verify), y compris celles qui ont
  // déjà un match suggéré (matched_mission_id non nul) : ce sont justement les
  // 'high' à auto-attacher. On ne filtre PAS sur matched_mission_id (sinon les
  // candidats forts déjà suggérés ne seraient jamais auto-rattachés). Olivier 2026-07-29.
  const { data: rows } = await sb.from('requisitoire_intake')
    .select('id, subject, extracted, status, doc_type')
    .in('status', ['pending', 'to_verify'])
    .order('received_at', { ascending: false })
    .limit(300)

  let updated = 0, autoAttached = 0
  for (const row of (rows || [])) {
    const ex = (row as any).extracted
    if (!ex) continue
    try {
      const match = await findRequisitoireCandidates(sb, ex)
      // Réponse à notre relance (réf SAI- dans le sujet) → prime sur le matching flou.
      const refFicheId = await ficheIdFromOurRef(sb, (row as any).subject)
      await sb.from('requisitoire_intake').update({
        candidates:         match.candidates as any,
        confidence:         refFicheId ? 'high' : match.confidence,
        matched_mission_id: refFicheId ?? (match.confidence === 'high' ? (match.best?.mission_id ?? null) : null),
      }).eq('id', (row as any).id)
      updated++

      // Auto-rattachement des anciens dossiers dont la fiche est apparue ENTRE-TEMPS,
      // ou dont la réponse porte notre réf SAI- (infaillible). Saisie UNIQUEMENT
      // (jamais les levées). Commande complète du bouton « Rattacher » (annexion +
      // PV + classement email). Olivier 2026-07-29 / réf SAI- 2026-08-11.
      if ((row as any).doc_type === 'levee_saisie') {
        // Levée : une seule décision par levée (rattachée, alarme ou file), 06/10/2026.
        const { handleLevee } = await import('./levee-auto')
        if (await handleLevee(sb, (row as any).id) === 'auto') autoAttached++
      } else {
        const attachId = refFicheId ?? (match.autoAttach ? (match.best?.mission_id ?? null) : null)
        if (attachId) {
          const { attachRequisitoire } = await import('@/lib/requisitoire/attach')
          const res = await attachRequisitoire(sb, (row as any).id, attachId, null, {})
          if (res.ok) autoAttached++
          else console.warn(`[requisitoire rematch] auto-attache ${(row as any).id} refusée : ${res.error}`)
        }
      }
    } catch (e: any) {
      console.error('[requisitoire rematch]', (row as any).id, e?.message)
    }
  }
  return { scanned: rows?.length ?? 0, updated, autoAttached }
}
