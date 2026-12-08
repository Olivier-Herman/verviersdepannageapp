// src/lib/requisitoire/attach.ts
//
// Rattache un document capturé (ligne requisitoire_intake) à une fiche mission.
// Réutilise la logique d'annexion manuelle (remarque + PJ bucket mission-remarks
// + colonnes dédiées). Branche selon doc_type :
//   - requisitoire  → colonnes requisitoire_* + CONCATÈNE le n° de PV dans
//                     dossier_number (jamais d'écrasement).
//   - levee_saisie  → colonnes levee_saisie_* + police_levee_saisie_ok=true
//                     (lève le blocage police ; la date pilote le gardiennage).
//
// Le document (PDF ou capture HTML du mail) est déjà dans le bucket
// 'mission-remarks' (préfixe _intake) : on le référence tel quel.
//
// Olivier 2026-07-01. Cf [[project_assistant_mail_module]].

import { requisitoireIncidentAt, provisionalPlate, type RequisitoireExtract } from './extract'
import { moveMessageToFolder, AUTO_MANAGED_FOLDER } from './graph'
import { isRequisitoireDoc } from './doc'
import { requalifySourceFromRequisitoire } from './requalify'

/** Jour belge de réception du mail (AAAA-MM-JJ) : la date d'une levée qui n'en porte pas (Olivier 09/10/2026). */
export function mailDate(receivedAt?: string | null): string | null {
  if (!receivedAt) return null
  const d = new Date(receivedAt)
  return isNaN(d.getTime()) ? null : d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Brussels' })
}

export interface AttachOptions {
  leveeDate?: string                       // YYYY-MM-DD (override UI)
  leveeType?: 'definitive' | 'temporaire'  // override UI
  mode?: 'auto' | 'manuel'                 // historique des levées (mission_levees)
}


/**
 * Ce qu'un document (réquisitoire ou levée) apprend à une fiche.
 *
 * Extrait de `attachRequisitoire` le 2026-08-19 pour être partagé avec le SCAN
 * depuis la fiche : un document scanné au comptoir doit compléter la fiche
 * exactement comme le même document arrivé par mail. Deux chemins, un seul
 * calcul — sinon ils divergent au premier correctif.
 */
