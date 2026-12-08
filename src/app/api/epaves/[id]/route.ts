// GET  /api/epaves/[id] — dossier, photos et état de la décision « Épave à décider ».
// POST /api/epaves/[id] { choix: 'cpr' | 'axel' } — décide ; le premier qui choisit décide ; l'étiquette sort au parc.
// Olivier 04/12/2026.
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { deciderEpave, photosDossier, vehiculeTexte, LIBELLE_CHOIX, type ChoixEpave } from '@/lib/epaves/decision'
import { nightsBetween } from '@/lib/parc/nights'
import { accesEpaves } from '../acces'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const a = await accesEpaves()
  if (!a.ok) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 })
  const sb = createAdminClient()
  const { data: m } = await sb.from('incoming_missions').select('*').eq('id', params.id).maybeSingle()
  if (!m) return NextResponse.json({ error: 'Fiche introuvable' }, { status: 404 })
  const racineId = (m as any).dossier_leg && (m as any).parent_mission_id ? (m as any).parent_mission_id : m.id
  const { data: r } = racineId !== m.id ? await sb.from('incoming_missions').select('*').eq('id', racineId).maybeSingle() : { data: m }
  const racine: any = r || m
  const ids = [m.epave_demande_by, m.epave_decision_by].filter(Boolean)
  const { data: us } = ids.length ? await sb.from('users').select('id, name').in('id', ids) : { data: [] as any[] }
  const nom = (id: string | null) => (id && (us || []).find((u: any) => u.id === id)?.name) || null
  const entree = racine.parked_at || racine.parc_entry_at || racine.created_at
  const sortie = racine.parc_exit_at || null
  let nuits: number | null = null
  try { nuits = entree ? nightsBetween(new Date(entree), sortie ? new Date(sortie) : new Date()) : null } catch { nuits = null }
  const ab = (m as any).abandon_data || null
  return NextResponse.json({
    id: m.id, mission_number: racine.mission_number ?? m.mission_number, vehicule: vehiculeTexte(m),
    vehicle: { brand: ab?.vehicle?.brand || m.vehicle_brand, model: ab?.vehicle?.model || m.vehicle_model, plate: ab?.vehicle?.plate || m.vehicle_plate, vin: ab?.vehicle?.vin || m.vehicle_vin, color: racine.vehicle_color || null },
    dossier: {
      source: racine.source, type: racine.mission_type, dossier_number: racine.dossier_number, statut: racine.status,
      entree_at: entree, sortie_at: sortie, nuits, zone: racine.parc_zone_key, lieu: racine.incident_address,
      remarques: racine.remarks_general || null,
    },
    abandon: ab ? { at: (m as any).abandon_at, nom: [ab.first_name, ab.last_name].filter(Boolean).join(' '), gardiennage_remis: !!ab.waive_storage, doc_url: `/api/missions/${m.id}/abandon-doc` } : null,
    demande: m.epave_demande_at ? { at: m.epave_demande_at, par: nom(m.epave_demande_by), origine: m.epave_origine, rappel_at: m.epave_rappel_at, relais_at: m.epave_relais_at, alerte_at: m.epave_alerte_at } : null,
    decision: m.epave_decision ? { choix: m.epave_decision, libelle: LIBELLE_CHOIX[m.epave_decision as ChoixEpave], at: m.epave_decision_at, par: nom(m.epave_decision_by) } : null,
    photos: await photosDossier(sb, m),
  })
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const a = await accesEpaves()
  if (!a.ok) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const choix = body?.choix
  if (choix !== 'cpr' && choix !== 'axel') return NextResponse.json({ error: 'Choix attendu : CPR ou Axel' }, { status: 400 })
  const sb = createAdminClient()
  const { data: u } = a.email ? await sb.from('users').select('id, name').eq('email', a.email).maybeSingle() : { data: null }
  const r = await deciderEpave(sb, params.id, choix, { id: (u as any)?.id || a.id, name: (u as any)?.name || a.name || null })
  if (r.deja) return NextResponse.json({ error: `Déjà décidé : ${LIBELLE_CHOIX[r.deja.decision]}${r.deja.par ? ` par ${r.deja.par}` : ''}`, deja: r.deja }, { status: 409 })
  if (!r.ok) return NextResponse.json({ error: r.erreur || 'Décision impossible' }, { status: 400 })
  return NextResponse.json({ ok: true, etiquette: r.etiquette })
}
