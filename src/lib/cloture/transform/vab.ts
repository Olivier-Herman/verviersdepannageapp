// src/lib/cloture/transform/vab.ts
//
// TRANSFORMATION « derrière » pour une mission VAB (Olivier 2026-08-11).
//
// Première brique : le passage ON-SITE → ÉCRAN DE CODE, piloté par un Chromium
// headless (`vabCloseOnSiteBrowser`, prouvé en live sur 56132792). Elle enchaîne
// login → km + 3 derniers du VIN → « Oui » de la pop-up iframe → Unknown VIN →
// signature dessinée → Envoyer → Fin lieu de la panne → écran de code.
//
// Ce qui n'est PAS encore ici : la reprise HTTP à l'écran de code (codes Solution
// et Panne, End, pop-up DSP/REM). Le closer rend `cookieHeader` + `osvstate`
// justement pour ça — cf recette dans la mémoire VAB Comet. Non bloquant : la
// mission arrive à l'écran de code, le dispatch termine en deux clics.
//
// ⚠️ COMPTE VAB PARTAGÉ. Un run headless qui démarre pendant qu'un humain (ou un
// autre run) est sur Comet casse la session des deux côtés. D'où le VERROU
// ci-dessous : un seul pilotage à la fois, et jamais plus d'un par mission.

import { createAdminClient } from '@/lib/supabase'
import { vabCloseOnSiteBrowser } from '@/lib/vab/sign-browser'
import * as cheerio from 'cheerio'

const LOCK_KEY = 'vab_browser_lock'
/** Un run va jusqu'à ~90 s ; au-delà de 6 min le verrou est forcément périmé. */
const LOCK_TTL_MS = 6 * 60 * 1000

/** AssignmentId VAB = les chiffres de l'external_id (ex. « VAB-56132792 » → 56132792). */
export function vabAssignmentId(externalId: string | null | undefined): string | null {
  const digits = String(externalId || '').replace(/\D+/g, '')
  return digits.length >= 6 ? digits : null
}

/**
 * Le bon AssignmentId d'une fiche. L'external_id n'en est un que s'il figure dans les actions VAB liées à la fiche
 * (vab_assignment_ids) ou s'il n'y en a aucune. Un mail VAB réduit à « voir notre message en annexe » donnait le n° de
 * DOSSIER (35457844) au lieu de l'affectation (57021538) : Comet répondait « page vide » et ni l'adresse, ni les
 * pointages, ni la demande de remorquage ne passaient (JJJ53X, 29/11/2026).
 */
export function vabAidFiche(externalId: string | null | undefined, ids: string[] | null | undefined): string | null {
  const aid = vabAssignmentId(externalId)
  const liste = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean)
  if (!liste.length || (aid && liste.includes(aid))) return aid || liste[0] || null
  return liste[0]
}
async function aidCorrige(missionId: string, externalId: string | null | undefined): Promise<string | null> {
  const { data } = await createAdminClient().from('incoming_missions').select('vab_assignment_ids').eq('id', missionId).maybeSingle()
  return vabAidFiche(externalId, (data as any)?.vab_assignment_ids)
}

async function acquireLock(missionId: string): Promise<boolean> {
  const sb = createAdminClient()
  const { data } = await sb.from('app_settings').select('value').eq('key', LOCK_KEY).maybeSingle()
  let cur: any = null
  try { cur = (data as any)?.value ? JSON.parse(String((data as any).value)) : null } catch { cur = null }
  if (cur?.startedAt && Date.now() - new Date(cur.startedAt).getTime() < LOCK_TTL_MS) return false
  await sb.from('app_settings').upsert(
    { key: LOCK_KEY, value: JSON.stringify({ missionId, startedAt: new Date().toISOString() }) },
    { onConflict: 'key' },
  )
  return true
}

async function releaseLock(): Promise<void> {
  const sb = createAdminClient()
  await sb.from('app_settings').upsert({ key: LOCK_KEY, value: JSON.stringify({ startedAt: null }) }, { onConflict: 'key' })
    .then(() => {}, () => {})
}

export interface VabOnSiteInput {
  missionId:   string
  externalId:  string | null
  /** Kilométrage relevé. Absent = mission vélo (« Fiets ») → on saute km + VIN. */
  km?:         string | number | null
  /** 5 derniers du VIN saisis par le chauffeur (le closer n'en garde que 3). */
  vinLastDigits?: string | null
  actorId?:    string | null
  /** Le chauffeur a choisi « Transformer en remorquage » : la clôture sur place crée la demande de remorquage chez VAB. */
  tow?:        boolean
}

/**
 * Pilote l'écran on-site VAB jusqu'à l'écran de code. À lancer en TÂCHE DE FOND
 * (waitUntil) : le run dure 60-90 s, le chauffeur ne doit jamais l'attendre.
 */
