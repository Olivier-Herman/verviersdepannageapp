// src/lib/epaves/decision.ts — « Épave à décider » (Olivier 04/12/2026).
//
// À chaque abandon volontaire ou mise en épave, Axel décide si le véhicule part chez CPR ou chez lui : notification
// dans son app VD Soft et mail (réglages « epave_decideurs_* »). Page de décision : /dispatch/epaves/<id> (photos,
// dossier, deux boutons). Dès la décision, l'étiquette « ABANDON / ÉPAVE – RECYCLAGE » sort sur l'imprimante du parc,
// la mention écartée barrée. Sans réponse : rappel à Axel après 24 h, même demande à Momo après 48 h (« epave_relais_* »,
// le premier qui choisit décide), alerte Supervision à Mobi après 72 h (cron epaves-relances).
// Origine « parti » : véhicule déjà sorti (relevé de parc, contrôle aléatoire « parti chez un épaviste ») → la décision
// est demandée pour le suivi, mais aucune étiquette ne sort.
import { sendNotification } from '@/lib/notifications/send'
import { sendEmail, emailLayout } from '@/lib/emails'
import { getBusinessList, getBusinessNumber } from '@/lib/settings/business'
import { informerMobi } from '@/lib/notif/heures-mobi'
import { printZPLRaw } from '@/lib/print/zebra-raw'
import { buildAbandonLabelZPL } from '@/lib/print/zpl-templates/abandon-label'

export type ChoixEpave = 'cpr' | 'axel'
export type OrigineEpave = 'abandon' | 'epave' | 'parti'
export const LIBELLE_CHOIX: Record<ChoixEpave, string> = { cpr: 'CPR', axel: 'Axel' }

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.verviersdepannage.com').replace(/\/$/, '')
const H = 3_600_000
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

const COLS = 'id, mission_number, vehicle_plate, vehicle_brand, vehicle_model, vehicle_vin, driver_photos, abandon_at, abandon_data, '
  + 'dossier_leg, parent_mission_id, status, parc_exit_at, epave_demande_at, epave_demande_by, epave_origine, epave_decision, '
  + 'epave_decision_at, epave_decision_by, epave_rappel_at, epave_relais_at, epave_alerte_at'

export function vehiculeTexte(m: any): string {
  const v = m?.abandon_data?.vehicle || {}
  const nom = [v.brand || m.vehicle_brand, v.model || m.vehicle_model].filter(Boolean).join(' ')
  return [nom || 'Véhicule', v.plate || m.vehicle_plate].filter(Boolean).join(' · ')
}

/** Photos du dossier : la fiche, sa fiche principale et les volets, sans doublon. */
export async function photosDossier(sb: any, m: any): Promise<string[]> {
  const racine = m.dossier_leg && m.parent_mission_id ? m.parent_mission_id : m.id
  const { data } = await sb.from('incoming_missions').select('id, driver_photos')
    .or(`id.eq.${racine},parent_mission_id.eq.${racine},parc_origin_mission_id.eq.${racine}`)
  const toutes: string[] = []
  for (const r of [m, ...(data || [])]) for (const u of (Array.isArray(r.driver_photos) ? r.driver_photos : [])) {
    const url = typeof u === 'string' ? u : u?.url
    if (url && !toutes.includes(url)) toutes.push(url)
  }
  return toutes
}

async function comptes(sb: any, cle: string): Promise<string[]> {
  const mails = await getBusinessList(cle).catch(() => [] as string[])
  if (!mails.length) return []
  const { data } = await sb.from('users').select('id, email, active').in('email', mails.map(x => x.toLowerCase()))
  return (data || []).filter((u: any) => u.active !== false).map((u: any) => u.id)
}

type Motif = 'demande' | 'rappel' | 'relais'

