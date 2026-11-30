// src/app/api/search/avancee/route.ts
//
// Recherche approfondie (Olivier 30/11/2026 : « faire de la recherche approfondie sur plusieurs champs, ex. marque +
// période, marque + rue »). Chaque champ rempli s'ajoute aux autres (ET) ; un champ vide ne filtre rien.
//   marque, modele, plaque, vin, lieu (adresse d'intervention, commune, destination, relivraison, adresse du client),
//   personne (client, assisté, client d'origine, téléphone), police (policier, zone, n° de PV), dossier (n° de dossier,
//   n° de mission), texte (remarques), source, type, etat, du, au (date d'intervention, sinon de réception), q (texte
//   de la barre du haut, cherché dans les champs principaux).
// Réponse au format de /api/search (catégorie « mission ») pour réutiliser les cartes de l'écran Recherche.

import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { getMissionTypeLabel } from '@/lib/missions/mission-types'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const LIMITE = 200
const COLS = 'id, mission_number, external_id, dossier_number, vehicle_plate, vehicle_vin, vehicle_brand, vehicle_model, client_name, assisted_name, officer_name, police_pv_number, incident_address, incident_city, destination_address, source, status, mission_type, intervention_date, received_at, archived_at, no_charge_at, no_charge_reason, invoice_method, invoice_number, parc_zone_key'

/** Familles de types : les valeurs réelles en base (REM+REL compte comme remorquage et comme relivraison). */
const TYPES: Record<string, string[]> = {
  remorquage: ['remorquage', 'REM', 'REM+REL'],
  depannage: ['depannage'],
  relivraison: ['relivraison', 'REL', 'REM+REL'],
  trajet_vide: ['trajet_vide'],
  transport: ['transport'],
  gardiennage: ['assistance', 'saisie', 'siabis', 'fourriere'],
  autre: ['autre'],
}
const ETATS: Record<string, string[]> = {
  parc: ['parked'],
  gardiennage: ['gardiennage'],
  en_cours: ['new', 'dispatching', 'assigned', 'in_progress', 'delivering', 'unlocated'],
  terminees: ['completed', 'to_invoice'],
  annulees: ['cancelled'],
}
const VISIBLES = ['parked', 'gardiennage', 'new', 'dispatching', 'assigned', 'in_progress', 'delivering', 'unlocated', 'completed', 'to_invoice']