export async function runVabOnSite(input: VabOnSiteInput): Promise<void> {
  const sb = createAdminClient()
  const log = (action: string, notes: string, metadata: any = {}) =>
    sb.from('mission_logs').insert({ mission_id: input.missionId, actor_id: input.actorId ?? null, action, notes, metadata })
      .then(() => {}, () => {})

  const assignmentId = await aidCorrige(input.missionId, input.externalId)
  if (!assignmentId) { await log('vab_onsite_skipped', 'VAB : AssignmentId introuvable dans external_id', { externalId: input.externalId }); return }

  // Déjà fait ? (double validation, reprise du chauffeur…)
  const { data: m } = await sb.from('incoming_missions').select('vab_onsite_at, vab_closed_at, vehicle_vin, vehicle_plate, mission_number, vab_vr').eq('id', input.missionId).maybeSingle()
  if ((m as any)?.vab_onsite_at || (m as any)?.vab_closed_at) {
    await log('vab_onsite_skipped', 'VAB : déjà amenée à l’écran de code, on ne rejoue pas', {})
    return
  }

  // ── VÉHICULE DE REMPLACEMENT : PAS D'ÉCRAN DE CODES ──────────────────────
  // Une fiche qui EST la livraison ou l'enlèvement d'un VR (page Delivery / Pickup chez VAB) se clôture par
  // l'assistant de document (infos du conducteur), à la main dans Comet. La clôture sur place la cherchait
  // et échouait (« écran on-site/code non trouvé », 1WXK155 enlèvement de VR, 14/10/2026) : simple rappel.
  const vr: any = (m as any)?.vab_vr
  if (vr && String(vr.aid) === String(assignmentId)) {
    await log('vab_close_skipped', `VAB : véhicule de remplacement — clôture à faire dans Comet (informations du conducteur)`, { assignmentId, vr: true })
    try {
      const { sendNotificationToRoles } = await import('@/lib/notifications/send')
      const qui = [(m as any)?.vehicle_plate, (m as any)?.mission_number ? `n° ${(m as any).mission_number}` : ''].filter(Boolean).join(' · ')
      await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'vab_vr_a_cloturer', {
        title: `VAB ${qui} : véhicule de remplacement à clôturer`,
        body: 'Mission terminée. VAB demande les informations du conducteur : clôture à faire dans Comet.',
        action_url: `/missions/${input.missionId}`,
      } as any)
    } catch { /* le rappel est un plus */ }
    return
  }

  if (!(await acquireLock(input.missionId))) {
    await log('vab_onsite_skipped',
      '⏳ VAB : le compte est déjà utilisé (autre clôture ou session ouverte) — reprise manuelle nécessaire pour cette mission',
      { assignmentId })
    return
  }

  // ── L'ÉCRAN SUR PLACE N'EXISTE QU'AU BOUT DE LA CHAÎNE ────────────────────
  // « écran on-site non trouvé » ne voulait pas dire « écran introuvable » : il
  // voulait dire « pas encore là ». VAB déroule accepté → départ domicile →
  // arrivé sur place, et le formulaire de clôture n'apparaît qu'après la
  // dernière étape. Sur 2KBB116, accepté à la main le 26/08, le navigateur
  // tombait sur un bouton « Départ domicile » et repartait bredouille.
  //
  // `syncVabStep` sait rattraper ces étapes en HTTP pur, une par une, sans
  // navigateur — et ne fait rien quand elles sont déjà passées. On l'appelle
  // donc systématiquement avant d'ouvrir Chromium : c'est idempotent, ça coûte
  // trois requêtes, et ça supprime toute une famille d'échecs.
  try {
    const { syncVabStep } = await import('@/lib/vab/sync')
    await syncVabStep(sb, input.missionId, 'arrive')
  } catch { /* best-effort : l'échec ici ne condamne pas la clôture */ }

  const started = Date.now()
  try {
    const km  = input.km == null || String(input.km).trim() === '' ? '' : String(input.km).trim()
    const vin = String(input.vinLastDigits || '').trim()
    // Châssis complet (lu sur les photos ou fourni par VAB) : VAB peut le réclamer même après
    // « VIN inconnu ». Sans lui, 1DHN965 est resté bloqué le 07/10 et la demande de remorquage
    // n'est partie que 46 min plus tard (Olivier 08/10/2026 : « VD Soft aurait dû lire le VIN et le compléter »).
    const vinFull = (vin.replace(/\s+/g, '').length >= 11 ? vin : String((m as any)?.vehicle_vin || '')).replace(/\s+/g, '').toUpperCase() || undefined
    const r = await vabCloseOnSiteBrowser({ assignmentId, km, vinLastDigits: vin, vinFull })
    const secs = Math.round((Date.now() - started) / 1000)

    // Même relecture HTTP que la clôture remorquage : dans le Chromium sans écran, les listes de
    // codes s'affichent vides et `isCodeScreen()` répond « non » alors que le dossier y est
    // (1DHN965, 07/10 : déclaré en échec, dispatch alerté pour rien). Le HTTP tranche.
    if (!r.onCodeScreen) {
      try {
        const { loginVab } = await import('@/lib/vab/scraper')
        const s2 = await loginVab()
        const html = await (await fetch(
          `https://comet.vab.be/Comet/BreakdownAssignments_Details.aspx?AssignmentId=${assignmentId}`,
          { headers: { 'User-Agent': 'Mozilla/5.0', Cookie: s2.cookieHeader, 'Cache-Control': 'no-store' }, cache: 'no-store' })).text()
        const $$ = cheerio.load(html)
        let n = 0
        $$('select').each((_, e) => { if (/SolutionCodeLevel1/i.test($$(e).attr('id') || '')) n = $$(e).find('option').length })
        if (n > 1) { r.onCodeScreen = true; r.steps.push('écran de codes confirmé en HTTP') }
      } catch { /* la relecture est un bonus : son échec ne change pas le verdict */ }
    }

    if (r.onCodeScreen) {
      await sb.from('incoming_missions')
        .update({ vab_onsite_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', input.missionId)
    }

    await log(
      r.onCodeScreen ? 'vab_onsite_ok' : 'vab_onsite_failed',
      r.onCodeScreen
        ? `VAB : mission amenée à l’écran de code en ${secs}s (${r.steps.join(' → ')}) — codes à valider`
        : `VAB : écran de code non atteint après ${secs}s — ${r.error || 'raison inconnue'}${r.steps.length ? ` (${r.steps.join(' → ')})` : ''}`,
      { assignmentId, km: km || null, vin: vin || null, steps: r.steps, error: r.error ?? null, diag: r.diag ?? null, seconds: secs,
        // cookieHeader + osvstate serviront à la reprise HTTP (codes + End + popup).
        handoff: r.onCodeScreen ? { cookieHeader: r.cookieHeader, osvstate: r.osvstate } : null },
    )
    if (!r.onCodeScreen) await alertOnSiteFailed(input, m, r.error || 'écran de codes non atteint')
  } catch (e: any) {
    await log('vab_onsite_failed', `VAB : erreur pendant le pilotage — ${e?.message || e}`, { assignmentId })
    await alertOnSiteFailed(input, m, String(e?.message || e))
  } finally {
    await releaseLock()
  }
}


/** Après une demande de remorquage : la mission de remorquage existe-t-elle chez VAB ? Sinon, le dispatch le sait tout de suite. */
async function verifierRemorquageVab(missionId: string, aidPanne: string) {
  const sb = createAdminClient()
  const { data: f } = await sb.from('incoming_missions').select('dossier_number, vab_assignment_ids, vehicle_plate, mission_number').eq('id', missionId).maybeSingle()
  const dossier = String((f as any)?.dossier_number || '').split('/')[0].trim()
  const { loginVab, listVabMissions } = await import('@/lib/vab/scraper')
  let trouvee: string | null = null
  for (let i = 0; i < 4 && !trouvee; i++) {
    await new Promise(r => setTimeout(r, 15000))
    const { missions } = await listVabMissions(await loginVab()).catch(() => ({ missions: [] as any[] }))
    const m = missions.find((x: any) => /TowAssignments/i.test(String(x.detailHref || '')) && (!dossier || String(x.missionNumber) === dossier) && !String(x.detailHref).includes(aidPanne))
    if (m) trouvee = String(m.detailHref).replace(/.*AssignmentId=/, '')
  }
  if (trouvee) {
    const ids: string[] = Array.isArray((f as any)?.vab_assignment_ids) ? (f as any).vab_assignment_ids : []
    if (!ids.includes(trouvee)) await sb.from('incoming_missions').update({ vab_assignment_ids: [...ids, trouvee], updated_at: new Date().toISOString() }).eq('id', missionId)
    await sb.from('mission_logs').insert({ mission_id: missionId, action: 'vab_rem_cree', notes: `VAB : mission de remorquage ${trouvee} bien créée chez VAB.`, metadata: { assignmentId: trouvee } }).then(() => {}, () => {})
    return
  }
  // VAB met parfois plusieurs minutes à créer le remorquage (2DMQ193, 1UBD040, H491PJ : 3 fausses alertes les 09-10/12/2026).
  // Pas d'alerte ici : le filet du quart d'heure revérifie et n'alerte qu'après 10 minutes (recontrolerRemorquagesVab).
  await sb.from('mission_logs').insert({ mission_id: missionId, action: 'vab_rem_verif', notes: 'VAB : demande de remorquage partie, mission de remorquage pas encore visible chez VAB — nouvelle vérification dans le quart d’heure.', metadata: { dossier, aidPanne } }).then(() => {}, () => {})
}

/** Délai laissé à VAB pour créer le remorquage avant d'alerter le dispatch. */
const DELAI_REMORQUAGE_MS = 10 * 60 * 1000

/**
 * Seconde vérification, par le filet (cron vab-close-retry), des demandes de remorquage pas encore visibles chez VAB :
 * trouvée dans la liste → rattachée (vab_rem_cree) ; toujours absente après 10 minutes → vab_rem_absent + alerte.
 * `missions` = la liste VAB déjà lue par le filet (pas de connexion de plus).
 */
export async function recontrolerRemorquagesVab(missions: any[]): Promise<void> {
  const sb = createAdminClient()
  const { data: attentes } = await sb.from('mission_logs').select('mission_id, created_at, metadata')
    .eq('action', 'vab_rem_verif').gte('created_at', new Date(Date.now() - 24 * 3600e3).toISOString())
  if (!attentes?.length) return
  const ids = [...new Set((attentes as any[]).map(a => a.mission_id))]
  const { data: suites } = await sb.from('mission_logs').select('mission_id, created_at, action, metadata')
    .in('mission_id', ids).in('action', ['vab_rem_cree', 'vab_rem_absent', 'vab_closed'])
  for (const a of attentes as any[]) {
    const après = ((suites || []) as any[]).filter(x => x.mission_id === a.mission_id && x.created_at > a.created_at)
    if (après.some(x => x.action === 'vab_rem_cree' || x.action === 'vab_rem_absent')) continue
    const dossier = String(a.metadata?.dossier || '')
    const aidPanne = String(a.metadata?.aidPanne || '')
    const m = missions.find((x: any) => /TowAssignments/i.test(String(x.detailHref || '')) && (!dossier || String(x.missionNumber) === dossier) && !String(x.detailHref).includes(aidPanne))
    // Déjà clôturé par le filet entre-temps : c'est qu'il existait.
    const close = après.find(x => x.action === 'vab_closed' && x.metadata?.assignmentId && String(x.metadata.assignmentId) !== aidPanne)
    const trouvee = m ? String(m.detailHref).replace(/.*AssignmentId=/, '') : close ? String(close.metadata.assignmentId) : null
    if (trouvee) {
      const { data: f } = await sb.from('incoming_missions').select('vab_assignment_ids').eq('id', a.mission_id).maybeSingle()
      const idsF: string[] = Array.isArray((f as any)?.vab_assignment_ids) ? (f as any).vab_assignment_ids : []
      if (!idsF.includes(trouvee)) await sb.from('incoming_missions').update({ vab_assignment_ids: [...idsF, trouvee], updated_at: new Date().toISOString() }).eq('id', a.mission_id)
      await sb.from('mission_logs').insert({ mission_id: a.mission_id, action: 'vab_rem_cree', notes: `VAB : mission de remorquage ${trouvee} bien créée chez VAB (apparue après quelques minutes).`, metadata: { assignmentId: trouvee } }).then(() => {}, () => {})
      continue
    }
    if (Date.now() - Date.parse(a.created_at) < DELAI_REMORQUAGE_MS) continue
    await sb.from('mission_logs').insert({ mission_id: a.mission_id, action: 'vab_rem_absent', notes: 'VAB : la demande de remorquage est partie, mais aucune mission de remorquage n’apparaît chez VAB après 10 minutes — à vérifier ou à faire dans Comet.', metadata: { dossier } }).then(() => {}, () => {})
    await alerteComet(a.mission_id, 'demande de remorquage pas reçue par VAB', `Aucune mission de remorquage n'apparaît chez VAB pour le dossier ${dossier || '?'}. À vérifier dans Comet, ou à demander à VAB par téléphone.`)
  }
}

/** Échec de la clôture sur place : le dispatch le sait tout de suite (avant, seul le journal le disait). */
async function alertOnSiteFailed(input: VabOnSiteInput, m: any, raison: string) {
  try {
    const { sendNotificationToRoles } = await import('@/lib/notifications/send')
    const qui = [m?.vehicle_plate, m?.mission_number ? `n° ${m.mission_number}` : ''].filter(Boolean).join(' · ')
    await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'vab_onsite_failed', {
      title: input.tow ? `⚠️ VAB ${qui} : demande de remorquage NON passée` : `⚠️ VAB ${qui} : clôture sur place non passée`,
      body: input.tow
        ? `Le chauffeur a transformé en remorquage mais VAB n'a pas accepté la clôture (${raison.slice(0, 120)}). Fais la demande de remorquage dans Comet maintenant.`
        : `VAB n'a pas accepté la clôture sur place (${raison.slice(0, 120)}). À clôturer dans Comet.`,
      action_url: `/missions/${input.missionId}`,
    } as any)
  } catch (e: any) { console.error('[vab onsite] alerte KO :', e?.message) }
}

