// GET /api/epaves — épaves à décider (CPR ou Axel) et décisions des 30 derniers jours. Olivier 04/12/2026.
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { vehiculeTexte } from '@/lib/epaves/decision'
import { accesEpaves } from './acces'

export const dynamic = 'force-dynamic'

export async function GET() {
  const a = await accesEpaves()
  if (!a.ok) return NextResponse.json({ error: 'Accès refusé' }, { status: 403 })
  const sb = createAdminClient()
  const depuis = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const cols = 'id, mission_number, vehicle_plate, vehicle_brand, vehicle_model, abandon_at, abandon_data, epave_demande_at, epave_origine, epave_decision, epave_decision_at, epave_decision_by, epave_rappel_at, epave_relais_at, epave_alerte_at'
  const [{ data: attente, error: e1 }, { data: decidees, error: e2 }] = await Promise.all([
    sb.from('incoming_missions').select(cols).not('epave_demande_at', 'is', null).is('epave_decision', null).order('epave_demande_at'),
    sb.from('incoming_missions').select(cols).gte('epave_decision_at', depuis).order('epave_decision_at', { ascending: false }).limit(100),
  ])
  if (e1 || e2) return NextResponse.json({ error: (e1 || e2)!.message }, { status: 500 })
  const ids = Array.from(new Set((decidees || []).map((m: any) => m.epave_decision_by).filter(Boolean)))
  const { data: us } = ids.length ? await sb.from('users').select('id, name').in('id', ids) : { data: [] as any[] }
  const nom = new Map((us || []).map((u: any) => [u.id, u.name]))
  const ligne = (m: any) => ({
    id: m.id, mission_number: m.mission_number, vehicule: vehiculeTexte(m), abandon: !!m.abandon_at,
    demande_at: m.epave_demande_at, origine: m.epave_origine, decision: m.epave_decision, decision_at: m.epave_decision_at,
    decision_par: m.epave_decision_by ? nom.get(m.epave_decision_by) || null : null,
    rappel_at: m.epave_rappel_at, relais_at: m.epave_relais_at, alerte_at: m.epave_alerte_at,
  })
  return NextResponse.json({ attente: (attente || []).map(ligne), decidees: (decidees || []).map(ligne) })
}