/** Échappe un texte pour un filtre « ilike » de PostgREST (virgules et parenthèses cassent un .or()). */
const like = (s: string) => `%${s.replace(/[%_]/g, ' ').replace(/[,()]/g, ' ').trim().replace(/\s+/g, '%')}%`
const fmtJour = (iso: string | null) => { try { return iso ? new Date(iso).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric' }) : '' } catch { return '' } }

export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const p = new URL(req.url).searchParams
  const v = (k: string) => (p.get(k) || '').trim().slice(0, 120)

  const sb = createAdminClient()
  let q = sb.from('incoming_missions').select(COLS).eq('dossier_leg', false)
  let criteres = 0
  const champ = (val: string, cols: string[]) => {
    if (val.length < 2) return
    criteres++
    q = cols.length === 1 ? q.ilike(cols[0], like(val)) : q.or(cols.map(c => `${c}.ilike.${like(val)}`).join(','))
  }
  // Texte de la barre du haut, combiné aux champs (module unique, Olivier 30/11/2026) : cherché dans les champs principaux.
  const libre = v('q')
  if (libre.length >= 2) {
    criteres++
    const pl = libre.toUpperCase().replace(/[^A-Z0-9]/g, '')
    const ors = ['vehicle_brand', 'vehicle_model', 'client_name', 'assisted_name', 'incident_address', 'incident_city', 'destination_address', 'dossier_number', 'external_id', 'officer_name', 'police_pv_number', 'remarks_general'].map(c => `${c}.ilike.${like(libre)}`)
    if (pl.length >= 2) ors.push(`vehicle_plate.ilike.%${pl.split('').join('%')}%`, `vehicle_vin.ilike.%${pl}%`)
    if (/^\d{3,}$/.test(libre)) ors.push(`mission_number.eq.${Number(libre)}`)
    q = q.or(ors.join(','))
  }
  champ(v('marque'), ['vehicle_brand'])
  champ(v('modele'), ['vehicle_model'])
  // Plaque et châssis : sans tirets ni espaces (1-SVC-136 = 1SVC136) ; le tiret est aussi admis entre les caractères.
  const plaque = v('plaque').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (plaque.length >= 2) { criteres++; q = q.ilike('vehicle_plate', `%${plaque.split('').join('%')}%`) }
  const vin = v('vin').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (vin.length >= 3) { criteres++; q = q.ilike('vehicle_vin', `%${vin}%`) }
  champ(v('lieu'), ['incident_address', 'incident_city', 'destination_address', 'redelivery_address', 'client_address'])
  champ(v('personne'), ['client_name', 'assisted_name', 'origin_client_name', 'client_phone', 'assisted_phone'])
  champ(v('police'), ['officer_name', 'police_zone', 'police_pv_number'])
  champ(v('texte'), ['remarks_general', 'remarks_billing'])
  const dossier = v('dossier')
  if (dossier.length >= 2) {
    criteres++
    q = /^\d{3,}$/.test(dossier)
      ? q.or(`mission_number.eq.${Number(dossier)},dossier_number.ilike.${like(dossier)},external_id.ilike.${like(dossier)}`)
      : q.or(`dossier_number.ilike.${like(dossier)},external_id.ilike.${like(dossier)}`)
  }
  const sources = v('source').split(',').map(s => s.trim()).filter(s => /^[a-z0-9_]+$/i.test(s))
  if (sources.length) { criteres++; q = q.in('source', sources) }
  const types = TYPES[v('type')]
  if (types) { criteres++; q = q.in('mission_type', types) }
  const etats = ETATS[v('etat')]
  q = q.in('status', etats || VISIBLES)
  if (etats) criteres++
  // Période : date d'intervention, sinon date de réception (fiches sans intervention datée).
  const du = /^\d{4}-\d{2}-\d{2}$/.test(v('du')) ? v('du') : ''
  const au = /^\d{4}-\d{2}-\d{2}$/.test(v('au')) ? v('au') : ''
  if (du || au) {
    criteres++
    const debut = du ? `${du}T00:00:00` : '2000-01-01T00:00:00'
    const fin = au ? `${au}T23:59:59` : '2100-01-01T00:00:00'
    q = q.or(`and(intervention_date.gte.${debut},intervention_date.lte.${fin}),and(intervention_date.is.null,received_at.gte.${debut},received_at.lte.${fin})`)
  }
  if (!criteres) return NextResponse.json({ results: [], categories: {}, total: 0, plafond: false, criteres: 0 })

  // Non-superadmin : pas les fiches « source inconnue » (comme la recherche simple).
  if ((session.user as any)?.role !== 'superadmin') q = q.neq('source', 'unknown')
  const { data, error } = await q.order('received_at', { ascending: false }).limit(LIMITE + 1)
  if (error) return NextResponse.json({ error: 'La recherche a échoué, réessayez.' }, { status: 500 })

  const rows = (data || []).slice(0, LIMITE)
  const results = rows.map((m: any) => {
    const veh = [m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ')
    const extras: string[] = []
    if (m.status === 'parked') extras.push(`🅿 au parc${m.parc_zone_key ? ` · zone ${m.parc_zone_key}` : ''}`)
    if (m.archived_at) extras.push('🗄 Archivée')
    if (m.no_charge_at) extras.push(`🚫 Sans frais${m.no_charge_reason ? ' — ' + m.no_charge_reason : ''}`)
    else if (m.invoice_number) extras.push(`🧾 ${m.invoice_number}`)
    const typeLbl = m.mission_type ? getMissionTypeLabel(m.mission_type, 'long') : ''
    return {
      category: 'mission',
      id: m.id,
      title: `${m.mission_number != null ? `#${m.mission_number}` : (m.external_id || m.dossier_number || m.id.slice(0, 8))} · ${m.vehicle_plate || '—'}${veh ? ` · ${veh}` : ''}`,
      subtitle: [m.client_name || m.assisted_name, m.officer_name ? `🚔 ${m.officer_name}` : null, m.incident_address || m.incident_city].filter(Boolean).join(' · '),
      meta: [m.source, typeLbl, fmtJour(m.intervention_date || m.received_at), ...extras].filter(Boolean).join(' · '),
      href: `/dispatch/${m.id}?collapsed=1`,
    }
  })
  return NextResponse.json({ results, categories: results.length ? { mission: results } : {}, total: results.length, plafond: (data || []).length > LIMITE, criteres })
}