// ── KILOMÉTRAGE PRÉSENTÉ À VAB ──────────────────────────────────────────────
// Le relevé de la fiche fait toujours foi quand le chauffeur l'a encodé.
// Quand il manque, on posait « 126 » (consigne d'Olivier du 20/08 : « essaie un
// faux bas style 126 »). Ça ne passe que si VAB n'a aucun relevé antérieur :
// dès qu'il en a un, son validateur refuse — « Le kilométrage est inférieur au
// kilométrage précédent (15759) » — et la clôture s'arrête là. C'est ce qui
// bloquait une partie des dossiers au 31/08.
//
// VAB écrit le relevé précédent dans son message de refus. On le relit donc et
// on repropose ce relevé AUGMENTÉ de 100 à 500 km (Olivier 2026-08-31) : un
// compteur qui a avancé d'un trajet, ce que le validateur accepte.
const RE_KM_PRECEDENT = /kilom[ée]trage\s+pr[ée]c[ée]dent\s*\((\d+)\)/i

/** Le relevé précédent que VAB vient de nous opposer, s'il l'a écrit. */
function kmPrecedentRefuse(steps: string[]): number | null {
  for (const s of steps) {
    const m = String(s).match(RE_KM_PRECEDENT)
    if (m) { const n = Number(m[1]); if (Number.isFinite(n)) return n }
  }
  return null
}

