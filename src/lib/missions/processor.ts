// src/lib/missions/processor.ts

import { sansInterdits } from '@/lib/text/caracteres-interdits'
import { createAdminClient }            from '@/lib/supabase'
import { detectSource, extractContent } from './extractor'
import { parseMissionContent }          from './parser'
import { sendPushToRole, sendPushToUser } from '@/lib/push'
import { sendNotification, sendNotificationToRoles } from '@/lib/notifications/send'
import { sourcesWithTag } from '@/lib/missions/source-catalog'
import { gopAttachment, intakeGop, linkPendingGop } from './gop'

const MISSIONS_EMAIL = process.env.MISSIONS_EMAIL!

// ── Graph helpers ─────────────────────────────────────────────────────────────
//
// Cache token Microsoft Graph (incident 10/05/2026) :
// - Tokens client_credentials valent 1h. Sans cache module-level, chaque appel
//   re-fetch — coût + risque d'erreur 401 quand Next.js cache la réponse OAuth.
// - Avec cache : on stocke { token, expiresAt } et on refresh -60s avant
//   l'expiration réelle (marge pour clock skew + temps de propagation).
// - Promise sharing (`inFlight`) : si plusieurs callers concurrents demandent
//   un token expiré simultanément, ils partagent la même promesse au lieu
//   d'envoyer N requêtes OAuth parallèles.
// - `cache: 'no-store'` sur le fetch : bypass explicite du cache Next.js qui
//   peut persister la réponse OAuth même pour des POST sur instances warm.

let tokenCache: { token: string; expiresAt: number } | null = null
let inFlightToken: Promise<string> | null = null

async function fetchNewGraphToken(): Promise<string> {
  const res = await fetch(
    `https://login.microsoftonline.com/${process.env.AZURE_AD_TENANT_ID}/oauth2/v2.0/token`,
    {
      method:  'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id:     process.env.AZURE_AD_CLIENT_ID!,
        client_secret: process.env.AZURE_AD_CLIENT_SECRET!,
        grant_type:    'client_credentials',
        scope:         'https://graph.microsoft.com/.default',
      }),
      // Bypass le cache fetch de Next.js — on veut TOUJOURS la réponse fraîche
      // d'Azure (sinon le token cached côté Next.js peut être expiré).
      cache: 'no-store',
    }
  )
  const data = await res.json()
  if (!res.ok) throw new Error(`Graph token: ${data.error_description || data.error}`)

  // Microsoft renvoie expires_in en secondes (typiquement 3599 = ~1h).
  // Marge portée de 60 s à 5 min le 2026-08-31 : 60 s ne couvre pas un cron
  // lent qui prend son jeton au début et fait ses appels plusieurs minutes
  // après. C'est exactement ce qui a tué la lecture des avis de paiement
  // pendant une semaine, dans un autre module (cf lib/payment-advices.ts).
  const expiresInMs = ((data.expires_in as number) || 3600) * 1000
  const expiresAt   = Date.now() + expiresInMs - 300_000

  tokenCache = { token: data.access_token, expiresAt }
  console.log(`[Graph] token refreshed, expires in ${Math.floor(expiresInMs / 1000)}s`)
  return data.access_token
}

export async function getGraphToken(): Promise<string> {
  // Réutilise le token caché s'il est encore valide
  if (tokenCache && Date.now() < tokenCache.expiresAt) {
    return tokenCache.token
  }

  // Si une requête OAuth est déjà en cours, on partage sa promesse pour éviter
  // d'envoyer N appels Azure en parallèle quand plusieurs callers arrivent
  // simultanément après une expiration.
  if (inFlightToken) return inFlightToken

  inFlightToken = fetchNewGraphToken().finally(() => { inFlightToken = null })
  return inFlightToken
}

/**
 * Lecture Graph, avec REPRISE si le jeton a expiré en cours de route.
 *
 * POURQUOI : un jeton pris au début d'un cron et présenté plusieurs minutes
 * plus tard peut être périmé. Sans reprise, l'erreur fait tomber TOUT le
 * traitement — et en silence. C'est ce qui est arrivé à la lecture des avis de
 * paiement, tombée du 24 au 31/08 sans que personne le voie. Ici l'enjeu est
 * l'ARRIVÉE DES MISSIONS : on ne prend pas ce risque. Olivier 2026-08-31.
 */
async function graphGet(token: string, path: string): Promise<any> {
  const call = (t: string) => fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${t}` },
    cache:   'no-store',
  })
  let res = await call(token)
  if (res.status === 401) {
    tokenCache = null                       // le jeton en cache est mort
    res = await call(await getGraphToken()) // un neuf, et on rejoue
  }
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Graph GET ${res.status} ${path}: ${err.slice(0, 200)}`)
  }
  return res.json()
}

async function markAsRead(token: string, messageId: string): Promise<void> {
  // Même reprise que graphGet : un marquage perdu, c'est un mail relu au
  // passage suivant — donc une mission potentiellement créée en double.
  const call = (t: string) => fetch(
    `https://graph.microsoft.com/v1.0/users/${MISSIONS_EMAIL}/messages/${messageId}`,
    {
      method:  'PATCH',
      headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ isRead: true }),
      cache:   'no-store',
    }
  )
  const res = await call(token)
  if (res.status === 401) {
    tokenCache = null
    await call(await getGraphToken())
  }
}

// Statuts où le chauffeur est DÉJÀ engagé : on ne supprime pas la course, on la
// bascule en « trajet à vide » (à facturer) plutôt que de l'annuler sèchement.
const INSURER_STARTED_STATUSES = ['accepted', 'on_way', 'on_site', 'loaded', 'in_progress', 'delivering', 'parked']

/**
 * Annule une fiche suite à une annulation/expiration côté assisteur (Allianz).
 *  - Chauffeur déjà parti  → mission_type=trajet_vide (gardée, à facturer) + notifs.
 *  - Pas encore parti       → status=cancelled.
 *  - État terminal          → skip.
 */
async function cancelMissionFromInsurer(
  sb: any,
  m: { id: string; status: string; assigned_to: string | null; mission_type: string | null; mission_number: number | null },
  reason: string,
): Promise<{ action: 'cancelled' | 'trajet_vide' | 'skipped' }> {
  if (['completed', 'cancelled', 'ignored', 'to_invoice'].includes(m.status)) return { action: 'skipped' }
  const num = m.mission_number ? `#${m.mission_number}` : ''
  if (INSURER_STARTED_STATUSES.includes(m.status)) {
    await sb.from('incoming_missions').update({ mission_type: 'trajet_vide' }).eq('id', m.id)
    await sb.from('mission_logs').insert({
      mission_id: m.id, action: 'cancelled_by_insurer_after_start',
      notes: `${reason} — chauffeur déjà engagé → trajet à vide à facturer.`,
      metadata: { previous_status: m.status, original_mission_type: m.mission_type },
    }).then(() => {}, () => {})
    const base = { title: "Mission annulée par l'assistance", mission_id: m.id, action_url: `/dispatch/${m.id}` }
    if (m.assigned_to) await sendNotification(m.assigned_to, 'mission_cancelled_by_insurer', { ...base, body: `La mission ${num} vient d'être annulée par l'assistance. Fais demi-tour — trajet à vide.` }).catch(() => {})
    await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'mission_cancelled_by_insurer', { ...base, body: `La mission ${num} annulée par l'assistance après départ → trajet à vide à facturer.` }).catch(() => {})
    return { action: 'trajet_vide' }
  }
  await sb.from('incoming_missions').update({ status: 'cancelled', closing_notes: reason }).eq('id', m.id)
  await sb.from('mission_logs').insert({ mission_id: m.id, action: 'cancelled_by_insurer', notes: reason }).then(() => {}, () => {})
  await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'mission_cancelled_by_insurer', {
    title: "Mission annulée par l'assistance",
    body:  `La mission ${num} a été annulée/expirée (assistance) avant départ.`,
    mission_id: m.id, action_url: `/dispatch/${m.id}`,
  }).catch(() => {})
  return { action: 'cancelled' }
}

/**
 * Récupère les pièces jointes avec contentBytes.
 * Retourne [] si /attachments 404 OU si aucun contentBytes n'est présent
 * (le caller utilisera alors le fallback MIME $value).
 */
async function getAttachmentsWithContent(token: string, messageId: string): Promise<any[]> {
  // 1. Lister les pièces jointes
  let meta: any[] = []
  try {
    const listing = await graphGet(
      token,
      `/users/${MISSIONS_EMAIL}/messages/${messageId}/attachments?$select=id,name,contentType,size`
    )
    meta = listing.value || []
  } catch {
    console.warn('[Processor] /attachments 404 → MIME fallback')
    return []
  }

  if (!meta.length) return []

  console.log(`[Processor] ${meta.length} pièce(s) jointe(s):`,
    meta.map((a: any) => `${a.name} (${a.size}b)`).join(', ')
  )

  // 2. Fetcher chaque pièce jointe individuellement pour avoir contentBytes
  const attachments = await Promise.all(
    meta.map(async (att: any) => {
      try {
        const full = await graphGet(
          token,
          `/users/${MISSIONS_EMAIL}/messages/${messageId}/attachments/${att.id}`
        )
        if (full.contentBytes) {
          console.log(`[Processor] contentBytes OK: ${att.name} (${full.contentBytes.length} chars base64)`)
        } else {
          console.warn(`[Processor] contentBytes ABSENT pour ${att.name} — sera ignoré`)
        }
        return full
      } catch (e: any) {
        console.warn(`[Processor] Erreur fetch pièce jointe ${att.name}:`, e.message)
        return att
      }
    })
  )

  // 3. Vérifier qu'au moins une pièce jointe a contentBytes
  const hasContent = attachments.some(a => a.contentBytes && a.contentBytes.length > 0)
  if (!hasContent) {
    console.warn('[Processor] Aucun contentBytes dans les pièces jointes → MIME fallback')
    return []
  }

  return attachments
}

/**
 * Fallback MIME : récupère le message brut via /$value et extrait les pièces jointes.
 */
async function getAttachmentsFromMime(token: string, messageId: string): Promise<any[]> {
  try {
    const res = await fetch(
      `https://graph.microsoft.com/v1.0/users/${MISSIONS_EMAIL}/messages/${messageId}/$value`,
      { headers: { Authorization: `Bearer ${token}` } }
    )
    if (!res.ok) {
      console.warn(`[Processor] MIME $value ${res.status}`)
      return []
    }
    const mimeRaw = await res.text()
    console.log(`[Processor] MIME brut: ${mimeRaw.length} chars`)
    return parseMimeAttachments(mimeRaw)
  } catch (e: any) {
    console.error('[Processor] Erreur MIME $value:', e.message)
    return []
  }
}

/**
 * Parse les pièces jointes depuis un MIME multipart brut.
 */
function parseMimeAttachments(mime: string): any[] {
  const attachments: any[] = []

  const boundaryMatch = mime.match(/boundary="?([^"\r\n;]+)"?/i)
  if (!boundaryMatch) {
    console.warn('[Processor] Pas de boundary MIME')
    return []
  }

  const boundary = boundaryMatch[1].trim()
  const parts    = mime.split(`--${boundary}`)

  for (const part of parts) {
    if (part.trim() === '' || part.trim() === '--') continue

    const headerEnd = part.indexOf('\r\n\r\n')
    if (headerEnd === -1) continue

    const headers = part.substring(0, headerEnd).toLowerCase()
    const body    = part.substring(headerEnd + 4)

    if (!headers.includes('content-disposition') || !headers.includes('attachment')) continue

    const nameMatch   = part.match(/filename=["']?([^"'\r\n;]+)["']?/i)
    const name        = nameMatch?.[1]?.trim() || 'attachment'
    const ctMatch     = part.match(/content-type:\s*([^\r\n;]+)/i)
    const contentType = ctMatch?.[1]?.trim() || 'application/octet-stream'
    const encMatch    = part.match(/content-transfer-encoding:\s*([^\r\n]+)/i)
    const encoding    = encMatch?.[1]?.trim().toLowerCase() || 'base64'

    // Nettoyer le contenu (supprimer le boundary de fin)
    const rawContent  = body.replace(/[\r\n]--[\s\S]*$/, '').trim()

    let contentBytes: string
    if (encoding === 'base64') {
      contentBytes = rawContent.replace(/\s/g, '')
    } else {
      contentBytes = Buffer.from(rawContent, encoding as BufferEncoding).toString('base64')
    }

    console.log(`[Processor] Pièce jointe MIME: ${name} (${contentType}) ${contentBytes.length} chars`)
    attachments.push({ name, contentType, contentBytes })
  }

  return attachments
}

// ── Enrichissement IMA ───────────────────────────────────────────────────────

/**
 * Si la mission vient d'ETHIAS/Vivium (IMA), fetch le portail IMA pour enrichir les données.
 * Appelé automatiquement après le parsing initial, avant la sauvegarde en DB.
 */
