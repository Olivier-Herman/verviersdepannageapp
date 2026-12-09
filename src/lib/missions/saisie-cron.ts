// src/lib/missions/saisie-cron.ts
//
// Cron JOURNALIER de facturation saisie. Détecte les actions dues sur chaque
// dossier et, selon le mode :
//   • « Prépare + Alerte » (défaut) : pose pending_action + notifie → l'humain
//     clique « Envoyer » dans le cockpit après un coup d'œil.
//   • « Automatique » (bascule via app_settings) : envoie directement.
//
// Déclencheurs (Olivier 2026-08-09) :
//   A. À facturer  — dernier jour du mois SUIVANT la saisie, client absent.
//   B. Gardiennage — tous les 2 mois après la 1re facture (tant que Parquet).
//   C. Clôture Domaine — la Date IN (incoming_missions.domaine_remise_date) est
//      atteinte → état de frais de clôture au Parquet. ENSUITE le Domaine se
//      facture via le module Domaine (tableau validé par Rosemarie) : plus
//      aucun état de frais ici, et le dossier se clôture quand tout est facturé.
//
// + FORCLUSION (AR 15/12/2019 art. 41, 6 mois) : alerte par état de frais non
//   déposé à J-60 / J-30 / J-7. Pas de relance automatique du Parquet (Olivier
//   2026-09-03) : l'humain décide.
// + Le résumé de chaque passage est écrit dans app_settings.saisie_cron_last
//   (bandeau cockpit si erreurs ou cron muet).

import { sendEtatFrais, autoIntegrateNewSaisies, saisieScopeFrom, outOfParquetScope } from '@/lib/missions/saisie-dossier'
import { forclusionDate, daysUntil, forclusionLevel, FORCLUSION_STOPS } from '@/lib/missions/saisie-relance'
import { sendOfficerPortalMail, findPoliceOfficerPartner } from '@/lib/requisitoire/officer-portal'
import { hasValidRequisitoire } from '@/lib/requisitoire/doc'
import { sendNotificationToRoles } from '@/lib/notifications/send'

const daysSince = (iso?: string | null) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : Infinity

const belgianToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date())

// Dernier jour du mois SUIVANT une date (saisie 14/09 → 31/10).
function endOfMonthAfter(ymd: string): string {
  const [y, m] = ymd.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10)  // jour 0 du mois (m+1)+1 = dernier jour de m+1
}
function addMonths(ymd: string, n: number): string {
  const d = new Date(ymd.slice(0, 10) + 'T00:00:00Z')
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}
const fmtFR = (ymd?: string | null) => (ymd ? String(ymd).slice(0, 10).split('-').reverse().join('/') : '—')

async function getAutoSend(sb: any): Promise<boolean> {
  const { data } = await sb.from('app_settings').select('value').eq('key', 'saisie_auto_send').maybeSingle()
  if (!data?.value) return false
  try { return JSON.parse(data.value) === true } catch { return false }
}

export interface SaisieCronSummary {
  auto: boolean; checked: number; prepared: number; sent: number; relances: number
  integrated: number; closed: number; forclusionAlerts: number
  actions: { plate: string; kind: string }[]; errors: string[]
}

/**
 * Clôture IMMÉDIATE du dossier Parquet d'une fiche qui sort du circuit
 * (levée de saisie, restitution / facturation directe). Même règle que le
 * cron du matin — mais appelée au moment de l'événement, sinon la Vue dossier
 * affiche « état de frais à venir » jusqu'au lendemain 7h30 alors que le
 * gardiennage est à facturer au client (Olivier 08/09/2026, WW907HL).
 * Ne clôture pas si un état de frais est déjà parti au Parquet.
 */
