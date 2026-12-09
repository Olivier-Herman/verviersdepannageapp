// src/lib/domaine/remises-a-rattacher.ts — remises du Domaine (registre « Dates IN ») restées sans fiche, SAUF celles dont
// le véhicule a depuis été vendu et enlevé (registre « Ventes d'épaves », date de sortie connue). Partagé par la liste et
// le compteur de l'onglet « Remises » (Olivier 09/12/2026 : 26 lignes sur 33 étaient des véhicules déjà partis).
export async function remisesARattacher(sb: any): Promise<any[]> {
  const [{ data: lignes, error }, { data: ventes }] = await Promise.all([
    sb.from('domaine_dates_in').select('id, received_at, remise_date, brand, model, vin, vin_tail, pv_remise_name, outcome')
      .is('matched_mission_id', null).in('outcome', ['no_match', 'ambiguous']).order('remise_date', { ascending: false }).limit(500),
    sb.from('domaine_ventes_epaves').select('vin, vin_tail').not('sortie_reelle_date', 'is', null),
  ])
  if (error) throw new Error(error.message)
  const N = (v: any) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const fin = (x: any) => N(x.vin_tail || String(x.vin || '').slice(-5))
  const vins = new Set((ventes || []).map((v: any) => N(v.vin)).filter(Boolean))
  const fins = new Set((ventes || []).map(fin).filter(Boolean))
  return (lignes || []).filter((l: any) => !(N(l.vin) && vins.has(N(l.vin))) && !fins.has(fin(l)))
}
