// src/lib/missions/saisie-dossier.ts
//
// Logique métier des DOSSIERS DE FACTURATION SAISIE (table saisie_dossiers).
// Machine à états + génération d'état de frais (numérotation EF séquentielle,
// snapshot des lignes, avancement du pipeline). Utilisé par les routes
// /api/fourriere/saisies*. Olivier 2026-08-09.

import { randomUUID } from 'crypto'
import { computeSaisieBilling, type SaisieRecipient } from '@/lib/missions/saisie-billing'
import { renderEtatFraisPdf } from '@/lib/missions/saisie-etat-frais-pdf'
import { sendEmail, emailLayout, button, infoRow, divider } from '@/lib/emails'
import { hasValidRequisitoire, isRequisitoireDoc, REQUISITOIRE_DOC_ERROR } from '@/lib/requisitoire/doc'
import { getBusinessText } from '@/lib/settings/business'

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://app.verviersdepannage.com'
const FOURRIERE_FROM = 'fourriere@verviersdepannage.be'

// Boîtes SPF Justice (Olivier 2026-08-09) — routées selon le MOTIF de saisie :
//   • Saisie générale + Défaut d'assurance → Parquet
//   • Saisie judiciaire                     → Frais de justice
// Boîtes lues dans les réglages métier (mail_parquet / mail_frais_justice), repli = valeurs historiques.

/** Boîte destinataire selon le destinataire + le motif. null si inconnue (ex client sans email). */
/** Frais de justice = saisie judiciaire OU levée aux frais de justice (Olivier 21/09/2026 :
 *  « quand ce sont des frais de justice, on doit envoyer à une adresse spécifique »).
 *  Avant, seule la saisie judiciaire était routée vers cette boîte : une levée
 *  « frais de justice » sur un motif SAISIE partait au Parquet (#10143374, 19/09). */
/** Libellé véhicule pour l'objet du mail et le nom des pièces : plaque, sinon châssis (plaque « ????? » à la saisie, 10143374). */
export function vehicleLabel(plate?: string | null, vin?: string | null): string {
  const p = String(plate || '').trim()
  if (p && !/^[?\-_.\s]+$/.test(p)) return p
  const v = String(vin || '').trim()
  return v || 'véhicule'
}

export function isFraisDeJustice(motifCode?: string | null, leveePayer?: string | null): boolean {
  return String(motifCode || '').toUpperCase() === 'SAISIE_JUDICIAIRE' || String(leveePayer || '') === 'frais_justice'
}

export async function resolveRecipientEmail(recipient: SaisieRecipient, motifCode?: string | null, clientEmail?: string | null, leveePayer?: string | null): Promise<{ email: string; label: string } | null> {
  const MAIL_PARQUET = await getBusinessText('mail_parquet')
  const MAIL_FRAIS_JUSTICE = await getBusinessText('mail_frais_justice')
  if (recipient === 'parquet') {
    const judiciaire = isFraisDeJustice(motifCode, leveePayer)
    return judiciaire
      ? { email: MAIL_FRAIS_JUSTICE, label: 'Frais de justice (Verviers)' }
      : { email: MAIL_PARQUET, label: 'Parquet' }
  }
  if (recipient === 'client') {
    const e = (clientEmail || '').trim()
    return e && /@/.test(e) ? { email: e, label: 'Client' } : null
  }
  return null  // domaine : à câbler
}

// ── Auto-intégration des NOUVELLES saisies ───────────────────────────────────
// À partir de la date `saisie_autointegrate_since` (app_settings), toute mission
// police_saisie en parc crée automatiquement son dossier. Le parc antérieur reste
// intégré à la main (tri). Olivier 2026-08-10.
export const SAISIE_MISSION_SNAP = 'id, dossier_number, vehicle_plate, vehicle_brand, vehicle_model, parked_at, received_at, status, levee_saisie_at, levee_saisie_date, levee_saisie_type, domaine_remise_date, domaine_enlevement_date, saisie_motif_code, saisie_motif_label'

export function snapshotSaisieMission(m: any) {
  return {
    mission_id:    m.id,
    vehicle_plate: m.vehicle_plate || null,
    vehicle_brand: m.vehicle_brand || null,
    vehicle_model: m.vehicle_model || null,
    dossier_ref:   m.dossier_number || null,
    parked_at:     (m.parked_at || m.received_at || '').slice(0, 10) || null,
    levee_date:    m.levee_saisie_date ? String(m.levee_saisie_date).slice(0, 10) : null,
    motif_code:    m.saisie_motif_code || null,
    motif_label:   m.saisie_motif_label || null,
  }
}

// Plancher de PÉRIMÈTRE : on ne traite que les saisies entrées à partir de cette
// date (juin 2026). Les plus anciennes (ancien système / TowSoft) sont ignorées.
// Configurable via app_settings.saisie_scope_from. Olivier 2026-08-10.
export async function saisieScopeFrom(sb: any): Promise<string> {
  const { data } = await sb.from('app_settings').select('value').eq('key', 'saisie_scope_from').maybeSingle()
  try { return data?.value ? JSON.parse(data.value) : '2026-06-01' } catch { return '2026-06-01' }
}

