// src/lib/documents/etat-chauffeurs.ts
//
// État des documents de chaque chauffeur, pour le Dispatch (Olivier 11/12/2026 : « on ne bloque pas l'app au
// chauffeur, on indique juste au dispatch »). Niveaux, du plus grave au plus léger :
//  - probleme : un document périmé, ou « pas de carte de conducteur » déclaré ;
//  - m1 / m3 / m6 : une échéance dans le mois, les 3 mois, les 6 mois. La carte de conducteur ne compte qu'à
//    2 mois : on ne peut pas la recommander tant que l'ancienne vaut encore plus de 2 mois (Olivier 11/12/2026) ;
//  - a_completer : documents pas encore enregistrés dans l'app ;
//  - ok.

import { createAdminClient } from '@/lib/supabase'
import { DOCUMENTS_REQUIS } from '@/lib/obligations/ouverture'

export type Niveau = 'probleme' | 'm1' | 'm3' | 'm6' | 'a_completer' | 'ok'
export interface DetailDocument { type: string; libelle: string; etat: 'perime' | 'absent' | 'manquant' | 'echeance'; date: string | null; jours: number | null }
export interface EtatDocuments { niveau: Niveau; details: DetailDocument[] }

export const LIBELLES_DOCUMENTS: Record<string, string> = {
  id_card: "Carte d'identité", driving_license: 'Permis', medical: 'Sélection médicale', cap: 'CAP (code 95)', driver_card: 'Carte de conducteur',
}
const ORDRE: Niveau[] = ['probleme', 'm1', 'm3', 'm6', 'a_completer', 'ok']
/** Premier signal, en jours avant l'échéance. */
export const PREMIER_SIGNAL_JOURS: Record<string, number> = { driver_card: 60 }
const signal = (t: string) => PREMIER_SIGNAL_JOURS[t] ?? 180

/** Tous les chauffeurs actifs, ou seulement ceux demandés. */
export async function etatDocumentsChauffeurs(seulement?: string[]): Promise<Record<string, EtatDocuments>> {
  const sb = createAdminClient()
  let q = sb.from('users').select('id, role, roles').eq('active', true).or('role.eq.driver,roles.ov.{driver,chauffeur}')
  if (seulement) q = q.in('id', seulement)
  const { data: users } = await q
  const ids = (users || []).map((u: any) => u.id)
  if (!ids.length) return {}
  const { data: docs } = await sb.from('driver_documents').select('user_id, doc_type, expires_at, absent').in('user_id', ids)
  const aujourdhui = new Date(); aujourdhui.setUTCHours(0, 0, 0, 0)
  const out: Record<string, EtatDocuments> = {}
  for (const id of ids) {
    const siens = (docs || []).filter((d: any) => d.user_id === id)
    const details: DetailDocument[] = []
    let niveau: Niveau = 'ok'
    const pire = (n: Niveau) => { if (ORDRE.indexOf(n) < ORDRE.indexOf(niveau)) niveau = n }
    for (const t of DOCUMENTS_REQUIS) {
      const d: any = siens.find((x: any) => x.doc_type === t)
      const libelle = LIBELLES_DOCUMENTS[t]
      if (d?.absent) { details.push({ type: t, libelle, etat: 'absent', date: null, jours: null }); pire('probleme'); continue }
      if (!d?.expires_at) { details.push({ type: t, libelle, etat: 'manquant', date: null, jours: null }); pire('a_completer'); continue }
      const jours = Math.ceil((new Date(`${d.expires_at}T00:00:00Z`).getTime() - aujourdhui.getTime()) / 86400_000)
      if (jours < 0) { details.push({ type: t, libelle, etat: 'perime', date: d.expires_at, jours }); pire('probleme') }
      else if (jours <= signal(t)) { details.push({ type: t, libelle, etat: 'echeance', date: d.expires_at, jours }); pire(jours <= 30 ? 'm1' : jours <= 90 ? 'm3' : 'm6') }
    }
    out[id] = { niveau, details }
  }
  return out
}