/** Relevé précédent + 100 à 500 km. */
function kmPlausible(precedent: number): string {
  return String(precedent + 100 + Math.floor(Math.random() * 401))
}

// ── CLÔTURE DU REMORQUAGE (tow) ─────────────────────────────────────────────
// Remplace le bouton flottant « Clôturer VAB », retiré le 12/08/2026 : « ça doit
// être automatique, invisible pour le chauffeur » (Olivier). Même appel que
// l’ancienne route vab-close (supprimée le 07/09/2026), déclenché tout seul à la clôture flux 2,
// avec ce que le chauffeur vient de saisir (emplacement du véhicule, de la clé).

/** Nos libellés → valeurs d'option Comet (liste VAB, pas notre config). */
const KEY_LOCATION_VAB: Record<string, string> = {
  'Réception':          '1043',
  'Boîte à clés':       '465',
  'Boîte aux lettres':  '1042',
  'Remise au client':   '463',
  'Dans le véhicule':   '1040',   // clapet réservoir carburant — le plus proche
}
/** Repli = « Boîte à clés », le défaut historique de la modale. */
const KEY_LOCATION_FALLBACK = '465'

export interface VabTowCloseInput {
  missionId:  string
  externalId: string | null
  /** Emplacement du véhicule saisi à la clôture (« Parking », « Dans l'atelier »…). */
  vehicleLocation?: string | null
  /** Emplacement de la clé, dans NOS libellés — traduit ci-dessus. */
  keyLocation?: string | null
  /** Clé récupérée ? false → on ne prétend pas l'avoir déposée quelque part. */
  keyRecovered?: boolean | null
  /** Signature : 'signed' | 'refus' | 'absent' — repris du tronc commun. */
  signature?: string | null
  actorId?: string | null
  /** « Transformer en remorquage » : un échec ici = pas de demande de remorquage chez VAB → alerte dispatch. */
  transformation?: boolean
  /** Clôture « déplacement pour rien » du chauffeur (la fiche n'est pas encore passée en trajet vide). */
  trajetVide?: boolean
  /** Clôture lancée par le chauffeur : le dispatch est prévenu si elle n'aboutit pas (le filet, lui, ne prévient pas). */
  alerteSiEchec?: boolean
}

/** Rappel au dispatch : un dossier VAB à clôturer à la main dans Comet. */
async function alerteComet(missionId: string, titre: string, corps: string) {
  try {
    const sb = createAdminClient()
    const { data: mm } = await sb.from('incoming_missions').select('vehicle_plate, mission_number').eq('id', missionId).maybeSingle()
    const qui = [(mm as any)?.vehicle_plate, (mm as any)?.mission_number ? `n° ${(mm as any).mission_number}` : ''].filter(Boolean).join(' · ')
    const { sendNotificationToRoles } = await import('@/lib/notifications/send')
    await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'vab_onsite_failed', {
      title: `⚠️ VAB ${qui} : ${titre}`, body: corps, action_url: `/missions/${missionId}`,
    } as any)
  } catch (e: any) { console.error('[vab] rappel Comet KO :', e?.message) }
}

/**
 * Issue VAB d'un trajet vide, d'après le motif « déplacement pour rien » du chauffeur (`dpr_<code>`).
 * Famille 815 « Client Pas Aidé » relevée dans Comet. Olivier 13/10/2026 : « attribue un code pour
 * client refuse ». Les autres motifs (autre dépanneur, matériel, hors contrat…) restent à la main.
 */
const VAB_SOLUTION_DPR: Record<string, string> = {
  '21': '815|10101',  // Le client refuse l'intervention → Demande du client
  '20': '815|298',    // Le client est parti avant mon arrivée → Client pas trouvé
  '29': '815|298',    // Mauvaise adresse → Client pas trouvé
  '36': '815|15107',  // Garage fermé / refuse le véhicule → Renvoyé par le garage
  '20g': '815|298',   // Véhicule déjà au garage (13/11/2026) → comme « client parti »
}
export function vabSolutionTrajetVide(panneMotif: string | null | undefined): string | null {
  const code = String(panneMotif || '').match(/^dpr_(\d+g?)$/)?.[1]
  return (code && VAB_SOLUTION_DPR[code]) || null
}

/**
 * Clôture la mission chez VAB (remorquage). À lancer en TÂCHE DE FOND : la
 * séquence HTTP enchaîne plusieurs écrans OutSystems et prend 10-30 s.
 */