export function buildMissionUpdateFromExtract(
  mission: { dossier_number?: string | null; vehicle_plate?: string | null; vehicle_vin?: string | null; incident_at?: string | null; police_pv_number?: string | null },
  ex: RequisitoireExtract,
  opts: { docPath?: string | null; actorId?: string | null; isLevee: boolean; leveeDate?: string; leveeType?: 'definitive' | 'temporaire'; note?: string | null },
): { update: Record<string, any>; dateAdapted: boolean } {
  const update: Record<string, any> = {}
  let dateAdapted = false

  if (opts.isLevee) {
    update.levee_saisie_at        = new Date().toISOString()
    update.levee_saisie_date      = opts.leveeDate || ex.levee_date
    update.levee_saisie_type      = opts.leveeType || ex.levee_type || 'definitive'
    update.levee_saisie_note      = ex.autorite || null
    update.levee_saisie_doc_path  = opts.docPath || null
    update.levee_saisie_by        = opts.actorId || null
    update.police_levee_saisie_ok = true
  } else {
    const pv = (ex.pv_number || '').trim()
    const noteBits = [ex.autorite && `Autorité : ${ex.autorite}`, pv && `PV : ${pv}`].filter(Boolean).join(' · ')
    update.requisitoire_at       = new Date().toISOString()
    update.requisitoire_note     = opts.note || noteBits || null
    update.requisitoire_doc_path = opts.docPath || null
    update.requisitoire_by       = opts.actorId || null
    // N° de PV lu sur le réquisitoire → champ « N° de PV » de la fiche s'il est vide (Olivier 30/11/2026).
    if (pv && !String(mission.police_pv_number || '').trim()) update.police_pv_number = pv
    if (pv) {
      const current = (mission.dossier_number || '').trim()
      if (!current) update.dossier_number = pv
      // Séparateur « espace / espace » seulement : un n° de PV contient lui-même un « / »
      // (« VE.86.L1.403518/2026 ») ; découpé sur chaque « / », il n'était jamais reconnu et
      // se retrouvait recopié en double (54 fiches, Olivier 08/12/2026, 2EQW946).
      else if (!current.split(/\s+\/\s+/).map((s: string) => s.trim()).includes(pv)) {
        update.dossier_number = `${current} / ${pv}`
      }
    }
    const reqAt = requisitoireIncidentAt(ex)
    if (reqAt) {
      const cur = mission.incident_at ? new Date(mission.incident_at).getTime() : null
      if (cur === null || Math.abs(cur - new Date(reqAt).getTime()) > 60_000) {
        update.incident_at = reqAt
        update.intervention_date = reqAt
        dateAdapted = true
      }
    }
  }

  // Plaque / VIN : présent et absent chez nous -> on remplit ; présent mais
  // DIFFÉRENT -> on concatène. Jamais d'écrasement.
  const normCmp = (v: string) => (v || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const mergeField = (current: string | null | undefined, incoming: string | null): string | undefined => {
    const inc = (incoming || '').trim()
    if (!inc) return undefined
    const cur = (current || '').trim()
    if (!cur) return inc
    const parts = cur.split(/\s*\/\s*/).map(normCmp)
    if (parts.includes(normCmp(inc))) return undefined
    return `${cur} / ${inc}`
  }
  const incomingPlate = ex.plaque
    || ((mission.vehicle_plate || '').trim() ? null : provisionalPlate(ex.marque, ex.vin))
  const plateUpd = mergeField(mission.vehicle_plate, incomingPlate)
  const vinUpd   = mergeField(mission.vehicle_vin, ex.vin)
  if (plateUpd !== undefined) update.vehicle_plate = plateUpd
  if (vinUpd   !== undefined) update.vehicle_vin   = vinUpd

  return { update, dateAdapted }
}

export async function attachRequisitoire(
  sb: any,
  intakeId: string,
  missionId: string,
  actorId: string | null,
  opts: AttachOptions = {},
): Promise<{ ok: true; mailMoved: boolean; mailMoveError?: string; dateAdapted: boolean } | { ok: false; error: string }> {
  const { data: intake, error: iErr } = await sb
    .from('requisitoire_intake').select('*').eq('id', intakeId).maybeSingle()
  if (iErr)     return { ok: false, error: iErr.message }
  if (!intake)  return { ok: false, error: 'Document introuvable' }
  if (intake.status === 'attached') return { ok: false, error: 'Déjà rattaché' }

  const { data: mission, error: mErr } = await sb
    .from('incoming_missions').select('id, dossier_number, vehicle_plate, vehicle_vin, incident_at, dossier_leg, requisitoire_doc_path, police_pv_number').eq('id', missionId).maybeSingle()
  if (mErr)     return { ok: false, error: mErr.message }
  if (!mission) return { ok: false, error: 'Fiche introuvable' }
  if ((mission as any).dossier_leg) return { ok: false, error: 'Cette fiche est le volet Gardiennage du dossier : rattache le réquisitoire à la fiche principale.' }

  const ex = (intake.extracted || {}) as RequisitoireExtract
  const isLevee = intake.doc_type === 'levee_saisie'
  let dateAdapted = false

  // Le robot ne remplace jamais un réquisitoire déjà rattaché : le document reste « à vérifier »
  // (1RCN112, 22/10/2026 : une prise en charge garagiste avait écrasé le réquisitoire du 16/10).
  if (!isLevee && !actorId && (mission as any).requisitoire_doc_path) {
    return { ok: false, error: 'Cette fiche a déjà un réquisitoire : document mis de côté, à vérifier par une personne.' }
  }

  // Un réquisitoire est un DOCUMENT (PDF / JPG). La capture HTML d'un mail ne
  // vaut que pour une levée (preuve du corps du mail). Olivier 2026-09-03.
  if (!isLevee && !isRequisitoireDoc(intake.doc_path)) {
    return { ok: false, error: 'Ce mail n\'a pas de réquisitoire en pièce jointe (PDF ou JPG) — une capture de mail ne peut pas être rattachée comme réquisitoire.' }
  }

  // ── Validation spécifique levée : date obligatoire (pilote le gardiennage) ──
  const leveeDate = (opts.leveeDate || ex.levee_date || mailDate(intake.received_at) || '').trim()   // sans date : celle du mail
  const leveeType = (opts.leveeType || ex.levee_type || 'definitive') as 'definitive' | 'temporaire'
  if (isLevee) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(leveeDate)) {
      return { ok: false, error: 'Date de levée requise (AAAA-MM-JJ) avant de lever la saisie.' }
    }
  }

  // ── Remarque de traçabilité (porte la PJ) ──────────────────────────────────
  let remarkText: string
  if (isLevee) {
    const typeLabel = leveeType === 'definitive' ? 'définitive' : 'temporaire'
    remarkText = `🔓 Levée de saisie ${typeLabel} (date : ${leveeDate.split('-').reverse().join('/')}) — capture auto${ex.autorite ? ` · ${ex.autorite}` : ''}`
  } else {
    const pv = (ex.pv_number || '').trim()
    const noteBits = [ex.autorite && `Autorité : ${ex.autorite}`, pv && `PV : ${pv}`].filter(Boolean).join(' · ')
    remarkText = `📋 Réquisitoire annexé (capture auto)${noteBits ? ` — ${noteBits}` : ''}`
  }

  const { data: remark, error: rErr } = await sb
    .from('mission_remarks').insert({ mission_id: missionId, text: remarkText, created_by: actorId }).select().single()
  if (rErr) return { ok: false, error: rErr.message }

  if (intake.doc_path) {
    // Type, nom et taille repris du fichier RANGÉ (Olivier 17/11/2026, BM242CK : une photo .jfif rangée en .jpg était
    // déclarée « PDF » sous son nom d'origine → illisible à l'ouverture, et affichée « 0 o »).
    const ext = String(intake.doc_path).split('.').pop()!.toLowerCase()
    const mime = ext === 'html' ? 'text/html' : ext === 'pdf' ? 'application/pdf' : ['jpg', 'jpeg'].includes(ext) ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'application/octet-stream'
    const base = String(intake.file_name || (isLevee ? 'levee' : 'requisitoire')).replace(/\.[a-z0-9]{2,5}$/i, '')
    let size = 0
    try {
      const dir = intake.doc_path.slice(0, intake.doc_path.lastIndexOf('/')), name = intake.doc_path.slice(intake.doc_path.lastIndexOf('/') + 1)
      const { data: ls } = await sb.storage.from('mission-remarks').list(dir, { search: name })
      size = Number(ls?.find((f: any) => f.name === name)?.metadata?.size || 0)
    } catch { /* taille inconnue : la pièce reste lisible */ }
    await sb.from('mission_remark_attachments').insert({
      remark_id:   remark.id,
      file_path:   intake.doc_path,
      file_name:   `${base}.${ext}`,
      file_size:   size,
      mime_type:   mime,
      uploaded_by: actorId,
    })
  }

  // ── Écritures sur la fiche (même calcul que le scan depuis la fiche) ───────
  const built = buildMissionUpdateFromExtract(mission, ex, {
    docPath: intake.doc_path, actorId, isLevee, leveeDate, leveeType,
  })
  const update = built.update
  dateAdapted = built.dateAdapted

  const { error: uErr } = await sb.from('incoming_missions').update(update).eq('id', missionId)
  if (uErr) return { ok: false, error: uErr.message }

  // Historique des levées : la définitive n'efface plus la temporaire (Olivier 06/10/2026).
  if (isLevee) {
    await sb.from('mission_levees').insert({
      mission_id: missionId, levee_type: leveeType, levee_date: leveeDate, doc_path: intake.doc_path || null,
      intake_id: intakeId, autorite: ex.autorite || null, mode: opts.mode || 'manuel', created_by: actorId,
    }).then(() => {}, (e: any) => console.warn('[requisitoire] historique levée KO :', e?.message))
  }

  // ── Motif coché → la fiche est-elle vraiment une saisie ? (AVP / Mal garée) ─
  if (!isLevee) {
    await requalifySourceFromRequisitoire(sb, missionId, ex, { actorId, origin: 'réquisitoire reçu par mail' })
      .catch((e: any) => console.warn('[requisitoire] requalification KO :', e?.message))
  }

  // ── Marquer rattaché + déplacer le mail source ─────────────────────────────
  const { error: sErr } = await sb.from('requisitoire_intake').update({
    status: 'attached', matched_mission_id: missionId,
    attached_at: new Date().toISOString(), attached_by: actorId,
  }).eq('id', intakeId)
  if (sErr) return { ok: false, error: sErr.message }

  let mailMoved = false
  let mailMoveError: string | undefined
  if (intake.mailbox && intake.source_email_id) {
    const mv = await moveMessageToFolder(intake.mailbox, intake.source_email_id, AUTO_MANAGED_FOLDER)
      .catch((e: any) => ({ ok: false, error: e?.message }))
    mailMoved = mv.ok
    mailMoveError = mv.error
  }

  return { ok: true, mailMoved, mailMoveError, dateAdapted }
}