/** Prévient un groupe (décideur ou relais) : notification dans l'app et mail. Renvoie le nombre de personnes atteintes. */
async function prevenir(sb: any, m: any, groupe: 'decideurs' | 'relais', motif: Motif): Promise<{ notifs: number; mails: number }> {
  const veh = vehiculeTexte(m)
  const lien = `${APP_URL}/dispatch/epaves/${m.id}`
  const quoi = m.abandon_at ? 'Véhicule abandonné' : 'Véhicule mis en épave'
  const titre = motif === 'rappel' ? `Rappel : épave à décider — ${veh}`
    : motif === 'relais' ? `Épave sans décision depuis 48 h — ${veh}`
    : `Épave à décider — ${veh}`
  const corps = motif === 'relais'
    ? `${quoi}, Axel n'a pas encore choisi. CPR ou Axel ? Le premier qui choisit décide.`
    : `${quoi}. CPR ou Axel ? L'étiquette sortira au parc dès ta décision.`

  let notifs = 0
  for (const uid of await comptes(sb, `epave_${groupe}_comptes`)) {
    const r = await sendNotification(uid, 'epave_decision', { title: titre, body: corps, action_url: `/dispatch/epaves/${m.id}`, mission_id: m.id }).catch(() => null)
    if (r?.ok) notifs++
  }

  const photos = (await photosDossier(sb, m)).slice(0, 3)
  const html = emailLayout(`
    <p style="font-size:16px;color:#111;margin:0 0 12px">${esc(corps)}</p>
    <table cellpadding="0" cellspacing="0" style="font-size:14px;color:#333;margin:0 0 16px">
      <tr><td style="padding:2px 12px 2px 0;color:#666">Véhicule</td><td><b>${esc(veh)}</b></td></tr>
      ${m.vehicle_vin || m.abandon_data?.vehicle?.vin ? `<tr><td style="padding:2px 12px 2px 0;color:#666">Châssis</td><td>${esc(m.abandon_data?.vehicle?.vin || m.vehicle_vin)}</td></tr>` : ''}
      <tr><td style="padding:2px 12px 2px 0;color:#666">Fiche</td><td>#${esc(m.mission_number)}</td></tr>
      <tr><td style="padding:2px 12px 2px 0;color:#666">Demandé le</td><td>${esc(new Date(m.epave_demande_at || Date.now()).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', dateStyle: 'short', timeStyle: 'short' }))}</td></tr>
    </table>
    ${photos.length ? `<p style="margin:0 0 16px">${photos.map(u => `<img src="${esc(u)}" width="180" style="width:180px;max-width:31%;border-radius:8px;margin:0 6px 6px 0" alt="">`).join('')}</p>` : ''}
    <p style="margin:20px 0"><a href="${esc(lien)}" style="display:inline-block;background:#b91c1c;color:#fff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:10px">Voir les photos et décider →</a></p>
    <p style="font-size:12px;color:#888;margin:0">La page s'ouvre avec ton compte VD Soft.</p>`, titre)
  let mails = 0
  for (const to of await getBusinessList(`epave_${groupe}_mails`).catch(() => [] as string[])) {
    try { await sendEmail(to, titre, html); mails++ } catch (e: any) { console.warn('[epave] mail KO', to, e?.message) }
  }
  return { notifs, mails }
}

/** Demande la décision CPR / Axel. Sans effet si une demande existe déjà ou si c'est déjà décidé. */
export async function demanderDecisionEpave(sb: any, missionId: string, actorId: string | null, origine: OrigineEpave):
  Promise<{ ok: boolean; deja?: boolean; decision?: ChoixEpave | null; prevenus?: { notifs: number; mails: number }; erreur?: string }> {
  const nowIso = new Date().toISOString()
  const { data: m, error } = await sb.from('incoming_missions')
    .update({ epave_demande_at: nowIso, epave_demande_by: actorId, epave_origine: origine, epave_rappel_at: null, epave_relais_at: null, epave_alerte_at: null })
    .eq('id', missionId).is('epave_demande_at', null).is('epave_decision', null)
    .select(COLS).maybeSingle()
  if (error) return { ok: false, erreur: error.message }
  if (!m) {
    const { data: cur } = await sb.from('incoming_missions').select('epave_decision').eq('id', missionId).maybeSingle()
    return { ok: true, deja: true, decision: (cur as any)?.epave_decision ?? null }
  }
  const prevenus = await prevenir(sb, m, 'decideurs', 'demande').catch(() => ({ notifs: 0, mails: 0 }))
  await sb.from('mission_logs').insert({
    mission_id: missionId, actor_id: actorId, action: 'epave_demande',
    notes: `Épave à décider (CPR ou Axel) : demande envoyée — ${prevenus.notifs} notification(s), ${prevenus.mails} mail(s)`
      + (origine === 'parti' ? ' ; véhicule déjà sorti, pas d’étiquette' : ''),
    metadata: { origine, ...prevenus },
  }).then(() => {}, () => {})
  if (!prevenus.notifs && !prevenus.mails) {
    await informerMobi(await getBusinessNumber('telegram_chat_mobi'), `⚠️ Épave à décider — personne n'a été prévenu\n${vehiculeTexte(m)} (fiche #${m.mission_number}) : aucun compte ni mail atteint. Vérifier les réglages « Épave à décider » (Réglages métier, Fourrière).`, [], 'Épaves', { lien: `${APP_URL}/dispatch/epaves/${m.id}`, cle: `epave-personne-${m.id}` }).catch(() => {})
  }
  return { ok: true, prevenus }
}

