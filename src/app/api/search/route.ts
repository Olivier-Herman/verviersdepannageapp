// src/app/api/search/route.ts
//
// Recherche globale (Cmd+K) - cherche dans missions, encaissements, avances,
// véhicules et utilisateurs. Resultats limités par categorie + filtres
// permissions automatiques.
//
// Normalisation plaque : "1-ABC-123", "1Abc123", "1abc123" matchent tous.
// VIN/plaque : substring (ILIKE %x%).
// Date : si query est un format date (12/05, 12/05/2026, 2026-05-12),
// filtre aussi intervention_date.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { getMissionTypeLabel } from '@/lib/missions/mission-types'
import { listParcZones } from '@/lib/parc/zones'
import { searchAllMailboxes, isGraphConfigured, SEARCH_MAILBOXES } from '@/lib/graph-mail-search'
import { odooSend } from '@/lib/odoo-transport'
import { lienOuvrirMail } from '@/lib/mail-lien'

export const dynamic     = 'force-dynamic'
export const maxDuration = 15

const ODOO_URL     = process.env.ODOO_URL || ''
const ODOO_DB      = process.env.ODOO_DB || ''
const ODOO_UID     = parseInt(process.env.ODOO_UID || '8')
const ODOO_API_KEY = process.env.ODOO_API_KEY || ''

async function odooCall<T = any>(model: string, method: string, args: any[] = [], kwargs: object = {}): Promise<T> {
  // Transport commun (JSON-2 ou JSON-RPC, cf. @/lib/odoo-transport) — compte de service, sans contexte société.
  const data = await odooSend({ url: ODOO_URL, db: ODOO_DB, uid: ODOO_UID, apiKey: ODOO_API_KEY }, model, method, args, kwargs as Record<string, any>)
  if (data.error) throw new Error(`Odoo ${model}.${method}: ${JSON.stringify(data.error)}`)
  return data.result
}

const PER_CATEGORY_LIMIT_DEFAULT = 8
const PER_CATEGORY_LIMIT_FULL    = 30

interface SearchResult {
  category:     'mission' | 'chauffeur' | 'encaissement' | 'avance' | 'invoice' | 'driver' | 'user' | 'vehicle'
              | 'archive'
              | 'email_info' | 'email_fourriere' | 'email_administration'
  id:           string
  title:        string
  subtitle:     string
  meta:         string                 // info contextuelle (date, statut, source...)
  href:         string                 // navigation principale (Consulter)
  pdfUrl?:      string                 // si dispo : telechargement PDF direct
  external?:    boolean                // true si lien externe (Outlook, Odoo, etc.)
  emailMailbox?: string                // pour categories email_* : email du mailbox source
  /** Si vehicle en fourriere : metadata pour proposer bouton "Restituer". */
  fourriere?: {
    zone_code:  string
    zone_label: string
    ticket_id:  number | null   // ancien ticket Odoo (plus alimenté depuis le 09/09/2026)
    mission_id: string | null   // fiche VD Soft au parc (→ /qr/mission/{id})
    entry_date: string | null
    days:       number | null   // nb jours depuis entry_date
  }
}

/** Normalise une plaque pour comparaison : retire séparateurs, MAJUSCULES. */
function normalizePlate(s: string): string {
  return s.replace(/[-.\s_/]/g, '').toUpperCase()
}

/** Genere les variations courantes d une plaque belge avec separateurs pour
 *  matcher dans Graph $search (qui ne normalise pas). Entree : plaque collee
 *  (ex: "2BQC452"). Sortie : array de variantes (ex: ["2-BQC-452"]). */
function plateWithDashVariants(plate: string): string[] {
  const out: string[] = []
  // Format actuel : 1-ABC-123 (1 chiffre + 3 lettres + 3 chiffres = 7 chars)
  if (plate.length === 7 && /^\d[A-Z]{3}\d{3}$/.test(plate)) {
    out.push(`${plate[0]}-${plate.slice(1, 4)}-${plate.slice(4)}`)
  }
  // Format ancien : ABC-123 (3 lettres + 3 chiffres = 6 chars)
  else if (plate.length === 6 && /^[A-Z]{3}\d{3}$/.test(plate)) {
    out.push(`${plate.slice(0, 3)}-${plate.slice(3)}`)
  }
  // Format vehicules tractes : 1-ABCD-123 (1 chiffre + 4 lettres + 3 chiffres = 8 chars)
  else if (plate.length === 8 && /^\d[A-Z]{4}\d{3}$/.test(plate)) {
    out.push(`${plate[0]}-${plate.slice(1, 5)}-${plate.slice(5)}`)
  }
  return out
}

