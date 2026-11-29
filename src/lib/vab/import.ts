// src/lib/vab/import.ts
//
// Helper partagé pour l import VAB. Appelé par :
//   - /api/cron/vab-poll  (cron auto toutes les 5 min, mode send)
//   - /api/vab/import     (bouton "Import VAB" dispatch, mode preview ou send)
//
// Garantit un mapping unique VAB COMET → incoming_missions. Avant : 2 endpoints
// avec mapping dupliqué qui drifte (bug du 2026-05-18 où assisted_name +
// vehicle_fuel manquaient sur le bouton manuel).

import { isHighwayAddress } from '@/lib/highways/parse'
import { withBrusselsOffset } from '@/lib/time/bxl-offset'
import { createAdminClient } from '@/lib/supabase'
import { loginVab, listVabMissions, fetchVabMissionDetail } from './scraper'
import { sendPushToRole, sendPushToUser } from '@/lib/push'
import { reserveTowForParkedVehicle } from '@/lib/missions/reserve-rel'
import { estLivraisonVr, vrDepuisDetail, rattacherVr, fondreVrSeul, DEJA_DEPOSE } from './vr'

export type VabImportMode = 'preview' | 'send'

export interface VabPreviewItem {
  missionNumber:   string
  detailHref:      string | null
  status:          string | null
  plate:           string | null
  fromLocation:    string | null
  toLocation:      string | null
  alreadyImported: boolean
}

export interface VabImportResult {
  ok:       boolean
  mode:     VabImportMode
  total:    number       // nombre de missions visibles sur VAB
  already:  number       // deja en BDD
  newCount: number       // total - already (pour UI)
  attempted: number      // nombre tentees a importer (mode send uniquement)
  success:  number       // inserted + merged (tout ce qui a "abouti")
  inserted?: number      // nouvelles fiches creees dans le dispatch
  merged?:   number      // fusionnees dans une fiche existante (relivraison, REM…)
  skipped?:  number      // sautees (ex: pas de lien detail VAB)
  failed:   number
  items?:   VabPreviewItem[]
  results?: Array<{ missionNumber: string; ok: boolean; action?: 'inserted' | 'merged' | 'skipped' | 'failed'; mergedInto?: string; error?: string }>
  debug?:   string
}