export async function autoIntegrateNewSaisies(sb: any): Promise<number> {
  const { data: cfg } = await sb.from('app_settings').select('value').eq('key', 'saisie_autointegrate_since').maybeSingle()
  let since = ''
  try { since = cfg?.value ? JSON.parse(cfg.value) : '' } catch {}
  if (!since) return 0   // désactivé tant que la date n'est pas posée

  const { data: linkedRows } = await sb.from('saisie_dossiers').select('mission_id')
  const linked = new Set((linkedRows || []).map((d: any) => d.mission_id).filter(Boolean))
  const { data: saisies } = await sb.from('incoming_missions')
    .select(SAISIE_MISSION_SNAP)
    .eq('source', 'police_saisie').eq('status', 'parked')
    .gte('received_at', since).limit(300)
  // Hors circuit Parquet (levée de saisie, véhicule déjà sorti…) → pas de dossier.
  const toCreate = (saisies || []).filter((m: any) => !linked.has(m.id) && !outOfParquetScope(m).out).map(snapshotSaisieMission)
  if (!toCreate.length) return 0
  const { error } = await sb.from('saisie_dossiers').insert(toCreate)
  return error ? 0 : toCreate.length
}

// ── Machine à états (pipeline) ───────────────────────────────────────────────
export const SAISIE_STATES = [
  'en_parc', 'a_facturer', 'ef_envoye', 'accepte', 'refuse',
  'justinvoice', 'liquide', 'facture', 'gardiennage_recurrent', 'clos',
] as const
export type SaisieState = typeof SAISIE_STATES[number]

// Bloc destinataire pour le PDF (adresse + e-mail routé + TVA).
export async function resolveDestinataire(recipient: SaisieRecipient, mission?: any, email?: string | null): Promise<{ name: string; lines: string[] }> {
  if (recipient === 'parquet') {
    const fj = isFraisDeJustice(mission?.saisie_motif_code, mission?.levee_saisie_payer)
    return { name: fj ? 'Frais de justice — Parquet de Verviers' : 'Parquet', lines: ['Quai d\'Arona 4, 4500 Huy', email || await getBusinessText(fj ? 'mail_frais_justice' : 'mail_parquet'), 'TVA BE 0308.357.753'] }
  }
  if (recipient === 'domaine')
    return { name: 'SPF Finances — Domaine', lines: ['Recette des domaines', email || ''].filter(Boolean) }
  // client : personne sur place / propriétaire
  const name = mission?.billed_to_name || mission?.client_name || 'Client'
  const lines = [[mission?.incident_address, mission?.incident_city].filter(Boolean).join(', '), email || ''].filter(Boolean)
  return { name, lines: lines.length ? lines : ['—'] }
}

const belgianToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date())

// Dernier jour du mois SUIVANT une date (saisie 14/07 → 31/08) = date à partir de
// laquelle le 1er état de frais est facturable. Olivier 2026-08-10.
export function firstBillableDate(parkedAt: string): string {
  const [y, m] = String(parkedAt).slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10)
}
function addMonthsISO(ymd: string, n: number): string {
  const dt = new Date(String(ymd).slice(0, 10) + 'T00:00:00Z')
  dt.setUTCMonth(dt.getUTCMonth() + n)
  return dt.toISOString().slice(0, 10)
}
const fmtFR = (ymd: string) => String(ymd).slice(0, 10).split('-').reverse().join('/')

// ── HORS CIRCUIT PARQUET ─────────────────────────────────────────────────────
// RÈGLE (Olivier 2026-08-24) : dès qu'il y a une LEVÉE DE SAISIE, il n'y a plus
// de facturation au Parquet — le gardiennage éventuel à partir de cette date se
// facture au client. Le dossier saisie n'a donc plus à être traité ici.
// Idem quand le véhicule est déjà sorti / facturé hors circuit Domaine.
// Exception : circuit Domaine en cours (Date IN / enlèvement) → le dossier vit.
export function outOfParquetScope(m: any): { out: boolean; reason: string } {
  if (!m) return { out: false, reason: '' }
  if (m.domaine_remise_date || m.domaine_enlevement_date) return { out: false, reason: '' }
  const levee = m.levee_saisie_at || m.levee_saisie_date
  // Levée « frais de justice » (Olivier 09/09/2026, 1AJP474) : le dossier RESTE
  // au Parquet, l'état de frais final s'arrête à la date de levée.
  if (levee && m.levee_saisie_payer === 'frais_justice') return { out: false, reason: '' }
  // Levée PROVISOIRE (Olivier 09/12/2026, S-Max 1TKW377) : le véhicule part chez le garagiste mais reste saisi ; à son
  // retour il repasse au tarif saisie, payé par le Parquet (ou par le client s'il vient le rechercher). Le dossier
  // reste donc ouvert : seule une levée DÉFINITIVE fait sortir du circuit Parquet.
  if (levee && m.levee_saisie_type === 'temporaire') return { out: false, reason: '' }
  if (levee) return { out: true, reason: `Levée de saisie du ${fmtFR(String(levee))} — plus de facturation au Parquet.` }
  if (['completed', 'to_invoice', 'cancelled'].includes(String(m.status || '')))
    return { out: true, reason: 'Véhicule sorti / facturé hors circuit Parquet-Domaine.' }
  return { out: false, reason: '' }
}

// Franchise km SAISIE : on ne facture les km qu'AU-DELÀ de 30 km ALLER-RETOUR.
// « On les compte au-dessus de 30 kms aller-retour » — Olivier 2026-08-09.
export const SAISIE_FREE_KM = 30

/** Numéro EF suivant : 1er = EF-AAAA-NNNN ; suivants = même n° suffixé -B, -C… */
function suffixed(base: string, seqIndex: number): string {
  if (seqIndex <= 0) return base
  return `${base}-${String.fromCharCode(65 + seqIndex)}`  // -B, -C, -D…
}