/** Imprime l'étiquette « ABANDON / ÉPAVE – RECYCLAGE » avec la décision (mention écartée barrée). */
export async function imprimerEtiquetteEpave(sb: any, missionId: string, actorId: string | null): Promise<{ ok: boolean; enFile: boolean; erreur: string | null }> {
  try {
    const { data: m } = await sb.from('incoming_missions').select(COLS).eq('id', missionId).maybeSingle()
    if (!m) return { ok: false, enFile: false, erreur: 'fiche introuvable' }
    if (!m.abandon_at && !m.epave_demande_at) return { ok: false, enFile: false, erreur: 'ni abandon ni mise en épave sur cette fiche' }
    // Abandon d'avant le 04/12/2026 (aucune demande) : ancienne étiquette, CPR et AXEL à entourer.
    if (!m.epave_decision && m.epave_demande_at) return { ok: false, enFile: false, erreur: 'en attente de la décision CPR ou Axel' }
    const parent = m.dossier_leg && m.parent_mission_id
      ? (await sb.from('incoming_missions').select('mission_number').eq('id', m.parent_mission_id).maybeSingle()).data
      : null
    const v = m.abandon_data?.vehicle || {}
    const titre = m.abandon_at ? 'ABANDON' : 'ÉPAVE'
    const zpl = buildAbandonLabelZPL({
      missionNumber: parent?.mission_number ?? m.mission_number ?? null,
      brand: v.brand || m.vehicle_brand, model: v.model || m.vehicle_model,
      plate: v.plate || m.vehicle_plate, vin: v.vin || m.vehicle_vin,
      abandonAt: m.abandon_at || m.epave_demande_at, choix: m.epave_decision || null, titre,
    })
    const nom = `« ${titre === 'ABANDON' ? 'Abandon' : 'Épave'} – recyclage »${m.epave_decision ? ` (${LIBELLE_CHOIX[m.epave_decision as ChoixEpave]})` : ''}`
    const r = await printZPLRaw(zpl, { missionId, context: 'abandon_label' })
    await sb.from('mission_logs').insert({
      mission_id: missionId, actor_id: actorId,
      action: r.ok ? 'label_printed' : 'label_print_failed',
      notes: r.ok ? `Étiquette ${nom} imprimée`
        : r.queued ? `Étiquette ${nom} en attente : imprimante injoignable, elle sortira dès qu’elle répond`
        : `Étiquette ${nom} NON imprimée : ${r.error || 'erreur inconnue'}`,
      metadata: { kind: 'abandon', choix: m.epave_decision, ok: r.ok, queued: !!r.queued, error: r.ok ? null : (r.error || null) },
    }).then(() => {}, () => {})
    return { ok: r.ok, enFile: !!r.queued, erreur: r.ok ? null : (r.error || 'erreur inconnue') }
  } catch (e: any) {
    return { ok: false, enFile: false, erreur: e?.message || 'erreur inconnue' }
  }
}

/** Enregistre la décision. Le premier qui choisit décide : un second choix renvoie la décision déjà prise. */
export async function deciderEpave(sb: any, missionId: string, choix: ChoixEpave, user: { id: string | null; name: string | null }):
  Promise<{ ok: boolean; deja?: { decision: ChoixEpave; par: string | null; at: string }; etiquette?: { ok: boolean; enFile: boolean; erreur: string | null } | null; erreur?: string }> {
  const nowIso = new Date().toISOString()
  const { data: m, error } = await sb.from('incoming_missions')
    .update({ epave_decision: choix, epave_decision_at: nowIso, epave_decision_by: user.id })
    .eq('id', missionId).is('epave_decision', null).not('epave_demande_at', 'is', null)
    .select(COLS).maybeSingle()
  if (error) return { ok: false, erreur: error.message }
  if (!m) {
    const { data: cur } = await sb.from('incoming_missions').select('epave_decision, epave_decision_at, epave_decision_by, epave_demande_at').eq('id', missionId).maybeSingle()
    if (!cur) return { ok: false, erreur: 'Fiche introuvable' }
    if (!cur.epave_demande_at) return { ok: false, erreur: 'Aucune demande de décision sur cette fiche' }
    const { data: u } = cur.epave_decision_by ? await sb.from('users').select('name').eq('id', cur.epave_decision_by).maybeSingle() : { data: null }
    return { ok: false, deja: { decision: cur.epave_decision, par: (u as any)?.name || null, at: cur.epave_decision_at } }
  }
  await sb.from('mission_logs').insert({
    mission_id: missionId, actor_id: user.id, action: 'epave_decision',
    notes: `Épave : ${LIBELLE_CHOIX[choix]} — décidé par ${user.name || '—'}`,
    metadata: { choix, origine: m.epave_origine },
  }).then(() => {}, () => {})
  const etiquette = m.epave_origine === 'parti' ? null : await imprimerEtiquetteEpave(sb, missionId, user.id)
  const imp = !etiquette ? 'véhicule déjà sorti, pas d’étiquette'
    : etiquette.ok ? 'étiquette imprimée au parc' : etiquette.enFile ? 'étiquette en attente de l’imprimante' : `étiquette NON imprimée (${etiquette.erreur})`
  await informerMobi(await getBusinessNumber('telegram_chat_mobi'),
    `🚗 Épave ${vehiculeTexte(m)} → ${LIBELLE_CHOIX[choix]}\nDécidé par ${user.name || '—'} · fiche #${m.mission_number} · ${imp}`,
    [], 'Épaves', { lien: `${APP_URL}/dispatch/epaves/${m.id}`, cle: `epave-decision-${m.id}` }).catch(() => {})
  return { ok: true, etiquette }
}