export async function closeSaisieDossierIfOutOfScope(sb: any, missionId: string): Promise<boolean> {
  const { data: d } = await sb.from('saisie_dossiers').select('*').eq('mission_id', missionId).neq('state', 'clos').maybeSingle()
  if (!d) return false
  const { data: mission } = await sb.from('incoming_missions')
    .select('source, status, domaine_remise_date, domaine_enlevement_date, levee_saisie_at, levee_saisie_date, levee_saisie_type, levee_saisie_payer')
    .eq('id', missionId).maybeSingle()
  if (!mission) return false
  const scope = outOfParquetScope({ ...mission, levee_saisie_at: mission.levee_saisie_at || mission.levee_saisie_date || d.levee_date })
  const leveeClose = scope.out && !!(mission.levee_saisie_at || mission.levee_saisie_date || d.levee_date) && !d.ef_number
  const sortieClose = scope.out && ['completed', 'to_invoice', 'cancelled'].includes(String(mission.status))
  if (!(leveeClose || sortieClose) || ['justinvoice', 'liquide', 'facture', 'gardiennage_recurrent'].includes(d.state)) return false
  await sb.from('saisie_dossiers').update({
    state: 'clos', pending_action: null, pending_action_at: null,
    levee_date: (mission.levee_saisie_at || mission.levee_saisie_date)
      ? String(mission.levee_saisie_at || mission.levee_saisie_date).slice(0, 10) : d.levee_date,
    notes: leveeClose
      ? `Clôturé à la levée : ${scope.reason} Gardiennage éventuel à facturer au client.`
      : 'Clôturé à la sortie : restitution / facturation directe (hors Parquet/Domaine).',
    updated_at: new Date().toISOString(),
  }).eq('id', d.id)
  return true
}

