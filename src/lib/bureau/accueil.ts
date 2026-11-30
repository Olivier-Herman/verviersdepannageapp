// Accueil du bureau revu (Olivier 29/11/2026, maquette LBVfTqq1NZH3jJXQGMu99c) : ce qui attend, ce qui roule, les chiffres
// des espaces. Lecture seule.
import { createAdminClient } from '@/lib/supabase'
import { etatSortie } from '@/lib/parc/etat-sortie'
import type { AccueilBureau, MissionRoute } from './accueil-types'
export type { AccueilBureau, MissionRoute } from './accueil-types'


const ACTIFS = ['new', 'dispatching', 'assigned', 'accepted', 'in_progress', 'delivering']

export async function lireAccueilBureau(): Promise<AccueilBureau> {
  const sb = createAdminClient()
  const [{ data: actives }, { data: parc }, { count: aFacturer }, { data: cat }] = await Promise.all([
    sb.from('incoming_missions')
      .select('id, status, source, vehicle_plate, vehicle_brand, vehicle_model, incident_city, incident_type, assigned_to, assigned_at, accepted_at, on_way_at, on_site_at, loaded_at, received_at')
      .in('status', ACTIFS).eq('dossier_leg', false).order('received_at', { ascending: false }).limit(60),
    sb.from('incoming_missions')
      .select('source, saisie_motif_code, police_blocked, police_levee_saisie_ok, levee_saisie_at, levee_saisie_date, levee_saisie_type, snc_scenario')
      .eq('status', 'parked').eq('dossier_leg', false).limit(2000),
    sb.from('incoming_missions').select('id', { count: 'exact', head: true }).eq('status', 'to_invoice').eq('dossier_leg', false),
    sb.from('mission_source_catalog').select('key, label, display_color'),
  ])
  const ids = Array.from(new Set(((actives || []) as any[]).map(m => m.assigned_to).filter(Boolean)))
  const { data: us } = ids.length ? await sb.from('users').select('id, name').in('id', ids) : { data: [] }
  const nom = (id: string | null) => (id && ((us || []) as any[]).find(u => u.id === id)?.name) || null
  const src = (k: string) => ((cat || []) as any[]).find(c => c.key === k)

  const enRoute: MissionRoute[] = []
  const aAttribuer: AccueilBureau['aAttribuer'] = []
  // Sans chauffeur : seulement les dernières 24 h (les vieilles fiches restées sans chauffeur ne sont pas « à traiter maintenant »).
  const depuis24h = Date.now() - 24 * 3600 * 1000
  for (const m of (actives || []) as any[]) {
    const s = src(m.source)
    const vehicule = [m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ') || null
    if (!m.assigned_to) {
      if (!m.received_at || Date.parse(m.received_at) < depuis24h) continue
      aAttribuer.push({ id: m.id, titre: `${m.incident_type ? String(m.incident_type) : 'Mission'}${m.incident_city ? ` · ${m.incident_city}` : ''}`, detail: [s?.label || m.source, m.vehicle_plate, vehicule].filter(Boolean).join(' · ') })
      continue
    }
    const etape = m.status === 'delivering' ? 5 : m.loaded_at ? 4 : m.on_site_at ? 3 : m.on_way_at ? 2 : m.accepted_at ? 1 : 0
    enRoute.push({ id: m.id, plaque: m.vehicle_plate, vehicule, ville: m.incident_city, chauffeur: nom(m.assigned_to), source: s?.label || m.source, couleur: s?.display_color || null, etape, depuis: m.assigned_at || m.received_at })
  }
  // « À facturer » = le chiffre de l'onglet À facturer (dossiers hors Touring, même cache que la pastille du menu), et non
  // plus les fiches brutes : l'accueil disait 71 là où l'onglet disait 9 (vérification du bureau revu, 30/11/2026).
  const { readTodoCount } = await import('@/lib/dossier/todo-count')
  const todo = await readTodoCount(sb).catch(() => null)
  let retenus = 0, libres = 0
  for (const v of (parc || []) as any[]) etatSortie(v).etat === 'retenu' ? retenus++ : libres++
  return { enRoute, aAttribuer: aAttribuer.slice(0, 6), retenus, libres, aFacturer: todo ? todo.count : (aFacturer || 0), aAttribuerNb: aAttribuer.length }
}