export async function runVabTowClose(input: VabTowCloseInput): Promise<void> {
  const sb = createAdminClient()
  const log = async (action: string, notes: string, metadata: any = {}) => {
    await sb.from('mission_logs').insert({ mission_id: input.missionId, actor_id: input.actorId ?? null, action, notes, metadata })
      .then(() => {}, () => {})
    // Transformation ratée ou impossible (compte occupé, dossier pas accepté…) : le dispatch le sait tout de suite.
    // Livraison de véhicule de remplacement : rien n'a échoué, VAB attend les infos du conducteur à la main.
    // L'alerte « demande de remorquage NON passée » envoyait le dispatch faire un remorquage qui n'existe pas
    // (1FIP491, 13/10/2026 : le remorquage du client était une autre fiche) → simple rappel à clôturer.
    if (action === 'vab_close_skipped' && metadata?.vr) {
      try {
        const { data: mm } = await sb.from('incoming_missions').select('vehicle_plate, mission_number').eq('id', input.missionId).maybeSingle()
        const { sendNotificationToRoles } = await import('@/lib/notifications/send')
        const qui = [(mm as any)?.vehicle_plate, (mm as any)?.mission_number ? `n° ${(mm as any).mission_number}` : ''].filter(Boolean).join(' · ')
        await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'vab_vr_a_cloturer', {
          title: `VAB ${qui} : véhicule de remplacement à clôturer`,
          body: 'Livraison terminée. VAB demande les informations du conducteur : clôture à faire dans Comet.',
          action_url: `/missions/${input.missionId}`,
        } as any)
      } catch { /* le rappel est un plus */ }
      return
    }
    if (input.transformation && (action === 'vab_close_failed' || (action === 'vab_close_skipped' && !/déjà clôturée/.test(notes)))) {
      const { data: mm } = await sb.from('incoming_missions').select('vehicle_plate, mission_number').eq('id', input.missionId).maybeSingle()
      await alertOnSiteFailed({ missionId: input.missionId, externalId: input.externalId, tow: true }, mm, notes.replace(/^VAB : /, '').slice(0, 160))
    } else if (input.alerteSiEchec && action === 'vab_close_failed') {
      await alerteComet(input.missionId, 'clôture non passée',
        `VAB n'a pas accepté la clôture du déplacement pour rien (${notes.replace(/^VAB : /, '').slice(0, 120)}). Nouvel essai automatique dans le quart d'heure ; sinon à clôturer dans Comet.`)
    }
  }

  const assignmentId = await aidCorrige(input.missionId, input.externalId)
  if (!assignmentId) { await log('vab_close_skipped', 'VAB : AssignmentId introuvable dans external_id', { externalId: input.externalId }); return }

  const { data: m } = await sb.from('incoming_missions').select('vab_closed_at, mission_type, panne_motif, panne_motif_label').eq('id', input.missionId).maybeSingle()
  // Trajet vide : jamais « Mobilité rétablie » (2EVV422, 13/10/2026). Le motif choisi par le
  // chauffeur donne l'issue « Client Pas Aidé » de VAB ; sans correspondance sûre, la main à l'humain.
  const { isTrajetVide } = await import('@/lib/missions/mission-types')
  const trajetVide = !!input.trajetVide || isTrajetVide((m as any)?.mission_type)
  const solutionTrajetVide = trajetVide ? vabSolutionTrajetVide((m as any)?.panne_motif) : null
  if (trajetVide && !solutionTrajetVide) {
    await log('vab_close_skipped', `VAB : trajet vide (motif ${(m as any)?.panne_motif || 'non renseigné'}) — clôture à faire à la main dans Comet`, { assignmentId, trajetVide: true })
    // Motif sans issue VAB connue (« un autre dépanneur a été envoyé »…) : on ne tente rien, on prévient (Olivier 25/11/2026).
    if (input.alerteSiEchec) await alerteComet(input.missionId, 'déplacement pour rien à clôturer dans Comet',
      `Motif du chauffeur : ${(m as any)?.panne_motif_label || (m as any)?.panne_motif || 'non renseigné'}. Pas de clôture automatique pour ce motif : à faire à la main dans Comet.`)
    return
  }
  if ((m as any)?.vab_closed_at) {
    // Une fiche porte PLUSIEURS actions VAB (dépannage puis remorquage). Clôturer
    // la première posait vab_closed_at et on refusait de rejouer — la seconde
    // restait ouverte chez VAB (2KAX587 : remorquage 56362042 ouvert du 07 au
    // 09/09). On ne saute donc que si CETTE action n'est plus dans leur liste
    // ouverte, la seule vérité. Olivier 2026-09-09.
    let stillOpen = false
    try {
      const { loginVab: lv0, listVabMissions: lm0 } = await import('@/lib/vab/scraper')
      const { missions } = await lm0(await lv0())
      stillOpen = missions.some((x: any) => String(x.detailHref || '').includes(`AssignmentId=${assignmentId}`))
    } catch { /* liste illisible : on garde l'ancien comportement (skip) */ }
    if (!stillOpen) { await log('vab_close_skipped', 'VAB : déjà clôturée chez eux, on ne rejoue pas', { assignmentId }); return }
    await log('vab_close_retry', `VAB : action ${assignmentId} encore OUVERTE chez eux alors qu'une autre action de la fiche est soldée — on la clôture.`, { assignmentId })
  }

  // ── LES VÉHICULES DE REMPLACEMENT NE SE CLÔTURENT PAS TOUT SEULS ──────────
  // « Il ne faut pas traiter la clôture de ces missions car il y a des infos du
  // conducteur à entrer » (Olivier 2026-08-26). Permis, identité, état du
  // véhicule prêté : rien de tout ça n'est chez nous. On s'abstient AVANT
  // d'ouvrir le navigateur — inutile de prendre le compte partagé pour rien.
  try {
    const { loginVab: lv, vabTaskTypes, estVehiculeRemplacementVab } = await import('@/lib/vab/scraper')
    const types = await vabTaskTypes(await lv())
    const type = types[assignmentId]
    if (estVehiculeRemplacementVab(type)) {
      await log('vab_close_skipped',
        `VAB : « ${type} » — clôture laissée à l'humain (informations conducteur à encoder)`,
        { assignmentId, taskType: type, vr: true })
      return
    }
  } catch { /* type indisponible : on continue, le garde-fou n'est pas un péage */ }

  // ── RATTRAPER LES ÉTAPES AVANT DE VOULOIR CLÔTURER ────────────────────────
  // Un dossier ne s'ouvre à la clôture que s'il est accepté ET avancé chez eux.
  // Le chemin DÉPANNAGE rattrapait déjà la chaîne accept → départ → arrivé (cf.
  // runVabOnSite) ; le chemin REMORQUAGE, lui, constatait « jamais accepté » et
  // rendait la main. Résultat au 31/08 : 112 dossiers terminés chez nous et
  // bloqués chez eux, avec un Chromium relancé quatre fois par heure pour rien.
  //
  // `syncVabStep` est idempotent — il ne tire que les boutons réellement
  // présents — et bascule sur le navigateur pour l'acceptation, que leur page de
  // remorquage rend en JavaScript (invisible à notre couche HTTP).
  //
  // ⚠️ NE PAS REMETTRE DE GARDE-FOU « l'acceptation est un geste humain » ici.
  // C'est ce qu'a fait le correctif du 26/08 (c8b22111), et les dossiers non
  // acceptés sont devenus des résidents permanents de la file : plus personne
  // ne les acceptait, ni la machine ni un humain, et ils ont consommé toute la
  // capacité du filet (2HTT471 : 357 tentatives, 2GUM715 : 204).
  //
  // Le geste humain a DÉJÀ eu lieu : c'est le dispatch qui accepte la mission
  // dans VD Soft (Olivier 2026-08-31 : « c'est un geste humain puisqu'on
  // l'accepte depuis VD Soft »). Ce qu'on envoie à Comet n'est pas une décision
  // prise par la machine, c'est le RELAIS d'une décision déjà prise — et sur une
  // mission déjà réalisée, un relais en retard.
  try {
    const { syncVabStep } = await import('@/lib/vab/sync')
    await syncVabStep(sb, input.missionId, 'arrive')
  } catch { /* best-effort : l'échec ici ne condamne pas la clôture */ }

  // Garde-fou APRÈS rattrapage : si le dossier reste « à accepter », leur écran
  // de clôture n'existe pas et un Chromium n'y trouvera rien. On le dit en clair
  // plutôt que de le relancer indéfiniment.
  try {
    const { loginVab: lv2, vabEtatEcran } = await import('@/lib/vab/scraper')
    const etat = await vabEtatEcran(await lv2(), assignmentId)
    if (etat === 'a_accepter') {
      await log('vab_close_skipped',
        "VAB : dossier TOUJOURS « à accepter » après rattrapage automatique — leur écran de clôture n'existe pas. À reprendre à la main dans Comet.",
        { assignmentId, etat, rattrapageTente: true })
      return
    }
  } catch { /* lecture indisponible : on tente quand même */ }

  // Même compte partagé que le pilotage headless → même verrou.
  if (!(await acquireLock(input.missionId))) {
    await log('vab_close_skipped',
      '⏳ VAB : le compte est déjà utilisé (autre clôture ou session ouverte) — clôture à reprendre par le dispatch',
      { assignmentId })
    return
  }

  // ── UN REMORQUAGE NE SE CLÔTURE PAS COMME UN DÉPANNAGE ────────────────────
  // Sa fiche vit sur une AUTRE page (TowAssignments) et ne redemande ni châssis
  // ni kilométrage — tout a été relevé à la clôture du dépannage, avec la
  // demande de REM. Séquence propre, prouvée le 02/09 sur 56303780 : accepter si
  // besoin, signature, étapes, puis Parking / 1 clé / Réception et « Fin de la
  // mission ». Chemin SÉPARÉ : la chaîne des dépannages n'est pas touchée.
  try {
    const { vabTaskTypes, estVehiculeRemplacementVab } = await import('@/lib/vab/scraper')
    const { loginVab: lv3 } = await import('@/lib/vab/scraper')
    const types = await vabTaskTypes(await lv3())
    const type = types[assignmentId] || ''
    if (/remorquage/i.test(type) && !estVehiculeRemplacementVab(type) && trajetVide) {
      // Déplacement pour rien sur un REMORQUAGE chez VAB : leur seule fin de remorquage déclare le véhicule livré
      // (parking, clé à la réception). Jamais en automatique : à la main dans Comet (Olivier 25/11/2026, 1LDC775).
      await log('vab_close_skipped', 'VAB : déplacement pour rien sur un remorquage — clôture à faire à la main dans Comet (jamais « livré » en automatique)',
        { assignmentId, trajetVide: true, trajetVideRemorquage: true })
      await releaseLock()
      if (input.alerteSiEchec) await alerteComet(input.missionId, 'déplacement pour rien à clôturer dans Comet',
        'Chez VAB, ce dossier est un remorquage : sa clôture automatique le déclarerait livré. À clôturer à la main dans Comet.')
      return
    }
    if (/remorquage/i.test(type) && !estVehiculeRemplacementVab(type)) {
      const { closeVabTowInBrowser } = await import('@/lib/vab/sign-browser')
      const r = await closeVabTowInBrowser({ assignmentId, vehicleLocation: input.vehicleLocation || 'Parking' })
      if (r.ok) {
        await sb.from('incoming_missions')
          .update({ vab_closed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', input.missionId)
      }
      await log(r.ok ? 'vab_closed' : 'vab_close_failed',
        r.ok ? `VAB : remorquage clôturé (${r.steps.join(' → ')})`
             : `VAB : remorquage non clôturé — ${r.error} (${r.steps.join(' → ')})`,
        { assignmentId, tow: true, steps: r.steps })
      await releaseLock()
      return
    }
  } catch (e: any) {
    console.warn('[vab] aiguillage remorquage KO, on suit la voie dépannage :', e?.message)
  }


  const started = Date.now()
  try {
    // ── La chaîne qui aboutit, prouvée le 14/08 sur quatre dossiers ───────────
    // 1) navigateur : kilométrage + châssis (chacun avec SON bouton « Vérifier »)
    //    puis signature → l'écran des codes ;
    // 2) HTTP : codes, Confirmer, pop-up de fin, et le formulaire de remorquage
    //    rempli depuis la fiche.
    // L'ancien chemin (`closeVabMission`) n'atteignait jamais l'écran des codes :
    // il annonçait pourtant des succès, et c'est ainsi que treize dossiers sont
    // restés ouverts chez eux pendant dix jours sans que personne le voie.
    const { loginVab } = await import('@/lib/vab/scraper')
    const { closeVabCodeScreen } = await import('@/lib/vab/close-codes')

    const { data: f } = await sb.from('incoming_missions')
      .select('vehicle_mileage, vehicle_vin, vehicle_vin_partial, mission_type, destination_name, destination_address, redelivery_address, panne_motif, parked_at, parc_zone_key, status, depot_depart_id')
      .eq('id', input.missionId).maybeSingle()
    const km  = String((f as any)?.vehicle_mileage ?? '').replace(/\D+/g, '')
    const vin = String((f as any)?.vehicle_vin ?? '').trim()
    // Fiche au parc (REM vers notre dépôt, relivraison plus tard) : chez VAB
    // c'est un remorquage livré à NOTRE dépôt (Olivier 12/09/2026 : « tu fais
    // rem avec adresse dépôt »).
    // « Au parc » = statut au parc ou zone de parc posée. Une simple date « mis en parc » ne suffit plus : le dispatch en
    // enregistrait une par défaut sur des fiches jamais passées au parc → remorquage déclaré vers notre dépôt au lieu
    // du garage (2ERC572, Olivier 28/10/2026).
    const auParc = (f as any)?.status === 'parked' || !!(f as any)?.parc_zone_key
    const tow = auParc || /remorquage|rem\b/i.test(String((f as any)?.mission_type || ''))
    let destName = String((f as any)?.destination_name || '')
    let destAddr = String((f as any)?.destination_address || '')
    // Destination = NOTRE dépôt sans que la fiche soit marquée au parc (H491PJ, 10/12/2026 : accident déposé rue Lefin,
    // remorquage déclaré vers le dépôt) : même règle que le parc, on attend l'adresse finale. Dépôts lus en base.
    let versDepot = false
    if (!auParc && tow && destAddr) {
      try {
        const { isOwnDepotAddress } = await import('@/lib/parc/relivraison-zone')
        versDepot = await isOwnDepotAddress(sb, destAddr) || await isOwnDepotAddress(sb, `${destName} ${destAddr}`)
      } catch { /* doute : on garde la destination de la fiche, comme avant */ }
    }
    if (auParc || versDepot) {
      // Olivier 29/11/2026 (1DXU171) : « l'adresse à indiquer à VAB est toujours l'adresse finale de destination. Le
      // passage par le dépôt est interne. » Remplace la consigne du 12/09 (« rem avec adresse dépôt »). Fiche au parc :
      // la destination finale est l'adresse de relivraison ; absente ou incomplète, la demande ne part pas (« adresse
      // illisible » → le chauffeur et le dispatch sont prévenus, le filet réessaie quand elle change). Jamais le dépôt.
      destName = ''
      destAddr = String((f as any)?.redelivery_address || '')
      // Une « relivraison » qui est en fait notre dépôt (UN5122, 12/12/2026 : « Rue Lefin 18 ») n'est pas l'adresse
      // finale : on attend la vraie, comme si elle manquait.
      if (destAddr) {
        try {
          const { isOwnDepotAddress } = await import('@/lib/parc/relivraison-zone')
          if (await isOwnDepotAddress(sb, destAddr)) destAddr = ''
        } catch { /* doute : on garde l'adresse */ }
      }
    }

    // ── LE MOTIF DE LA FICHE DEVIENT LE CODE PANNE DE VAB ────────────────────
    // Sans ça, toute clôture partait en « Divers — Autre problème » alors que le
    // chauffeur avait bel et bien encodé une crevaison ou un accident. Le motif
    // porte déjà son équivalent VAB (`vabCodesFor`) ; quand la correspondance
    // n'est pas encore capturée, on retombe sur le catch-all — donc jamais pire
    // qu'avant, souvent juste.
    let brk: { panne1: string; panne2?: string } | null = null
    const motifKey = String((f as any)?.panne_motif || '')
    if (motifKey) {
      try {
        const { findMotif, vabCodesFor } = await import('@/lib/cloture/motifs')
        const motif = findMotif(tow ? 'remorquage' : 'mobilite', motifKey)
                   || findMotif(tow ? 'mobilite' : 'remorquage', motifKey)
        if (motif) { const c = vabCodesFor(motif); brk = { panne1: c.panne1, panne2: c.panne2 } }
      } catch { /* le code panne est un plus : son absence ne bloque pas la clôture */ }
    }

    const étapes: string[] = []

    // ⚠️ Quand le châssis est inconnu, les 3 chiffres doivent CHANGER d'un essai
    // à l'autre. En retapant toujours la même valeur, elle restait identique à
    // celle déjà connue de VAB : leur « Vérifier » ne se redéclenchait pas, la
    // pop-up de non-concordance n'apparaissait pas, et la case « VIN inconnu »
    // non plus — le champ restait obligatoire pour toujours. Vu sur 1XGJ912 le
    // 20/08, bloqué là après plusieurs reprises. Olivier 2026-08-20.
    // ⚠️ « 3 derniers CHIFFRES », pas caractères (Olivier 14/09/2026). Le champ
    // VAB refuse les lettres : sur 1YEN885 (châssis « …2877D ») on tapait « 77D »,
    // il gardait « 77 », leur « Vérifier » ne validait jamais et la case « VIN
    // inconnu » n'apparaissait pas — trente échecs « Chassis Number must be
    // checked ». On envoie les 3 derniers chiffres du châssis ; s'il n'en a pas
    // assez, 3 chiffres aléatoires (voie « VIN inconnu », qui aboutit).
    // Châssis partiel du chauffeur (5 derniers) quand le complet manque : ses 3 derniers chiffres valent mieux que du hasard.
    const chiffresVin = (vin || String((f as any)?.vehicle_vin_partial ?? '')).replace(/\D+/g, '')
    const argsOnsite = (kmValeur: string) => ({
      assignmentId,
      km: kmValeur,
      vinLastDigits: chiffresVin.length >= 3 ? chiffresVin.slice(-3) : String(100 + Math.floor(Math.random() * 900)),
      vinFull: vin || undefined,
    })

    let onsite = await vabCloseOnSiteBrowser(argsOnsite(km || '126'))

    // VAB a opposé son relevé précédent : on repropose ce relevé + 100 à 500 km.
    // Une seule reprise — si elle échoue aussi, le dossier reste ouvert et le
    // motif est tracé, plutôt que de boucler sur le compte VAB partagé.
    if (!onsite.onCodeScreen) {
      const precedent = kmPrecedentRefuse(onsite.steps || [])
      if (precedent != null) {
        const kmRepris = kmPlausible(precedent)
        étapes.push(`km refusé (précédent ${precedent}) → reprise avec ${kmRepris}`)
        onsite = await vabCloseOnSiteBrowser(argsOnsite(kmRepris))
      }
    }
    étapes.push(...onsite.steps)
    // ⚠️ NE PAS CROIRE LE NAVIGATEUR SUR PAROLE (Olivier 2026-08-19 : « pourquoi
    // tu réussis à les clôturer et pas VD Soft ? »).
    //
    // Dans le Chromium sans écran, les listes de l'écran de codes s'affichent
    // VIDES — `isCodeScreen()` répond donc « non » alors que le dossier y est
    // bel et bien. La chaîne abandonnait là, précisément là où une clôture à la
    // main réussissait : la seule différence était que je relisais l'état en
    // HTTP. C'est cette relecture qui tranche désormais.
    let auxCodes = onsite.onCodeScreen
    if (!auxCodes) {
      try {
        const s2 = await loginVab()
        const html = await (await fetch(
          `https://comet.vab.be/Comet/BreakdownAssignments_Details.aspx?AssignmentId=${assignmentId}`,
          { headers: { 'User-Agent': 'Mozilla/5.0', Cookie: s2.cookieHeader, 'Cache-Control': 'no-store' } })).text()
        const $$ = cheerio.load(html)
        let n = 0
        $$('select').each((_, e) => { if (/SolutionCodeLevel1/i.test($$(e).attr('id') || '')) n = $$(e).find('option').length })
        auxCodes = n > 1
        if (auxCodes) étapes.push('écran de codes confirmé en HTTP')
      } catch { /* la relecture est un bonus : son échec ne change pas le verdict */ }
    }
    if (!auxCodes) {
      await log('vab_close_failed',
        `VAB : bloqué avant l'écran des codes — ${onsite.error || 'raison inconnue'} (${étapes.join(' → ')})`,
        { assignmentId, steps: étapes, diag: onsite.diag ?? null })
      return
    }

    const s = await loginVab()
    const codes = await closeVabCodeScreen({
      assignmentId, cookieHeader: s.cookieHeader, tow,
      ...(solutionTrajetVide ? { solution: solutionTrajetVide } : {}),
      breakdown:   brk?.panne1,
      breakdownL2: brk?.panne2,
      destinationName:    destName,
      destinationAddress: destAddr,
      keyLocation: input.keyRecovered === false
        ? undefined
        : (KEY_LOCATION_VAB[String(input.keyLocation || '')] || KEY_LOCATION_FALLBACK),
    })
    étapes.push(...codes.steps)

    const secs2 = Math.round((Date.now() - started) / 1000)
    if (codes.ok) {
      await sb.from('incoming_missions')
        .update({ vab_closed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', input.missionId)
    }
    // Adresse de livraison sans rue : VAB refuse le remorquage. On la note pour que le filet
    // ne réessaie pas tant qu'elle n'a pas changé, et on la demande au chauffeur.
    const adresseIllisible = !codes.ok && codes.steps.some(x => x.startsWith('adresse illisible')) ? destAddr : null
    // VAB a refusé le formulaire de remorquage (garage de destination hors de leur liste, champ manquant) :
    // le rejouer donnerait le même refus. Le filet le laisse à la main et le dispatch le fait dans Comet.
    const { REMORQUAGE_REFUSE } = await import('@/lib/vab/close-codes')
    const remRefusé = !codes.ok && tow ? codes.steps.find(x => x.startsWith(REMORQUAGE_REFUSE)) || null : null
    await log(
      codes.ok ? 'vab_closed' : 'vab_close_failed',
      codes.ok
        ? `VAB : ${tow ? 'remorquage' : 'dépannage'} clôturé automatiquement en ${secs2}s (${étapes.join(' → ')})`
        : `VAB : clôture non aboutie après ${secs2}s — ${codes.error || 'raison inconnue'} (${étapes.join(' → ')})`,
      { assignmentId, steps: étapes, error: codes.error ?? null, seconds: secs2, tow, ...(adresseIllisible != null ? { adresseIllisible } : {}), ...(remRefusé ? { remorquageALaMain: true } : {}) },
    )
    if (remRefusé) {
      await alerteComet(input.missionId, 'remorquage à créer à la main',
        `${remRefusé.replace(REMORQUAGE_REFUSE, 'VAB a refusé la demande de remorquage')}. Les codes sont faits : crée le remorquage dans Comet (destination : ${destAddr || '—'}). L'app ne réessaiera pas.`)
    }
    if (adresseIllisible != null) {
      if (auParc) {
        // L'adresse finale est celle de relivraison : c'est elle que le dispatch complète (pas l'adresse de livraison
        // du chauffeur, qui est notre dépôt).
        await alerteComet(input.missionId, 'adresse finale incomplète', `La demande de remorquage n'est pas partie : l'adresse de relivraison « ${adresseIllisible || '—'} » n'a pas de rue ou de code postal. Complète-la sur la fiche (VAB veut toujours la destination finale) ; l'envoi se refait tout seul.`)
      } else {
        const { demanderAdresseLivraison } = await import('@/lib/cloture/adresse-livraison')
        await demanderAdresseLivraison(input.missionId, adresseIllisible).catch(() => {})
      }
    }
    // La preuve d'une demande de remorquage, c'est la MISSION de remorquage dans la liste de VAB — pas l'absence
    // d'erreur au formulaire (30 demandes parties sans destination du 01/10 au 29/11/2026, VAB ne créait rien).
    if (codes.ok && tow) await verifierRemorquageVab(input.missionId, assignmentId).catch((e: any) => console.warn('[vab] vérification remorquage', e?.message))
    return
  } catch (e: any) {
    await log('vab_close_failed', `VAB : erreur pendant la clôture — ${e?.message || e}`, { assignmentId })
    return
  } finally {
    await releaseLock()
  }
}

/** Ancien chemin, conservé le temps de vérifier la bascule. */
export async function runVabTowCloseLegacy(input: VabTowCloseInput): Promise<void> {
  const sb = createAdminClient()
  const log = (action: string, notes: string, metadata: any = {}) =>
    sb.from('mission_logs').insert({ mission_id: input.missionId, actor_id: input.actorId ?? null, action, notes, metadata })
      .then(() => {}, () => {})
  const assignmentId = await aidCorrige(input.missionId, input.externalId)
  if (!assignmentId) return
  const started = Date.now()
  try {
    const { closeVabMission } = await import('@/lib/vab/close')
    // Le type de dossier est celui de VAB, PAS le nôtre. Vu en réel le 13/08 sur
    // 2HFN413 : le chauffeur avait passé la fiche en remorquage chez nous, mais
    // VAB n'a jamais reçu la demande de remorquage — chez eux c'était resté une
    // panne. On demandait donc une page de remorquage inexistante, VAB renvoyait
    // sa liste, et la séquence tournait en rond sur un lien de tri jusqu'à
    // épuisement. D'où la reprise en « panne » si le remorquage ne trouve rien.
    const closeAs = async (taskType: 'tow' | 'breakdown') => closeVabMission({
      assignmentId,
      taskType,
      refusal:         input.signature === 'refus',
      notPresent:      input.signature === 'absent',
      present:         input.signature !== 'absent',
      keysNr:          input.keyRecovered === false ? undefined : '__ossli_1',
      keyLocation:     input.keyRecovered === false
        ? undefined
        : (KEY_LOCATION_VAB[String(input.keyLocation || '')] || KEY_LOCATION_FALLBACK),
      vehicleLocation: (input.vehicleLocation || '').trim() || 'Parking',
    })
    let r = await closeAs('tow')
    if (!r.completed) {
      const retry = await closeAs('breakdown')
      if (retry.completed) r = retry
    }
    const secs = Math.round((Date.now() - started) / 1000)

    if (r.completed) {
      await sb.from('incoming_missions')
        .update({ vab_closed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', input.missionId)
    }
    await log(
      r.completed ? 'vab_closed' : 'vab_close_failed',
      r.completed
        ? `VAB : remorquage clôturé automatiquement en ${secs}s (${r.steps.join(' → ')})`
        : `VAB : clôture non aboutie après ${secs}s — ${r.error || 'raison inconnue'}${r.steps.length ? ` (${r.steps.join(' → ')})` : ''}`,
      { assignmentId, steps: r.steps, error: r.error ?? null, lastButtons: r.lastButtons ?? null, seconds: secs },
    )
  } catch (e: any) {
    await log('vab_close_failed', `VAB : erreur pendant la clôture — ${e?.message || e}`, { assignmentId })
  } finally {
    await releaseLock()
  }
}