export async function runSaisieCron(sb: any): Promise<SaisieCronSummary> {
  const auto = await getAutoSend(sb)
  const today = belgianToday()
  const duePartners = new Map<number, { plates: string[]; ids: string[] }>()   // policier → véhicules à relancer (mail groupé)
  const out: SaisieCronSummary = { auto, checked: 0, prepared: 0, sent: 0, relances: 0, actions: [], errors: [], integrated: 0, closed: 0, forclusionAlerts: 0 }

  // 0) Intègre automatiquement les nouvelles saisies en parc.
  out.integrated = await autoIntegrateNewSaisies(sb)

  const scopeFrom = await saisieScopeFrom(sb)
  const { data: dossiers } = await sb.from('saisie_dossiers').select('*').neq('state', 'clos')
  for (const d of (dossiers || [])) {
    // Périmètre : on ignore les saisies antérieures à juin 2026 (ancien système).
    // Un dossier Parquet qui existe se traite, même antérieur au périmètre : le
    // périmètre ne gouverne que l'auto-intégration (GG036SD, 16/09/2026).
    void scopeFrom
    out.checked++
    // Pause par dossier (remplace l'ancienne bascule globale) : rien ne part.
    if (d.paused_at) continue
    const mission = d.mission_id
      ? (await sb.from('incoming_missions')
          .select('source, status, domaine_remise_date, domaine_enlevement_date, levee_saisie_at, levee_saisie_date, levee_saisie_payer, levee_saisie_type, requisitoire_at, requisitoire_doc_path, requisitoire_last_reminder_at, requisitoire_reminder_count, requisitoire_stop, police_pv_number, vehicle_vin, officer_partner_id, officer_name')
          .eq('id', d.mission_id).maybeSingle()).data
      : null
    // Agent tapé à la main sans contact relié → on le retrouve dans les contacts police, sinon aucune relance ne part.
    if (mission && !mission.officer_partner_id && mission.officer_name && !hasValidRequisitoire(mission)) {
      const pid = await findPoliceOfficerPartner(mission.officer_name)
      if (pid) {
        mission.officer_partner_id = pid
        await sb.from('incoming_missions').update({ officer_partner_id: pid }).eq('id', d.mission_id)
        await sb.from('mission_logs').insert({ mission_id: d.mission_id, action: 'note', notes: `Agent « ${mission.officer_name} » relié automatiquement à son contact police (relances réquisitoire).` }).then(() => {}, () => {})
      }
    }
    const remise = mission?.domaine_remise_date ? String(mission.domaine_remise_date).slice(0, 10) : null

    // ── Fiche requalifiée (AVP / Mal garée d'après le réquisitoire) : plus une
    //    saisie → le dossier Parquet n'a plus lieu d'être. Olivier 2026-09-03. ──
    if (mission && mission.source && mission.source !== 'police_saisie') {
      await sb.from('saisie_dossiers').update({
        state: 'clos', pending_action: null, pending_action_at: null, updated_at: new Date().toISOString(),
        notes: `Clôturé auto : fiche requalifiée « ${mission.source} » (n'est plus une saisie).${d.ef_number ? ` ⚠ Un état de frais ${d.ef_number} est déjà parti au Parquet — à régulariser.` : ''}`,
      }).eq('id', d.id)
      out.closed++
      if (d.ef_number) out.errors.push(`${d.vehicle_plate || '—'} : requalifié ${mission.source} mais ${d.ef_number} déjà envoyé au Parquet`)
      continue
    }

    // Snapshot de la Date IN sur le dossier (visible au cockpit).
    if (remise && remise !== d.domaine_remise_date) {
      await sb.from('saisie_dossiers').update({ domaine_remise_date: remise }).eq('id', d.id)
    }

    // ── Hors circuit Parquet → clôture du dossier ────────────────────────────
    //   • Levée de saisie : plus de facturation au Parquet (règle Olivier
    //     2026-08-24). On ne clôture que si aucun état de frais n'est parti :
    //     un EF déjà chez le Parquet doit suivre son cycle jusqu'au bout.
    //   • Restitution client : véhicule sorti du parc + facturé, hors circuit
    //     Domaine, avant tout dépôt JustInvoice.
    // La levée peut venir de la fiche OU avoir été posée à la main sur le dossier.
    const scope = outOfParquetScope(mission
      ? { ...mission, levee_saisie_at: mission.levee_saisie_at || mission.levee_saisie_date || d.levee_date }
      : { levee_saisie_date: d.levee_date, domaine_remise_date: d.domaine_remise_date })
    const leveeClose = scope.out && !!(mission?.levee_saisie_at || mission?.levee_saisie_date || d.levee_date) && !d.ef_number
    const sortieClose = scope.out && !!mission && ['completed', 'to_invoice', 'cancelled'].includes(mission.status)
    if ((leveeClose || sortieClose) && !['justinvoice', 'liquide', 'facture', 'gardiennage_recurrent'].includes(d.state)) {
      await sb.from('saisie_dossiers').update({
        state: 'clos', pending_action: null, pending_action_at: null,
        levee_date: (mission?.levee_saisie_at || mission?.levee_saisie_date)
          ? String(mission.levee_saisie_at || mission.levee_saisie_date).slice(0, 10) : d.levee_date,
        notes: leveeClose
          ? `Clôturé auto : ${scope.reason} Gardiennage éventuel à facturer au client.`
          : 'Clôturé auto : restitution / facturation directe (hors Parquet/Domaine).',
        updated_at: new Date().toISOString(),
      }).eq('id', d.id)
      out.closed++
      continue
    }

    // ── Circuit Domaine : après l'état de clôture, plus rien à établir ici ───
    //    (le gardiennage Domaine passe par le tableau de Rosemarie). Le dossier
    //    se clôture quand tous ses états de frais sont facturés (ou refusés).
    if (d.recipient === 'domaine') {
      const { data: efs } = await sb.from('saisie_etats_frais').select('status').eq('dossier_id', d.id)
      const open = (efs || []).some((e: any) => !['facture', 'refuse'].includes(e.status))
      if (!open && (efs || []).length > 0) {
        await sb.from('saisie_dossiers').update({
          state: 'clos', pending_action: null, pending_action_at: null,
          notes: 'Clôturé auto : facturation Parquet terminée, suite du gardiennage au Domaine (module Domaine).',
          updated_at: new Date().toISOString(),
        }).eq('id', d.id)
        out.closed++
      } else if (d.pending_action) {
        await sb.from('saisie_dossiers').update({ pending_action: null, pending_action_at: null }).eq('id', d.id)
      }
      await checkForclusion(sb, d, out)
      continue
    }

    // ── GARDE-FOU : Date IN antérieure à l'entrée en parc = donnée fausse ────
    if (remise && d.parked_at && remise < String(d.parked_at).slice(0, 10)) {
      out.errors.push(`${d.vehicle_plate || '—'} : Date IN Domaine (${fmtFR(remise)}) antérieure à l'entrée en parc (${fmtFR(d.parked_at)}) — corriger la fiche`)
      if (d.pending_action) await sb.from('saisie_dossiers').update({ pending_action: null, pending_action_at: null }).eq('id', d.id)
      await checkForclusion(sb, d, out)
      continue
    }

    // ── Détermine l'action DUE + sa date de coupe (calculée automatiquement) ──
    let action: { kind: 'cloture_domaine' | 'facturer' | 'gardiennage'; cut: string } | null = null
    // UN SEUL ÉTAT DE FRAIS PAR SAISIE (Olivier 09/10/2026) : dès qu'il est établi (billed_to_date), plus rien ici —
    // ni état de clôture Domaine, ni gardiennage tous les 2 mois, ni série jusqu'à la levée.
    if (remise && remise <= today && !d.billed_to_date) {
      action = { kind: 'cloture_domaine', cut: remise }                               // coupe = Date IN (plafonnée au 1er mois)
    } else if (remise && d.billed_to_date) {
      // État de clôture déjà établi → le dossier bascule au Domaine (plus de gardiennage ici).
      await sb.from('saisie_dossiers').update({ recipient: 'domaine', pending_action: null, pending_action_at: null, updated_at: new Date().toISOString() }).eq('id', d.id)
      await checkForclusion(sb, d, out)
      continue
    } else if (d.state === 'en_parc' && d.parked_at && today >= endOfMonthAfter(d.parked_at)) {
      action = { kind: 'facturer', cut: endOfMonthAfter(d.parked_at) }                // dernier jour du mois suivant
    }

    // Levée « frais de justice » : la série finale part jusqu'à la levée, sans
    // attendre la 1re période (Olivier 16/09/2026 : « le robot envoie tout seul »).
    const leveeFJ = mission?.levee_saisie_payer === 'frais_justice' && mission?.levee_saisie_type !== 'temporaire'
      ? String(mission.levee_saisie_date || mission.levee_saisie_at || '').slice(0, 10) : ''
    if (!action && leveeFJ && !d.billed_to_date) action = { kind: 'facturer', cut: leveeFJ }

    await checkForclusion(sb, d, out)

    // ── GATE réquisitoire : un réquisitoire = document PDF/JPG (jamais une
    //    capture de mail). Sans lui : pas d'état de frais, et surtout pas de dépôt
    //    JustInvoice → on relance le policier (throttle 7 j) sur TOUT dossier
    //    ouvert, action due ou non. Olivier 2026-08-09 / 2026-09-03. ─────────────
    if (mission && !hasValidRequisitoire(mission)) {
      // Relance GROUPÉE : un mail par policier (portail), pas un par véhicule
      // (Olivier 16/09/2026). Sans contact Odoo lié → pas d'email → rien.
      // 1re demande 3 jours après l'enlèvement, jamais le lendemain (Olivier 22/10/2026) ; ensuite tous les 7 jours.
      // Règle de Mobi (10/11/2026) : pas de réquisitoire 7 jours après la 2e relance → on laisse tomber la partie Parquet.
      // Dossier en pause « à charge du Domaine » (seule la partie Domaine est facturée, de l'entrée au Domaine jusqu'à
      // la sortie), relances arrêtées, état de frais Parquet encore ouvert annulé.
      // Dernier recours (même jour) : si le Parquet a DÉJÀ approuvé notre état de frais, on lui demande UNE fois une copie
      // du réquisitoire, et on n'abandonne que 7 jours plus tard sans réponse. Jamais si l'état de frais n'a pas été
      // approuvé (pas encore envoyé, ou envoyé sans validation).
      const nRel = mission.requisitoire_reminder_count || 0
      // 3 relances ou plus = la 2e date d'au moins 7 jours (une relance par semaine au plus).
      // Sans agent identifiable (aucun contact police relié), aucune relance ne peut partir : 14 jours après l'enlèvement,
      // le dossier est traité comme « deux relances sans réponse » (Mobi, 10/11/2026 — OAJT406, 2JUG131).
      const sansAgent = !mission.officer_partner_id && !!d.parked_at && daysSince(d.parked_at) >= 14
      if (nRel >= 3 || (nRel >= 2 && mission.requisitoire_last_reminder_at && daysSince(mission.requisitoire_last_reminder_at) >= 7) || sansAgent) {
        const { data: approuve } = await sb.from('saisie_etats_frais').select('numero, validation_at, total_tvac')
          .eq('dossier_id', d.id).eq('status', 'accepte').not('validation_doc_path', 'is', null).order('validation_at', { ascending: false }).limit(1).maybeSingle()
        if (approuve && !d.requisitoire_parquet_demande_at) {
          const r = await demanderRequisitoireAuParquet(sb, d, mission, approuve)
          if (r.ok) { out.actions.push({ plate: d.vehicle_plate || '—', kind: `réquisitoire demandé au Parquet (${r.to})` }) }
          else out.errors.push(`${d.vehicle_plate}: demande de réquisitoire au Parquet — ${r.error}`)
          continue
        }
        if (approuve && d.requisitoire_parquet_demande_at && daysSince(d.requisitoire_parquet_demande_at) < 7) continue
        const now = new Date().toISOString()
        const raison = `Sans réquisitoire ${nRel ? `après ${nRel} relance(s)` : 'et sans agent identifiable 14 jours après l’enlèvement'}${d.requisitoire_parquet_demande_at ? ' et la demande au Parquet' : ''} : partie Parquet abandonnée, seule la partie Domaine est facturée (de l’entrée au Domaine jusqu’à la sortie) — règle de Mobi du 10/11/2026.`
        await sb.from('saisie_dossiers').update({ paused_at: now, paused_reason: raison, updated_at: now }).eq('id', d.id)
        if (d.mission_id) {
          await sb.from('incoming_missions').update({ requisitoire_stop: true }).eq('id', d.mission_id)
          await sb.from('mission_logs').insert({ mission_id: d.mission_id, action: 'note', notes: raison }).then(() => {}, () => {})
        }
        await sb.from('saisie_etats_frais').update({ status: 'annule', status_note: raison }).eq('dossier_id', d.id).in('status', ['envoye', 'accepte', 'refuse'])
        out.actions.push({ plate: d.vehicle_plate || '—', kind: 'Parquet abandonné (sans réquisitoire)' })
        continue
      }
      const due = mission.requisitoire_last_reminder_at ? daysSince(mission.requisitoire_last_reminder_at) >= 7 : daysSince(d.parked_at) >= 3
      // « Arrêter les relances » de la fiche : le robot le respecte aussi (10/11/2026 : 4e relance à E. Lemaire évitée).
      if (d.mission_id && mission.officer_partner_id && due && !mission.requisitoire_stop) {
        const e = duePartners.get(mission.officer_partner_id) || { plates: [], ids: [] }
        e.plates.push(d.vehicle_plate || '—'); e.ids.push(d.mission_id); duePartners.set(mission.officer_partner_id, e)
      }
      continue
    }
    if (!action) continue

    // ── Exécute l'action (Auto = envoie ; sinon Prépare + Alerte) ─────────────
    // Olivier 16/09/2026 : le robot envoie seul, levée comprise (la série finale
    // s'arrête à la levée — l'ancienne exception « manuel » du 10/08 est levée).
    if (auto) {
      // Clôture Domaine = état final au Parquet ; sinon on respecte le destinataire
      // du dossier (client possible), jamais « domaine » (module Domaine).
      const recipient = action.kind === 'cloture_domaine' ? 'parquet' : (d.recipient === 'client' ? 'client' : 'parquet')
      const res = await sendEtatFrais(sb, d.id, { billingTo: action.cut, recipient }, null)
      if (res.ok) {
        out.sent++; out.actions.push({ plate: d.vehicle_plate || '—', kind: 'envoyé' })
        if (action.kind === 'gardiennage') await sb.from('saisie_dossiers').update({ state: 'gardiennage_recurrent' }).eq('id', d.id)
      } else out.errors.push(`${d.vehicle_plate}: ${res.error}`)
    } else {
      const patch: any = { pending_action: action.kind, pending_action_at: action.cut, updated_at: new Date().toISOString() }
      if (action.kind === 'facturer') patch.state = 'a_facturer'
      await sb.from('saisie_dossiers').update(patch).eq('id', d.id)
      out.prepared++; out.actions.push({ plate: d.vehicle_plate || '—', kind: action.kind })
    }
  }

  // Relances réquisitoire : un mail par policier avec TOUS ses manquants.
  for (const [pid, { plates, ids }] of duePartners) {
    const r = await sendOfficerPortalMail(pid, ids)
    if (r.ok) { out.relances++; out.actions.push({ plate: plates.join('/'), kind: `relance réquisitoire (${r.count})` }) }
    // Email inconnu = déjà visible dans l'écran Relance (⚠️) : pas une erreur de cron.
    else if (!/Email du policier inconnu/.test(r.error || '')) out.errors.push(`Relance policier ${pid} (${plates.join(', ')}) : ${r.error}`)
  }

  // Alerte (une notif récap aux admins/superadmins).
  if (out.actions.length > 0) {
    const bits: string[] = []
    if (auto && out.sent) bits.push(`${out.sent} envoyé(s)`)
    if (!auto && out.prepared) bits.push(`${out.prepared} à traiter`)
    if (out.relances) bits.push(`${out.relances} relance(s) réquisitoire`)
    const title = `Saisies : ${bits.join(' · ') || out.actions.length + ' action(s)'}`
    const body = out.actions.slice(0, 8).map(a => `${a.plate} (${a.kind})`).join(', ')
    await sendNotificationToRoles(['admin', 'superadmin'], 'saisie_facturation', {
      title, body, action_url: '/fourriere/saisies',
    }).catch(() => {})
  }

  // Trace du passage (bandeau cockpit : erreurs, ou cron muet depuis > 36 h).
  await sb.from('app_settings').upsert({
    key: 'saisie_cron_last',
    value: JSON.stringify({ at: new Date().toISOString(), ok: out.errors.length === 0, ...out }),
  }, { onConflict: 'key' }).then(() => {}, () => {})

  return out
}