export interface GenerateEfResult {
  pdf: Buffer
  numero: string
  totalHtva: number
  totalTvac: number
  efRowId: string
  periodFrom: string
  periodTo: string
  /** La coupe visée (levée, Date IN…) dépassait une période : cet EF s'arrête à la
   *  période standard, un suivant est encore dû (rattrapage). */
  capped: boolean
  target: string
}

/**
 * Génère un état de frais pour un dossier :
 *  - calcule les lignes (dépannage la 1re fois, puis gardiennage depuis billed_to_date)
 *  - attribue/réutilise le numéro EF
 *  - persiste une ligne saisie_etats_frais + avance le dossier
 *  - renvoie le PDF prêt à afficher/envoyer
 */
export async function generateEtatFrais(
  sb: any,
  dossierId: string,
  opts: { billingTo?: string; recipient?: SaisieRecipient; chargedKmBeyond?: number; roundTripKm?: number; persist?: boolean
    /** Exception décidée par Olivier : une seule période jusqu'à billingTo si elle fait 61 nuits au plus (1RTB478, 09/11/2026). */
    uneSeulePeriode61?: boolean } = {},
  userId?: string | null,
): Promise<GenerateEfResult> {
  const persist = opts.persist !== false   // défaut true ; false = aperçu (ne consomme pas de n°, n'avance pas)
  const { data: d, error } = await sb.from('saisie_dossiers').select('*').eq('id', dossierId).maybeSingle()
  if (error || !d) throw new Error('Dossier introuvable')

  const mission = d.mission_id
    ? (await sb.from('incoming_missions')
        .select('client_name, billed_to_name, incident_address, incident_city, vehicle_class, vehicle_vin, client_email, received_at, requisitoire_at, requisitoire_doc_path, domaine_remise_date, dossier_number, vehicle_plate, vehicle_brand, vehicle_model, levee_saisie_date, levee_saisie_at, levee_saisie_type, levee_saisie_payer')
        .eq('id', d.mission_id).maybeSingle()).data
    : null
  // La fiche fait foi pour le n° de PV et le véhicule (corrigés après coup — 90698, 09/09/2026).
  if (mission?.dossier_number && mission.dossier_number !== d.dossier_ref) { d.dossier_ref = mission.dossier_number; await sb.from('saisie_dossiers').update({ dossier_ref: mission.dossier_number }).eq('id', d.id).then(() => {}, () => {}) }
  if (mission?.vehicle_plate) { d.vehicle_plate = mission.vehicle_plate; d.vehicle_brand = mission.vehicle_brand || d.vehicle_brand; d.vehicle_model = mission.vehicle_model || d.vehicle_model }

  // UN SEUL ÉTAT DE FRAIS PAR SAISIE (Olivier 09/10/2026) : dépannage + gardiennage jusqu'au dernier jour du
  // mois qui suit l'entrée au maximum. Le gardiennage au-delà n'est plus facturé : jamais de deuxième état de
  // frais (renvoyer l'existant reste possible : resendEtatFrais).
  if (persist) {
    const { data: prevEf } = await sb.from('saisie_etats_frais').select('numero, status').eq('dossier_id', dossierId).neq('status', 'annule').limit(1)
    if (prevEf?.length) throw new Error(`Un seul état de frais par saisie : ${prevEf[0].numero} est déjà établi. Le gardiennage au-delà n'est plus facturé — renvoie l'état de frais existant si besoin.`)
  }

  // RÈGLE : on n'établit un état de frais que si le réquisitoire est au dossier —
  // un vrai document PDF/JPG, pas une capture de mail (Olivier 2026-09-03).
  // (L'aperçu reste autorisé pour vérifier le calcul.) Olivier 2026-08-09.
  if (persist && mission && !hasValidRequisitoire(mission)) {
    throw new Error(REQUISITOIRE_DOC_ERROR)
  }

  // Levée définitive « frais de justice » : état de frais FINAL jusqu'à la date
  // de levée (comme la clôture Domaine), sans attendre la 1re période.
  const leveeFJDate = mission?.levee_saisie_payer === 'frais_justice' && mission?.levee_saisie_type !== 'temporaire'
    ? (String(mission.levee_saisie_date || mission.levee_saisie_at || '').slice(0, 10) || null) : null
  const hasDomaine = !!(mission?.domaine_remise_date || d.domaine_remise_date)
  // RÈGLE : le 1er état de frais n'est possible qu'à partir du dernier jour du
  // mois SUIVANT la saisie — SAUF s'il y a une remise Domaine (état de clôture).
  // Olivier 2026-08-10.
  if (persist && !d.billed_to_date && !hasDomaine && !leveeFJDate && d.parked_at) {
    const billable = firstBillableDate(d.parked_at)
    if (belgianToday() < billable) {
      throw new Error(`Première période non atteinte — état de frais facturable à partir du ${fmtFR(billable)}`)
    }
  }

  const recipient = (opts.recipient || d.recipient || 'parquet') as SaisieRecipient
  // Le Domaine a son propre circuit (tableau validé par Rosemarie → facture
  // trimestrielle, module Domaine) : jamais d'état de frais « domaine » ici.
  if (persist && recipient === 'domaine') {
    throw new Error('Le Domaine se facture via le module Domaine (tableau trimestriel), pas par état de frais.')
  }

  // DATE DE COUPE CALCULÉE (jamais saisie à la main). Olivier 2026-08-10 :
  //   • clôture Domaine → Date IN (remise)
  //   • 1er état de frais → dernier jour du mois suivant la saisie
  //   • gardiennage récurrent → dernière coupe + 2 mois
  // opts.billingTo reste prioritaire (le cron fournit déjà la bonne coupe).
  const remiseDate = mission?.domaine_remise_date || d.domaine_remise_date || null
  let billingTo: string
  if (opts.billingTo) billingTo = opts.billingTo.slice(0, 10)
  else if (hasDomaine && remiseDate) billingTo = String(remiseDate).slice(0, 10)
  else if (leveeFJDate) billingTo = leveeFJDate
  else if (!d.billed_to_date) billingTo = firstBillableDate(d.parked_at)
  else billingTo = addMonthsISO(d.billed_to_date, 2)
  // Le propriétaire a déjà payé (facture client) jusqu'à une date → le Parquet ne paie que le solde.
  const billingFrom = [d.billed_to_date, d.client_billed_to_date, d.parked_at].filter(Boolean).map((x: any) => String(x).slice(0, 10)).sort().pop() || d.parked_at
  // JAMAIS plus d'une période par état de frais (Olivier 16/09/2026, GG036SD :
  // « on ne peut pas avoir 225 jours sur un état de frais »). Si la coupe visée
  // (levée frais de justice, Date IN, rattrapage d'un dossier intégré tard)
  // dépasse la période standard — 1er EF : dernier jour du mois suivant l'entrée ;
  // suivants : dernière coupe + 2 mois — on s'arrête à la période standard et
  // sendEtatFrais enchaîne les EF suivants jusqu'à la coupe visée.
  // Règle du 09/10/2026 : la période s'arrête au plus tard au dernier jour du mois qui suit l'entrée (ou plus tôt :
  // remise Domaine, levée). Plus de série d'états de frais : ce qui dépasse n'est pas facturé.
  const firstPeriodEnd = d.parked_at ? firstBillableDate(d.parked_at) : null
  const nuitsPeriode = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T12:00:00Z`) - Date.parse(`${a.slice(0, 10)}T12:00:00Z`)) / 86_400_000)
  const exception61 = !!opts.uneSeulePeriode61 && !!billingFrom && nuitsPeriode(String(billingFrom), billingTo) <= 61
  if (firstPeriodEnd && billingTo > firstPeriodEnd && !exception61) billingTo = firstPeriodEnd
  const capped = false
  const target = billingTo
  // GARDE-FOU : une coupe antérieure au début de période (ex. Date IN Domaine
  // encodée avant l'entrée en parc) produirait un état de frais absurde.
  if (billingFrom && billingTo < String(billingFrom).slice(0, 10)) {
    throw new Error(`Date de coupe incohérente (${fmtFR(billingTo)} avant le début de période ${fmtFR(String(billingFrom))}) — vérifier la Date IN / l'entrée en parc sur la fiche.`)
  }
  const includeDepannage = !d.depannage_billed && !d.depannage_billed_client   // dépannage déjà payé par le propriétaire → pas au Parquet
  // km facturés = au-delà de 30 km aller-retour (franchise). Priorité à une
  // valeur déjà calculée (chargedKmBeyond), sinon on dérive des km aller-retour.
  const km = opts.chargedKmBeyond != null ? opts.chargedKmBeyond
           : opts.roundTripKm != null ? Math.max(0, opts.roundTripKm - SAISIE_FREE_KM)
           : 0

  const billing = await computeSaisieBilling({
    parkedAt: d.parked_at,
    billingTo,
    billingFrom,
    recipient,
    includeDepannage,
    vehicleClass: mission?.vehicle_class || 'car',
    chargedKmBeyond: km,
    leveeSaisieDate: d.levee_date || null,
  })

  // APERÇU : ne consomme pas de numéro, ne persiste rien, n'avance pas le dossier.
  let numero = d.ef_number || 'EDF-APERÇU'
  let efRowId = ''
  if (persist) {
    // Numérotation : 1er EF → attribue le n° au dossier. Suivants → suffixe.
    const { count } = await sb.from('saisie_etats_frais').select('id', { count: 'exact', head: true }).eq('dossier_id', dossierId)
    const existing = count || 0
    let base = d.ef_number
    if (!base) {
      const year = Number(billingTo.slice(0, 4))
      const { data: num, error: rpcErr } = await sb.rpc('next_saisie_ef_number', { p_year: year })
      if (rpcErr || !num) throw new Error('Numérotation EF échouée : ' + (rpcErr?.message || ''))
      base = num as string
      await sb.from('saisie_dossiers').update({ ef_number: base }).eq('id', dossierId)
    }
    numero = suffixed(base, existing)

    const { data: efRow, error: insErr } = await sb.from('saisie_etats_frais').insert({
      dossier_id: dossierId, numero, recipient,
      period_from: billingFrom, period_to: billingTo,
      include_depannage: includeDepannage,
      total_htva: billing.totalHtva, total_tvac: billing.totalTvac,
      lines_json: billing.lines, created_by: userId || null,
    }).select('id').single()
    if (insErr) throw new Error('Insert état de frais échoué : ' + insErr.message)
    efRowId = efRow.id

    // Avancement du dossier : marque le dépannage facturé, la date de coupe, l'état.
    const nextState = ['en_parc', 'a_facturer'].includes(d.state) ? 'ef_envoye' : d.state
    await sb.from('saisie_dossiers').update({
      depannage_billed: d.depannage_billed || includeDepannage,
      billed_to_date: billingTo,
      recipient,
      state: nextState,
      last_ef_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', dossierId)
  }

  // QR de RATTACHEMENT : lien de dépôt de la validation (token du dossier). En
  // persistance on garantit le token ; en aperçu on met un lien générique.
  let valToken: string | null = d.validation_token || null
  if (persist && !valToken) {
    valToken = randomUUID().replace(/-/g, '')
    await sb.from('saisie_dossiers').update({ validation_token: valToken }).eq('id', dossierId)
  }
  const qrUrl = valToken ? validationLink(valToken) : `${APP_URL}/fourriere/saisies`

  const destEmail = (await resolveRecipientEmail(recipient, d.motif_code, mission?.client_email, mission?.levee_saisie_payer))?.email || null

  const pdf = await renderEtatFraisPdf({
    numero,
    dateEmission: billingTo,
    recipient,
    destinataire: await resolveDestinataire(recipient, mission, destEmail),
    pv: d.dossier_ref,
    dateSaisie: mission?.received_at || d.parked_at,
    parkedAt: d.parked_at,
    periodFrom: billingFrom,
    periodTo: billingTo,
    plate: d.vehicle_plate,
    vehicle: [d.vehicle_brand, d.vehicle_model].filter(Boolean).join(' '),
    vin: mission?.vehicle_vin || null,
    motif: d.motif_label || null,
    billing,
    qrUrl,
  })

  return { pdf, numero, totalHtva: billing.totalHtva, totalTvac: billing.totalTvac, efRowId, periodFrom: String(billingFrom || d.parked_at || '').slice(0, 10), periodTo: billingTo, capped, target }
}

// ── Re-génération du PDF d'un état de frais EXISTANT ─────────────────────────
// Même numéro, mêmes période / lignes / montants (repris de la ligne
// saisie_etats_frais), mais infos véhicule et destinataire ACTUELS de la fiche.
// Cas d'usage : marque/modèle/châssis corrigés après émission (Olivier
// 2026-09-09, 90698 / EDF-2026-0053 déjà validé et déposé). Ne consomme rien,
// n'avance rien, n'envoie rien.
export async function renderEtatFraisFromRow(sb: any, dossierId: string, efRowId: string): Promise<{ pdf: Buffer; numero: string }> {
  const [{ data: d }, { data: ef }] = await Promise.all([
    sb.from('saisie_dossiers').select('*').eq('id', dossierId).maybeSingle(),
    sb.from('saisie_etats_frais').select('*').eq('id', efRowId).eq('dossier_id', dossierId).maybeSingle(),
  ])
  if (!d) throw new Error('Dossier introuvable')
  if (!ef) throw new Error('État de frais introuvable pour ce dossier')
  const mission = d.mission_id
    ? (await sb.from('incoming_missions')
        .select('client_name, billed_to_name, incident_address, incident_city, vehicle_class, vehicle_vin, vehicle_plate, vehicle_brand, vehicle_model, client_email, received_at, domaine_remise_date')
        .eq('id', d.mission_id).maybeSingle()).data
    : null
  const recipient = (ef.recipient || d.recipient || 'parquet') as SaisieRecipient
  const lines = Array.isArray(ef.lines_json) ? ef.lines_json : []
  const billing = {
    lines,
    totalHtva: Number(ef.total_htva ?? lines.reduce((t: number, l: any) => t + Number(l.total || 0), 0)),
    totalTvac: Number(ef.total_tvac ?? 0),
    recipient,
  }
  const destEmail = (await resolveRecipientEmail(recipient, d.motif_code, mission?.client_email, mission?.levee_saisie_payer))?.email || null
  const qrUrl = d.validation_token ? validationLink(d.validation_token) : `${APP_URL}/fourriere/saisies`
  const pdf = await renderEtatFraisPdf({
    numero: ef.numero,
    dateEmission: ef.period_to || (ef.created_at ? String(ef.created_at).slice(0, 10) : belgianToday()),
    recipient,
    destinataire: await resolveDestinataire(recipient, mission, destEmail),
    pv: d.dossier_ref,
    // Le dossier fait foi (date corrigée à la demande de la taxation, EDF-2026-0024, 09/10/2026).
    dateSaisie: d.parked_at || mission?.received_at,
    parkedAt: d.parked_at,
    periodFrom: ef.period_from || d.parked_at,
    periodTo: ef.period_to,
    plate: mission?.vehicle_plate || d.vehicle_plate,
    vehicle: [mission?.vehicle_brand || d.vehicle_brand, mission?.vehicle_model || d.vehicle_model].filter(Boolean).join(' '),
    vin: mission?.vehicle_vin || null,
    motif: d.motif_label || null,
    billing,
    qrUrl,
  })
  return { pdf, numero: ef.numero }
}

// ── RENVOI d'un état de frais existant (corrigé) ─────────────────────────────
// Même numéro, PDF reconstruit avec les données véhicule actuelles (cf.
// renderEtatFraisFromRow) + réquisitoire, au même destinataire. Cas : le
// Parquet a retourné l'état parce que marque / châssis / PVI ne collaient pas
// avec le réquisitoire (90698, 03/09/2026). L'état repasse « envoyé ».
/** Facture client PAYÉE pour ce véhicule depuis sa mise en parc (fiche VD Soft OU devis de l'ERP lié au véhicule —
 *  ce qui couvre les factures de l'époque Towsoft). Le client a payé ⇒ pas d'état de frais au Parquet
 *  (Olivier 18/10/2026 : « si Towsoft indique facture ok, il ne faut pas d'état de frais » — EDF-0026, EDF-0106). */
export async function factureClientPayee(plate: string | null, missionId: string | null, depuis: string | null): Promise<string | null> {
  try {
    const { odooRpc } = await import('@/lib/odoo')
    const ids = new Set<number>()
    if (missionId) {
      const sb = (await import('@/lib/supabase')).createAdminClient()
      const { data: m } = await sb.from('incoming_missions').select('invoice_odoo_id').eq('id', missionId).maybeSingle()
      if (m?.invoice_odoo_id) ids.add(m.invoice_odoo_id)
      const { data: bi } = await sb.from('mission_billed_items').select('invoice_odoo_id').eq('mission_id', missionId)
      for (const b of bi || []) if (b.invoice_odoo_id) ids.add(b.invoice_odoo_id)
    }
    const p = String(plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (p.length >= 5 && !/^\d+$/.test(p)) {
      const tiret = /^\d[A-Z]{3}\d{3}$/.test(p) ? `${p[0]}-${p.slice(1, 4)}-${p.slice(4)}` : p
      const veh: any[] = await odooRpc('fleet.vehicle', 'search_read', [['|', ['license_plate', 'ilike', p], ['license_plate', 'ilike', tiret]]], { fields: ['id'], context: { active_test: false } })
      if (veh.length) {
        const so: any[] = await odooRpc('sale.order', 'search_read', [[['x_studio_many2one_field_78n_1j6fmmeom', 'in', veh.map(v => v.id)]]], { fields: ['invoice_ids'] })
        for (const s of so) for (const i of s.invoice_ids || []) ids.add(i)
      }
    }
    if (!ids.size) return null
    const inv: any[] = await odooRpc('account.move', 'read', [[...ids]], { fields: ['name', 'move_type', 'state', 'payment_state', 'partner_id', 'invoice_date'] })
    const debut = depuis ? new Date(+new Date(depuis) - 3 * 864e5).toISOString().slice(0, 10) : '0000'
    const f = inv.find(i => i.move_type === 'out_invoice' && i.state === 'posted' && ['paid', 'in_payment'].includes(i.payment_state)
      && String(i.invoice_date || '') >= debut && !/parquet|justice|spf|domaine|fin shop/i.test(String(i.partner_id?.[1] || '')))
    return f ? `${f.name} (${f.partner_id?.[1] || 'client'})` : null
  } catch { return null }
}

const REQUISITOIRE_MANQUANT = 'Réquisitoire manquant (PDF ou JPG) : l’état de frais ne part pas au Parquet sans lui. Demande-le à la police depuis la fiche.'

export async function resendEtatFrais(sb: any, dossierId: string, efRowId: string, userId?: string | null): Promise<SendEfResult> {
  const { data: d } = await sb.from('saisie_dossiers').select('*').eq('id', dossierId).maybeSingle()
  if (!d) return { ok: false, error: 'Dossier introuvable' }
  const { data: ef } = await sb.from('saisie_etats_frais').select('id, numero, recipient, total_tvac').eq('id', efRowId).eq('dossier_id', dossierId).maybeSingle()
  if (!ef) return { ok: false, error: 'État de frais introuvable' }
  const recipient = (ef.recipient || d.recipient || 'parquet') as SaisieRecipient
  let clientEmail: string | null = null, vin: string | null = null, reqDocPath: string | null = null, plate: string | null = d.vehicle_plate, leveePayer: string | null = null
  if (d.mission_id) {
    const { data: m } = await sb.from('incoming_missions').select('client_email, vehicle_vin, vehicle_plate, requisitoire_doc_path, levee_saisie_payer').eq('id', d.mission_id).maybeSingle()
    clientEmail = m?.client_email || null; vin = m?.vehicle_vin || null; reqDocPath = m?.requisitoire_doc_path || null; plate = m?.vehicle_plate || plate; leveePayer = m?.levee_saisie_payer || null
  }
  const dest = await resolveRecipientEmail(recipient, d.motif_code, clientEmail, leveePayer)
  if (!dest) return { ok: false, error: recipient === 'client' ? "Email du client inconnu (compléter la fiche)" : 'Destinataire non configuré' }
  // Jamais d'état de frais au Parquet / aux frais de justice sans réquisitoire PDF ou JPG (Olivier 16/10/2026 :
  // « l'EDF n'aurait pas dû partir sans réquisitoire » — EDF-2026-0035, 1FIX936, parti le 09/08 avec une capture de mail).
  if (recipient === 'parquet' && !(reqDocPath && isRequisitoireDoc(reqDocPath))) return { ok: false, error: REQUISITOIRE_MANQUANT }
  if (recipient === 'parquet') {
    const payee = await factureClientPayee(plate ?? d.vehicle_plate, d.mission_id, d.parked_at)
    if (payee) return { ok: false, error: `Le client a déjà payé (facture ${payee}) : pas d'état de frais au Parquet.` }
  }
  let gen: { pdf: Buffer; numero: string }
  try { gen = await renderEtatFraisFromRow(sb, dossierId, efRowId) }
  catch (e: any) { return { ok: false, error: e?.message || 'Génération échouée' } }
  let token = d.validation_token
  if (!token) { token = randomUUID().replace(/-/g, ''); await sb.from('saisie_dossiers').update({ validation_token: token }).eq('id', dossierId) }
  const attachments: { name: string; contentType: string; contentBytes: string }[] = [
    { name: `etat-de-frais-${gen.numero}.pdf`, contentType: 'application/pdf', contentBytes: gen.pdf.toString('base64') },
  ]
  if (reqDocPath && isRequisitoireDoc(reqDocPath)) {
    try {
      const { data: blob } = await sb.storage.from('mission-remarks').download(reqDocPath)
      if (blob) {
        const buf = Buffer.from(await blob.arrayBuffer())
        const ext = (reqDocPath.split('.').pop() || 'pdf').toLowerCase()
        const ct = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : 'application/octet-stream'
        attachments.push({ name: `requisitoire-${vehicleLabel(plate, vin)}.${ext}`, contentType: ct, contentBytes: buf.toString('base64') })
      }
    } catch (e: any) { console.warn('[saisie] réquisitoire non joint :', e?.message) }
  }
  // « version corrigée » seulement si cet état de frais était déjà parti (02/12/2026 : EDF-2026-0157 et 0158, premiers
  // envois faits par cette fonction après un rattrapage, portaient à tort « version corrigée »).
  const subject = `État de frais ${gen.numero} — ${vehicleLabel(plate, vin)}${d.sent_at ? ' (version corrigée)' : ''}`
  try {
    await sendEmail(dest.email, subject, buildEfEmailHtml(d, gen.numero, Number(ef.total_tvac || 0), validationLink(token), vin), dest.label, undefined, attachments, FOURRIERE_FROM)
  } catch (e: any) { return { ok: false, error: `Envoi impossible : ${e?.message || e}` } }
  const now = new Date().toISOString()
  await sb.from('saisie_etats_frais').update({ status: 'envoye', validation_doc_path: null, validation_at: null, status_note: `Renvoyé corrigé le ${now.slice(0, 10)} à ${dest.email}` }).eq('id', efRowId)
  await sb.from('saisie_dossiers').update({ sent_to: dest.email, sent_at: now, state: 'ef_envoye', updated_at: now }).eq('id', dossierId)
  if (d.mission_id) await sb.from('mission_remarks').insert({ mission_id: d.mission_id, created_by: userId || null, text: `📧 État de frais ${gen.numero} RENVOYÉ corrigé (même numéro, données véhicule à jour) à ${dest.email}.` }).then(() => {}, () => {})
  return { ok: true, email: dest.email, numero: gen.numero }
}

// ── Envoi de l'état de frais au destinataire (mail + lien de dépôt validation) ─
export interface SendEfResult { ok: boolean; email?: string; numero?: string; error?: string; count?: number }

export function validationLink(token: string): string { return `${APP_URL}/saisie-validation/${token}` }

function buildEfEmailHtml(d: any, numero: string, totalTvac: number, link: string, vin?: string | null): string {
  const veh = [d.vehicle_brand, d.vehicle_model].filter(Boolean).join(' ') || '—'
  const eur = `${totalTvac.toFixed(2).replace('.', ',')} €`
  const content = `
    <p style="margin:0 0 4px;font-size:22px;font-weight:700;color:#111;">État de frais ${numero}</p>
    <p style="margin:0 0 20px;font-size:14px;color:#888;">Verviers Dépannage SA</p>
    <p style="margin:0 0 16px;font-size:14px;color:#333;line-height:1.6;">
      Madame, Monsieur,<br><br>
      Veuillez trouver ci-joint l'état de frais relatif au véhicule saisi repris ci-dessous.
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;">
      ${infoRow('Plaque', d.vehicle_plate || '—')}
      ${infoRow('Véhicule', veh)}
      ${vin ? infoRow('N° de châssis (VIN)', vin) : ''}
      ${d.dossier_ref ? infoRow('N° PV', d.dossier_ref) : ''}
      ${infoRow('Montant TVAC', eur)}
    </table>
    ${divider()}
    <p style="margin:0 0 16px;font-size:14px;color:#333;line-height:1.6;">
      Auriez-vous l'amabilité de nous <strong>retourner le présent état de frais signé</strong>, pour accord ou pour refus,
      par retour de courriel ou par courrier&nbsp;?
    </p>
    <p style="margin:0 0 16px;font-size:14px;color:#333;line-height:1.6;">
      Vous pouvez également, si vous le préférez, le déposer directement en ligne&nbsp;:
    </p>
    <p style="margin:0 0 24px;text-align:center;">${button(link, 'Déposer l\'état de frais signé')}</p>
    <p style="margin:24px 0 0;font-size:13px;color:#888;">Nous vous remercions par avance.<br>Le service Fourrière — Verviers Dépannage</p>
  `
  return emailLayout(content, `État de frais ${numero}`)
}

/** Génère l'état de frais, l'envoie au destinataire routé (selon motif) avec lien de dépôt. */
export async function sendEtatFrais(
  sb: any,
  dossierId: string,
  opts: { billingTo?: string; recipient?: SaisieRecipient; roundTripKm?: number } = {},
  userId?: string | null,
): Promise<SendEfResult> {
  const { data: d } = await sb.from('saisie_dossiers').select('*').eq('id', dossierId).maybeSingle()
  if (!d) return { ok: false, error: 'Dossier introuvable' }

  const recipient = (opts.recipient || d.recipient || 'parquet') as SaisieRecipient
  // Infos fiche : email client (si destinataire=client) + VIN (si connu, ajouté au mail).
  let clientEmail: string | null = null
  let vin: string | null = null
  let reqDocPath: string | null = null
  let leveePayer: string | null = null
  if (d.mission_id) {
    const { data: m } = await sb.from('incoming_missions').select('client_email, vehicle_vin, requisitoire_doc_path, dossier_number, vehicle_plate, vehicle_brand, vehicle_model, levee_saisie_payer').eq('id', d.mission_id).maybeSingle()
    clientEmail = m?.client_email || null
    vin = m?.vehicle_vin || null
    reqDocPath = m?.requisitoire_doc_path || null
    leveePayer = m?.levee_saisie_payer || null
  }
  const dest = await resolveRecipientEmail(recipient, d.motif_code, clientEmail, leveePayer)
  if (!dest) return { ok: false, error: recipient === 'client' ? "Email du client inconnu (compléter la fiche)" : 'Destinataire Domaine non configuré' }
  // Jamais d'état de frais au Parquet / aux frais de justice sans réquisitoire PDF ou JPG (Olivier 16/10/2026 :
  // « l'EDF n'aurait pas dû partir sans réquisitoire » — EDF-2026-0035, 1FIX936, parti le 09/08 avec une capture de mail).
  if (recipient === 'parquet' && !(reqDocPath && isRequisitoireDoc(reqDocPath))) return { ok: false, error: REQUISITOIRE_MANQUANT }
  if (recipient === 'parquet') {
    const payee = await factureClientPayee(d.vehicle_plate, d.mission_id, d.parked_at)
    if (payee) return { ok: false, error: `Le client a déjà payé (facture ${payee}) : pas d'état de frais au Parquet.` }
  }

  // Génère (persiste) l'état de frais.
  // Ou LA SÉRIE d'états de frais quand la coupe visée dépasse une période
  // (rattrapage / levée / Date IN) : un EF par période, tous dans le même mail.
  const gens: GenerateEfResult[] = []
  try {
    for (let i = 0; i < 24; i++) {
      const g = await generateEtatFrais(sb, dossierId, { ...opts, recipient, persist: true }, userId)
      gens.push(g)
      if (!g.capped) break
    }
  } catch (e: any) {
    if (!gens.length) return { ok: false, error: e?.message || 'Génération échouée' }
    console.error('[saisie] série EF interrompue après', gens.length, ':', e?.message)
  }
  const gen = gens[gens.length - 1]

  // Token de dépôt de la validation : generateEtatFrais l'a garanti → on le relit.
  let token = d.validation_token
  if (!token) {
    const { data: dd } = await sb.from('saisie_dossiers').select('validation_token').eq('id', dossierId).maybeSingle()
    token = dd?.validation_token
  }
  if (!token) {
    token = randomUUID().replace(/-/g, '')
    await sb.from('saisie_dossiers').update({ validation_token: token }).eq('id', dossierId)
  }

  // Pièces jointes : l'état de frais + le RÉQUISITOIRE (téléchargé du bucket).
  const attachments: { name: string; contentType: string; contentBytes: string }[] = gens.map(g => (
    { name: `etat-de-frais-${g.numero}.pdf`, contentType: 'application/pdf', contentBytes: g.pdf.toString('base64') }
  ))
  const numeroLabel = gens.length > 1 ? `${gens[0].numero} → ${gen.numero}` : gen.numero
  const totalTvacAll = Math.round(gens.reduce((tot, g) => tot + g.totalTvac, 0) * 100) / 100
  if (reqDocPath && isRequisitoireDoc(reqDocPath)) {
    try {
      const { data: blob } = await sb.storage.from('mission-remarks').download(reqDocPath)
      if (blob) {
        const buf = Buffer.from(await blob.arrayBuffer())
        const ext = (reqDocPath.split('.').pop() || 'pdf').toLowerCase()
        const ct = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : 'application/octet-stream'
        attachments.push({ name: `requisitoire-${vehicleLabel(d.vehicle_plate, vin)}.${ext}`, contentType: ct, contentBytes: buf.toString('base64') })
      }
    } catch (e: any) { console.warn('[saisie] réquisitoire non joint :', e?.message) }
  }

  const subject = `${gens.length > 1 ? `États de frais ${numeroLabel}` : `État de frais ${gen.numero}`} — ${vehicleLabel(d.vehicle_plate, vin)}`
  try {
    await sendEmail(
      dest.email, subject, buildEfEmailHtml(d, numeroLabel, totalTvacAll, validationLink(token), vin),
      dest.label,
      undefined,       // cc
      attachments,
      FOURRIERE_FROM,  // expéditeur (pas de copie interne)
    )
  } catch (e: any) { return { ok: false, error: `Envoi impossible : ${e?.message || e}` } }

  // Si c'était l'état de frais de CLÔTURE Domaine (envoyé au Parquet jusqu'à la
  // Date IN), la facturation future bascule au Domaine.
  const wasCloture = d.pending_action === 'cloture_domaine'
  await sb.from('saisie_dossiers').update({
    sent_to: dest.email, sent_at: new Date().toISOString(), state: 'ef_envoye',
    pending_action: null, pending_action_at: null,
    ...(wasCloture ? { recipient: 'domaine' } : {}),
    updated_at: new Date().toISOString(),
  }).eq('id', dossierId)

  // La fiche déjà sortie du parc (restituée) et restée « à facturer » est facturée par cet état de frais :
  // elle quitte la file de facturation (3 saisies restées bloquées, Olivier 20/10/2026).
  if (d.mission_id) await sb.from('incoming_missions').update({ status: 'completed', invoice_notes: `Facturé par l'état de frais ${numeroLabel} (${dest.email})`, updated_at: new Date().toISOString() })
    .eq('id', d.mission_id).eq('status', 'to_invoice').then(() => {}, () => {})
  if (d.mission_id) await sb.from('mission_logs').insert({ mission_id: d.mission_id, action: 'etat_frais_envoye', notes: `${gens.length > 1 ? 'États de frais' : 'État de frais'} ${numeroLabel} envoyé${gens.length > 1 ? 's' : ''} à ${dest.email} (${totalTvacAll.toFixed(2).replace('.', ',')} € TVAC)`, actor_id: userId || null, metadata: { numeros: gens.map(g => g.numero), email: dest.email } }).then(() => {}, () => {})
  return { ok: true, email: dest.email, numero: numeroLabel, count: gens.length }
}
