// src/lib/missions/saisie-mail-watch.ts
//
// VEILLE de la boîte fourriere@ pour le cycle Parquet (Olivier 2026-09-03) :
//
//   A. « Dossier 460036-26 – Changement de statut » (Taxation.Liege@just.fgov.be)
//      → « a reçu le statut Transféré au bureau de liquidation ». Le n° de dossier
//      = saisie_etats_frais.justinvoice_ref (posé au dépôt) → rattachement
//      infaillible. Liquidé ⇒ facture Odoo brouillon créée automatiquement
//      (référence Peppol ROJ-FJGK13 + JINV). Tout autre statut ⇒ note + alerte.
//
//   B. Retour SIGNÉ du Parquet par courriel (PDF en pièce jointe, expéditeur
//      just.fgov.be ou n° EDF-AAAA-NNNN cité) → même découpe/lecture que le scan
//      groupé (splitAndDispatch) : la page est rattachée à SON état de frais et
//      le passe en accepté/refusé. En mode Auto, dépôt JustInvoice dans la foulée.
//
// Dédup : une ligne saisie_mail_events par mail (source_email_id unique).
// Appelé par le cron poll-requisitoires (toutes les 10 min, même boîte).

import { listInboxMessages, getMessageBody, getPdfAttachments, moveMessageToFolder, AUTO_MANAGED_FOLDER, type GraphMessage } from '@/lib/requisitoire/graph'
import { FOURRIERE_MAILBOX } from '@/lib/requisitoire/intake'
import { splitAndDispatch } from '@/lib/missions/saisie-scan-split'
import { createSaisieParquetInvoice, validerEtEnvoyerPeppol } from '@/lib/missions/saisie-odoo-invoice'
import { depositEtatFrais } from '@/lib/justinvoice/deposit'
import { sendNotificationToRoles } from '@/lib/notifications/send'