/** Annule une demande encore sans décision (abandon annulé, erreur de saisie). */
export async function annulerDemandeEpave(sb: any, missionId: string, actorId: string | null, pourquoi: string): Promise<void> {
  const { data } = await sb.from('incoming_missions')
    .update({ epave_demande_at: null, epave_demande_by: null, epave_origine: null, epave_rappel_at: null, epave_relais_at: null, epave_alerte_at: null })
    .eq('id', missionId).not('epave_demande_at', 'is', null).is('epave_decision', null).select('id').maybeSingle()
  if (data) await sb.from('mission_logs').insert({ mission_id: missionId, actor_id: actorId, action: 'epave_demande_annulee', notes: `Épave à décider : demande retirée (${pourquoi})` }).then(() => {}, () => {})
}

/** Cron : rappel au décideur après 24 h, relais après 48 h, alerte Supervision après 72 h. */
export async function relancerEpaves(sb: any): Promise<{ rappels: number; relais: number; alertes: number }> {
  const out = { rappels: 0, relais: 0, alertes: 0 }
  const { data } = await sb.from('incoming_missions').select(COLS)
    .not('epave_demande_at', 'is', null).is('epave_decision', null).order('epave_demande_at').limit(200)
  const now = Date.now()
  for (const m of data || []) {
    const age = now - new Date(m.epave_demande_at).getTime()
    if (age >= 24 * H && !m.epave_rappel_at) {
      await sb.from('incoming_missions').update({ epave_rappel_at: new Date().toISOString() }).eq('id', m.id)
      const p = await prevenir(sb, m, 'decideurs', 'rappel').catch(() => ({ notifs: 0, mails: 0 }))
      await sb.from('mission_logs').insert({ mission_id: m.id, action: 'epave_rappel', notes: `Épave à décider : rappel au décideur (24 h) — ${p.notifs} notification(s), ${p.mails} mail(s)` }).then(() => {}, () => {})
      out.rappels++
    }
    if (age >= 48 * H && !m.epave_relais_at) {
      await sb.from('incoming_missions').update({ epave_relais_at: new Date().toISOString() }).eq('id', m.id)
      const p = await prevenir(sb, m, 'relais', 'relais').catch(() => ({ notifs: 0, mails: 0 }))
      await sb.from('mission_logs').insert({ mission_id: m.id, action: 'epave_relais', notes: `Épave sans décision après 48 h : demande envoyée à Momo — ${p.notifs} notification(s), ${p.mails} mail(s)` }).then(() => {}, () => {})
      out.relais++
    }
    if (age >= 72 * H && !m.epave_alerte_at) {
      await sb.from('incoming_missions').update({ epave_alerte_at: new Date().toISOString() }).eq('id', m.id)
      await informerMobi(await getBusinessNumber('telegram_chat_mobi'),
        `⏰ Épave sans décision depuis 72 h\n${vehiculeTexte(m)} (fiche #${m.mission_number}) : ni Axel ni Momo n'ont choisi CPR ou Axel.`,
        [], 'Épaves', { lien: `${APP_URL}/dispatch/epaves/${m.id}`, cle: `epave-72h-${m.id}` }).catch(() => {})
      out.alertes++
    }
  }
  return out
}