async function enrichFromIMAPortal(
  rawContent: string,
  source: string,
  parsedData: any
): Promise<Partial<typeof parsedData>> {
  // Portail IMA (imamobile.ima.eu) : coupé un temps au passage à Kaze (désactivé le 13/07/2026), il RÉPOND de
  // nouveau (constaté le 12/10/2026 : le mail ne portait qu'un résumé et un lien, le chauffeur n'avait ni téléphone
  // ni adresse). Lecture directe de la page (sans IA), en ne remplissant que les champs VIDES du parsing : Kaze, le
  // mail et le dispatch gardent la main. Coupable via IMA_PORTAL_ENRICH=0. Olivier 12/10/2026.
  if (process.env.IMA_PORTAL_ENRICH === '0') return {}
  const imaUrl = rawContent.match(/https:\/\/imamobile\.ima\.eu\/[^\s"<>]+/)?.[0]
  if (!imaUrl) return {}
  const { lirePortailIma } = await import('./details-assistance')
  const d = await lirePortailIma(imaUrl)
  if (!d) { console.warn('[Processor] Portail IMA inaccessible ou page inattendue'); return {} }
  const updates: Record<string, any> = {}
  const poser = (k: string, v: string | null) => { if (v && !parsedData[k]) updates[k] = v }
  poser('client_name', d.contact); poser('client_phone', d.telephone)
  poser('incident_address', d.lieu); poser('destination_address', d.livraison)
  // Le commentaire de l'assistance (ex. « Moto ») suit la panne : c'est ce que lit le chauffeur.
  poser('incident_description', [d.panne, d.commentaire ? `commentaire IMA : ${d.commentaire}` : null].filter(Boolean).join(' — ') || null)
  console.log(`[Processor] Portail IMA : ${Object.keys(updates).length} champ(s) complété(s)`)
  return updates
}

// ── Déclenchement flow Allianz ───────────────────────────────────────────────

async function triggerAllianzFlow(rawContent: string, missionId: string | undefined): Promise<void> {
  const supabase = createAdminClient()
  try {
    // Extraire le lien dispatch-drawer
    const linkMatch = rawContent.match(/https:\/\/www\.allianzpartners-providerplatform\.com\/dispatch\/dispatch-drawer\/([^\s/"<>]+)\/([^\s/"<>]+)/i)
    const dispatchLink = linkMatch?.[0] || null

    // L'assignmentId est la première partie du token (V290DB4B9...)
    // C'est ce qu'on utilise pour appeler /hexalite-job-monitoring/v1.0/assignments/{id}
    const assignmentId = linkMatch?.[1] || rawContent.match(/no\.\s*(\d+)/i)?.[1] || `unknown_${Date.now()}`
    console.log('[Allianz] assignmentId extrait:', assignmentId.slice(0, 30))

    console.log(`[Allianz] Demande OTP pour mission ${assignmentId}`)

    // Demander l'OTP
    const { allianzRequestOTP } = await import('./allianz')
    const { refNo } = await allianzRequestOTP()

    // Stocker le refNo en attente dans la DB
    const { error: insertError } = await supabase.from('allianz_otp_pending').insert({
      ref_no:        refNo,
      assignment_id: assignmentId,
      dispatch_link: dispatchLink,
      mission_id:    missionId || null,
      status:        'waiting',
    })

    if (insertError) {
      console.error('[Allianz] ERREUR INSERT allianz_otp_pending:', JSON.stringify(insertError))
      throw new Error(`INSERT failed: ${insertError.message}`)
    }

    // Vérifier que l'INSERT est bien visible
    const { data: verify } = await supabase.from('allianz_otp_pending').select('id,ref_no').eq('ref_no', refNo).maybeSingle()
    console.log(`[Allianz] refNo ${refNo} stocké — vérification: ${verify ? 'OK id=' + verify.id : 'INTROUVABLE!'}`)
  } catch (err: any) {
    console.error('[Allianz] Erreur triggerAllianzFlow:', err.message)
  }
}

// ── Handler OTP Allianz ──────────────────────────────────────────────────────

async function handleAllianzOTP(message: any, token: string): Promise<void> {
  const supabase = createAdminClient()
  try {
    // Extraire l'OTP depuis le body HTML du mail
    const body = message.body?.content || ''
    const otpMatch = body.match(/Your One Time Password.*?<b>(\d{4,8})<\/b>/i)
      || body.match(/OTP.*?:\s*<b>(\d{4,8})<\/b>/i)
      || body.match(/<b>(\d{6})<\/b>/)

    if (!otpMatch) {
      console.warn('[Allianz] OTP non trouvé dans le mail')
      return
    }

    const otp = otpMatch[1]
    console.log(`[Allianz] OTP extrait: ${otp}`)

    // Récupérer le refNo — retry jusqu'a 30s (race condition possible avec l'INSERT)
    let pending: any = null
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) {
        console.log(`[Allianz] Retry ${attempt}/5 — attente 5s...`)
        await new Promise(r => setTimeout(r, 5000))
      }
      const { data } = await supabase
        .from('allianz_otp_pending')
        .select('*')
        .eq('status', 'waiting')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (data) { pending = data; break }
    }

    if (!pending) {
      console.warn('[Allianz] Aucun refNo trouve apres 30s — abandon')
      return
    }

    // Vérifier l'OTP avec Allianz API
    const { allianzVerifyOTP } = await import('./allianz')
    const session = await allianzVerifyOTP(pending.ref_no, otp)

    // Mettre à jour le statut
    await supabase.from('allianz_otp_pending')
      .update({ status: 'verified', access_token: session.access_token })
      .eq('id', pending.id)

    // Récupérer les données via les APIs Hexalite
    // assignmentId = le token V290DB4... extrait du lien dispatch-drawer
    const { allianzFetchMissionData, allianzExtractMissionData } = await import('./allianz')
    const missionData = await allianzFetchMissionData(session.access_token, pending.assignment_id)

    let extracted: Record<string, any> = {}
    if (missionData) {
      extracted = allianzExtractMissionData(missionData.jobData, missionData.caseData)
      console.log(`[Allianz] Données extraites: ${extracted.external_id} — ${extracted.client_name} — ${extracted.vehicle_plate}`)
    } else {
      console.warn('[Allianz] Aucune donnée récupérée')
    }

    console.log(`[Allianz] Mission extraite: ${extracted.external_id}`)

    // Mettre à jour la mission en DB — NON DESTRUCTIF (Olivier 2026-06-19).
    // Avant : update complet `champ: extracted.x || null` → si une ré-extraction
    // OTP était vide/partielle, on ÉCRASAIT en null des données déjà bonnes et
    // on remettait status:'new' (reset d'une mission avancée). C'était la cause
    // des fiches Allianz "mal complétées" qui se re-vidaient. Désormais : on ne
    // pose QUE les champs réellement extraits, et on ne touche pas au statut
    // d'une mission déjà prise en charge.
    if (pending.mission_id) {
      const { data: cur } = await supabase
        .from('incoming_missions').select('status').eq('id', pending.mission_id).maybeSingle()
      const LOCKED = ['assigned', 'accepted', 'in_progress', 'delivering', 'parked', 'to_invoice', 'completed']
      const isLocked = !!(cur && LOCKED.includes(cur.status))

      const upd: Record<string, any> = {
        source:        'mondial',
        source_format: 'email_plain',
        parsed_data:   { ...extracted, allianz_session: true },
        updated_at:    new Date().toISOString(),
      }
      if (extracted.confidence) upd.parse_confidence = extracted.confidence
      if (!isLocked)            upd.status = 'new'

      const dataMap: Record<string, any> = {
        external_id:          extracted.external_id,
        dossier_number:       extracted.dossier_number,
        mission_type:         extracted.mission_type,
        incident_type:        extracted.incident_type,
        incident_description: extracted.incident_description,
        client_name:          extracted.client_name,
        client_phone:         extracted.client_phone,
        client_address:       extracted.client_address,
        vehicle_plate:        extracted.vehicle_plate,
        vehicle_brand:        extracted.vehicle_brand,
        vehicle_model:        extracted.vehicle_model,
        vehicle_vin:          extracted.vehicle_vin,
        vehicle_fuel:         extracted.vehicle_fuel,
        vehicle_gearbox:      extracted.vehicle_gearbox,
        incident_address:     extracted.incident_address,
        incident_city:        extracted.incident_city,
        incident_country:     extracted.incident_country,
        incident_lat:         extracted.incident_lat,
        incident_lng:         extracted.incident_lng,
        incident_at:          extracted.incident_at,
      }
      for (const [k, v] of Object.entries(dataMap)) {
        if (v !== null && v !== undefined && v !== '') upd[k] = v
      }

      const { error: updateError } = await supabase.from('incoming_missions').update(upd).eq('id', pending.mission_id)

      if (updateError) {
        console.error('[Allianz] ERREUR UPDATE:', JSON.stringify(updateError))
      } else {
        await supabase.from('mission_logs').insert({
          mission_id: pending.mission_id,
          action:     'enriched',
          notes:      'Mission enrichie automatiquement via API Allianz/Hexalite',
        })
        await supabase.from('allianz_otp_pending').update({ status: 'done' }).eq('id', pending.id)
        console.log(`[Allianz] Mission ${pending.mission_id} enrichie avec succès`)
      }

      // Olivier 2026-06-19 : FILET anti-"mal complétée". Après l'enrichissement
      // OTP/drawer, on complète les champs encore vides depuis l'API Hexalite
      // (token persistant, sans OTP) — surtout la destination garage / le
      // véhicule complet que le drawer peut rater, ou TOUT si le fetch OTP a
      // échoué. Non destructif (ne remplit que les trous). Best-effort.
      try {
        const { completeAllianzMissionFromApi } = await import('@/lib/allianz/intake')
        const r = await completeAllianzMissionFromApi(pending.mission_id)
        if (r.ok && r.filled.length) {
          console.log(`[Allianz] Filet API : ${r.filled.length} champ(s) complété(s) — ${r.filled.join(', ')}`)
        } else if (!r.ok) {
          console.warn(`[Allianz] Filet API non appliqué : ${r.reason}`)
        }
      } catch (e: any) {
        console.warn('[Allianz] Filet API exception:', e?.message)
      }
    }

  } catch (err: any) {
    console.error('[Allianz] Erreur handleAllianzOTP:', err.message)
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export type ProcessResult =
  | { status: 'inserted';  missionId: string; externalId: string; source: string }
  | { status: 'duplicate'; externalId: string; source: string }
  | { status: 'skipped';   reason: string }
  | { status: 'error';     error: string; missionId?: string }

// ── Traitement d'un email ─────────────────────────────────────────────────────

const GOP_PENDING = new Map<string, string>()

export async function processEmailMessage(messageId: string): Promise<ProcessResult> {
  const res = await processEmailMessageInner(messageId)
  const pending = GOP_PENDING.get(messageId)
  if (pending !== undefined) {
    GOP_PENDING.delete(messageId)
    const linked = await linkPendingGop(createAdminClient(), messageId).catch(() => false)
    if (!linked) await sendPushToRole(['superadmin'], {
      title: '💶 Garantie de paiement à placer', body: pending,
      url: '/dispatch', tag: `gop-${messageId.slice(-12)}`, icon: '/icons/apple-touch-icon.png',
    })
  }
  return res
}

async function processEmailMessageInner(messageId: string): Promise<ProcessResult> {
  const t0         = Date.now()
  const msgIdShort = messageId.slice(-12)
  const supabase   = createAdminClient()
  let placeholderId: string | undefined

  // ── Outer try/catch (hotfix webhook) — protège l'INSERT placeholder + SELECT id ──
  // Si l'INSERT lui-même crashe (réseau Supabase, RLS), le catch ligne ~683
  // ne pourrait rien update faute de placeholderId. On retourne tôt avec
  // un status error pour que le caller (webhook ou poll-missions) le sache.
  try {
    // 0. Anti-doublon pre-check (Olivier 2026-06-02).
    // Avant : on insertait directement le placeholder et on attrapait l erreur
    // 23505 si source_email_id existait deja. PROBLEME : l INSERT consomme
    // nextval('mission_number_seq') AVANT que la contrainte UNIQUE ne fire,
    // donc chaque re-poll IMAP d un meme email faisait sauter le compteur
    // mission_number (50+ numeros perdus par jour selon trafic).
    // Maintenant : on fait un SELECT prealable pour skipper le doublon sans
    // consommer la sequence. La race condition residuelle (2 polls paralleles
    // sur le meme message) reste geree par le catch 23505 plus bas — rare.
    const { data: existing } = await supabase
      .from('incoming_missions')
      .select('id, external_id, status, received_at')
      .eq('source_email_id', messageId)
      .maybeSingle()

    if (existing?.id) {
      const ext = String((existing as any).external_id || '')
      const st  = String((existing as any).status || '')
      // Fiche COINCÉE = parse_error, OU placeholder PROCESSING_ d'un run précédent
      // tué en plein parse et vieux de > 3 min (sinon un autre run est peut-être
      // encore dessus). Dans ces cas on NE renvoie PAS « doublon » : sinon le poll
      // classait le mail « traité » alors que la mission n'existe pas → retard/
      // perte (cas 10061422, 3h30). On REPREND la fiche comme placeholder et on
      // relance le parsing → auto-guérison au poll suivant. Olivier 2026-07-13.
      const stuck =
        st === 'parse_error' ||
        (ext.startsWith('PROCESSING_') &&
          Date.now() - new Date((existing as any).received_at || 0).getTime() > 3 * 60_000)
      if (!stuck) {
        console.log(`[Processor] Email deja traite (source_email_id=${msgIdShort}) — skip pre-INSERT`)
        return { status: 'duplicate', externalId: 'already_processed', source: 'unknown' }
      }
      placeholderId = existing.id
      console.log(`[Processor] Reprise fiche coincée (${st || 'placeholder périmé'}) messageId=${msgIdShort} id=${placeholderId}`)
    }

    // Pas de doublon ni de reprise → INSERT placeholder. received_at/intervention_date
    // = now() pour respecter NOT NULL ; remplaces par le vrai receivedDateTime
    // du message a l UPDATE final.
    if (!placeholderId) {
      console.log(`[Processor] step=insert_placeholder messageId=${msgIdShort}`)
      const placeholderTs = new Date().toISOString()
      const { error: lockError } = await supabase
        .from('incoming_missions')
        .insert({
          external_id:       `PROCESSING_${messageId.slice(-16)}`,
          source:            'unknown',
          source_format:     'unknown',
          source_email_id:   messageId,
          status:            'new',
          received_at:       placeholderTs,
          intervention_date: placeholderTs,
        })

      if (lockError) {
        if (lockError.code === '23505') {
          // Race condition : un autre poll concurrent a insere entre notre SELECT
          // et notre INSERT. Pas grave, on skip.
          console.log(`[Processor] Doublon ignoré (race condition): ${msgIdShort}`)
          return { status: 'duplicate', externalId: 'already_processing', source: 'unknown' }
        }
        console.warn('[Processor] Lock warning:', lockError.message)
      }

      const { data: placeholder } = await supabase
        .from('incoming_missions')
        .select('id')
        .eq('source_email_id', messageId)
        .maybeSingle()

      placeholderId = placeholder?.id
    }
  } catch (outerErr: any) {
    console.error(`[Processor] step=insert_placeholder FAILED messageId=${msgIdShort}:`, outerErr.message)
    return { status: 'error', error: `INSERT placeholder: ${outerErr.message}` }
  }

  try {
    console.log(`[Processor] step=graph_get_message messageId=${msgIdShort}`)
    const token   = await getGraphToken()
    const message = await graphGet(
      token,
      `/users/${MISSIONS_EMAIL}/messages/${messageId}` +
      `?$select=id,subject,from,receivedDateTime,hasAttachments,body`
    )

    const fromEmail  = (message.from?.emailAddress?.address as string) || ''
    const subject    = (message.subject as string)                      || ''
    const receivedAt = (message.receivedDateTime as string)             || new Date().toISOString()

    console.log(`[Processor] Email: from="${fromEmail}" subject="${subject}" hasAttachments=${message.hasAttachments}`)

    console.log(`[Processor] step=detect_source messageId=${msgIdShort}`)
    const source = await detectSource(fromEmail, subject)
    console.log(`[Processor] step=detect_source messageId=${msgIdShort} source=${source}`)

    // Mail d'ANNULATION / EXPIRATION d'affectation Allianz (Mondial) :
    //   - "Toewijzing geannuleerd door agent"  → annulée par l'agent
    //   - "Toewijzing verlopen"                → offre expirée
    // Dans les deux cas on ANNULE la fiche correspondante chez nous (cf. branche
    // plus bas après résolution). On ne crée JAMAIS de fiche depuis ces mails :
    // une éventuelle ré-affectation créera une fiche neuve (pas un doublon).
    // Olivier 2026-08-03.
    const isCancellationEmail = source === 'mondial'
      && /geannuleerd|verlopen|annul(?:é|ée|ation|er)|cancell?ed|cancellation/i.test(subject)

    // ── Détection OTP Allianz (intercepté depuis la boîte assistance@) ──────
    // Le sujet contient "One Time Password" — c'est un OTP pour le login Hexalite
    if (subject.toLowerCase().includes('one time password') && fromEmail.toLowerCase().includes('allianz')) {
      console.log('[Processor] OTP Allianz intercepté — traitement asynchrone')
      // L'OTP sera traité par le AllianzOTPHandler via la table allianz_otp_pending
      await handleAllianzOTP(message, token)
      await markAsRead(token, messageId)
      if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      return { status: 'skipped', reason: 'OTP Allianz intercepté et traité' }
    }

    // ── Mondial/Allianz : ANNULATION / EXPIRATION d'affectation ─────────────
    // Le n° de dossier/affectation (39…) est dans le sujet ou le corps du mail.
    // On identifie la fiche par ce numéro et on l'annule (ou trajet à vide si le
    // chauffeur est déjà parti). On ne crée JAMAIS de fiche depuis ces mails.
    // Olivier 2026-08-03.
    if (isCancellationEmail) {
      await markAsRead(token, messageId)
      if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      const bodyContent = String((message as any).body?.content || '')
      const hay = `${subject}\n${bodyContent}`
      const ref = (hay.match(/\b(39\d{12})\b/) || [])[1]
               || (hay.match(/dossier[^0-9]{0,15}(\d{9,16})/i) || [])[1]
               || null
      if (!ref) {
        console.log(`[Processor] Annulation Mondial sans référence identifiable: ${subject.slice(0, 80)}`)
        return { status: 'skipped', reason: 'Annulation Mondial (référence introuvable)' }
      }
      const { data: target } = await supabase
        .from('incoming_missions')
        .select('id, status, assigned_to, mission_type, mission_number')
        .or(`external_id.eq.${ref},dossier_number.eq.${ref}`)
        .eq('source', 'mondial')
        .not('status', 'in', '("cancelled","ignored","completed","to_invoice")')
        .order('received_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (!target?.id) {
        console.log(`[Processor] Annulation Mondial ref=${ref} → aucune fiche active à annuler.`)
        return { status: 'skipped', reason: `Annulation Mondial ${ref} — aucune fiche active` }
      }
      const res = await cancelMissionFromInsurer(supabase, target as any, `Affectation annulée/expirée côté Allianz (${subject.slice(0, 100)})`)
      console.log(`[Processor] Annulation Mondial ref=${ref} → fiche #${(target as any).mission_number} : ${res.action}`)
      return { status: 'skipped', reason: `Mission annulée par assistance (${res.action})` }
    }

    // ── Mondial : ignorer les OTP "Hexalite - One Time Password" ────────────
    // Ce sujet n est pas une mission mais une demande de code OTP de la
    // plateforme Hexalite (utilisee par Mondial/Allianz). Sans filtre on
    // creait une mission vide. Cf. user feedback 2026-05-20.
    if (source === 'mondial' && subject.toLowerCase().includes('hexalite')
        && subject.toLowerCase().includes('one time password')) {
      console.log(`[Processor] Mail Hexalite OTP ignoré: ${subject.slice(0, 80)}`)
      await markAsRead(token, messageId)
      if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      return { status: 'skipped', reason: 'Hexalite OTP (pas une mission)' }
    }

    // ── AG Insurance : uniquement "Remorquage frontalier" ───────────────────
    // Touring assistance route certains AG Insurance via aginsurance@... mais
    // VD ne traite QUE les remorquages frontaliers de cette source. Tout
    // autre type (depannage local, etc.) est ignoré.
    if (source === 'aginsurance') {
      const bodyText = String(message.body?.content || '')
      const haystack = `${subject} ${bodyText}`.toLowerCase()
      if (!haystack.includes('remorquage frontalier')) {
        console.log(`[Processor] AG Insurance hors scope (pas "Remorquage frontalier"): ${subject.slice(0, 80)}`)
        await markAsRead(token, messageId)
        if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
        return { status: 'skipped', reason: 'AG Insurance hors scope (pas Remorquage frontalier)' }
      }
    }

    // ── TSE TSH (Travel Support Europe) : leurs réponses « Sv: / RE: » ne sont pas des missions ──
    // Une réponse au fil créait une fiche de plus (3 fiches pour TSe 143188, 14/10/2026). On la note
    // sur la fiche du dossier (référence TSE dans l'objet) et on n'en crée pas.
    if (source === 'tse' && /^\s*(sv|re|aw|vs|tr|fw|fwd)\s*:/i.test(subject)) {
      const ref = subject.match(/TSE\s*[-–:]?\s*(\d{5,})/i)?.[1]
      if (ref) {
        const { data: f } = await supabase.from('incoming_missions').select('id').eq('source', 'tse').eq('external_id', ref).limit(1).maybeSingle()
        if (f) await supabase.from('mission_logs').insert({ mission_id: f.id, action: 'email_reply', notes: `Réponse de Travel Support Europe reçue : « ${subject.slice(0, 120)} »`, metadata: { from: fromEmail } }).then(() => {}, () => {})
      }
      await markAsRead(token, messageId)
      if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      return { status: 'skipped', reason: `Réponse TSE (${ref || 'sans référence'}) — pas une nouvelle mission` }
    }

    // Récupérer les pièces jointes avec contentBytes
    let attachments: any[] = []
    if (message.hasAttachments) {
      attachments = await getAttachmentsWithContent(token, messageId)

      // Fallback MIME si aucun contentBytes disponible
      if (attachments.length === 0) {
        console.log('[Processor] Fallback MIME $value...')
        attachments = await getAttachmentsFromMime(token, messageId)
      }
    }

    // ── Garantie de paiement Allianz (« GOP … .pdf ») : placée sur la fiche qu'elle couvre, pas
    // une nouvelle mission (Olivier 04/11/2026). Fiche introuvable → flux normal, et Mobi prévenu.
    const gopAtt = gopAttachment(fromEmail, attachments)
    if (gopAtt) {
      const r = await intakeGop(supabase, { att: gopAtt, sourceEmailId: messageId, fromEmail, receivedAt })
        .catch((e: any) => ({ placed: false, why: `lecture impossible : ${e?.message}` } as Awaited<ReturnType<typeof intakeGop>>))
      // Reprise d'un remorquage à nous : la GOP n'ouvre pas de nouvelle fiche (fiche fantôme 10220393, 03/11).
      if (r.placed && r.reprise) {
        await markAsRead(token, messageId)
        if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
        return { status: 'skipped', reason: `Garantie de paiement placée sur la fiche ${r.missionNumber ?? ''}` }
      }
      // Pas encore de fiche : la GOP peut être le premier mail de l'affectation → reliée après le flux normal.
      if (!r.placed && !r.dossierKnown) GOP_PENDING.set(messageId, `${subject.slice(0, 80)} — ${r.why || 'fiche introuvable'}`)
    }

    console.log(`[Processor] step=extract_content messageId=${msgIdShort}`)
    // Caractères refusés par la base (caractère nul…) retirés dès la lecture : sinon la fiche ne s'enregistre pas (05-08/12/2026).
    const content = sansInterdits(await extractContent(message, attachments, source))
    console.log(`[Processor] step=extract_content messageId=${msgIdShort} format=${content.sourceFormat} length=${content.textContent.length}`)

    // Source inconnue → stocker + notifier
    if (source === 'unknown') {
      // Expéditeurs à IGNORER en silence : services déjà traités via webhook/API
      // (Kaze, IMA-via-Kaze). Leurs emails de notification sont des DOUBLONS — la
      // mission arrive par le webhook — donc ils ne créent aucune fiche et ne
      // doivent PAS spammer le superadmin avec « Expéditeur inconnu ».
      // Olivier 2026-07-25.
      // + aprovall.com (Olivier 09/09/2026) : rappels administratifs de la plateforme
      //   Aprovall adressés à Axel — jamais une mission.
      const IGNORED_SENDER_DOMAINS = ['kaze.so', 'ima.eu', 'aprovall.com']
      const senderDomain = String(fromEmail || '').toLowerCase().split('@').pop() || ''
      const ignored = IGNORED_SENDER_DOMAINS.some(d => senderDomain === d || senderDomain.endsWith('.' + d))
      if (ignored) {
        console.log(`[Processor] Expéditeur ignoré (déjà traité via webhook): ${fromEmail}`)
        if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
        await markAsRead(token, messageId)
        return { status: 'skipped', reason: `Expéditeur ignoré (webhook): ${fromEmail}` }
      }
      console.warn(`[Processor] Source inconnue: ${fromEmail}`)
      if (placeholderId) {
        await supabase.from('incoming_missions').update({
          external_id:       `UNKNOWN_SENDER_${Date.now()}`,
          source:            'unknown',
          source_format:     content.sourceFormat,
          status:            'new',
          raw_content:       content.rawContent.slice(0, 10000),
          sender_email:      fromEmail,
          received_at:       receivedAt,
          intervention_date: receivedAt,
        }).eq('id', placeholderId)
        // Push uniquement si placeholder REELLEMENT cree en BD. Sinon = INSERT a
        // echoue silencieusement (cache PostgREST stale, perm, etc.) -> on spam
        // sans qu une mission existe. Olivier 2026-05-26 incident debug.
        await sendPushToRole(['admin', 'superadmin'], {
          title: '⚠️ Expéditeur inconnu',
          body:  `Email de ${fromEmail} — à identifier dans les paramètres`,
          url:   '/admin/settings',
          tag:   `unknown-sender-${fromEmail}`,
          icon:  '/icons/apple-touch-icon.png'
        })
      } else {
        console.error(`[Processor] Skip push "Expediteur inconnu" : placeholder INSERT a echoue (cache PostgREST stale ?) fromEmail=${fromEmail}`)
      }
      await markAsRead(token, messageId)
      return { status: 'skipped', reason: `Source inconnue: ${fromEmail}${placeholderId ? ' (stockee)' : ' (placeholder INSERT failed)'}` }
    }

    // Contenu vide → skip
    if (!content.textContent && !content.pdfBase64) {
      console.warn(`[Processor] Contenu vide pour ${source}`)
      if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      await markAsRead(token, messageId)
      return { status: 'skipped', reason: `Contenu vide (source: ${source})` }
    }

    // Olivier 2026-06-19 : le mail Touring « Checklist Repatriation groupages »
    // est un document ANNEXE (pas de véhicule/adresses — les vraies données
    // arrivent dans le mail de REMORQUAGE du MÊME dossier). On NE crée PAS de
    // fiche et on N'ÉCRASE PAS la mission ; on ANNEXE le checklist aux remarques
    // de la mission remorquage (rapprochée par n° dossier) pour que le chauffeur
    // y ait accès.
    // Détection par le SUJET (pas le corps) : seul le mail « Checklist / RV Check »
    // est annexé ; le mail « Remorquage » (même rapatriement) reste une vraie
    // mission. Vaut pour tous les rapatriements (Frontalier, Groupage…) car on
    // cible le mot "checklist", pas le type de rapatriement. Olivier 2026-06-19.
    if (source === 'touring' && /checklist|RV\s*check/i.test(subject || '')) {
      const txt = content.textContent || ''
      const dMatch = txt.match(/File Number\s*\|?\s*([A-Z0-9]{6,})/i) || txt.match(/\b(20\d{2}[A-Z]{2}\d{5,7})\b/)
      const dossier = dMatch ? dMatch[1].trim() : null

      // Olivier 2026-06-19 : RÉSUMÉ STRUCTURÉ LISIBLE du checklist (au lieu du
      // pavé RTF brut). On extrait les points actionnables pour le chauffeur.
      const lines = txt.split('\n')
      const cell = (j: number) => (lines[j] || '').replace(/\|/g, '').trim()
      // checkbox yes/no : le "X" est dans la cellule juste avant l'option cochée.
      const yn = (label: string): boolean | null => {
        const i = lines.findIndex(l => l.toLowerCase().includes(label.toLowerCase()))
        if (i < 0) return null
        for (let j = i + 1; j < Math.min(i + 10, lines.length); j++) {
          const c = cell(j).toUpperCase()
          if (c === 'YES' && cell(j - 1).toUpperCase() === 'X') return true
          if (c === 'NO'  && cell(j - 1).toUpperCase() === 'X') return false
        }
        return null
      }
      const gard = (txt.match(/Parking\/Gardiennage[\s|]*amount:[\s|]*([0-9][^\n|]*)/i) || [])[1]?.trim()
      const rollable = yn('Vehicle is rollable')
      const wheels   = yn('wheels are blocked')
      const steering = yn('steering is blocked')
      const keys     = yn('key(s) VHL in garage')
      const doc      = yn('Presence of vehicle document')
      const crane    = yn('equipped (clark or crane) to help with loading')
      const parts: string[] = []
      if (gard)                parts.push(`🅿️ Gardiennage : ${gard}`)
      if (rollable === false)  parts.push('🚗 Véhicule NON roulant')
      else if (rollable === true) parts.push('🚗 Véhicule roulant')
      if (wheels === true)     parts.push('🔒 Roues bloquées')
      if (steering === true)   parts.push('🔒 Direction bloquée')
      if (keys === true)       parts.push('🔑 Clés dans le garage')
      else if (keys === false) parts.push('🔑 Pas de clés')
      if (doc === false)       parts.push('📄 Document véhicule ABSENT')
      else if (doc === true)   parts.push('📄 Document véhicule présent')
      if (crane === true)      parts.push('🏗️ Garage équipé (grue/clark)')
      // Fallback si rien d'extrait : texte nettoyé (sans entête RTF / tél / fax).
      const clean = parts.length
        ? parts.join('\n')
        : lines.filter(l => !/TX_RTF32|shapeType|fFlip|fillColor|lineWidth|fLayoutInCell|posrelh|dxWrap|fBackground|dial|Phone|Fax/i.test(l))
            .map(l => l.replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ').trim())
            .filter(Boolean).join('\n').slice(0, 1500)
      const MARK = '— ℹ️ Checklist Touring (rapatriement) —'
      if (dossier) {
        const { data: ex } = await supabase
          .from('incoming_missions')
          .select('id, remarks_general')
          .eq('dossier_number', dossier)
          .eq('dossier_leg', false)   // fiches Gardiennage (dossier_leg) : jamais (audit 08/09/2026)
          .not('status', 'in', '("ignored","cancelled")')
          .order('created_at', { ascending: false })
          .limit(1)
        const target = ex && ex[0]
        if (target && !String(target.remarks_general || '').includes(MARK)) {
          const merged = [target.remarks_general, `${MARK}\n${clean}`].filter(Boolean).join('\n\n')
          await supabase.from('incoming_missions').update({ remarks_general: merged, updated_at: new Date().toISOString() }).eq('id', target.id)
          await supabase.from('mission_logs').insert({
            mission_id: target.id, action: 'note',
            notes: 'Checklist Touring rapatriement annexée aux remarques',
          }).then(() => {}, () => {})
          console.log(`[Processor] Checklist Touring annexée aux remarques de la mission (dossier ${dossier})`)
        }
      }
      if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      await markAsRead(token, messageId)
      return { status: 'skipped', reason: 'Touring checklist annexé aux remarques (pas de fiche créée)' }
    }

    // ── Garde-fou anti-doublon TOURING (COMEX = source principale, 0 IA) ──────
    // L'acceptation COMEX déclenche l'envoi d'un mail Touring (« Assignation
    // Email », parfois corps vide + PJ HTML nommée « 2026BE…_seq.html »). Si la
    // fiche existe déjà (créée par COMEX ou un mail précédent du même dossier),
    // on NE re-parse PAS avec Claude → économie d'IA. On ne parse (roue de
    // secours) QUE si COMEX a raté la mission. Réfs : N° Dossier « 2026BE… » et
    // N° Commande « …MA », cherchées dans sujet + corps + noms de PJ. Olivier 2026-07-06.
    if (source === 'touring') {
      const haystack = [subject, content.rawContent || '', ...attachments.map((a: any) => a?.name || '')].join(' ')
      const dossiers = Array.from(new Set(Array.from(haystack.matchAll(/\b(20\d{2}BE\d{4,8})\b/gi)).map(m => m[1].toUpperCase())))
      const commandes = Array.from(new Set(Array.from(haystack.matchAll(/\b(\d{8,12}MA)\b/gi)).map(m => m[1].toUpperCase())))

      // ── COMEX D'ABORD (roue de secours = mail) ──────────────────────────────
      // Si l'intégration COMEX est active, on cherche la mission sur COMEX. Si elle
      // y est, on matérialise la fiche depuis les données COMEX STRUCTURÉES (0 IA)
      // et on skippe Claude. La fiche est alors liée COMEX (source_format=comex) →
      // « Valider » déclenchera l'accept. Si COMEX ne voit PAS la mission (pas
      // encore dispatchée, ou COMEX KO), on retombe sur le parsing du mail.
      // Olivier 2026-07-07.
      if (process.env.TOURING_COMEX_MODE === 'import' && (dossiers.length || commandes.length)) {
        try {
          const { importComexByRefs } = await import('@/lib/touring/comex-lookup')
          // TIMEOUT DUR : COMEX (login + liste) ne doit JAMAIS bloquer le traitement
          // du mail. Si > 8s (COMEX lent/KO), on abandonne et on retombe sur le
          // parsing mail (roue de secours). Sinon la fonction Vercel meurt et laisse
          // un placeholder « PROCESSING_ » bloqué (incident 2026-07-07). Olivier.
          const r = await Promise.race([
            importComexByRefs({ supabase, dossiers, commandes, placeholderId }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error('COMEX-first timeout 8s')), 8000)),
          ])
          if (r.matched && r.missionId) {
            if (placeholderId && placeholderId !== r.missionId) {
              await supabase.from('incoming_missions').delete().eq('id', placeholderId)
            }
            await markAsRead(token, messageId)
            await supabase.from('mission_logs').insert({
              mission_id: r.missionId, action: 'note',
              notes: `Touring : fiche ${r.action === 'linked' ? 'liée à' : 'créée depuis'} COMEX à la réception du mail (0 IA).`,
              metadata: { source_email_id: messageId, external_id: r.externalId, comex_first: true },
            }).then(() => {}, () => {})
            console.log(`[Processor] Touring COMEX-first : mission ${r.action} (${r.externalId}) → skip Claude`)
            // Garde de nuit (Olivier 30/09/2026) : ce retour anticipé sautait le crochet
            // de fin de traitement → aucune proposition pour les missions Touring. Hors
            // du délai de 8 s de COMEX, et seulement pour une fiche nouvellement créée.
            if (r.action === 'created') {
              const { notifyMarketNewMission } = await import('@/lib/missions/market-notify')
              await notifyMarketNewMission(r.missionId)
            }
            return { status: 'inserted', missionId: r.missionId, externalId: r.externalId || '', source }
          }
          console.log('[Processor] Touring COMEX-first : mission absente de COMEX → parsing mail (roue de secours)')
        } catch (e: any) {
          console.warn('[Processor] Touring COMEX-first KO → fallback mail:', e?.message)
        }
      }

      if (dossiers.length || commandes.length) {
        const orParts: string[] = []
        for (const d of dossiers)  { orParts.push(`dossier_number.eq.${d}`); orParts.push(`external_id.ilike.${d}%`) }
        for (const c of commandes) orParts.push(`external_id.eq.${c}`)
        const { data: dup } = await supabase.from('incoming_missions')
          .select('id, mission_number, mission_type')
          .ilike('source', 'touring')
          .or(orParts.join(','))
          .not('status', 'in', '("ignored","cancelled")')
          .limit(1)
        // On ne saute le parsing QUE si la fiche existante est déjà un REMORQUAGE :
        // rien de neuf à appliquer → économie d'IA. Si elle est encore un dépannage,
        // le 2e mail peut être une ESCALADE DSP→REM (Touring clôture le DSP en REM,
        // qui côté COMEX apparaît directement en 04) : on laisse passer pour que la
        // requalification (complète destination + type) tourne. Olivier 2026-07-06.
        if (dup && dup.length && dup[0].mission_type === 'remorquage') {
          console.log(`[Processor] Touring déjà géré (REM, COMEX/email) dossier=${dossiers.join(',')||commandes.join(',')} → skip Claude (fiche #${dup[0].mission_number})`)
          if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
          await markAsRead(token, messageId)
          return { status: 'skipped', reason: `Touring déjà importé (${dossiers[0] || commandes[0]}) — pas de parsing Claude` }
        }
      }
    }

    // Parser avec Claude
    console.log(`[Processor] step=parse_mission messageId=${msgIdShort} contentBytes=${content.pdfBase64?.length || content.textContent.length}`)
    let parsed
    try {
      parsed = sansInterdits(await parseMissionContent(source, content, subject))
    } catch (parseErr: any) {
      console.error(`[Processor] Erreur parsing:`, parseErr.message)
      if (placeholderId) {
        await supabase.from('incoming_missions').update({
          external_id:       `ERR_${Date.now()}_${messageId.slice(-8)}`,
          source,
          source_format:     content.sourceFormat,
          status:            'parse_error',
          raw_content:       content.rawContent.slice(0, 10000),
          sender_email:      fromEmail,
          received_at:       receivedAt,
          intervention_date: receivedAt,
        }).eq('id', placeholderId)
        await supabase.from('mission_logs').insert({
          mission_id: placeholderId,
          action:     'error',
          notes:      parseErr.message,
          metadata:   { from: fromEmail, subject }
        })
      }
      await markAsRead(token, messageId)
      return { status: 'error', error: parseErr.message, missionId: placeholderId }
    }

    // ── ANWB (Olivier 14/10/2026) : mission déjà connue → complétée, autres documents → aucune fiche ──
    if (source === 'anwb') {
      const { decisionAnwb } = await import('./anwb')
      const d = await decisionAnwb(supabase, parsed, { subject, placeholderId })
      if (d.action === 'skip') {
        console.log(`[Processor] ANWB : ${d.reason}`)
        await markAsRead(token, messageId)
        if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
        return { status: 'skipped', reason: d.reason }
      }
    }

    // ── Courrier qui n'est pas une demande d'intervention (Olivier 12/11/2026, KGZ18R : « Claim Case »
    //    Allianz NL au sujet d'une facture payée, devenu une fiche « à valider » au dispatch) ──
    if ((parsed as any).est_ordre_intervention === false && source !== 'police') {
      const reason = `Pas une demande d'intervention (${source}) : ${String(parsed.incident_description || subject || '').slice(0, 120)}`
      console.log(`[Processor] ${reason}`)
      await markAsRead(token, messageId)
      if (placeholderId) {
        await supabase.from('incoming_missions').update({ status: 'ignored', updated_at: new Date().toISOString() })
          .eq('id', placeholderId).in('status', ['new'])
        await supabase.from('mission_logs').insert({
          mission_id: placeholderId, action: 'ignored', notes: reason,
          metadata: { from: fromEmail, subject, reason: 'courrier_pas_mission' },
        }).then(() => {}, () => {})
      }
      return { status: 'skipped', reason }
    }

    // Enrichissement automatique depuis le portail IMA
    console.log(`[Processor] step=ima_enrich messageId=${msgIdShort}`)
    const imaEnrichment = await enrichFromIMAPortal(content.rawContent, source, parsed)
    if (Object.keys(imaEnrichment).length > 0) {
      Object.assign(parsed, imaEnrichment)
      console.log('[Processor] Parsed enrichi avec données IMA')
    }

    // ── Déduplication sur dossier_number ────────────────────────────────────
    // Calculer le "groupe dossier" selon la source.
    // Olivier 2026-06-19 : pour les sources IMA (ethias/vivium/p&v), si le LLM
    // n'a PAS extrait dossier_number, on se rabat sur external_id — qui est LA
    // MÊME référence (ex. B61181504AA). Sans ce repli, dossierGroup restait null
    // → la PRIORITÉ KAZE était sautée → un doublon Ethias était créé juste après
    // l'acceptation Kaze (le mail IMA arrive ~1 min après). Règle : dossier
    // Ethias/PV == dossier Kaze ⇒ pas de 2e fiche.
    const isImaLikeSrc = (await sourcesWithTag('ima_family')).includes(source)
    // Olivier 2026-07-01 : VAB — le dossier est la valeur AVANT le "/" (dossier
    // stable). La valeur APRÈS le "/" est la référence de l'ACTION (dépannage,
    // remorquage...). Une 2e action (ex: dépannage → remorquage) arrive donc avec
    // le même dossier mais une réf d'action différente → on doit regrouper sur la
    // partie avant "/" pour enrichir la fiche au lieu de créer un doublon.
    const isVabSrc = source === 'vab'
    const dossierRef = (parsed.dossier_number || (isImaLikeSrc ? parsed.external_id : null) || '').trim()
    let dossierGroup: string | null = null
    if (dossierRef) {
      dossierGroup = isImaLikeSrc
        ? (dossierRef.length > 2 ? dossierRef.slice(0, -2) : dossierRef)   // sans les 2 dernières lettres
        : isVabSrc
        ? (dossierRef.split('/')[0] || dossierRef).trim()                  // VAB : partie avant "/"
        : dossierRef                                                        // Touring/autres : tel quel
    }

    // Chercher une mission existante avec le même groupe dossier.
    // Olivier 2026-06-17 : robustesse anti-doublon. Touring renvoie un 2e mail
    // (ex: remorquage après un dépannage) sur le MÊME N° Dossier. Avant, deux
    // soucis créaient des doublons :
    //   1) .maybeSingle() LÈVE une erreur s'il y a déjà >1 ligne → data=null →
    //      on retombait sur un INSERT (doublon en cascade). On passe en
    //      .order().limit(1) + [0] : on récupère toujours la plus récente.
    //   2) si le parsing ratait le dossier_number, plus aucun rapprochement.
    //      On ajoute un repli sur external_id (N° Commande), souvent stable.
    let existingMissionId: string | null = null
    let existingKazeJobId: string | null = null
    let existingStatus:    string | null = null
    let existingAxaLinked = false   // fiche déjà alimentée par go&assist (API) → priorité à ses données

    // Olivier 2026-06-18 : PRIORITÉ KAZE robuste. On ne prend plus seulement la
    // fiche la plus récente — on récupère TOUS les candidats du même dossier et,
    // si l'un d'eux est une mission Kaze (kaze_job_id présent), on la choisit en
    // priorité quel que soit l'ordre d'arrivée. Sans ça, un mail Ethias arrivé
    // après la fiche Kaze (ou une 2e fiche plus récente) faisait rater la
    // détection Kaze → doublon Ethias visible au dispatch.
    const findExisting = async (apply: (q: any) => any) => {
      let q = supabase
        .from('incoming_missions')
        .select('id, external_id, status, kaze_job_id, axa_mission_order_id')
        .not('id', 'eq', placeholderId || '')
        .eq('dossier_leg', false)   // fiches Gardiennage (dossier_leg) : jamais (audit 08/09/2026)
        .not('status', 'in', '("ignored","cancelled","completed")')
      q = apply(q)
      const { data } = await q.order('created_at', { ascending: false })
      const rows = data || []
      return rows.find((r: any) => r.kaze_job_id) || rows[0] || null
    }

    if (dossierGroup) {
      const isImaLike = isImaLikeSrc
      const existing = await findExisting(q =>
        isImaLike  ? q.ilike('dossier_number', `${dossierGroup}%`)
        : isVabSrc ? q.or(`dossier_number.ilike.${dossierGroup}/%,dossier_number.eq.${dossierGroup}`)
        : q.eq('dossier_number', dossierGroup)
      )
      if (existing) {
        existingMissionId = existing.id
        existingKazeJobId = (existing as any).kaze_job_id || null
        existingStatus    = (existing as any).status || null
        existingAxaLinked = !!(existing as any).axa_mission_order_id
        console.log(`[Processor] Dossier existant trouvé (dossier_number): ${existing.external_id} (${existing.id}) → mise à jour`)
      }
    }

    // Repli : pas de rapprochement par dossier → tenter par external_id
    // (N° Commande). Évite le doublon quand le LLM n'a pas extrait le dossier.
    if (!existingMissionId && parsed.external_id && !parsed.external_id.startsWith('UNKNOWN_') && !parsed.external_id.startsWith('ERR_')) {
      // Même référence assisteur, même source — OU la fiche a été requalifiée
      // Siabis entre-temps (13/09/2026 : mail Mondial re-reçu → 2e fiche alors
      // que la première, passée sia_couvert, était en cours).
      const existing = await findExisting(q => q.eq('external_id', parsed.external_id).or(`source.eq.${source},source.in.(police_snc,sia_couvert)`))
      if (existing) {
        existingMissionId = existing.id
        existingKazeJobId = (existing as any).kaze_job_id || null
        existingStatus    = (existing as any).status || null
        existingAxaLinked = !!(existing as any).axa_mission_order_id
        console.log(`[Processor] Dossier existant trouvé (external_id): ${existing.external_id} (${existing.id}) → mise à jour`)
      }
    }

    // ── Commande DISTINCTE pour un véhicule déjà AU PARC (Olivier 28/11/2026, 1NPU771) ──
    // Famille IMA : le remorquage (B61284451AA) et la relivraison commandée le lendemain
    // (B61284451AB) partagent le même groupe de dossier. Le mail de relivraison était donc
    // pris pour une redite du premier et ignoré : aucune alerte au dispatch, rien dans
    // « À relivrer », commande jamais validée chez l'assistance. Une référence de commande
    // DIFFÉRENTE de celle de la fiche en parc, et que nous n'avons encore nulle part, est une
    // nouvelle commande : elle suit la règle commune (lib/missions/reserve-rel.ts — mise en
    // réserve sur le dossier, adresse de relivraison, étiquette, « À relivrer »). Le second
    // mail de la même commande (« Confirmation ») la retrouve par sa référence et reste ignoré.
    let commandeAuParc: { parentId: string; ref: string } | null = null
    if (existingMissionId && existingStatus === 'parked' && isImaLikeSrc) {
      const ref = String(parsed.external_id || '').trim()
      const refOk = !!ref && !ref.startsWith('UNKNOWN_') && !ref.startsWith('ERR_')
      const { data: fichePark } = await supabase.from('incoming_missions').select('external_id').eq('id', existingMissionId).maybeSingle()
      const refPark = String((fichePark as any)?.external_id || '').trim()
      if (refOk && refPark && ref.toUpperCase() !== refPark.toUpperCase()) {
        const { data: deja } = await supabase.from('incoming_missions').select('id').ilike('external_id', ref).not('id', 'eq', placeholderId || '').limit(1)
        if (!(deja || []).length) {
          commandeAuParc = { parentId: existingMissionId, ref }
          console.log(`[Processor] ${ref} : nouvelle commande pour le véhicule au parc ${refPark} (${existingMissionId}) → fiche à part, mise en réserve`)
          existingMissionId = null
          existingKazeJobId = null
          existingStatus    = null
          existingAxaLinked = false
          // Une relivraison part de notre dépôt : c'est un remorquage pour la mise en réserve.
          if (/(R[ée]sum[ée]|Samenvatting)\s*:[^\n]*\b(Relivraison|Aflevering)\b/i.test(content.rawContent || '')) parsed.mission_type = 'remorquage'
        }
      }
    }

    // ── Mail tardif sur un dossier DÉJÀ CLÔTURÉ chez nous ──────────────────
    // Cas réel (audit AXA 10/09/2026) : fiche créée à la main à l'appel
    // téléphonique, intervention faite, puis le mail de l'assisteur arrive
    // après la clôture → il créait une 2e fiche (10132246 / 10132381). Règle :
    // même dossier, fiche terminée depuis < 72 h, et soit pas de N° mission
    // sur la fiche (manuelle), soit le même → on RATTACHE (log + N° mission)
    // et on ne crée rien. Un N° mission DIFFÉRENT = 2e intervention légitime.
    if (!existingMissionId && dossierGroup) {
      const since = new Date(Date.now() - 72 * 3600e3).toISOString()
      let qc = supabase.from('incoming_missions')
        .select('id, external_id, status, mission_number, received_at')
        .eq('dossier_leg', false)
        .in('status', ['completed', 'to_invoice', 'invoiced'])
        .gte('received_at', since)
        .order('received_at', { ascending: false })
        .limit(5)
      qc = isImaLikeSrc ? qc.ilike('dossier_number', `${dossierGroup}%`)
         : isVabSrc    ? qc.or(`dossier_number.ilike.${dossierGroup}/%,dossier_number.eq.${dossierGroup}`)
         : qc.eq('dossier_number', dossierGroup)
      const { data: closedRows } = await qc
      const extId = parsed.external_id && !parsed.external_id.startsWith('UNKNOWN_') && !parsed.external_id.startsWith('ERR_') ? parsed.external_id : null
      const late = (closedRows || []).find((r: any) => !r.external_id || (extId && r.external_id === extId))
      if (late) {
        await markAsRead(token, messageId)
        if (placeholderId && placeholderId !== late.id) {
          await supabase.from('incoming_missions').delete().eq('id', placeholderId)
        }
        const fix: Record<string, any> = { updated_at: new Date().toISOString() }
        if (!late.external_id && extId) fix.external_id = extId
        await supabase.from('incoming_missions').update(fix).eq('id', late.id)
        await supabase.from('mission_logs').insert({
          mission_id: late.id,
          action:     'email_late_attached',
          notes:      `Mail ${source.toUpperCase()} reçu après la clôture : rattaché à la fiche #${late.mission_number ?? ''} (dossier ${dossierGroup}), pas de nouvelle fiche.`,
          metadata:   { source_email_id: messageId, from: fromEmail, status: late.status, external_id: extId },
        })
        console.log(`[Processor] Mail tardif ${source} dossier ${dossierGroup} → rattaché à ${late.id} (${late.status})`)
        return { status: 'duplicate', externalId: parsed.external_id, source }
      }
    }

    // Protection Kaze : si la mission existante vient deja de l API Kaze (IMA),
    // les donnees Kaze sont plus fiables que le parsing email. On marque juste
    // le mail comme lu + log + on ne touche pas aux champs business.
    // Sera enlevee quand IMA cessera definitivement l envoi email pour les
    // sources couvertes par Kaze.
    if (existingMissionId && existingKazeJobId) {
      console.log(`[Processor] Dossier ${dossierGroup} deja synchronise via Kaze (job ${existingKazeJobId}) — skip update email`)
      await markAsRead(token, messageId)
      // Olivier 2026-06-18 : SUPPRIMER le placeholder. Avant, le skip retournait
      // sans nettoyer → le placeholder restait en base comme fiche fantôme
      // "unknown / PROCESSING_" visible au dispatch. C'est la source des doublons
      // "unknown" qu'on voyait apparaître à côté de la mission Kaze.
      if (placeholderId && placeholderId !== existingMissionId) {
        await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      }
      await supabase.from('mission_logs').insert({
        mission_id: existingMissionId,
        action:     'email_skipped_kaze_priority',
        notes:      `Mail ${source.toUpperCase()} ignoré : mission deja synchronisée via Kaze (priorité Kaze)`,
        metadata:   { source_email_id: messageId, kaze_job_id: existingKazeJobId, from: fromEmail },
      })
      return { status: 'duplicate', externalId: parsed.external_id, source }
    }

    // Olivier 2026-06-19 : ANTI-ÉCRASEMENT d'une mission déjà prise en charge.
    // Cas réel (#10019769, Allianz) : Allianz renvoie 2-3 fois une notification
    // "Nieuwe toewijzing" qui ne contient QUE un lien (aucune donnée). À chaque
    // ré-arrivée, on ré-parsait ce mail vide et on ÉCRASAIT les données déjà
    // enrichies (client, plaque, adresses, type) d'une mission assignée/en cours/
    // terminée → fiche "mal complétée". Désormais, si la mission existante est
    // déjà au-delà du dispatch (assignée et +), on marque le mail lu + log, sans
    // toucher à la fiche. Une mission encore 'new'/'dispatching' peut toujours
    // être complétée par un mail ultérieur.
    const LOCKED_STATUSES = ['assigned', 'accepted', 'in_progress', 'delivering', 'parked', 'to_invoice', 'completed']
    if (existingMissionId && existingStatus && LOCKED_STATUSES.includes(existingStatus)) {
      // Nouvelle adresse de livraison dans un mail sur une mission en cours (Olivier
      // 05/10/2026) : jamais d'office, chauffeur + dispatch alertés. Sans effet si
      // l'adresse est la même ou si la fiche n'en avait pas (elle est alors complétée plus bas).
      if (parsed.destination_address && !['parked', 'to_invoice', 'completed'].includes(existingStatus)) {
        try {
          const { flagAddressChange } = await import('@/lib/missions/address-change')
          const { sourceLabel } = await import('@/lib/missions/source-catalog')
          await flagAddressChange(supabase, existingMissionId, { address: parsed.destination_address, name: parsed.destination_name || null }, { source: await sourceLabel(source), ref: parsed.external_id || null })
        } catch (e: any) { console.warn('[Processor] contrôle adresse KO :', e?.message) }
      }
      // Olivier 2026-07-01 : ESCALADE / ENRICHISSEMENT DÉPANNAGE → REMORQUAGE (Touring/Comex).
      // Un dépannage clôturé côté Comex peut finalement nécessiter un remorquage :
      // Touring renvoie alors un mail REMORQUAGE sur le MÊME dossier. Avant, ce mail
      // tombait dans l'anti-écrasement et était ignoré comme doublon.
      // NB (Olivier) : au moment où ce 2e mail arrive, le chauffeur a SOUVENT déjà
      // requalifié la fiche en remorquage dans l'app → cur.mission_type = 'remorquage'.
      // On ne se contente donc pas de la bascule de type : on COMPLÈTE aussi les trous
      // (destination/garage saisis dans Comex) de façon non destructive, que la fiche
      // soit déjà REM ou pas. On ne touche jamais au statut/chauffeur/photos/incident,
      // ni à une valeur déjà présente.
      if (parsed.mission_type === 'remorquage') {
        const { data: cur } = await supabase
          .from('incoming_missions')
          .select('mission_type, destination_name, destination_address, assigned_to, mission_number')
          .eq('id', existingMissionId)
          .single()
        if (cur) {
          const wasUpgrade = cur.mission_type !== 'remorquage'
          const upd: Record<string, any> = {}
          if (wasUpgrade) upd.mission_type = 'remorquage'
          // Ne jamais écraser une valeur déjà présente : on complète seulement les trous.
          if (parsed.destination_name    && !cur.destination_name)    upd.destination_name    = parsed.destination_name
          if (parsed.destination_address && !cur.destination_address) upd.destination_address = parsed.destination_address
          const destAdded = !!(upd.destination_name || upd.destination_address)

          if (Object.keys(upd).length > 0) {
            upd.updated_at = new Date().toISOString()
            await supabase.from('incoming_missions').update(upd).eq('id', existingMissionId)
            await markAsRead(token, messageId)
            if (placeholderId && placeholderId !== existingMissionId) {
              await supabase.from('incoming_missions').delete().eq('id', placeholderId)
            }
            const destTxt = upd.destination_address || upd.destination_name || cur.destination_address || cur.destination_name || ''
            await supabase.from('mission_logs').insert({
              mission_id: existingMissionId,
              action:     wasUpgrade ? 'mission_type_escalated_rem' : 'rem_destination_completed',
              notes:      wasUpgrade
                ? `Mail ${source.toUpperCase()} : dépannage requalifié en REMORQUAGE (Comex).${destTxt ? ` Destination : ${destTxt}.` : ''}`
                : `Mail ${source.toUpperCase()} : destination remorquage complétée depuis Comex.${destTxt ? ` Destination : ${destTxt}.` : ''}`,
              metadata:   { source_email_id: messageId, from: fromEmail, previous_type: cur.mission_type, previous_status: existingStatus, dest_added: destAdded },
            })
            console.log(`[Processor] Mission ${existingMissionId} ${wasUpgrade ? `${cur.mission_type} → remorquage` : 'destination REM complétée'} (Comex)`)

            // Prévenir le chauffeur si la nature change OU si une destination est ajoutée
            // (il a besoin de savoir vers quel garage remorquer).
            if (cur.assigned_to && (wasUpgrade || destAdded)) {
              await sendPushToUser(cur.assigned_to, {
                title: wasUpgrade ? '🔀 Dépannage devenu remorquage' : '📍 Destination de remorquage',
                body:  wasUpgrade
                  ? `Ta mission #${cur.mission_number ?? ''} passe en REMORQUAGE.${destTxt ? ' Destination : ' + destTxt : ''}`.trim()
                  : `Mission #${cur.mission_number ?? ''} : destination = ${destTxt}`.trim(),
                url:   `/mission/${existingMissionId}`,
              })
            }
            // Dispatch prévenu uniquement sur un vrai changement de nature (éviter le bruit).
            if (wasUpgrade) {
              await sendPushToRole(['admin', 'superadmin', 'dispatcher'], {
                title: '🔀 Dépannage → Remorquage (Comex)',
                body:  `Mission #${cur.mission_number ?? ''} requalifiée en remorquage par Touring.`,
                url:   '/dispatch',
              })
            }
            return { status: 'duplicate', externalId: parsed.external_id, source }
          }
          // Rien à compléter (déjà REM + destination déjà présente) → skip normal ci-dessous.
        }
      }
      console.log(`[Processor] Mission ${existingMissionId} déjà ${existingStatus} — mail ré-arrivé ignoré (pas d'écrasement)`)
      await markAsRead(token, messageId)
      if (placeholderId && placeholderId !== existingMissionId) {
        await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      }
      await supabase.from('mission_logs').insert({
        mission_id: existingMissionId,
        action:     'email_skipped_active',
        notes:      `Mail ${source.toUpperCase()} ré-arrivé ignoré : mission déjà ${existingStatus} (pas d'écrasement des données)`,
        metadata:   { source_email_id: messageId, from: fromEmail, status: existingStatus },
      })
      return { status: 'duplicate', externalId: parsed.external_id, source }
    }

    // Si dossier existant → mettre à jour + supprimer le placeholder
    const targetId = existingMissionId || placeholderId!

    // Déclenchement flow Allianz si email de mission Allianz (pas OTP)
    if (source === 'mondial' && content.rawContent.includes('allianzpartners-providerplatform.com')) {
      console.log(`[Processor] step=allianz_flow messageId=${msgIdShort}`)
      await triggerAllianzFlow(content.rawContent, placeholderId)
    }

    // Mettre à jour la mission (existante ou nouveau placeholder).
    // intervention_date = received_at à l'insert (sub-phase D) — le dispatcher
    // peut l'ajuster manuellement via la barre rouge MissionDetailClient (B1).
    // Sur une mise à jour de dossier existant, on préserve la valeur
    // intervention_date déjà en base si le dispatcher l'a modifiée.
    console.log(`[Processor] step=update_final messageId=${msgIdShort} source=${source} targetId=${targetId}`)

    // Lookup du client par defaut pour cette source (mission_source_catalog).
    // Si defini, on pre-remplit billed_to_id / billed_to_name pour eviter au
    // dispatcher de saisir manuellement (ex: Ethias → Ethias SA, Vivium → ...)
    // Le dispatcher peut toujours modifier dans /dispatch/[id].
    let defaultBilledToId:   number | null = null
    let defaultBilledToName: string | null = null
    try {
      const { data: srcCat } = await supabase
        .from('mission_source_catalog')
        .select('default_billed_to_id, default_billed_to_name')
        .eq('key', source)
        .maybeSingle()
      if (srcCat?.default_billed_to_id) {
        defaultBilledToId   = srcCat.default_billed_to_id
        defaultBilledToName = srcCat.default_billed_to_name || null
        console.log(`[Processor] billed_to default applique : ${source} → #${defaultBilledToId} (${defaultBilledToName})`)
      }
    } catch (e: any) {
      console.warn(`[Processor] Lookup billed_to default failed (non bloquant):`, e.message)
    }

    // Règle Olivier 2026-08-08 : les dossiers Touring « 2026BX… » sont des
    // TRANSPORTS (rapatriements frontaliers) → source=touring + type=transport,
    // facturation NORMALE (jamais COMEX ni Touring Check ; ils arrivent par mail).
    const finalDossier = String(parsed.dossier_number || parsed.external_id || '').trim()
    // Formes réelles en base (16/09/2026) : « 2026BX357494 » (année, BX, chiffres)
    // et, par tolérance, « 2026052145BX » (BX en fin). Le motif `^\d{4}\d*BX$`
    // posé le 16/09 au matin exigeait BX EN FIN et ne matchait donc plus la
    // forme courante — huit rapatriements sont partis en remorquage (Olivier).
    const is2026BX     = /^\d{4}(?:BX\d*|\d*BX)$/i.test(finalDossier.trim())
    const finalSource  = is2026BX ? 'touring'   : source
    const finalType    = is2026BX ? 'transport' : parsed.mission_type

    const scheduledAt = (parsed.scheduled_at && !isNaN(Date.parse(String(parsed.scheduled_at)))) ? new Date(String(parsed.scheduled_at)).toISOString() : null
    const LANG_LABEL: Record<string, string> = { nl: 'néerlandais', de: 'allemand', en: 'anglais' }
    const incidentInfo = [
      parsed.underground ? 'Véhicule en sous-sol' : null,
      parsed.client_language && parsed.client_language !== 'fr' ? `Client parle ${LANG_LABEL[parsed.client_language] || parsed.client_language}` : null,
    ].filter(Boolean).join(' · ') || null
    const updatePayload: Record<string, unknown> = {
      external_id:          parsed.external_id,
      // Olivier 2026-06-18 : si l'assistance n'a pas de N° Dossier distinct, on
      // recopie sa référence (external_id) dans NOTRE champ dossier_number — sinon
      // il reste vide et n'arrive pas en référence (client_order_ref) du devis.
      dossier_number:       parsed.dossier_number || parsed.external_id || null,
      source:               finalSource,
      source_format:        content.sourceFormat,
      mission_type:         finalType,
      incident_type:        parsed.incident_type,
      incident_description: parsed.incident_description,
      client_name:          parsed.client_name,
      client_phone:         parsed.client_phone,
      client_address:       parsed.client_address,
      vehicle_plate:        parsed.vehicle_plate,
      vehicle_brand:        parsed.vehicle_brand,
      vehicle_model:        parsed.vehicle_model,
      vehicle_vin:          parsed.vehicle_vin,
      vehicle_fuel:         parsed.vehicle_fuel,
      vehicle_gearbox:      parsed.vehicle_gearbox,
      incident_address:     parsed.incident_address,
      incident_city:        parsed.incident_city,
      incident_country:     parsed.incident_country || 'BE',
      destination_name:     parsed.destination_name,
      destination_address:  parsed.destination_address,
      // TSE TSH (Olivier 14/10/2026) : la « Max coverage » du mail est le forfait convenu → tarif convenu HTVA.
      // ANWB (14/10) : « Montant de la prise en charge » = forfait convenu HTVA, même règle.
      ...(source === 'tse' || source === 'anwb'
        ? (parsed.amount_guaranteed ? { special_tarif_htva: parsed.amount_guaranteed } : {})
        : { amount_guaranteed: parsed.amount_guaranteed }),
      // incident_at peut être une date mal formée renvoyée par le LLM →
      // rejet Postgres (timestamptz) qui ferait échouer TOUT l'UPDATE. On la
      // valide : si non parseable → null. (Olivier 2026-06-16)
      incident_at:          (parsed.incident_at && !isNaN(Date.parse(String(parsed.incident_at)))) ? parsed.incident_at : null,
      // Rendez-vous fixé par l'assisteur (AXA « Date et heure programmée ») et
      // infos terrain (sous-sol, langue du client) → posés SEULEMENT si présents,
      // pour ne pas écraser ce que le dispatch a saisi. Audit AXA 10/09/2026.
      ...(scheduledAt ? { rdv_at: scheduledAt } : {}),
      ...(incidentInfo ? { incident_info: incidentInfo } : {}),
      received_at:          receivedAt,
      // status/dispatch_mode : set UNIQUEMENT pour nouvelles missions (cf. block
      // conditionnel ci-dessous). Sinon les emails redondants Touring/IMA/etc.
      // ecrasaient le statut d une mission deja avancee (bug 2026-05-18 :
      // mission to_invoice -> remise a new par un email redondant 2h plus tard).
      raw_content:          content.rawContent.slice(0, 10000),
      parsed_data:          parsed,
      parse_confidence:     parsed.confidence,
      sender_email:         fromEmail,
    }
    // Pre-remplissage du client a facturer si la source a un default defini
    // ET que la mission est nouvelle (on n'ecrase pas si le dispatcher a deja
    // modifie manuellement sur un dossier existant)
    if (!existingMissionId && defaultBilledToId) {
      updatePayload.billed_to_id   = defaultBilledToId
      updatePayload.billed_to_name = defaultBilledToName
    }

    // NON COUVERT annoncé par l'assistance (audit Olivier 20/09/2026) : même
    // traitement que Touring « véhicule pas couvert » → Siabis non couvert, le
    // client paie sur place, l'assistance s'efface du client facturé (le bureau
    // remettra un payeur s'il y a lieu). Nouvelle fiche uniquement : si un
    // dispatcher a déjà reclassé, on ne repasse pas derrière lui.
    //  - IMA (Ethias/P&V/Vivium/Fidelia) : « Si le conducteur est présent, veuillez
    //    lui présenter la facture pour acquittement » (SOFICO = objets sur PV).
    //  - AXA / Ardenne (IPA) : « FRAIS … A CHARGE DU CLIENT », convention
    //    « SIABIS REMORQUAGE NON COUVERT », « en aucun cas nous ne prendrons en charge la facture ».
    const nonCouvert = detectNonCouvert(finalSource, content.textContent || '')
    if (!existingMissionId && nonCouvert && !is2026BX) {
      console.log(`[Processor] ${finalSource}: NON COUVERT annoncé (« ${nonCouvert} ») → police_snc`)
      updatePayload.source         = 'police_snc'
      updatePayload.billed_to_id   = null
      updatePayload.billed_to_name = null
      const note = `NON COUVERT selon ${String(finalSource).toUpperCase()} : « ${nonCouvert} » — le client paie sur place et se fait rembourser par son assurance/assistance.`
      updatePayload.remarks_billing = [note, (updatePayload.remarks_billing as string) || ''].filter(Boolean).join('\n')
    }

    // Nouvelle mission (placeholder) → init intervention_date + status + dispatch_mode.
    // Mise à jour d'un dossier existant → ne pas écraser ces valeurs (le
    // dispatcher peut avoir deja confirme/assigne/complete la mission).
    if (!existingMissionId) {
      // Un rendez-vous fixé par l'assisteur prime sur l'heure de réception
      // (avant : dossier 10132071 programmé 11h00 affiché « prévue 07h13 »).
      updatePayload.intervention_date = scheduledAt || receivedAt
      // ── UN MAIL QUI N'EST PAS UNE MISSION N'EN DEVIENT PAS UNE ──────────────
      // 45 fiches « nouveau » dormaient dans le dispatch, dont vingt Ethias et
      // dix-sept Mondial sans type, sans véhicule et sans lieu — la plus vieille
      // du 8 juin (Olivier 2026-08-31 : « aucun type aucun véhicule aucun lieu,
      // c'est bizarre »). Ce ne sont pas des missions perdues : ce sont des mails
      // ordinaires transformés en fiches. Une demande d'adresse de livraison, un
      // « Toewijzing is klaar om te worden verzonden », un rejet de facture, un
      // « les documents en pièce jointe demandent votre attention ».
      //
      // Le signal était déjà là et personne ne le lisait : l'extraction rend une
      // confiance de 0.1 ou 0.2 et un identifiant `UNKNOWN_…` / `ERR_…`. On s'en
      // sert. Un mail sans AUCUNE prise — ni plaque, ni lieu, ni dossier — et
      // dont l'IA elle-même doute, part en `ignored` plutôt que d'aller encombrer
      // la file à valider. Rien n'est perdu : la fiche existe, avec son mail
      // complet, et le dispatch peut la ressortir.
      // Un numéro de dossier FABRIQUÉ par le parseur (UNKNOWN_<timestamp>, faute
      // de référence dans le mail) n'est pas une prise : deux mails Touring au
      // corps vide sont restés en « En commande » grâce à lui (16/09/2026).
      const dossierReel = !!parsed.dossier_number && !/^UNKNOWN_/i.test(String(parsed.dossier_number))
      // Avis Allianz « Nieuwe toewijzing » : le mail ne porte QUE le n° d'affectation (external_id),
      // les données viennent ensuite d'Hexalite. Ce n° est une vraie prise : jamais « ignoré »
      // (1FPV443, mission 10234759, ignorée à tort le 23/11/2026 — Momo ne la voyait pas).
      const affectationAllianz = source === 'mondial' && /^\d{8,20}$/.test(String(parsed.external_id || '').trim())
      const aucunePrise = !parsed.vehicle_plate && !parsed.incident_address && !dossierReel && !affectationAllianz
      // Rien à dispatcher — ni plaque, ni lieu, ni dossier — c'est « ignoré »,
      // quelle que soit la confiance : une lettre d'accompagnement Ethias à 0,3
      // ou un corps vide Touring à 0,5 encombraient la file et le bureau les
      // archivait à la main (29 en 90 jours). La fiche existe toujours, avec
      // son mail complet, dans l'onglet Ignorés.
      updatePayload.status            = aucunePrise ? 'ignored' : 'new'
      updatePayload.dispatch_mode     = 'manual'
      if (updatePayload.status === 'ignored') {
        updatePayload.closing_notes = `Mail sans élément de mission (ni plaque, ni lieu, ni dossier) — confiance ${Math.round((parsed.confidence ?? 0) * 100)} %. Rien à dispatcher : ignoré automatiquement.`
      }
    }
    // ── Priorité go&assist (Olivier 10/09/2026 : « les infos API sont plus
    // fiables ») : si la fiche vient de l'API AXA, le mail ne fait que COMBLER
    // les vides (description, langue, sous-sol, rendez-vous, nom du garage…),
    // jamais écraser plaque, client, adresses ou coordonnées déjà posées.
    let mergedFromMail: string[] = []
    if (existingMissionId && existingAxaLinked) {
      const ALWAYS = new Set(['raw_content', 'parsed_data', 'parse_confidence', 'sender_email', 'updated_at', 'source_format'])
      const cols = Object.keys(updatePayload).filter(k => !ALWAYS.has(k))
      const { data: cur } = await supabase.from('incoming_missions').select(cols.join(', ')).eq('id', existingMissionId).maybeSingle()
      // Une adresse « route sans nom » (position GPS sans rue) n'est pas une vraie adresse : celle du mail la remplace,
      // les coordonnées go&assist restent (Olivier 30/11/2026, 10240336 : le mail disait « 40, Rue de Flère »).
      const SANS_NOM = /sans\s+nom|unnamed\s+road|naamloze\s+weg|unbenannte\s+stra/i
      for (const k of cols) {
        const v = (cur as any)?.[k]
        const adresseVide = /_address$/.test(k) && typeof v === 'string' && SANS_NOM.test(v) && typeof updatePayload[k] === 'string' && !SANS_NOM.test(String(updatePayload[k]))
        if (adresseVide && String(updatePayload[k]).trim()) { mergedFromMail.push(k); continue }
        // Adresse sans code postal ni ville (go&assist : rue seule) : celle du mail, complète, la remplace ; nom générique
        // « Garage partenaire » : le vrai nom du garage lu dans le mail le remplace (Olivier 03/12/2026, 10241943 :
        // « 6, Rue de la Clef » au lieu de « …, 4633 Herve », et ARDI AUTOMOBILE MELEN).
        const sansVille = /_address$/.test(k) && typeof v === 'string' && v.trim() !== '' && !/\b\d{4,5}\b/.test(v) && /\b\d{4,5}\b/.test(String(updatePayload[k] || ''))
        const nomGenerique = k === 'destination_name' && typeof v === 'string' && /^garage partenaire$/i.test(v.trim()) && String(updatePayload[k] || '').trim() !== ''
        if (sansVille || nomGenerique) { mergedFromMail.push(k); continue }
        if (v != null && v !== '') delete updatePayload[k]
        else if (updatePayload[k] != null && updatePayload[k] !== '') mergedFromMail.push(k)
      }
    }
    const { error: finalUpdErr } = await supabase.from('incoming_missions').update(updatePayload).eq('id', targetId)
    if (!finalUpdErr && existingMissionId && existingAxaLinked) {
      await supabase.from('mission_logs').insert({
        mission_id: existingMissionId, action: 'email_merged_axa_priority',
        notes:      `Mail ${source.toUpperCase()} rattaché : données go&assist conservées${mergedFromMail.length ? ', complété par le mail (' + mergedFromMail.join(', ') + ')' : ', rien à compléter'}.`,
        metadata:   { source_email_id: messageId, from: fromEmail, filled: mergedFromMail },
      }).then(() => {}, () => {})
    }

    // Olivier 2026-06-16 : supabase.update() ne LÈVE PAS d'exception en cas
    // d'erreur — il renvoie { error }. Sans ce check, un UPDATE qui échoue
    // (contrainte / valeur invalide sur ce mail précis) laissait le placeholder
    // VIDE tout en envoyant quand même la notif → mission fantôme `unknown`
    // invisible au dispatch (alors que la montre recevait les infos).
    //
    // GO-LIVE : une mission ne DOIT JAMAIS disparaître. On réessaie donc avec un
    // payload MINIMAL nettoyé (champs cœur + valeurs tronquées) pour que la
    // mission apparaisse quand même au dispatch en `new`. Dernier recours :
    // parse_error (au moins visible dans l'onglet Erreurs).
    if (finalUpdErr) {
      // DOUBLON (Olivier 2026-08-03) : l'UPDATE a échoué sur la contrainte unique
      // (source, external_id) → une AUTRE fiche possède déjà cet external_id
      // (typiquement un mail TRANSFÉRÉ traité en parallèle de l'original, cf.
      // 10099135/10099136). Ce n'est PAS une erreur de parsing : c'est un doublon.
      // On jette le placeholder au lieu de fabriquer une fiche `ERR_` fantôme
      // (sans dossier, dispatchable) qui polluait la file et pouvait être
      // assignée à un chauffeur à la place de la vraie fiche.
      const isDupKey = (finalUpdErr as any).code === '23505'
        || /source_external_id_key|duplicate key/i.test(finalUpdErr.message || '')
      if (isDupKey && !existingMissionId) {
        // AFFECTATION RE-PROPOSÉE (Olivier 05/10/2026, 2GVE807) : Allianz expire une
        // affectation non acceptée à temps (« Toewijzing verlopen » → fiche annulée), puis
        // la RE-PROPOSE avec le même numéro. Ce n'est pas un doublon : on rouvre la fiche
        // annulée (« à valider »), on y rattache l'OTP en cours (enrichissement Hexalite)
        // et on prévient le dispatch. Avant : mail jeté, mission invisible.
        const { data: prev } = await supabase.from('incoming_missions')
          .select('id, status, closing_notes, mission_number').eq('source', source).eq('external_id', parsed.external_id).maybeSingle()
        if (prev && prev.status === 'cancelled' && /annulée\/expirée côté Allianz/i.test(String(prev.closing_notes || ''))) {
          const nowIso = new Date().toISOString()
          await supabase.from('incoming_missions').update({ status: 'new', closing_notes: null, received_at: receivedAt, intervention_date: receivedAt, updated_at: nowIso }).eq('id', prev.id)
          if (placeholderId) {
            await supabase.from('allianz_otp_pending').update({ mission_id: prev.id }).eq('mission_id', placeholderId)
            await supabase.from('incoming_missions').delete().eq('id', placeholderId)
          }
          await supabase.from('allianz_otp_pending').update({ mission_id: prev.id }).is('mission_id', null).eq('status', 'waiting').gte('created_at', new Date(Date.now() - 10 * 60_000).toISOString())
          await markAsRead(token, messageId)
          await supabase.from('mission_logs').insert({ mission_id: prev.id, action: 'reoffered', notes: `${source.toUpperCase()} : affectation re-proposée après expiration — fiche rouverte « à valider ».`, metadata: { source_email_id: messageId } }).then(() => {}, () => {})
          await sendPushToRole(['admin', 'superadmin', 'dispatcher'], {
            title: `🔁 Affectation re-proposée — ${source.toUpperCase()}`,
            body:  `Fiche #${prev.mission_number} rouverte : ${parsed.vehicle_plate || parsed.client_name || 'à valider'}. À accepter rapidement.`,
            url:   '/dispatch', tag: `mission-${prev.id}`, icon: '/icons/apple-touch-icon.png',
          }, 'dispatch_new_mission').catch(() => {})
          const { notifyMarketNewMission } = await import('@/lib/missions/market-notify')
          await notifyMarketNewMission(prev.id).catch(() => {})
          return { status: 'inserted', missionId: prev.id, externalId: parsed.external_id, source }
        }
        if (placeholderId) await supabase.from('incoming_missions').delete().eq('id', placeholderId)
        await markAsRead(token, messageId)
        console.log(`[Processor] Doublon (${source}/${parsed.external_id}) → placeholder ${placeholderId} jeté, aucune fiche ERR créée.`)
        return { status: 'skipped', reason: `Doublon ${source}/${parsed.external_id} — déjà reçu (mail transféré/redondant)` }
      }
      console.error(`[Processor] step=update_final FAILED messageId=${msgIdShort} targetId=${targetId}: ${finalUpdErr.message} — retry payload minimal`)
      const s = (v: any, n: number) => (v == null ? null : String(v).slice(0, n) || null)
      const minimal: Record<string, unknown> = {
        external_id:    parsed.external_id || `MISSION_${Date.now()}_${messageId.slice(-8)}`,
        source,
        source_format:  content.sourceFormat,
        mission_type:   parsed.mission_type || null,
        client_name:    s(parsed.client_name, 200),
        client_phone:   s(parsed.client_phone, 60),
        vehicle_plate:  s(parsed.vehicle_plate, 32),
        vehicle_brand:  s(parsed.vehicle_brand, 80),
        vehicle_model:  s(parsed.vehicle_model, 120),
        incident_address: s(parsed.incident_address, 300),
        incident_city:  s(parsed.incident_city, 120),
        raw_content:    content.rawContent.slice(0, 10000),
        parsed_data:    parsed,
        parse_confidence: parsed.confidence,
        sender_email:   fromEmail,
        received_at:    receivedAt,
      }
      if (!existingMissionId) {
        minimal.status            = 'new'
        minimal.intervention_date = receivedAt
        minimal.dispatch_mode     = 'manual'
      }
      const { error: retryErr } = await supabase.from('incoming_missions').update(minimal).eq('id', targetId)
      if (retryErr) {
        // Vraiment irrécupérable → parse_error (visible onglet Erreurs).
        console.error(`[Processor] retry minimal AUSSI échoué: ${retryErr.message}`)
        if (placeholderId && !existingMissionId) {
          await supabase.from('incoming_missions').update({
            external_id: `ERR_${Date.now()}_${messageId.slice(-8)}`, source,
            source_format: content.sourceFormat, status: 'parse_error',
            raw_content: content.rawContent.slice(0, 10000), parsed_data: parsed,
            sender_email: fromEmail, received_at: receivedAt, intervention_date: receivedAt,
          }).eq('id', placeholderId).then(() => {}, () => {})
        }
        await supabase.from('mission_logs').insert({
          mission_id: targetId, action: 'error',
          notes: `UPDATE final + retry minimal échoués : ${finalUpdErr.message} / ${retryErr.message}`,
          metadata: { from: fromEmail, subject, source_email_id: messageId },
        }).then(() => {}, () => {})
        await markAsRead(token, messageId)
        return { status: 'error', error: `UPDATE final: ${finalUpdErr.message}`, missionId: placeholderId }
      }
      // Sauvée en mode minimal : on loggue pour diagnostiquer le champ fautif,
      // mais la mission est bien visible au dispatch → on continue (notif OK).
      await supabase.from('mission_logs').insert({
        mission_id: targetId, action: 'received_degraded',
        notes: `Mission sauvée en mode minimal (UPDATE complet échoué : ${finalUpdErr.message})`,
        metadata: { from: fromEmail, subject, source_email_id: messageId },
      }).then(() => {}, () => {})
    }

    // Supprimer le placeholder si on a mis à jour une mission existante
    if (existingMissionId && placeholderId && existingMissionId !== placeholderId) {
      await supabase.from('incoming_missions').delete().eq('id', placeholderId)
      console.log(`[Processor] Placeholder supprimé: ${placeholderId}`)
    }

    // Remorquage d'un véhicule déjà au parc chez nous → réserve sur le dossier
    // (règle commune à toutes les assistances, lib/missions/reserve-rel.ts).
    // Seulement pour une fiche NEUVE : une mise à jour d'une fiche existante
    // n'est pas une nouvelle commande.
    if (!existingMissionId && targetId) {
      const { reserveTowForParkedVehicle } = await import('@/lib/missions/reserve-rel')
      const reserve = await reserveTowForParkedVehicle({ sb: supabase, missionId: targetId, actorName: `rattaché automatiquement à la réception du mail ${source}` })
      // Véhicule au parc dont la relivraison est DÉJÀ rattachée (Olivier 30/11/2026) :
      //  - même destination → la même commande arrivée deux fois (portail Kaze + mail, 1GIM685) : doublon écarté ;
      //  - autre destination → nouvelle commande de l'assistance (2DCN251, Touring vers Belcar au lieu d'Embourg) :
      //    « c'est toujours le dernier mail qui a la bonne adresse » → elle remplace l'ancienne relivraison en réserve.
      if (!reserve.reserved && reserve.reason === 'relivraison déjà rattachée' && reserve.parentId) {
        const { samePlace } = await import('@/lib/parc/relivraison-zone')
        const { data: par } = await supabase.from('incoming_missions').select('mission_number, redelivery_address').eq('id', reserve.parentId).maybeSingle()
        const dest = String(parsed.destination_address || '').trim()
        if (!dest || samePlace((par as any)?.redelivery_address || '', dest)) {
          await supabase.from('incoming_missions').update({ status: 'ignored', parent_mission_id: reserve.parentId, updated_at: new Date().toISOString() }).eq('id', targetId)
          await supabase.from('mission_logs').insert({ mission_id: targetId, action: 'doublon_ignore',
            notes: `Doublon : cette commande est déjà rattachée comme relivraison de la fiche en parc #${(par as any)?.mission_number ?? ''} (même destination).` }).then(() => {}, () => {})
          commandeAuParc = null
        } else {
          const { data: anciennes } = await supabase.from('incoming_missions').select('id, rel_police')
            .eq('parent_mission_id', reserve.parentId).eq('dossier_leg', false).eq('mission_type', 'REL').neq('status', 'cancelled').neq('id', targetId)
          for (const k of anciennes || []) {
            await supabase.from('incoming_missions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', (k as any).id)
            await supabase.from('mission_logs').insert({ mission_id: (k as any).id, action: 'rel_replaced',
              notes: `Remplacée par la nouvelle commande ${source.toUpperCase()} ${parsed.external_id || ''} (destination : ${dest}).` }).then(() => {}, () => {})
          }
          const r2 = await reserveTowForParkedVehicle({ sb: supabase, missionId: targetId, actorName: `nouvelle commande ${source} (remplace la précédente)`, parentId: reserve.parentId })
          const décision = (anciennes || []).map((k: any) => k.rel_police).find(Boolean)
          if (r2.reserved && décision) await supabase.from('incoming_missions').update({ rel_police: décision }).eq('id', targetId)
          if (r2.reserved) Object.assign(reserve, r2)
        }
      }
      // Commande reçue par mail pour un véhicule au parc (1NPU771, 28/11/2026) : personne ne la valide
      // chez l'assistance à notre place. On le rappelle au dispatch et on le note sur la fiche en parc.
      if (commandeAuParc) {
        const { sourceLabel } = await import('@/lib/missions/source-catalog')
        const qui = await sourceLabel(source).catch(() => String(source).toUpperCase())
        const plaque = parsed.vehicle_plate || 'sans plaque'
        const adresse = parsed.destination_address ? ` vers ${parsed.destination_address}` : ''
        await supabase.from('mission_logs').insert({
          mission_id: commandeAuParc.parentId, action: 'rel_order_received',
          notes: `📩 ${qui} : commande de relivraison ${commandeAuParc.ref} reçue par mail${adresse}. ${reserve.reserved ? 'Mise en réserve dans « À relivrer ».' : `Arrivée dans les missions en attente (${reserve.reason || 'non rattachée'}).`} À valider chez l'assistance : VD Soft ne le fait pas pour une commande reçue par mail.`,
          metadata: { ref: commandeAuParc.ref, order_mission_id: targetId, reserved: reserve.reserved, source_email_id: messageId },
        }).then(() => {}, () => {})
        const { sendPushToRole } = await import('@/lib/push')
        await sendPushToRole(['admin', 'superadmin', 'dispatcher'], {
          title: `📩 ${qui} : relivraison à valider — ${plaque}`,
          body:  `Commande ${commandeAuParc.ref} reçue par mail${adresse}. À valider chez l'assistance, elle ne l'est pas automatiquement.`,
          url:   reserve.reserved ? '/relivraison' : '/dispatch',
        }).catch(() => {})
      }
    }

    // ── Allianz : lecture DIRECTE d'Hexalite avec l'accès permanent (Olivier 23/11/2026) ──
    // L'avis « Nieuwe toewijzing » ne porte que le n° d'affectation. Jusqu'ici la fiche n'était remplie
    // qu'après un aller-retour code OTP (demande → mail du code → lecture), qui casse : code jamais reçu
    // (panne Microsoft 13/11), code validé mais plus rattaché à la fiche (20/11, 22/11), demande refusée
    // sans trace (1FPV443, 23/11) → fiche vide, ignorée, invisible au dispatch. L'accès Hexalite est
    // tenu valide en permanence (maintenirConnexionAllianz) : on lit l'affectation tout de suite.
    // Non destructif (champs vides seulement) ; le flux OTP reste en secours.
    let allianzLabel = ''
    if (source === 'mondial' && targetId && /^\d{8,20}$/.test(String(parsed.external_id || '').trim())) {
      try {
        const { completeAllianzMissionFromApi } = await import('@/lib/allianz/intake')
        const r = await completeAllianzMissionFromApi(targetId)
        if (!r.ok) {
          await supabase.from('mission_logs').insert({
            mission_id: targetId, action: 'enrich_failed',
            notes: `Données Allianz non lues à l'arrivée (${r.reason || 'raison inconnue'}) — nouvel essai automatique toutes les 5 min.`,
          }).then(() => {}, () => {})
        }
        const { data: f } = await supabase.from('incoming_missions').select('vehicle_brand, vehicle_model, vehicle_plate').eq('id', targetId).maybeSingle()
        allianzLabel = [f?.vehicle_brand, f?.vehicle_model, f?.vehicle_plate].filter(Boolean).join(' ')
      } catch (e: any) { console.warn('[Allianz] lecture directe KO :', e?.message) }
    }

    await markAsRead(token, messageId)

    await supabase.from('mission_logs').insert({
      mission_id: targetId,
      action:     'received',
      notes:      `Reçu de ${source.toUpperCase()} — ${subject}`,
      metadata:   { source_email_id: messageId, confidence: parsed.confidence, from: fromEmail }
    })

    const typeLabel    = parsed.mission_type === 'remorquage' ? '🚛 Remorquage'
                       : parsed.mission_type === 'depannage'  ? '🔧 Dépannage'
                       : parsed.mission_type === 'transport'  ? '🚐 Transport'
                       : '📋 Mission'
    const vehicleLabel = [parsed.vehicle_brand, parsed.vehicle_model, parsed.vehicle_plate]
      .filter(Boolean).join(' ')

    // Notification push seulement si c'est une nouvelle mission
    if (!existingMissionId) await sendPushToRole(['admin', 'superadmin', 'dispatcher'], {
      title: `${typeLabel} — ${source.toUpperCase()}`,
      body:  vehicleLabel || allianzLabel || parsed.client_name || 'Nouvelle mission reçue',
      url:   '/dispatch',
      tag:   `mission-${targetId}`,
      icon:  '/icons/apple-touch-icon.png'
    }, 'dispatch_new_mission')
    // La nuit : 1er départ (et réserve) prévenus qu'une mission attend dans Momo Market.
    if (!existingMissionId) {
      const { notifyMarketNewMission } = await import('@/lib/missions/market-notify')
      await notifyMarketNewMission(targetId)
    }
    // Nouvelle mission ANWB : appel du dispatch, comme pour une demande EBAC (Olivier 14/10/2026).
    if (!existingMissionId && source === 'anwb' && targetId) {
      const { appelerDispatchAnwb } = await import('./anwb')
      await appelerDispatchAnwb(targetId).catch(e => console.warn('[Processor] appel ANWB', e?.message))
    }

    const durationMs = Date.now() - t0
    console.log(`[Processor] step=done messageId=${msgIdShort} durationMs=${durationMs} ${source}/${parsed.external_id} (conf: ${parsed.confidence}) ${existingMissionId ? '→ mise à jour dossier existant' : '→ nouveau'}`)
    return { status: existingMissionId ? 'duplicate' : 'inserted', missionId: targetId, externalId: parsed.external_id, source }

  } catch (err: any) {
    const durationMs = Date.now() - t0
    console.error(`[Processor] step=error messageId=${msgIdShort} durationMs=${durationMs}:`, err.message)
    if (placeholderId) {
      await supabase.from('incoming_missions').update({
        status:      'parse_error',
        raw_content: `Erreur: ${err.message}`.slice(0, 10000),
      }).eq('id', placeholderId)
    }
    return { status: 'error', error: err.message, missionId: placeholderId }
  }
}

/**
 * L'assistance annonce-t-elle que le client n'est PAS couvert ? Rend l'extrait
 * qui l'a décidé (pour la remarque), sinon null. Sources mail (Touring aussi depuis le 22/10/2026 :
 * le mail arrive avant COMEX) ; côté COMEX, comexVehiculeNonCouvert.
 */
export function detectNonCouvert(source: string, text: string): string | null {
  const t = String(text || '').replace(/\s+/g, ' ')
  const rules: Record<string, RegExp[]> = {
    ima: [
      /pr[ée]senter la facture pour acquittement/i,
      /facture[^.]{0,60}pour acquittement/i,
      /(?:non|pas) couvert/i,
    ],
    // Touring par mail (Olivier 22/10/2026, 1EHS211 #10201625) : le mail d'assignation porte le produit COMEX
    // 1050101 et « Véhicule pas couvert » — même règle que comexVehiculeNonCouvert côté COMEX.
    touring: [
      /\b1050101\b/,
      /v[ée]hicule (?:pas|non) couvert/i,
    ],
    axa: [
      /[àa] (?:la )?charge du (?:client|b[ée]n[ée]ficiaire)/i,
      /non[ _-]?couvert/i,
      /en aucun cas nous ne prendrons en charge/i,
      /facturer directement et exclusivement au b[ée]n[ée]ficiaire/i,
    ],
  }
  const key = ['ethias', 'vivium', 'pv_assistance', 'ima', 'fidelia'].includes(source) ? 'ima'
            : ['axa', 'ardenne'].includes(source) ? 'axa'
            : source === 'touring' ? 'touring' : null
  if (!key) return null
  for (const re of rules[key]) {
    const m = t.match(re)
    if (m) {
      const i = Math.max(0, (m.index || 0) - 40)
      return t.slice(i, (m.index || 0) + m[0].length + 40).trim()
    }
  }
  return null
}