export async function runVabImport(opts: { mode: VabImportMode }): Promise<VabImportResult> {
  const mode = opts.mode

  const session = await loginVab()
  const { missions, debug } = await listVabMissions(session)

  const sb = createAdminClient()

  // Dedup par AssignmentId (= external_id en BDD pour les missions VAB)
  const assignmentIds = missions
    .map(m => m.detailHref?.match(/[?&]AssignmentId(?:_Delivery)?=(\d+)/i)?.[1])
    .filter((x): x is string => !!x)

  // Une mission VAB est « déjà importée » si son AssignmentId est l'external_id
  // d'une fiche VAB, OU s'il figure dans vab_assignment_ids (action secondaire
  // rattachée à une fiche existante : relivraison, dépannage→remorquage…). Sans
  // le second critère, ces actions réapparaissaient en boucle « à importer ».
  //
  // « Fiche VAB » = source vab OU source_format vab-scraper : une fiche non
  // couverte est créée/basculée en police_snc (Olivier 20/09/2026) et une fiche
  // reclassée par un dispatcher change aussi de source ; sans ce 2e critère,
  // le même AssignmentId serait ré-importé à chaque poll (fiche fantôme/heure).
  const VAB_FICHE = 'source.ilike.vab,source_format.eq.vab-scraper'
  const existingSet = new Set<string>()
  if (assignmentIds.length > 0) {
    const [byExt, byArr] = await Promise.all([
      sb.from('incoming_missions').select('external_id, vab_assignment_ids').or(VAB_FICHE).in('external_id', assignmentIds),
      sb.from('incoming_missions').select('external_id, vab_assignment_ids').or(VAB_FICHE).overlaps('vab_assignment_ids', assignmentIds),
    ])
    for (const row of [...(byExt.data || []), ...(byArr.data || [])]) {
      if (row.external_id) existingSet.add(row.external_id)
      for (const a of ((row as any).vab_assignment_ids || [])) existingSet.add(a)
    }
  }

  const items: VabPreviewItem[] = missions.map(m => {
    const aid = m.detailHref?.match(/[?&]AssignmentId(?:_Delivery)?=(\d+)/i)?.[1] || null
    return {
      missionNumber:   m.missionNumber,
      detailHref:      m.detailHref,
      status:          m.status,
      plate:           m.plate,
      fromLocation:    m.fromLocation,
      toLocation:      m.toLocation,
      alreadyImported: aid ? existingSet.has(aid) : false,
    }
  })

  const already = items.filter(i => i.alreadyImported).length

  if (mode === 'preview') {
    return {
      ok:        true,
      mode:      'preview',
      total:     items.length,
      already,
      newCount:  items.length - already,
      attempted: 0,
      success:   0,
      failed:    0,
      items,
      debug,
    }
  }

  // Mode send : scrape detail + insert
  const { data: vabCat } = await sb
    .from('mission_source_catalog')
    .select('default_billed_to_id, default_billed_to_name')
    .eq('key', 'vab')
    .maybeSingle()
  const defaultBilledToId   = vabCat?.default_billed_to_id || null
  const defaultBilledToName = vabCat?.default_billed_to_name || null

  // On garde AUSSI les missions sans detailHref pour les REPORTER (sautées) au
  // lieu de les faire disparaître silencieusement (« OK mais rien n'arrive »).
  // Livraison de véhicule de remplacement (Olivier 13/10/2026) : traitée APRÈS les autres actions
  // de la liste, pour qu'elle trouve la fiche remorquage du même dossier si VAB envoie les deux.
  const typeParAid = new Map<string, string>()
  for (const m of missions as any[]) { const a = m.detailHref?.match(/[?&]AssignmentId(?:_Delivery)?=(\d+)/i)?.[1]; if (a) typeParAid.set(a, String(m.dispatchDate || '')) }
  const isVrItem = (i: VabPreviewItem) => estLivraisonVr(i.detailHref, typeParAid.get(i.detailHref?.match(/[?&]AssignmentId(?:_Delivery)?=(\d+)/i)?.[1] || '') || null)
  const toImport = items.filter(i => !i.alreadyImported).sort((a, b) => Number(isVrItem(a)) - Number(isVrItem(b)))
  const results: Array<{ missionNumber: string; ok: boolean; action?: 'inserted' | 'merged' | 'skipped' | 'failed'; mergedInto?: string; error?: string }> = []
  let inserted = 0, merged = 0, skipped = 0, failed = 0

  for (const item of toImport) {
    if (!item.detailHref) {
      results.push({ missionNumber: item.missionNumber, ok: false, action: 'skipped', error: 'Pas de lien de détail VAB (detailHref manquant) — à traiter manuellement' })
      skipped++
      continue
    }
    // ── SANS IDENTIFIANT, ON NE SAIT PAS QU'ON L'A DÉJÀ VUE ───────────────────
    // `alreadyImported` se juge sur l'AssignmentId. Quand il manque, la réponse
    // est TOUJOURS « jamais importée » : la ligne repasse à chaque tour du poll
    // et fabrique une fiche de plus. Sept fiches identiques en quatre jours, le
    // même véhicule de remplacement (SKODA FABIA 1HSX337, Sepulchre), toutes en
    // attente de validation — pour UNE ligne de leur liste que VAB affiche
    // fusionnée (enlèvement + livraison de VR sur la même ligne, deux numéros de
    // mission, aucun lien exploitable). Olivier 2026-08-31.
    //
    // Une ligne qu'on ne sait pas identifier ne doit pas être importée : on la
    // signale, elle se traite à la main. Mieux vaut une ligne visible dans le
    // rapport qu'une fiche fantôme de plus par heure.
    if (!item.detailHref.match(/[?&]AssignmentId(?:_Delivery)?=(\d+)/i)) {
      results.push({
        missionNumber: item.missionNumber, ok: false, action: 'skipped',
        error: "Ligne VAB sans AssignmentId exploitable (ligne fusionnée côté VAB ?) — non importée pour ne pas créer un doublon à chaque passage",
      })
      skipped++
      continue
    }
    try {
      const detail = await fetchVabMissionDetail(session, item.detailHref, item.missionNumber)
      if ('error' in detail) {
        results.push({ missionNumber: item.missionNumber, ok: false, action: 'failed', error: `Détail VAB illisible : ${detail.error}` })
        failed++
        continue
      }

      // Parse date intervention "14-05-2026 17:00:00" → ISO
      let interventionIso: string | null = null
      if (detail.interventionAt) {
        const m = detail.interventionAt.match(/(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/)
        if (m) interventionIso = withBrusselsOffset(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}`)
      }

      const aidMatch = item.detailHref.match(/[?&]AssignmentId(?:_Delivery)?=(\d+)/i)
      const assignmentId = aidMatch ? aidMatch[1] : null
      // Transfert de VR : l'action d'enlèvement voyage avec la livraison (Olivier 10/11/2026).
      const pickupAid = item.detailHref.match(/[?&]AssignmentId_Pickup=(\d+)/i)?.[1] || null
      // N° dossier = 1re partie du TITRE du détail (dossierBase, autoritaire).
      // Repli sur missionNumber (liste) si le titre n'a pas été parsé — mais
      // missionNumber peut être un numéro partagé/voisin (cf bug 8387138 sur 2
      // véhicules ≠). Olivier 2026-08-13.
      const dossierHead = detail.dossierBase || detail.missionNumber
      const fullDossier = detail.dossierNumber
        ? `${dossierHead}/${detail.dossierNumber}`
        : dossierHead

      const desiredType = detail.taskType?.toLowerCase().includes('remorquage') ? 'remorquage'
                        : detail.taskType?.toLowerCase().includes('panne')      ? 'depannage'
                        : detail.taskType?.toLowerCase().includes('livraison')  ? 'depannage'
                        : 'depannage'
      const destAddr = [detail.toStreet, detail.toZip, detail.toCity].filter(Boolean).join(', ') || null

      // ── NON COUVERT selon VAB (Olivier 20/09/2026) ─────────────────────────
      // « Soit l'onglet Description indique non couvert, soit le bouton Contrat
      // dit si couvert en dépannage, remorquage, autoroute… » Une mission non
      // couverte = Siabis non couvert : le client paie sur place, même traitement
      // que Touring (« véhicule pas couvert » → police_snc, assistance effacée).
      // Le verdict est calculé dans fetchVabMissionDetail (description + contrat).
      const ncVab = detail.nonCouvert?.value === true
      const NC_TAG = 'NON COUVERT selon VAB'
      const ncRemark = ncVab
        ? `${NC_TAG} : ${detail.nonCouvert.reason || 'couverture refusée'} — le client paie sur place et se fait rembourser par son assurance/assistance.`
        : null
      if (ncVab) console.log(`[VAB] ${item.missionNumber} (${assignmentId}) NON COUVERT → SNC : ${detail.nonCouvert.reason}`)
      // ── MISSION SIABIS TRANSMISE PAR VAB (Olivier 01/10/2026, 2FPM309) ────────
      // VAB préfixe ses codes de panne par « Siabis » quand l'appel vient de Siabis
      // (autoroute). Couverte → Siabis couvert d'office : 15 fiches requalifiées à la
      // main depuis août. Non couverte → reste Siabis non couvert (ci-dessus). Le
      // dossier VAB reste lié (vab_assignment_ids) : pointages et clôture continuent.
      // ⚠️ Notre nom chez VAB est « VAB Siabis » (Olivier 17/10/2026) : le mot seul ne prouve rien.
      // Siabis = un appel SUR AUTOROUTE ; ailleurs, la mission reste VAB.
      const fromText = [detail.fromStreet, detail.fromZip, detail.fromCity, detail.fromLocationFreeText].filter(Boolean).join(', ')
      const siabisVab = !ncVab && /^\s*siabis|\bsiabis/i.test(String(detail.codesDePanne || '')) && isHighwayAddress(fromText)

      // ── Anti-doublon / enrichissement par DOSSIER (Olivier 2026-07-01) ──────
      // Le dossier VAB = la valeur AVANT le "/" (dossier stable). La valeur APRÈS
      // le "/" est la référence de l'ACTION. Quand un dépannage devient un
      // remorquage, VAB crée une NOUVELLE action (nouvel AssignmentId + nouvelle
      // réf) sur le MÊME dossier → avant, on créait un doublon. Désormais, si une
      // fiche existe déjà pour ce dossier de base, on l'ENRICHIT (type → remorquage
      // + destination/garage) au lieu d'insérer une 2e fiche.
      const dossierBase = (fullDossier.split('/')[0] || fullDossier).trim()
      if (dossierBase && dossierBase.length >= 4) {
        // Olivier 2026-07-06 : on n'enrichit QUE des fiches ACTIVES. Une nouvelle
        // action VAB sur un dossier dont la fiche est déjà terminée (completed /
        // to_invoice) ou annulée/ignorée doit créer une NOUVELLE fiche, pas être
        // avalée dans l'ancienne (sinon la mission n'arrive jamais dans le dispatch).
        const FICHE_COLS = 'id, mission_type, destination_name, destination_address, redelivery_address, status, assigned_to, mission_number, vab_assignment_ids, vehicle_plate, source, remarks_billing, vab_vr, pause_released_at, external_id, incident_address, incident_lat, client_name, client_phone'
        const incomingPlate = detail.vehiclePlate?.replace(/\s/g, '').toUpperCase() || null
        const { data: existingRows } = await sb.from('incoming_missions')
          .select(FICHE_COLS)
          .or(VAB_FICHE)   // le LIEN fait foi : une fiche requalifiée en Siabis reste la fiche VAB (01/10/2026)
          .or(`dossier_number.ilike.${dossierBase}/%,dossier_number.eq.${dossierBase}`)
          .not('status', 'in', '("ignored","cancelled","completed","to_invoice")')
          .order('created_at', { ascending: false })
        let fiche: any = (existingRows || [])[0] || null

        // ── LIVRAISON DE VÉHICULE DE REMPLACEMENT (Olivier 13/10/2026) ─────────
        // Autre plaque que le remorquage (c'est le VR) : le garde-fou plaque ci-dessous l'écartait et
        // créait une 2e fiche (1FIP491 / 2BKL091). Remorquage actif du même dossier → étapes de SA
        // fiche ; sinon fiche « livraison VR » seule (forfait VR + tous les km), créée plus bas.
        if (isVrItem(item) && assignmentId) {
          const rem = (existingRows || []).find((r: any) => !DEJA_DEPOSE.includes(String(r.status)) && !r.vab_vr?.standalone && (!r.vab_vr || r.vab_vr.aid === assignmentId))
          if (rem) {
            const vr = await vrDepuisDetail(detail, assignmentId, fullDossier, false, pickupAid)
            await rattacherVr(sb, rem, vr)
            results.push({ missionNumber: item.missionNumber, ok: true, action: 'merged', mergedInto: rem.mission_number != null ? `#${rem.mission_number}` : rem.id })
            merged++
            continue
          }
          fiche = null
        }

        // Garde-fou PLAQUE : un même dossier VAB peut porter une action sur un
        // AUTRE véhicule (2e voiture). Dans ce cas ce n'est pas une suite, c'est
        // une mission à part → elle mérite sa fiche. Olivier 2026-08-13.
        if (fiche && incomingPlate && fiche.vehicle_plate && fiche.vehicle_plate !== incomingPlate) fiche = null
        if (fiche?.vab_vr?.standalone) fiche = null   // une livraison VR seule n'absorbe jamais un remorquage

        // Repli PAR PLAQUE : VAB ouvre parfois un dossier DIFFÉRENT pour le
        // remorquage qui suit un dépannage (vu en réel : 8316292 → 8315113,
        // 8326166 → 8327858). Le rapprochement par dossier ne peut alors rien
        // voir, et une 2e fiche atterrissait dans l'écran de commande, qu'un
        // humain annulait à la main. Même plaque + fiche encore ouverte = c'est
        // la suite de la même intervention. Olivier 2026-08-13.
        if (!fiche && incomingPlate && !isVrItem(item)) {
          const { data: byPlate } = await sb.from('incoming_missions')
            .select(FICHE_COLS)
            .or(VAB_FICHE)
            .eq('vehicle_plate', incomingPlate)
            .eq('dossier_leg', false)
            .not('status', 'in', '("ignored","cancelled","completed","to_invoice")')
            .gte('received_at', new Date(Date.now() - 24 * 3600 * 1000).toISOString())
            .order('created_at', { ascending: false }).limit(1)
          fiche = (byPlate || [])[0] || null
          if (fiche) console.log(`[VAB] ${incomingPlate} : suite rattachée par PLAQUE (dossiers différents) → fiche ${fiche.id}`)
        }

        // ── LA JAMBE REMORQUAGE ARRIVE APRÈS LA CLÔTURE ────────────────────────
        // « Le problème, c'est que tu crées un doublon au lieu de rajouter à la
        // fiche existante » (Olivier 2026-09-02). Quand le chauffeur transforme
        // un dépannage en remorquage, VAB ouvre une action REMORQUAGE — parfois
        // une heure APRÈS que la fiche soit terminée chez nous. Les deux replis
        // ci-dessus écartent volontairement les fiches terminées (une vraie
        // nouvelle mission doit arriver dans le dispatch), donc une 2e fiche
        // naissait, que le dispatch annulait à la main.
        //
        // Cas 1CNE792 : dépannage 56302008 fait et livré à 14h26, la jambe
        // remorquage 56303780 arrive à 15h05 → fiche fantôme. Le pointage, lui,
        // s'est fait sur une seule fiche : la seconde n'a rien à porter, sauf
        // l'identifiant VAB dont la clôture a besoin.
        //
        // On rattache donc l'AssignmentId à la fiche terminée, sans rien créer.
        // Garde-fous : même plaque, action de type REMORQUAGE, et fiche terminée
        // depuis moins de 3 h — au-delà, c'est une intervention distincte.
        // 24 h était trop large : le 09/11/2026, un 2e remorquage de 2GXF003
        // commandé à 19h41 (fiche du matin terminée à 8h41) a été absorbé et
        // n'est jamais arrivé au dispatch (Matthieu).
        if (!fiche && incomingPlate && desiredType === 'remorquage' && assignmentId && !isVrItem(item)) {
          const { data: finies } = await sb.from('incoming_missions')
            .select(FICHE_COLS + ', completed_at')
            .or(VAB_FICHE)
            .eq('vehicle_plate', incomingPlate)
            .eq('dossier_leg', false)
            .in('status', ['completed', 'to_invoice'])
            .gte('completed_at', new Date(Date.now() - 3 * 3600 * 1000).toISOString())
            .order('completed_at', { ascending: false }).limit(1)
          const finie: any = (finies || [])[0] || null
          if (finie) {
            const ids: string[] = Array.isArray(finie.vab_assignment_ids) ? finie.vab_assignment_ids : []
            if (!ids.includes(assignmentId)) {
              await sb.from('incoming_missions')
                .update({ vab_assignment_ids: [...ids, assignmentId], updated_at: new Date().toISOString() })
                .eq('id', finie.id)
              await sb.from('mission_logs').insert({
                mission_id: finie.id, action: 'vab_synced',
                notes: `VAB : action ${assignmentId} (${detail.taskType || 'remorquage'}) rattachée à cette fiche déjà terminée — pas de 2e fiche. `
                     + `Le filet la clôturera chez eux.`,
                metadata: { assignmentId, dossier: fullDossier, auto: true },
              }).then(() => {}, () => {})
            }
            results.push({ missionNumber: item.missionNumber, ok: true, action: 'merged', mergedInto: finie.id })
            merged++
            continue
          }
        }

        if (fiche) {
          // Bascule SNC sur une fiche EXISTANTE : uniquement si elle est encore
          // `source = 'vab'` et pas encore partie (new/dispatching). Si un
          // dispatcher l'a déjà reclassée, on ne repasse pas derrière lui.
          // Indépendant de la fusion ci-dessous (c'est la fiche qui est non
          // couverte, qu'on la fusionne ou non). Olivier 20/09/2026.
          // Une fiche remise au dispatch en pause est déjà partie (29/10/2026) : pas de bascule.
          if (ncVab && String(fiche.source || '').toLowerCase() === 'vab' && ['new', 'dispatching'].includes(String(fiche.status)) && !(fiche as any).pause_released_at) {
            const prevRemark = String(fiche.remarks_billing || '').trim()
            const ncUpd: Record<string, any> = {
              source: 'police_snc',
              billed_to_id: null,
              billed_to_name: null,
              remarks_billing: prevRemark.includes(NC_TAG) ? prevRemark : [prevRemark, ncRemark].filter(Boolean).join('\n'),
              updated_at: new Date().toISOString(),
            }
            const { error: ncErr } = await sb.from('incoming_missions').update(ncUpd).eq('id', fiche.id)
            if (ncErr) console.warn(`[VAB] fiche ${fiche.id} : bascule NON COUVERT → SNC KO : ${ncErr.message}`)
            else {
              console.log(`[VAB] fiche ${fiche.id} (#${fiche.mission_number ?? '?'}) encore vab/${fiche.status} → police_snc (${detail.nonCouvert.reason})`)
              await sb.from('mission_logs').insert({
                mission_id: fiche.id, action: 'vab_non_couvert',
                notes: `VAB : ${ncRemark}`,
                metadata: { external_id: assignmentId, dossier_base: dossierBase, reason: detail.nonCouvert.reason, contract: detail.contractProductCode, auto: true },
              }).then(() => {}, () => {})
              fiche.source = 'police_snc'
            }
          }

          const wasUpgrade = fiche.mission_type !== 'remorquage' && desiredType === 'remorquage'
          const upd: Record<string, any> = {}
          if (wasUpgrade) upd.mission_type = 'remorquage'
          if (detail.toName && !fiche.destination_name)    upd.destination_name    = detail.toName
          if (destAddr      && !fiche.destination_address)  upd.destination_address = destAddr
          // Autre destination sur une fiche en cours (Olivier 05/10/2026) : jamais
          // d'office, chauffeur + dispatch alertés (lib/missions/address-change).
          if (destAddr && fiche.destination_address && !['parked', 'gardiennage'].includes(String(fiche.status))) {
            const { flagAddressChange } = await import('@/lib/missions/address-change')
            await flagAddressChange(sb, fiche.id, { address: destAddr, name: detail.toName || null }, { source: 'VAB', ref: String(assignmentId || dossierBase || '') }).catch(() => {})
          }

          // Véhicule DÉJÀ en parc requalifié en remorquage : la destination VAB
          // est l'adresse de RELIVRAISON (là où relivrer depuis le parc). C'est
          // ce champ (redelivery_address) que lit la carte Relivraison — pas
          // destination_address (= le parc une fois garé). Olivier 2026-07-06.
          // À défaut d'adresse complète, on met au moins le nom du garage pour
          // que le dispatcher ait un point de départ à compléter.
          const relivTarget = destAddr || detail.toName || null
          if (fiche.status === 'parked' && relivTarget && !(fiche as any).redelivery_address) {
            upd.redelivery_address = relivTarget
          }

          // Fiche née d'un mail VAB réduit à « voir notre message en annexe » (JJJ53X, 29/11/2026) : ni lieu, ni client,
          // et un n° de DOSSIER en external_id. La fiche Comet a tout : on comble les trous (jamais d'écrasement) et
          // l'external_id devient l'affectation, pour que pointages, adresse et clôture visent la bonne page Comet.
          const lieu = [detail.fromStreet, [detail.fromZip, detail.fromCity].filter(Boolean).join(' ')].filter(Boolean).join(', ')
          if (lieu && !(fiche as any).incident_address) {
            upd.incident_address = lieu
            if (detail.fromCity) upd.incident_city = detail.fromCity
            const gps = String(detail.fromLocationFreeText || '').match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/)
            if (gps && (fiche as any).incident_lat == null) { upd.incident_lat = Number(gps[1]); upd.incident_lng = Number(gps[2]) }
          }
          if (detail.fromName && !(fiche as any).client_name) upd.client_name = detail.fromName
          if (detail.fromPhone && !(fiche as any).client_phone) upd.client_phone = detail.fromPhone
          const lieuComble = !!upd.incident_address
          const idsFiche: string[] = Array.isArray((fiche as any).vab_assignment_ids) ? (fiche as any).vab_assignment_ids : []
          if (assignmentId && !idsFiche.length && String((fiche as any).external_id || '') !== String(assignmentId)) upd.external_id = String(assignmentId)

          const destAdded = !!(upd.destination_name || upd.destination_address || upd.redelivery_address || lieuComble)
          // Un AssignmentId encore inconnu sur une fiche du même véhicule est déjà
          // un changement en soi : c'est une nouvelle action VAB sur cette
          // intervention. Sans ça, on créait une 2e fiche que le dispatch
          // annulait à la main (vu 5× en 90 jours). Olivier 2026-08-13.
          const curIds: string[] = Array.isArray((fiche as any).vab_assignment_ids) ? (fiche as any).vab_assignment_ids : []
          const newAssignment = !!assignmentId && !curIds.includes(assignmentId)
          const realChange = wasUpgrade || destAdded || newAssignment

          // On ne FUSIONNE (rattacher à la fiche existante sans créer de fiche) QUE
          // si c'est une vraie escalation du MÊME dossier : dépannage→remorquage,
          // complétion destination / adresse de relivraison. Sinon (rien à
          // enrichir) c'est une action DISTINCTE du même n° de dossier (ex : 2e
          // véhicule / action sans fiche) → elle mérite sa PROPRE fiche : on tombe
          // dans l'INSERT ci-dessous au lieu de l'avaler en no-op. Olivier 2026-07-06.
          if (realChange) {
            if (assignmentId) {
              const curAids: string[] = Array.isArray((fiche as any).vab_assignment_ids) ? (fiche as any).vab_assignment_ids : []
              if (!curAids.includes(assignmentId)) upd.vab_assignment_ids = [...curAids, assignmentId]
            }
            upd.updated_at = new Date().toISOString()
            await sb.from('incoming_missions').update(upd).eq('id', fiche.id)

            const relivTxt = upd.redelivery_address || ''
            const destTxt  = upd.destination_address || upd.destination_name || fiche.destination_address || fiche.destination_name || relivTxt || ''
            await sb.from('mission_logs').insert({
              mission_id: fiche.id,
              action:     wasUpgrade ? 'mission_type_escalated_rem' : 'rem_destination_completed',
              notes:      wasUpgrade
                ? `VAB : dépannage requalifié en REMORQUAGE (nouvelle action VAB).${destTxt ? ` Destination : ${destTxt}.` : ''}${relivTxt ? ` Adresse de relivraison : ${relivTxt}.` : ''}`
                : `VAB : destination remorquage complétée (nouvelle action VAB).${destTxt ? ` Destination : ${destTxt}.` : ''}${relivTxt ? ` Adresse de relivraison : ${relivTxt}.` : ''}`,
              metadata:   { external_id: assignmentId, dossier_base: dossierBase, previous_type: fiche.mission_type, previous_status: fiche.status },
            })
            if (fiche.assigned_to) {
              await sendPushToUser(fiche.assigned_to, {
                title: wasUpgrade ? '🔀 Dépannage devenu remorquage' : '📍 Destination de remorquage',
                body:  wasUpgrade
                  ? `Ta mission #${fiche.mission_number ?? ''} passe en REMORQUAGE.${destTxt ? ' Destination : ' + destTxt : ''}`.trim()
                  : `Mission #${fiche.mission_number ?? ''} : destination = ${destTxt}`.trim(),
                url:   `/mission/${fiche.id}`,
              })
            }
            if (wasUpgrade) {
              await sendPushToRole(['admin', 'superadmin', 'dispatcher'], {
                title: '🔀 Dépannage → Remorquage (VAB)',
                body:  `Mission #${fiche.mission_number ?? ''} requalifiée en remorquage par VAB.`,
                url:   '/dispatch',
              })
            }
            console.log(`[VAB] Dossier ${dossierBase} : fiche ${fiche.id} enrichie (${wasUpgrade ? 'REM' : 'destination'})`)

            results.push({ missionNumber: item.missionNumber, ok: true, action: 'merged', mergedInto: fiche.mission_number != null ? `#${fiche.mission_number}` : undefined })
            merged++
            continue
          }
          // Pas d'escalation réelle → on ne fusionne pas : on laisse l'INSERT créer
          // une nouvelle fiche pour cette action distincte.
        }
      }

      // Construction de l adresse d intervention (rue + code postal + ville
      // + texte libre type "ENFACE N5" ou autoroute si dispo)
      const addressParts: string[] = []
      if (detail.fromStreet) addressParts.push(detail.fromStreet)
      if (detail.fromZip || detail.fromCity) {
        addressParts.push([detail.fromZip, detail.fromCity].filter(Boolean).join(' '))
      }
      let incidentAddress = addressParts.filter(Boolean).join(', ') || null
      if (detail.fromLocationFreeText && incidentAddress) {
        incidentAddress = `${incidentAddress} — ${detail.fromLocationFreeText}`
      } else if (detail.fromLocationFreeText && !incidentAddress) {
        incidentAddress = detail.fromLocationFreeText
      }

      // Livraison de VR sans remorquage actif : fiche « livraison VR » seule (transport : tous les km).
      const vrSeul = isVrItem(item) && assignmentId ? await vrDepuisDetail(detail, assignmentId, fullDossier, true, pickupAid) : null
      // Contrat VAB affiché sur la fiche (Olivier 15/11/2026) : code produit + couverture lus sur la page Contrat.
      const { contratVab } = await import('@/lib/assistance/contrat')
      const contrat = contratVab({ ...detail, dossierNumber: fullDossier })
      const { data: insertedRow, error: insertErr } = await sb.from('incoming_missions').insert({
        ...(vrSeul ? { vab_vr: vrSeul } : {}),
        ...(contrat ? { assistance_contrat: contrat } : {}),
        external_id:        assignmentId || detail.missionNumber,
        dossier_number:     fullDossier,
        // Non couvert selon VAB → Siabis non couvert (police_snc), sans assistance
        // facturée ; remarque de facturation explicite. Olivier 20/09/2026.
        source:             ncVab ? 'police_snc' : siabisVab ? 'sia_couvert' : 'vab',
        ...(ncVab ? { remarks_billing: ncRemark } : {}),
        source_format:      'vab-scraper',
        status:             'new',
        // Olivier 2026-06-04 : defaut DSP (depannage) si type non identifie
        // depuis taskType, pour eviter les missions sans mission_type qui
        // bloquent l affichage / le dispatch.
        mission_type:       vrSeul ? 'transport'
                          : detail.taskType?.toLowerCase().includes('remorquage') ? 'remorquage'
                          : detail.taskType?.toLowerCase().includes('panne')      ? 'depannage'
                          : detail.taskType?.toLowerCase().includes('livraison')  ? 'depannage'
                          : 'depannage',
        incident_type:      detail.codesDePanne,
        incident_description: detail.codesDePanne,
        // Sémantique VD Soft : client_name = "personne sur place" (lu partout
        // dans l app : DispatchClient, DetailClient "Client assisté"...). Pour
        // VAB pre-acceptation, l assurance (detail.clientName) est vide -> on
        // utilise fromName comme client_name principal. On preserve aussi
        // assisted_name pour traçabilite.
        client_name:        detail.clientName || detail.fromName,
        client_phone:       detail.clientPhone || detail.fromPhone,
        assisted_name:      detail.fromName,
        assisted_phone:     detail.fromPhone,
        vehicle_plate:      detail.vehiclePlate?.replace(/\s/g, '').toUpperCase() || null,
        vehicle_brand:      detail.vehicleBrand,
        vehicle_model:      detail.vehicleModel,
        vehicle_vin:        detail.vehicleVin,
        vehicle_fuel:       detail.vehicleFuel,
        incident_address:   incidentAddress,
        incident_city:      detail.fromCity,
        destination_name:   detail.toName,
        destination_address: [detail.toStreet, detail.toZip, detail.toCity].filter(Boolean).join(', ') || null,
        parse_confidence:   0.95,
        raw_content:        detail.rawSnippet || null,
        received_at:        new Date().toISOString(),
        intervention_date:  interventionIso || new Date().toISOString(),
        // Mémorise l'AssignmentId pour la dédup future (fin de la boucle d'import).
        vab_assignment_ids: assignmentId ? [assignmentId, ...(pickupAid ? [pickupAid] : [])] : [],
        // Passage en SNC = l'assistance s'efface (billed_to null) ; le bureau
        // remettra un client facturé s'il y a lieu.
        ...(defaultBilledToId && !ncVab ? {
          billed_to_id:   defaultBilledToId,
          billed_to_name: defaultBilledToName,
        } : {}),
      }).select('id, external_id, destination_name, destination_address').single()

      if (insertErr) {
        results.push({ missionNumber: item.missionNumber, ok: false, action: 'failed', error: `INSERT: ${insertErr.message}` })
        failed++
      } else {
        results.push({ missionNumber: item.missionNumber, ok: true, action: 'inserted' })
        inserted++
        if (ncVab && insertedRow?.id) {
          console.log(`[VAB] fiche ${insertedRow.id} créée en police_snc (NON COUVERT : ${detail.nonCouvert.reason})`)
          await sb.from('mission_logs').insert({
            mission_id: insertedRow.id, action: 'vab_non_couvert',
            notes: `VAB : ${ncRemark}`,
            metadata: { external_id: assignmentId, dossier_base: dossierBase, reason: detail.nonCouvert.reason, contract: detail.contractProductCode, auto: true },
          }).then(() => {}, () => {})
        }

        // Remorquage d'un véhicule déjà au parc chez nous → réserve sur le dossier
        // (règle commune à toutes les assistances, lib/missions/reserve-rel.ts).
        if (insertedRow?.id) {
// Remorquage arrivé après une livraison de VR déjà créée seule et pas encore partie : on la fond ici.
if (!vrSeul) { const base = (fullDossier.split('/')[0] || '').trim(); if (base.length >= 4) await fondreVrSeul(sb, insertedRow, base).catch(e => console.warn('[VAB] fusion VR', e?.message)) }
// Coordonnées dès l'arrivée (ORS) : sans elles, un tiers des fiches VAB finissaient « à calculer ». Best-effort.
try { const { ensureMissionCoords } = await import('@/lib/geocode/server'); await ensureMissionCoords(sb, insertedRow.id) } catch {}
          const r = await reserveTowForParkedVehicle({ sb, missionId: insertedRow.id, actorName: 'rattaché automatiquement à l’arrivée de l’action VAB' })
          if (r.reserved) {
            results[results.length - 1] = { missionNumber: item.missionNumber, ok: true, action: 'merged', mergedInto: r.parentNumber != null ? `#${r.parentNumber}` : r.parentId }
            inserted--; merged++
          } else {
            // La nuit : 1er départ (et réserve) prévenus qu'une mission attend dans Momo Market.
            const { notifyMarketNewMission } = await import('@/lib/missions/market-notify')
            await notifyMarketNewMission(insertedRow.id)
          }
        }
      }
    } catch (e: any) {
      results.push({ missionNumber: item.missionNumber, ok: false, action: 'failed', error: e.message || 'Erreur' })
      failed++
    }
  }

  return {
    ok:        true,
    mode:      'send',
    total:     items.length,
    already,
    newCount:  items.length - already,
    attempted: toImport.length,
    success:   inserted + merged,
    inserted,
    merged,
    skipped,
    failed,
    items,
    results,
    debug,
  }
}