/** Détecte si la query ressemble à une date et retourne le range ISO début/fin. */
function tryParseDate(q: string): { from: string; to: string } | null {
  const trimmed = q.trim()

  // YYYY-MM-DD
  let m = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (m) {
    const [, y, mo, d] = m
    const date = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
    return { from: `${date}T00:00:00Z`, to: `${date}T23:59:59Z` }
  }
  // DD/MM/YYYY
  m = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (m) {
    const [, d, mo, y] = m
    const date = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
    return { from: `${date}T00:00:00Z`, to: `${date}T23:59:59Z` }
  }
  // DD/MM ou DD-MM (année courante)
  m = trimmed.match(/^(\d{1,2})[\/-](\d{1,2})$/)
  if (m) {
    const [, d, mo] = m
    const y = new Date().getFullYear()
    const date = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
    return { from: `${date}T00:00:00Z`, to: `${date}T23:59:59Z` }
  }
  return null
}

function fmtDateShort(d: string | null | undefined): string {
  if (!d) return ''
  try { return new Date(d).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' }) }
  catch { return '' }
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Recherche globale : accessible a TOUS les utilisateurs authentifies sans
  // filtre par role (decide explicitement le 2026-05-13). Permet a tout le
  // monde de retrouver une fiche par plaque/VIN/client/etc.

  const { searchParams } = new URL(req.url)
  const qRaw = (searchParams.get('q') || '').trim()
  if (qRaw.length < 2) return NextResponse.json({ results: [], categories: {} })

  // Filtre par categories : ?cats=mission,invoice
  // Olivier 2026-06-03 : si aucune cat fournie, on tombe sur MISSIONS uniquement
  // (pas plus toutes les categories par defaut, trop bruyant). L user clique
  // sur les chips pour elargir (factures, emails, vehicules...).
  const catsParam = (searchParams.get('cats') || '').trim()
  const wantedCats = catsParam
    ? new Set(catsParam.split(',').map(c => c.trim()).filter(Boolean))
    : new Set(['mission'])
  const wants = (cat: string) => !wantedCats || wantedCats.has(cat)

  // Mode "full" : utilise par la page /recherche pour ratisser plus large
  const fullMode = searchParams.get('full') === '1'
  const PER_CATEGORY_LIMIT = fullMode ? PER_CATEGORY_LIMIT_FULL : PER_CATEGORY_LIMIT_DEFAULT

  const q                = qRaw                                  // version brute
  const qLike            = `%${q}%`
  const qPlate           = normalizePlate(q)                     // pour plaques
  const dateRange        = tryParseDate(q)
  // Numéro de mission (ex: 10013395) — recherche par mission_number exact.
  // Olivier 2026-06-17 : avant, mission_number n'était pas cherché du tout.
  const qNum             = /^\d{3,}$/.test(q) ? Number(q) : null

  const sb = createAdminClient()
  const out: SearchResult[] = []

  // ── Chauffeurs (Olivier 22/09/2026 : « je sélectionne le chauffeur et tu
  // m'affiches toutes ses missions, la plus récente au-dessus ») ───────────
  // Un nom qui matche → le chauffeur, son nombre de missions, la dernière ;
  // le clic ouvre /missions/chauffeur?driver=… (liste complète, paginée).
  if (wants('chauffeur') && q.length >= 2 && !qNum) {
    try {
      const { data: drivers } = await sb.from('users').select('id, name, active')
        .or('role.in.(driver),roles.ov.{driver}').ilike('name', `%${q}%`).order('name').limit(5)
      for (const d of drivers || []) {
        const [{ count }, { data: last }] = await Promise.all([
          sb.from('incoming_missions').select('id', { count: 'exact', head: true }).eq('assigned_to', d.id).eq('dossier_leg', false),
          sb.from('incoming_missions').select('assigned_at, received_at, vehicle_plate, mission_type').eq('assigned_to', d.id).eq('dossier_leg', false)
            .order('assigned_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle(),
        ])
        const lastAt = (last as any)?.assigned_at || (last as any)?.received_at || null
        out.push({
          category: 'chauffeur',
          id:       d.id,
          title:    `${d.name}${d.active === false ? ' (inactif)' : ''}`,
          subtitle: 'Toutes ses missions, la plus récente en haut',
          meta:     `${count ?? 0} mission${(count ?? 0) > 1 ? 's' : ''}${lastAt ? ` · dernière ${fmtDateShort(lastAt)}${(last as any)?.vehicle_plate ? ' · ' + (last as any).vehicle_plate : ''}` : ''}`,
          href:     `/missions/chauffeur?driver=${d.id}`,
        })
      }
    } catch (e: any) { console.error('[search] chauffeurs fail (non bloquant):', e?.message) }
  }

  // ── Missions ───────────────────────────────────────────────
  if (wants('mission')) {
    const missionsQuery = sb
    .from('incoming_missions')
    .select('id, mission_number, external_id, dossier_number, vehicle_plate, vehicle_vin, vehicle_brand, vehicle_model, client_name, client_phone, officer_name, police_pv_number, incident_address, destination_address, source, status, mission_type, intervention_date, received_at, assigned_to, archived_at, no_charge_at, no_charge_reason, invoice_method, invoice_number')
    .or([
      ...(qNum != null ? [`mission_number.eq.${qNum}`] : []),
      `external_id.ilike.${qLike}`,
      `dossier_number.ilike.${qLike}`,
      `client_name.ilike.${qLike}`,
      `client_phone.ilike.${qLike}`,
      `officer_name.ilike.${qLike}`,     // Olivier 16/09/2026 : appel police cherché par nom de policier
      `police_pv_number.ilike.${qLike}`,
      `incident_address.ilike.${qLike}`,
      `destination_address.ilike.${qLike}`,
      `vehicle_plate.ilike.${qLike}`,   // Olivier 2026-06-17 : plaque cherchée ici aussi (le second pass normalisé est plafonné à 200 récentes → ratait les anciennes)
      `vehicle_vin.ilike.${qLike}`,
      `vehicle_brand.ilike.${qLike}`,
      `vehicle_model.ilike.${qLike}`,
      `remarks_general.ilike.${qLike}`,
      `remarks_billing.ilike.${qLike}`,
    ].join(','))
    .order('received_at', { ascending: false })
    .eq('dossier_leg', false).limit(PER_CATEGORY_LIMIT * 3)

  // Plaque normalisee : second pass (Supabase ne permet pas REPLACE dans ILIKE)
  let missionsByPlate: any[] = []
  if (qPlate.length >= 2) {
    const { data } = await sb
      .from('incoming_missions')
      .select('id, mission_number, external_id, dossier_number, vehicle_plate, vehicle_vin, vehicle_brand, vehicle_model, client_name, client_phone, officer_name, police_pv_number, incident_address, destination_address, source, status, mission_type, intervention_date, received_at, assigned_to, archived_at, no_charge_at, no_charge_reason, invoice_method, invoice_number')
      .not('vehicle_plate', 'is', null)
      .order('received_at', { ascending: false })
      .eq('dossier_leg', false).limit(200)
    missionsByPlate = (data || []).filter(m =>
      normalizePlate(m.vehicle_plate || '').includes(qPlate)
    )
  }

  let missionsByDate: any[] = []
  if (dateRange) {
    const { data } = await sb
      .from('incoming_missions')
      .select('id, mission_number, external_id, dossier_number, vehicle_plate, vehicle_vin, vehicle_brand, vehicle_model, client_name, client_phone, officer_name, police_pv_number, incident_address, destination_address, source, status, mission_type, intervention_date, received_at, assigned_to, archived_at, no_charge_at, no_charge_reason, invoice_method, invoice_number')
      .gte('intervention_date', dateRange.from)
      .lte('intervention_date', dateRange.to)
      .order('intervention_date', { ascending: false })
      .eq('dossier_leg', false).limit(PER_CATEGORY_LIMIT * 2)
    missionsByDate = data || []
  }

  // Remarques du fil de la fiche d'intervention (table dediee mission_remarks).
  // On recupere les mission_id qui matchent puis on charge ces missions.
  let missionsByRemark: any[] = []
  {
    const { data: remarkHits } = await sb
      .from('mission_remarks')
      .select('mission_id')
      .ilike('text', qLike)
      .limit(PER_CATEGORY_LIMIT * 3)
    const remarkMissionIds = Array.from(new Set((remarkHits || []).map(r => r.mission_id).filter(Boolean)))
    if (remarkMissionIds.length > 0) {
      const { data } = await sb
        .from('incoming_missions')
        .select('id, mission_number, external_id, dossier_number, vehicle_plate, vehicle_vin, vehicle_brand, vehicle_model, client_name, client_phone, officer_name, police_pv_number, incident_address, destination_address, source, status, mission_type, intervention_date, received_at, assigned_to, archived_at, no_charge_at, no_charge_reason, invoice_method, invoice_number')
        .in('id', remarkMissionIds)
      missionsByRemark = data || []
    }
  }

  const { data: missionsBase } = await missionsQuery
  // Dedup par id
  const missionsMap = new Map<string, any>()
  for (const m of [...(missionsBase || []), ...missionsByPlate, ...missionsByDate, ...missionsByRemark]) {
    if (!missionsMap.has(m.id)) missionsMap.set(m.id, m)
  }
  // Olivier 2026-07-04 : les non-superadmin ne voient PAS les missions sans intérêt
  // (source 'unknown' = placeholder / expéditeur non identifié). Les 'cancelled'
  // sont masquées par défaut, affichables via ?show_cancelled=1 (case à cocher UI).
  // Superadmin voit tout.
  const isSuperadmin  = (session.user as any)?.role === 'superadmin'
  const showCancelled = searchParams.get('show_cancelled') === '1'
  const missions = [...missionsMap.values()]
    .filter(m => {
      if (isSuperadmin) return true
      if (m.source === 'unknown') return false
      if (!showCancelled && m.status === 'cancelled') return false
      return true
    })
    .slice(0, PER_CATEGORY_LIMIT)

  for (const m of missions) {
    const plate = m.vehicle_plate || '—'
    const veh   = [m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ')
    const archivedPrefix = m.archived_at ? '🗄 ' : m.no_charge_at ? '🚫 ' : ''
    const statusExtras: string[] = []
    if (m.archived_at)   statusExtras.push('🗄 Archivée')
    if (m.no_charge_at)  statusExtras.push(`🚫 Sans frais${m.no_charge_reason ? ' — ' + m.no_charge_reason : ''}`)
    else if (m.invoice_method === 'auto')    statusExtras.push('⚡ Autofacturée')
    else if (m.invoice_number)               statusExtras.push(`🧾 ${m.invoice_number}`)
    const extrasStr = statusExtras.length ? ' · ' + statusExtras.join(' · ') : ''
    // Type d'intervention (ex. 🚛 Remorquage / 🔧 Dépannage / 🚚 Relivraison) pour
    // identifier vite le type effectué sur la card de recherche.
    const typeLbl = m.mission_type ? getMissionTypeLabel(m.mission_type, 'long') : ''
    out.push({
      category: 'mission',
      id:       m.id,
      title:    `${archivedPrefix}${m.mission_number != null ? `#${m.mission_number}` : (m.external_id || m.dossier_number || m.id.slice(0, 8))} · ${plate}`,
      subtitle: [m.client_name, m.officer_name ? `🚔 ${m.officer_name}` : null, veh, m.incident_address].filter(Boolean).join(' · '),
      meta:     `${m.source || ''}${typeLbl ? ' · ' + typeLbl : ''} · ${m.status}${extrasStr} · ${fmtDateShort(m.intervention_date || m.received_at)}`.trim(),
      href:     `/dispatch/${m.id}?collapsed=1`,   // Olivier 08/09 : depuis la recherche, dossier avec tous les groupes repliés
    })
  }
  } // /wants('mission')

  // ── Encaissements (interventions) ──────────────────────────
  if (wants('encaissement')) {
  const interventionsQuery = sb
    .from('interventions')
    .select('id, plate, brand_text, model_text, client_name, payment_mode, amount, notes, created_at, driver_id, mission_id')
    .or([
      `client_name.ilike.${qLike}`,
      `brand_text.ilike.${qLike}`,
      `model_text.ilike.${qLike}`,
      `notes.ilike.${qLike}`,
    ].join(','))
    .order('created_at', { ascending: false })
    .limit(PER_CATEGORY_LIMIT * 2)

  const { data: interventionsBase } = await interventionsQuery

  let interventionsByPlate: any[] = []
  if (qPlate.length >= 2) {
    const { data } = await sb
      .from('interventions')
      .select('id, plate, brand_text, model_text, client_name, payment_mode, amount, notes, created_at, driver_id, mission_id')
      .not('plate', 'is', null)
      .order('created_at', { ascending: false })
      .limit(200)
    interventionsByPlate = (data || []).filter(i =>
      normalizePlate(i.plate || '').includes(qPlate)
    )
  }

  const intervMap = new Map<string, any>()
  for (const i of [...(interventionsBase || []), ...interventionsByPlate]) {
    if (!intervMap.has(i.id)) intervMap.set(i.id, i)
  }
  const interventions = [...intervMap.values()].slice(0, PER_CATEGORY_LIMIT)

  for (const i of interventions) {
    out.push({
      category: 'encaissement',
      id:       i.id,
      title:    `${Number(i.amount || 0).toFixed(2)} € · ${i.plate || '—'}`,
      subtitle: [i.client_name, [i.brand_text, i.model_text].filter(Boolean).join(' ')].filter(Boolean).join(' · '),
      meta:     `${i.payment_mode || ''} · ${fmtDateShort(i.created_at)}`.trim(),
      href:     i.mission_id ? `/dispatch/${i.mission_id}` : '/encaissements',
    })
  }
  } // /wants('encaissement')

  // ── Avances de fonds ───────────────────────────────────────
  if (wants('avance')) {
    const { data: avancesBase } = await sb
      .from('avance_fonds')
      .select('id, plate, client_name, amount, status, created_at, notes')
      .or([
        `client_name.ilike.${qLike}`,
        `notes.ilike.${qLike}`,
      ].join(','))
      .order('created_at', { ascending: false })
      .limit(PER_CATEGORY_LIMIT)

    let avancesByPlate: any[] = []
    if (qPlate.length >= 2) {
      const { data } = await sb
        .from('avance_fonds')
        .select('id, plate, client_name, amount, status, created_at, notes')
        .not('plate', 'is', null)
        .order('created_at', { ascending: false })
        .limit(200)
      avancesByPlate = (data || []).filter(a =>
        normalizePlate(a.plate || '').includes(qPlate)
      )
    }
    const avMap = new Map<string, any>()
    for (const a of [...(avancesBase || []), ...avancesByPlate]) {
      if (!avMap.has(a.id)) avMap.set(a.id, a)
    }
    for (const a of [...avMap.values()].slice(0, PER_CATEGORY_LIMIT)) {
      out.push({
        category: 'avance',
        id:       a.id,
        title:    `${Number(a.amount || 0).toFixed(2)} € · ${a.plate || '—'}`,
        subtitle: a.client_name || '',
        meta:     `${a.status || ''} · ${fmtDateShort(a.created_at)}`.trim(),
        href:     '/avance-fonds',
      })
    }
  } // /wants('avance')

  // Note : recherche utilisateurs/chauffeurs volontairement exclue (non-operationnelle).
  // Pour gerer les comptes, passer par /admin/users.

  // ── Véhicules Odoo ─────────────────────────────────────────
  // Cherche par plaque normalisee OU VIN (substring). On lance la recherche
  // si l'utilisateur veut les vehicules OU les factures (croisement vehicle→invoices).
  let vehiclesFound: any[] = []
  const vehiclePlateById = new Map<number, string>()
  if ((wants('vehicle') || wants('invoice')) && q.length >= 3 && ODOO_URL && ODOO_API_KEY) {
    try {
      const odooQ = qPlate.length >= 3 ? qPlate : q.toUpperCase()
      const domain = ['|',
        ['license_plate', 'ilike', odooQ],
        ['vin_sn',        'ilike', odooQ],
      ]
      vehiclesFound = await odooCall<any[]>('fleet.vehicle', 'search_read', [domain], {
        fields: ['id', 'license_plate', 'vin_sn', 'brand_id', 'model_id', 'state_id'],
        limit:  PER_CATEGORY_LIMIT,
        order:  'license_plate asc',
      }) || []
      for (const v of vehiclesFound) {
        if (v.license_plate) vehiclePlateById.set(v.id, v.license_plate)
      }
    } catch (e: any) {
      console.error('[search] Odoo vehicles fail (non bloquant):', e.message)
    }
  }

  // ── Factures Odoo ──────────────────────────────────────────
  // 1) Match par numero/partenaire   2) Liees aux vehicules trouves (x_studio_plaque_1)
  // Dedup par id.
  if (wants('invoice') && q.length >= 3 && ODOO_URL && ODOO_API_KEY) {
    try {
      const invoiceFields = ['id', 'name', 'partner_id', 'amount_total', 'invoice_date', 'state', 'move_type', 'x_studio_plaque_1']

      // 1) Match par numero ou nom partenaire
      const byNamePromise = odooCall<any[]>('account.move', 'search_read', [
        [
          '&',
          ['state', '!=', 'cancel'],
          ['move_type', 'in', ['out_invoice', 'out_refund']],
          '|',
          ['name', 'ilike', q],
          ['partner_id.name', 'ilike', q],
        ],
      ], {
        fields: invoiceFields,
        limit:  PER_CATEGORY_LIMIT,
        order:  'invoice_date desc',
      })

      // 2) Factures liees aux vehicules trouves (champ custom x_studio_plaque_1)
      const vehicleIds = vehiclesFound.map(v => v.id)
      const byVehiclePromise = vehicleIds.length > 0
        ? odooCall<any[]>('account.move', 'search_read', [
            [
              '&', '&',
              ['state', '!=', 'cancel'],
              ['move_type', 'in', ['out_invoice', 'out_refund']],
              ['x_studio_plaque_1', 'in', vehicleIds],
            ],
          ], {
            fields: invoiceFields,
            limit:  PER_CATEGORY_LIMIT,
            order:  'invoice_date desc',
          })
        : Promise.resolve([] as any[])

      const [invoicesByName, invoicesByVehicle] = await Promise.all([
        byNamePromise.catch(e => { console.error('[search] invoices by name:', e.message); return [] as any[] }),
        byVehiclePromise.catch(e => { console.error('[search] invoices by vehicle:', e.message); return [] as any[] }),
      ])

      // Merge + dedup
      const seen = new Set<number>()
      const merged: any[] = []
      for (const inv of [...(invoicesByName || []), ...(invoicesByVehicle || [])]) {
        if (seen.has(inv.id)) continue
        seen.add(inv.id)
        merged.push(inv)
      }

      for (const inv of merged) {
        const partnerName = inv.partner_id?.[1] || '—'
        const isRefund    = inv.move_type === 'out_refund'
        const stateLabel  = inv.state === 'posted' ? 'comptabilisée' : inv.state === 'draft' ? 'brouillon' : inv.state
        const reportName  = isRefund ? 'account.report_invoice_with_payments' : 'account.report_invoice'
        const linkedVehicleId    = inv.x_studio_plaque_1?.[0]
        const linkedVehiclePlate = inv.x_studio_plaque_1?.[1] || (linkedVehicleId ? vehiclePlateById.get(linkedVehicleId) : '') || ''
        const vehicleMeta = linkedVehiclePlate ? ` · 🚗 ${linkedVehiclePlate}` : ''
        out.push({
          category: 'invoice',
          id:       String(inv.id),
          title:    `${isRefund ? '↩ ' : ''}${inv.name || '—'} · ${partnerName}`,
          subtitle: `${Number(inv.amount_total || 0).toFixed(2)} €`,
          meta:     `${fmtDateShort(inv.invoice_date)} · ${stateLabel}${vehicleMeta}`,
          href:     `${ODOO_URL}/web#id=${inv.id}&model=account.move&view_type=form`,
          pdfUrl:   `${ODOO_URL}/report/pdf/${reportName}/${inv.id}`,
        })
      }
    } catch (e: any) {
      console.error('[search] Odoo invoices fail (non bloquant):', e.message)
    }
  }

  // ── Push vehicules dans les resultats ──────────────────────
  if (wants('vehicle') && vehiclesFound.length > 0) {
    try {
      const modelIds = Array.from(new Set(
        vehiclesFound.map((v: any) => v.model_id?.[0]).filter((x: any) => typeof x === 'number')
      ))
      const modelMap = new Map<number, string>()
      if (modelIds.length > 0) {
        const models = await odooCall<any[]>('fleet.vehicle.model', 'read', [modelIds], { fields: ['id', 'name'] })
        for (const m of models) modelMap.set(m.id, m.name)
      }

      // EN FOURRIÈRE = fiche VD Soft au parc pour cette plaque (plus d'état Odoo — 09/09/2026).
      const parkedByPlate = new Map<string, any>()
      try {
        const plates = Array.from(new Set(vehiclesFound.map((v: any) => String(v.license_plate || '').trim().toUpperCase()).filter(Boolean)))
        if (plates.length) {
          const sbp = createAdminClient()
          const { data: parked } = await sbp.from('incoming_missions').select('id, vehicle_plate, parc_zone_key, parked_at').in('vehicle_plate', plates).eq('status', 'parked').eq('dossier_leg', false)
          for (const m of parked || []) parkedByPlate.set(String(m.vehicle_plate || '').trim().toUpperCase(), m)
        }
      } catch (e: any) { console.warn('[search] parc lookup fail (non bloquant):', e.message) }
      const zoneLabels = new Map((await listParcZones()).map(z => [z.key.toLowerCase(), z.label]))

      const today = new Date()
      for (const v of vehiclesFound) {
        const brand = v.brand_id?.[1] || ''
        const model = v.model_id?.[0] ? (modelMap.get(v.model_id[0]) || v.model_id[1] || '') : ''
        const parked = parkedByPlate.get(String(v.license_plate || '').trim().toUpperCase()) || null
        const fourriereZone = parked ? { code: String(parked.parc_zone_key || '?'), label: zoneLabels.get(String(parked.parc_zone_key || '').toLowerCase()) || String(parked.parc_zone_key || 'zone ?'), full_name: `Zone ${parked.parc_zone_key || '?'}` } : null
        const fourrierePrefix = fourriereZone ? `🚓 ${fourriereZone.label} · ` : ''

        // Enrichissement fourriere si applicable
        let fourriereMeta: SearchResult['fourriere'] | undefined
        let daysExtra = ''
        if (fourriereZone && parked) {
          let days: number | null = null
          if (parked.parked_at) {
            const entry = new Date(parked.parked_at)
            const diffMs = Math.max(0, today.getTime() - entry.getTime())
            days = Math.ceil(diffMs / (1000 * 60 * 60 * 24))
            daysExtra = ` · ${days} jour${days > 1 ? 's' : ''}`
          }
          fourriereMeta = {
            zone_code:  fourriereZone.code,
            zone_label: fourriereZone.label,
            ticket_id:  null,
            mission_id: parked.id,
            entry_date: parked.parked_at || null,
            days,
          }
        }

        out.push({
          category: 'vehicle',
          id:       String(v.id),
          title:    `${fourrierePrefix}${v.license_plate || '—'} · ${brand} ${model}`.trim(),
          subtitle: v.vin_sn ? `VIN ${v.vin_sn}` : '',
          meta:     fourriereZone
            ? `EN FOURRIÈRE · ${fourriereZone.full_name}${daysExtra}`
            : `Fiche véhicule · factures · ticket assistance`,
          href:     `${ODOO_URL}/web#id=${v.id}&model=fleet.vehicle&view_type=form`,
          fourriere: fourriereMeta,
        })
      }
    } catch (e: any) {
      console.error('[search] Odoo vehicles render fail (non bloquant):', e.message)
    }
  }

  // ── Archive TowSoft (~47000 missions historiques enrichies)
  // Olivier 2026-06-05 : recherche par plaque / VIN / num TowSoft / client.
  // href = direct vers TowSoft (panel VD Soft viendra dans un 2eme push).
  // Filtre par defaut : exclut les missions annulees (is_cancelled=true)
  if (wants('archive')) {
    try {
      let archiveQuery = sb
        .from('towsoft_archive')
        .select('towsoft_num, plate, vin, brand, model, motif, client_name, date_appel, appel_status, is_cancelled')
        .eq('is_cancelled', false)
        .not('detail_fetched_at', 'is', null)
        .order('date_appel', { ascending: false })
        .limit(PER_CATEGORY_LIMIT)

      // Match prioritaire : towsoft_num exact (si q est numerique)
      if (/^\d{4,7}$/.test(q)) {
        archiveQuery = archiveQuery.eq('towsoft_num', q)
      } else {
        archiveQuery = archiveQuery.or(`plate.ilike.${qLike},vin.ilike.${qLike},client_name.ilike.${qLike}`)
        // Note : si on a plaque format BE, on cherche aussi en plaque normalisee
        if (qPlate && qPlate.length >= 4 && qPlate !== q) {
          archiveQuery = archiveQuery.or(`plate.ilike.%${qPlate}%`)
        }
      }

      const { data: archive } = await archiveQuery
      const TOWSOFT_BASE = 'https://verviers.towsoft.ca/appel.php?num='
      for (const m of (archive || [])) {
        const vehicleParts = [m.brand, m.model].filter(Boolean).join(' ')
        const dateStr = m.date_appel
          ? new Date(m.date_appel).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })
          : ''
        out.push({
          category: 'archive',
          id:       m.towsoft_num,
          title:    `#${m.towsoft_num} · ${m.plate || '—'}${vehicleParts ? ` · ${vehicleParts}` : ''}`,
          subtitle: m.client_name || '',
          meta:     [m.motif, dateStr].filter(Boolean).join(' · ') || 'Archive TowSoft',
          href:     `${TOWSOFT_BASE}${m.towsoft_num}`,
          external: true,
        })
      }
    } catch (e: any) {
      console.error('[search] towsoft_archive fail (non bloquant):', e.message)
    }
  }

  // ── Emails M365 (boites partagees info / fourriere / administration) ─────
  // Lance la recherche Graph en parallele si configuree. Inclus seulement
  // si l user veut email_* (ou ne filtre pas). Best-effort : si Graph echoue
  // ou non configure, on log et continue silencieusement.
  const wantsEmails = wants('email_info') || wants('email_fourriere') || wants('email_administration')
  if (wantsEmails && isGraphConfigured() && q.length >= 3) {
    try {
      // Graph $search cherche litteralement la chaine, sans normalisation.
      // Pour qu une plaque tapee dans n importe quel format matche les emails
      // peu importe leur format, on envoie plusieurs variations :
      //   - la query brute saisie
      //   - la version normalisee (sans separateurs, majuscule)
      //   - la version avec tirets belges (1-ABC-123) si plaque detectee
      const queries: string[] = [q]
      if (qPlate.length >= 3 && qPlate !== q && qPlate !== q.toUpperCase()) {
        queries.push(qPlate)
      }
      for (const variant of plateWithDashVariants(qPlate)) {
        if (!queries.includes(variant)) queries.push(variant)
      }
      const allResults = await Promise.all(queries.map(query => searchAllMailboxes(query, fullMode ? 12 : 6)))
      // Dedup par (category, message id)
      const seenMail = new Set<string>()
      const mailHits = allResults.flat().filter(h => {
        const key = `${h.category}::${h.id}`
        if (seenMail.has(key)) return false
        seenMail.add(key)
        return true
      })
      // Map category -> mailbox email (pour passer dans le payload au front)
      const mailboxByCategory: Record<string, string> = {}
      for (const mb of SEARCH_MAILBOXES) mailboxByCategory[mb.category] = mb.email

      for (const h of mailHits) {
        // Filtre par mailbox si l user a demande une categorie email specifique
        if (!wants(h.category)) continue
        out.push({
          category:     h.category,
          id:           h.id,
          title:        `📧 ${h.subject}`,
          subtitle:     `De : ${h.from}`,
          meta:         `${h.mailboxLabel} · ${fmtDateShort(h.receivedAt)}${h.bodyPreview ? ' · ' + h.bodyPreview.slice(0, 80) : ''}`,
          href:         lienOuvrirMail({ internetMessageId: h.internetMessageId, id: h.id, boite: mailboxByCategory[h.category] }),
          external:     true,
          emailMailbox: mailboxByCategory[h.category],
        })
      }
    } catch (e: any) {
      console.error('[search] mailboxes search fail (non bloquant):', e.message)
    }
  }

  // ── Groupement par catégorie pour l'UI ─────────────────────
  const categories: Record<string, SearchResult[]> = {}
  for (const r of out) {
    if (!categories[r.category]) categories[r.category] = []
    categories[r.category].push(r)
  }

  // Qui a cherché quoi, quand (Olivier 30/11/2026) : visible dans Réglages > Journal.
  await import('@/lib/recherche/journal').then(m => m.noterRecherche((session.user as any)?.id, qRaw, catsParam || 'mission', out.length)).catch(() => {})

  return NextResponse.json({
    query: qRaw,
    total: out.length,
    categories,
  })
}