// ── Forclusion : alerte par palier (une fois chacun) sur les EF non déposés ──
async function checkForclusion(sb: any, d: any, out: SaisieCronSummary): Promise<void> {
  const { data: efs } = await sb.from('saisie_etats_frais')
    .select('id, numero, status, period_from, include_depannage, forclusion_alert_level')
    .eq('dossier_id', d.id)
  for (const ef of (efs || [])) {
    if (FORCLUSION_STOPS.includes(ef.status)) continue
    const fd = forclusionDate(ef, d.parked_at)
    const level = forclusionLevel(daysUntil(fd))
    if (level <= (ef.forclusion_alert_level || 0)) continue
    await sb.from('saisie_etats_frais').update({ forclusion_alert_level: level }).eq('id', ef.id)
    out.forclusionAlerts++
    const days = daysUntil(fd)
    await sendNotificationToRoles(['admin', 'superadmin'], 'saisie_facturation', {
      title: `⏳ Forclusion ${days != null && days < 0 ? 'DÉPASSÉE' : `dans ${days} j`} — ${d.vehicle_plate || ''}`,
      // Dire QUI a la main (Olivier 17/09/2026 : « l'envoi JustInvoice n'était pas
      // automatique ? ») : en 'envoye' on attend le retour signé du Parquet — le
      // dépôt JustInvoice suit tout seul dès la validation ; en 'accepte' le dépôt
      // est en cours ou en échec.
      body: ef.status === 'envoye'
        ? `${ef.numero} : en attente du retour signé du Parquet — dès validation, dépôt automatique sur JustInvoice. Limite ${fmtFR(fd)} (6 mois à dater de la prestation)${days != null && days < 0 ? ' — DÉPASSÉE : contacte le Parquet' : ' — un rappel manuel au Parquet est possible'}.`
        : `${ef.numero} (${ef.status}) : dépôt JustInvoice à faire avant le ${fmtFR(fd)} (6 mois à dater de la prestation) — vérifie l'état de frais signé sur le dossier.`,
      action_url: '/fourriere/saisies',
    }).catch(() => {})
  }
}

