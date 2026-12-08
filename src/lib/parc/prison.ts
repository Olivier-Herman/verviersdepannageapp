// Parc « prison » du bureau revu (Olivier 29/11/2026, « J'aime bien ce que tu as proposé comme visuel parc dans le mode
// vice ») : une cellule par véhicule, rouge s'il est retenu, verte s'il peut sortir (règle unique etat-sortie.ts),
// la raison, la place, les nuits, une remarque du bureau, l'argent à encaisser. Lecture seule.
import { createAdminClient } from '@/lib/supabase'
import { etatSortie } from '@/lib/parc/etat-sortie'
import { nightsBetween } from '@/lib/parc/nights'
import { assistancePartnerIds } from '@/lib/restitution/server'
import type { CelluleParc } from './prison-types'
export type { CelluleParc } from './prison-types'

export async function lireParcPrison(): Promise<CelluleParc[]> {
  const sb = createAdminClient()
  const [{ data: rows }, { data: cat }] = await Promise.all([
    sb.from('incoming_missions')
      .select('id, mission_number, vehicle_plate, vehicle_brand, vehicle_model, source, saisie_motif_code, police_blocked, police_levee_saisie_ok, levee_saisie_at, levee_saisie_date, levee_saisie_type, snc_scenario, parc_zone_key, parc_row_number, parc_slot_index, zone_t_at, parked_at, received_at, paid_at, amount_to_collect, payment_collected_at, billed_to_id, invoice_number, levee_saisie_payer')
      .eq('status', 'parked').eq('dossier_leg', false).order('parked_at', { ascending: false }).limit(2000),
    sb.from('mission_source_catalog').select('key, label'),
  ])
  const liste = (rows || []) as any[]
  const ids = liste.map(r => r.id)
  // Remarques écrites par une personne (pas les notes automatiques, qui commencent par un pictogramme).
  const remarques = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 300) {
    const lot = ids.slice(i, i + 300)
    const [{ data: a }, { data: b }] = await Promise.all([
      sb.from('mission_remarks').select('mission_id, text, created_at').in('mission_id', lot).not('created_by', 'is', null).order('created_at', { ascending: false }),
      sb.from('mission_billing_remarks').select('mission_id, text, created_at').in('mission_id', lot).not('created_by', 'is', null).order('created_at', { ascending: false }),
    ])
    for (const r of [...(a || []), ...(b || [])] as any[]) {
      const t = String(r.text || '').trim()
      if (!t || /^\s*\p{Extended_Pictographic}/u.test(t) || remarques.has(r.mission_id)) continue
      remarques.set(r.mission_id, t)
    }
  }
  const assistances = await assistancePartnerIds(sb).catch(() => new Set<number>())
  const label = (k: string) => ((cat || []) as any[]).find(c => c.key === k)?.label || k
  return liste.map(r => {
    const e = etatSortie(r)
    const place = r.zone_t_at ? 'T' : [r.parc_zone_key, r.parc_row_number, r.parc_slot_index].filter(v => v !== null && v !== undefined && v !== '').join('·') || null
    const raison = e.etat === 'retenu'
      ? e.manque.map(c => c.id === 'levee' ? (c.detail.startsWith('Pas de levée') ? 'Saisie, pas de levée' : 'Levée temporaire') : c.id === 'blocage' ? 'Bloqué par la police' : c.id === 'snc' ? 'Scénario Siabis à choisir' : 'Contrôle de sortie incomplet').join(' · ')
      : r.zone_t_at ? 'Chez le garagiste (zone T)' : label(r.source)
    // Argent à encaisser (vérification du 30/11/2026, 2KDP632 « peut sortir » sans montant alors que le dossier attend
    // 1 044,92 €) : montant connu de la fiche, sinon tout véhicule que le propriétaire paie lui-même (accident police, mal
    // garée, AVP, saisie levée à charge du client) et qu'aucune assistance ne prend en charge. Le montant exact se lit
    // dans le dossier (calcul du tarif trop lourd pour 300 véhicules à l'ouverture de la Prison).
    const nonPaye = !r.paid_at && !r.payment_collected_at && !r.invoice_number
    const proprietairePaie = ['police_accident', 'police_mg', 'police_avp'].includes(String(r.source || ''))
      || (String(r.source || '') === 'police_saisie' && r.levee_saisie_payer === 'client')
    const parAssistance = !!r.billed_to_id && assistances.has(Number(r.billed_to_id))
    const montantFiche = Number(r.amount_to_collect || 0) > 0.005
    const du = nonPaye && (montantFiche || (proprietairePaie && !parAssistance))
    return {
      id: r.id, plaque: r.vehicle_plate || null, nom: [r.vehicle_brand, r.vehicle_model].filter(Boolean).join(' ') || 'Véhicule',
      etat: e.etat, raison, source: label(r.source), place, nuits: nightsBetween(r.parked_at || r.received_at),
      remarque: remarques.get(r.id) || null, du, montant: du && montantFiche ? Number(r.amount_to_collect) : null,
    }
  })
}