const RE_STATUT   = /Dossier\s+(\d{5,}-\d{2})\s*[–—-]\s*Changement de statut/i
const RE_EDF      = /EDF-\d{4}-\d{3,}(?:-[A-Z])?/i
const RE_CORRECTION = /Dossier\s+\(?#?(\d{5,}-\d{2})\)?\s+besoin d.une correction/i
const MAX_SCANS   = 3          // PDF passés à Claude par run (coût)

export interface SaisieMailWatchSummary {
  scanned: number; liquidated: number; statuts: number; retours: number; ignored: number; errors: string[]
}

/**
 * Seule la partie ÉCRITE PAR LE PARQUET compte : notre envoi cité en dessous contient « signé, pour accord ou
 * pour refus » et faisait passer toute réponse en refus (EDF-2026-0035, « ci-joint l'approbation de votre
 * facture », classé refusé le 11/09/2026 ; Olivier 09/10/2026).
 */
export function ownPart(text: string): string {
  const t = String(text || '')
  const cut = t.search(/(?:^|\s)(?:De|From)\s?:\s[\s\S]{0,300}?(?:Envoy[ée]|Sent|Date)\s?:|-{3,}\s*(?:Message d'origine|Original Message)|_{10,}/i)
  return cut > 0 ? t.slice(0, cut) : t
}

function stripHtml(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim()
}

async function getAutoMode(sb: any): Promise<boolean> {
  const { data } = await sb.from('app_settings').select('value').eq('key', 'saisie_auto_send').maybeSingle()
  try { return data?.value ? JSON.parse(data.value) === true : false } catch { return false }
}

async function recordEvent(sb: any, msg: GraphMessage, kind: string, ref: string | null, outcome: string, efId?: string | null) {
  await sb.from('saisie_mail_events').insert({
    mailbox: FOURRIERE_MAILBOX, source_email_id: msg.id, kind, ref, subject: msg.subject, from_addr: msg.from,
    received_at: msg.receivedDateTime, ef_id: efId || null, outcome,
  }).then(() => {}, () => {})
}

/** Range un mail entièrement traité dans « Mail auto-géré » (comme la lecture des réquisitoires). */
async function filed(msg: GraphMessage) {
  await moveMessageToFolder(FOURRIERE_MAILBOX, msg.id, AUTO_MANAGED_FOLDER).catch(() => {})
}

// ── A. Changement de statut JustInvoice ─────────────────────────────────────
async function handleStatut(sb: any, msg: GraphMessage, ref: string, out: SaisieMailWatchSummary): Promise<void> {
  const body = await getMessageBody(FOURRIERE_MAILBOX, msg.id)
  const text = body.contentType === 'html' ? stripHtml(body.content) : body.content
  const statut = (text.match(/a reçu le statut\s+(.+?)(?:\.\s|\.$|\sVous pouvez)/i)?.[1] || '').trim() || 'inconnu'
  const link = body.content.match(/https:\/\/justinvoice\.just\.fgov\.be\/[^\s"'<>]+/i)?.[0]?.replace(/&amp;/g, '&') || null

  const { data: ef } = await sb.from('saisie_etats_frais')
    .select('id, numero, dossier_id, status, justinvoice_ref').eq('justinvoice_ref', ref).maybeSingle()
  if (!ef) {
    // Ancienne facture Parquet déposée à la main (enveloppes du 12/11/2026) : à la liquidation, référence
    // ROJ-FJGK13 JINV<n°> + envoi Peppol, comme pour nos états de frais (Olivier 07/12/2026).
    if (/liquidation/i.test(statut)) {
      const { appliquerRojEtEnvoyer, factureDuDossier } = await import('@/lib/justinvoice/roj-legacy')
      const auto = await getAutoMode(sb)
      const r = auto ? await appliquerRojEtEnvoyer(ref).catch((e: any) => ({ ok: false as const, raison: String(e?.message || e).slice(0, 200) }))
        : { ok: false as const, raison: `mode envoi coupé — facture ${(await factureDuDossier(ref).catch(() => null))?.name || '?'} à envoyer à la main` }
      await recordEvent(sb, msg, 'liquidation', ref, r.ok ? `facture ${r.facture} : ROJ + Peppol (${r.peppol})` : `ancienne facture non envoyée : ${r.raison}`)
      if (r.ok) { await filed(msg); out.ignored++; return }
    }
    // Dossier inconnu de VD Soft (ancien système) → on note, sans alerter.
    await recordEvent(sb, msg, 'statut', ref, `inconnu : ${statut}`)
    if (/correction soumise/i.test(statut)) await filed(msg)
    out.ignored++; return
  }

  const now = new Date().toISOString()
  const liquide = /liquidation/i.test(statut)
  if (liquide) {
    if (['depose', 'accepte'].includes(ef.status)) {
      await sb.from('saisie_etats_frais').update({ status: 'liquide', liquide_at: now, status_note: statut, justinvoice_detail_url: link }).eq('id', ef.id)
      await sb.from('saisie_dossiers').update({ state: 'liquide', updated_at: now, notes: `Transféré au bureau de liquidation (${ref}) — ${ef.numero}.` }).eq('id', ef.dossier_id)
    } else {
      await sb.from('saisie_etats_frais').update({ liquide_at: ef.liquide_at || now, status_note: statut, justinvoice_detail_url: link }).eq('id', ef.id)
    }
    // Facture Odoo brouillon dans la foulée (process : facture APRÈS liquidation).
    let factureMsg = ''
    if (['depose', 'accepte', 'liquide'].includes(ef.status)) {
      const inv = await createSaisieParquetInvoice(sb, ef.dossier_id, ef.id)
      if (!inv.ok) { factureMsg = `facture NON créée : ${inv.error}`; out.errors.push(`${ef.numero} : ${inv.error}`) }
      else if (inv.piecesManquantes?.length) factureMsg = `facture brouillon #${inv.odooId} créée, PAS envoyée : il manque ${inv.piecesManquantes.join(' et ')}`
      else {
        // Consigne d'Olivier du 12/11/2026 : validée et envoyée par Peppol sans attendre.
        const env = await validerEtEnvoyerPeppol(inv.odooId!).catch((e: any) => ({ ok: false, error: e?.message || 'erreur' }))
        factureMsg = env.ok ? `facture ${(env as any).facture} créée et envoyée par Peppol` : `facture brouillon #${inv.odooId} créée, PAS envoyée : ${(env as any).error}`
        if (!env.ok) out.errors.push(`${ef.numero} : ${(env as any).error}`)
      }
    } else factureMsg = `déjà « ${ef.status} »`
    await recordEvent(sb, msg, 'liquidation', ref, factureMsg, ef.id)
    out.liquidated++
    // Réglé jusqu'au bout (facture brouillon créée) → rangé (Olivier 09/10/2026). Sinon, reste à lire.
    if (/créée/.test(factureMsg)) await filed(msg)
    const { data: d } = await sb.from('saisie_dossiers').select('vehicle_plate, mission_id').eq('id', ef.dossier_id).maybeSingle()
    if (d?.mission_id) {
      await sb.from('mission_remarks').insert({ mission_id: d.mission_id, text: `⚖️ JustInvoice ${ref} : transféré au bureau de liquidation — ${factureMsg}` }).then(() => {}, () => {})
    }
    await sendNotificationToRoles(['admin', 'superadmin'], 'saisie_facturation', {
      title: `Saisie ${d?.vehicle_plate || ''} : liquidation OK`,
      body: `${ef.numero} (JustInvoice ${ref}) — ${factureMsg}.`,
      action_url: '/fourriere/saisies',
    }).catch(() => {})
    return
  }

  // « Correction soumise » = simple accusé de réception de NOTRE correction : noté sur l'état de frais,
  // puis le mail est rangé, sans alerte (Olivier 16/10/2026 : « classe automatiquement les accusés de correction »).
  if (/correction soumise/i.test(statut)) {
    await sb.from('saisie_etats_frais').update({ status_note: statut, justinvoice_detail_url: link }).eq('id', ef.id)
    await recordEvent(sb, msg, 'statut', ref, statut, ef.id)
    await filed(msg)
    out.statuts++
    return
  }

  // Autre statut (refus, demande de correction, clôture…) → trace + alerte humaine.
  await sb.from('saisie_etats_frais').update({ status_note: statut, justinvoice_detail_url: link }).eq('id', ef.id)
  await recordEvent(sb, msg, 'statut', ref, statut, ef.id)
  out.statuts++
  const { data: d } = await sb.from('saisie_dossiers').select('vehicle_plate').eq('id', ef.dossier_id).maybeSingle()
  await sendNotificationToRoles(['admin', 'superadmin'], 'saisie_facturation', {
    title: `Saisie ${d?.vehicle_plate || ''} : statut JustInvoice « ${statut} »`,
    body: `${ef.numero} (dossier ${ref}) — à vérifier sur JustInvoice.`,
    action_url: '/fourriere/saisies',
  }).catch(() => {})
}

// ── A bis. « Besoin d'une correction » (bureau de taxation) ─────────────────
// Olivier 09/10/2026 : un dossier arrivé sur JustInvoice a été validé ; on suit la demande et on renvoie la version
// corrigée dans le même dossier (bouton « Correction JustInvoice » de l'écran Saisies). Ici : la demande est notée
// sur l'état de frais et signalée ; le mail reste dans la boîte de réception tant que ce n'est pas corrigé.
async function handleCorrection(sb: any, msg: GraphMessage, ref: string, out: SaisieMailWatchSummary): Promise<void> {
  const body = await getMessageBody(FOURRIERE_MAILBOX, msg.id)
  const text = ownPart(body.contentType === 'html' ? stripHtml(body.content) : body.content)
  const reason = (text.match(/(?:manquants ou erron[ée]s\s*:?|Il n.y a)([\s\S]{0,500}?)(?:Nous vous prions|pourriez-vous|Cordialement|$)/i)?.[0] || text).replace(/\s+/g, ' ').trim().slice(0, 400)
  const { data: ef } = await sb.from('saisie_etats_frais').select('id, numero, dossier_id').eq('justinvoice_ref', ref).maybeSingle()
  if (!ef) { await recordEvent(sb, msg, 'correction', ref, `inconnu : ${reason.slice(0, 200)}`); out.ignored++; return }
  const day = String(msg.receivedDateTime || '').slice(0, 10).split('-').reverse().join('/')
  await sb.from('saisie_etats_frais').update({ status_note: `Correction demandée par la taxation le ${day} : ${reason}` }).eq('id', ef.id)
  await recordEvent(sb, msg, 'correction', ref, reason.slice(0, 300), ef.id)
  out.statuts++
  const { data: d } = await sb.from('saisie_dossiers').select('vehicle_plate, mission_id').eq('id', ef.dossier_id).maybeSingle()
  if (d?.mission_id) await sb.from('mission_remarks').insert({ mission_id: d.mission_id, text: `⚖️ JustInvoice ${ref} : correction demandée — ${reason}` }).then(() => {}, () => {})
  await sendNotificationToRoles(['admin', 'superadmin'], 'saisie_facturation', {
    title: `Saisie ${d?.vehicle_plate || ''} : correction demandée sur JustInvoice`,
    body: `${ef.numero} (dossier ${ref}) — ${reason.slice(0, 160)}. Corrige puis « Correction JustInvoice ».`,
    action_url: '/fourriere/saisies',
  }).catch(() => {})
}

// ── B. Retour signé par courriel ────────────────────────────────────────────
async function handleRetour(sb: any, msg: GraphMessage, out: SaisieMailWatchSummary, auto: boolean): Promise<void> {
  const pdfs = await getPdfAttachments(FOURRIERE_MAILBOX, msg.id)
  if (pdfs.length === 0) { await recordEvent(sb, msg, 'ignore', null, 'pas de PDF'); out.ignored++; return }
  // Marqué AVANT tout dépôt : le 15/10/2026, l'approbation « 2026-123 » (535059-26) n'a jamais été enregistrée
  // (le passage s'arrêtait après le dépôt) et le mail a été relu toutes les 10 minutes → plus de 40 corrections
  // renvoyées à JustInvoice. Un mail de retour n'est traité qu'UNE fois ; l'issue est complétée à la fin.
  await recordEvent(sb, msg, 'retour_signe', null, 'en cours de traitement')

  // Le TEXTE du mail prime sur la pièce jointe. Le 03/09/2026 (90698, EDF-2026-0053)
  // le Parquet a RENVOYÉ notre PDF non signé avec « la facture ne correspond pas
  // au réquisitoire… je vous retourne le tout » : la page, sans mention de refus
  // dessus, a été lue comme un accord et déposée sur JustInvoice. Un refus écrit
  // dans le corps du mail force le refus de tout ce qui est reconnu, et aucun
  // dépôt automatique n'est fait si le mail est négatif ou si une pièce n'est
  // pas reconnue (réquisitoire renvoyé = signe de retour, pas d'accord).
  let mailText = ''
  try { const b = await getMessageBody(FOURRIERE_MAILBOX, msg.id); mailText = ownPart(b.contentType === 'html' ? stripHtml(b.content) : b.content) } catch { /* sans corps → prudence ci-dessous */ }
  const RE_REFUS = /ne correspond(ent)? pas|retourne le tout|vous retourn|refus|rejet|d[ée]j[àa] pay[ée]|ne doit (donc )?pas nous [êe]tre adress|ne l[’']imprime pas|pi[eè]ces ad[eé]quates|incorrect|erron[eé]|manquant|ne peut (pas )?[eê]tre (accept|trait)|à corriger|a corriger|non conforme|ne doi(t|vent) pas nous (revenir|parvenir)|nous ne traitons pas|transmettre à qui de droit|pas de notre ressort|pas notre ressort|incomp[ée]ten/i
  const mailRefus = RE_REFUS.test(mailText)
  const mailRefusExcerpt = mailRefus ? (mailText.match(new RegExp(`.{0,80}${RE_REFUS.source}.{0,120}`, 'i'))?.[0] || '').replace(/\s+/g, ' ').trim().slice(0, 240) : ''

  let attached = 0, refused = 0, unmatched = 0
  const notes: string[] = []
  const deposited: string[] = []
  let depFail = false
  for (const pdf of pdfs.slice(0, 3)) {
    const res = await splitAndDispatch(sb, Buffer.from(pdf.contentBytes, 'base64'), null)
    attached += res.attached; refused += res.refused; unmatched += res.unmatched
    for (const r of res.results) {
      // Refus écrit dans le mail → l'état reconnu est REFUSÉ, quoi que dise la page.
      if (mailRefus && r.matched && !r.refus && r.dossierId && r.numero) {
        const now = new Date().toISOString()
        const note = `Refus par mail du Parquet (${msg.subject || ''}) : « ${mailRefusExcerpt} »`
        await sb.from('saisie_etats_frais').update({ status: 'refuse', status_note: note, validation_at: now }).eq('numero', r.numero)
        await sb.from('saisie_dossiers').update({ state: 'refuse', notes: note, updated_at: now }).eq('id', r.dossierId)
        const { data: dd } = await sb.from('saisie_dossiers').select('mission_id').eq('id', r.dossierId).maybeSingle()
        if (dd?.mission_id) await sb.from('mission_remarks').insert({ mission_id: dd.mission_id, text: `❌ Refus Parquet par mail — état de frais ${r.numero} : « ${mailRefusExcerpt} »` }).then(() => {}, () => {})
        r.refus = true; r.note = `Refusé (mail) (${r.numero})`
        attached = Math.max(0, attached - 1); refused++
      }
      notes.push(`p${r.page} ${r.numero || '?'} ${r.note}`)
      // Mode Auto : accepté ⇒ dépôt JustInvoice immédiat — seulement si le mail
      // n'est pas négatif et que TOUTES les pièces sont reconnues.
      if (auto && r.matched && !r.refus && r.dossierId && r.numero && !mailRefus && res.unmatched === 0) {
        const { data: ef } = await sb.from('saisie_etats_frais').select('id').eq('numero', r.numero).maybeSingle()
        if (ef) {
          const dep = await depositEtatFrais(sb, r.dossierId, ef.id)
          if (dep.ok) deposited.push(`${r.numero} → ${dep.ref || 'déposé'}`)
          else { depFail = true; out.errors.push(`${r.numero} : dépôt JustInvoice KO — ${dep.error}`) }
        }
      }
    }
  }
  // Approbation reconnue ET déposée sur JustInvoice, sans refus ni échec → rangé (Olivier 09/10/2026).
  // Refus, correction, pièce non reconnue sans dépôt, dépôt en échec : le mail reste dans la boîte de réception.
  if (deposited.length && !refused && !mailRefus && !depFail) await filed(msg)

  const outcome = `${attached} accepté(s), ${refused} refus, ${unmatched} non reconnu(s)${deposited.length ? ' ; déposés : ' + deposited.join(', ') : ''} — ${notes.join(' | ')}`.slice(0, 900)
  await sb.from('saisie_mail_events').update({ ref: notes.find(n => RE_EDF.test(n))?.match(RE_EDF)?.[0] || null, outcome })
    .eq('source_email_id', msg.id).eq('kind', 'retour_signe').then(() => {}, () => {})
  if (attached + refused + unmatched === 0) { out.ignored++; return }
  out.retours++
  await sendNotificationToRoles(['admin', 'superadmin'], 'saisie_facturation', {
    title: `Retour Parquet par mail : ${attached} validé(s)${refused ? `, ${refused} refus` : ''}${unmatched ? `, ${unmatched} à vérifier` : ''}`,
    body: `${msg.subject || '(sans objet)'} — ${deposited.length ? 'déposé(s) sur JustInvoice : ' + deposited.join(', ') : auto ? '' : 'à déposer sur JustInvoice.'}`.trim(),
    action_url: '/fourriere/saisies',
  }).catch(() => {})
}

/** Un passage sur la boîte fourrière : statuts JustInvoice + retours signés.
 *  `opts.messages` permet un rescan ciblé (ex. searchMessages sur toute la boîte). */
export async function pollSaisieMailbox(sb: any, opts?: { top?: number; messages?: GraphMessage[] }): Promise<SaisieMailWatchSummary> {
  const out: SaisieMailWatchSummary = { scanned: 0, liquidated: 0, statuts: 0, retours: 0, ignored: 0, errors: [] }
  const messages = opts?.messages ?? await listInboxMessages(FOURRIERE_MAILBOX, opts?.top ?? 40)
  if (!messages.length) return out
  const { data: seen } = await sb.from('saisie_mail_events').select('source_email_id').in('source_email_id', messages.map(m => m.id))
  const seenIds = new Set((seen || []).map((s: any) => s.source_email_id))
  const auto = await getAutoMode(sb)
  let scanBudget = MAX_SCANS

  for (const msg of messages) {
    if (seenIds.has(msg.id)) continue
    const fromJustice = /@[a-z0-9.-]*just\.fgov\.be\s*>?\s*$/i.test((msg.from || '').trim())
    const statut = RE_STATUT.exec(msg.subject || '')
    const correction = RE_CORRECTION.exec(msg.subject || '')
    const mentionsEdf = RE_EDF.test(`${msg.subject} ${msg.bodyPreview}`)
    if (!statut && !correction && !mentionsEdf && !(fromJustice && msg.hasAttachments)) continue   // pas pour nous, on laisse l'intake réquisitoire faire
    out.scanned++
    // Nos propres factures / notes de crédit que le Parquet nous renvoie (« Verviers Depannage Avoir (Ref 2026-0364) »,
    // 03/11/2026) : ce ne sont jamais des retours signés.
    if (!statut && !correction && /Verviers D[ée]pannage\s+(Facture|Avoir|Note de cr[ée]dit)\s*\((R[ée]f|Ref)/i.test(msg.subject || '')) {
      await recordEvent(sb, msg, 'ignore', null, 'notre facture ou note de crédit renvoyée, pas un retour signé'); out.ignored++; continue
    }
    // Transfert à un autre service (« TR: », nous seulement en copie) : les Frais de justice de Verviers ont transmis
    // EDF-2026-0130 au Parquet de Tongres le 06/11/2026, avec notre PDF non signé ; il avait été lu comme accepté.
    // Ce n'est jamais un retour signé : le mail reste dans la boîte pour être lu.
    const transfert = /^\s*(TR|FW|Fwd|WG)\s*:/i.test(msg.subject || '') && Array.isArray(msg.to) && msg.to.length > 0
      && !msg.to.includes(FOURRIERE_MAILBOX.toLowerCase())
    if (!statut && !correction && transfert) {
      await recordEvent(sb, msg, 'ignore', null, 'transmis à un autre service (nous en copie), pas un retour signé'); out.ignored++; continue
    }
    try {
      if (statut) { await handleStatut(sb, msg, statut[1], out); continue }
      if (correction) { await handleCorrection(sb, msg, correction[1], out); continue }
      if (msg.hasAttachments && (mentionsEdf || fromJustice)) {
        if (scanBudget <= 0) { out.ignored++; continue }   // pas d'event → repris au run suivant
        scanBudget--
        await handleRetour(sb, msg, out, auto); continue
      }
      await recordEvent(sb, msg, 'ignore', null, 'mention EDF sans PDF')
      out.ignored++
    } catch (e: any) {
      out.errors.push(`${msg.subject || msg.id} : ${e?.message || e}`)
    }
  }
  return out
}