/** Demande unique au Parquet d'une copie du réquisitoire (dernier recours, Olivier 10/11/2026). Envoyée à l'adresse qui a
 *  reçu (et approuvé) notre état de frais, depuis fourriere@ ; la réponse avec le PDF est rattachée par le robot des
 *  réquisitoires comme un envoi de la police. */
async function demanderRequisitoireAuParquet(sb: any, d: any, mission: any, ef: { numero: string; validation_at: string | null; total_tvac: number | null }): Promise<{ ok: boolean; to?: string; error?: string }> {
  const { sendEmail, emailLayout, infoRow } = await import('@/lib/emails')
  const { getBusinessText } = await import('@/lib/settings/business')
  const { FOURRIERE_FROM } = await import('@/lib/requisitoire/relance')
  const to = String(d.sent_to || '').trim()
    || await getBusinessText(d.motif_code === 'SAISIE_JUDICIAIRE' ? 'mail_frais_justice' : 'mail_parquet').catch(() => '')
  if (!to) return { ok: false, error: 'adresse du Parquet inconnue' }
  const esc = (x: unknown) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const vehicule = [d.vehicle_brand, d.vehicle_model].filter(Boolean).join(' ')
  const saisie = d.parked_at ? new Date(d.parked_at).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels' }) : ''
  const pv = mission.police_pv_number || d.dossier_ref || ''
  const subject = `Demande de copie du réquisitoire — ${pv || d.vehicle_plate || ef.numero} — état de frais ${ef.numero}`
  const inner = `
    <p style="margin:0 0 14px;font-size:14px;color:#222;line-height:1.6;">Madame, Monsieur,</p>
    <p style="margin:0 0 14px;font-size:14px;color:#222;line-height:1.6;">Vous avez approuvé notre état de frais ${esc(ef.numero)}${ef.validation_at ? ` le ${esc(new Date(ef.validation_at).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels' }))}` : ''}. Pour le déposer, il nous manque le réquisitoire du véhicule ci-dessous, que nous n'avons pas pu obtenir auprès du service de police malgré nos demandes.</p>
    <table width="100%" cellpadding="0" cellspacing="0">
      ${pv ? infoRow('N° de PV', esc(pv)) : ''}
      ${d.vehicle_plate ? infoRow('Plaque', esc(d.vehicle_plate)) : ''}
      ${vehicule ? infoRow('Véhicule', esc(vehicule)) : ''}
      ${mission.vehicle_vin ? infoRow('N° de châssis', esc(mission.vehicle_vin)) : ''}
      ${saisie ? infoRow('Date de la saisie', esc(saisie)) : ''}
      ${mission.officer_name ? infoRow('Agent', esc(mission.officer_name)) : ''}
    </table>
    <p style="margin:16px 0 0;font-size:14px;color:#222;line-height:1.6;">Auriez-vous l'amabilité de nous en transmettre une copie (PDF ou photo) en réponse à ce message ?</p>
    <p style="margin:14px 0 0;font-size:14px;color:#222;line-height:1.6;">Avec nos remerciements,<br>Service fourrière — Verviers Dépannage SA</p>`
  try {
    await sendEmail(to, subject, emailLayout(inner, subject), undefined, undefined, undefined, FOURRIERE_FROM)
  } catch (e: any) { return { ok: false, error: e?.message || String(e) } }
  const now = new Date().toISOString()
  await sb.from('saisie_dossiers').update({ requisitoire_parquet_demande_at: now, updated_at: now }).eq('id', d.id)
  if (d.mission_id) await sb.from('mission_logs').insert({ mission_id: d.mission_id, action: 'note', notes: `Réquisitoire demandé au Parquet (${to}) : 2 relances à l'agent restées sans réponse. Sans réponse le ${new Date(Date.now() + 7 * 864e5).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels' })}, la partie Parquet sera abandonnée.` }).then(() => {}, () => {})
  return { ok: true, to }
}
