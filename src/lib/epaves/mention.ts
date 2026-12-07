// Mention « Abandon / Épave · CPR ou Axel » du dossier (Olivier 07/12/2026 : « lorsqu'un véhicule est hors du parc et
// abandonné, une mention visible avec Abandon et CPR ou AXEL »). Bandeau à part, sous le bandeau principal, qui reste intact.
import { LIBELLE_CHOIX, type ChoixEpave } from './decision'

export interface MentionEpave {
  missionId: string
  genre: 'abandon' | 'epave'
  /** null : pas encore choisi (en attente) ou abandon d'avant la demande de décision (ancien). */
  choix: ChoixEpave | null
  libelleChoix: string | null
  enAttente: boolean
  abandonNom: string | null
  abandonAt: string | null
  demandeAt: string | null
  decisionAt: string | null
  decisionPar: string | null
}

/** Lit la mention sur les fiches du dossier : la plus récente demande, sinon le plus récent abandon signé. */
export async function lireMentionEpave(sb: any, ids: string[]): Promise<MentionEpave | null> {
  if (!ids.length) return null
  const { data } = await sb.from('incoming_missions')
    .select('id, abandon_at, abandon_data, epave_demande_at, epave_origine, epave_decision, epave_decision_at, epave_decision_by')
    .in('id', ids)
    .or('abandon_at.not.is.null,epave_demande_at.not.is.null')
  const rows = (data || []) as any[]
  if (!rows.length) return null
  const quand = (r: any) => String(r.epave_demande_at || r.abandon_at || '')
  const m = rows.sort((a, b) => quand(b).localeCompare(quand(a)))[0]
  let decisionPar: string | null = null
  if (m.epave_decision_by) {
    const { data: u } = await sb.from('users').select('name, email').eq('id', m.epave_decision_by).maybeSingle()
    decisionPar = u?.name || u?.email || null
  }
  const ab = m.abandon_data || null
  const choix = (m.epave_decision || null) as ChoixEpave | null
  return {
    missionId: m.id,
    genre: m.abandon_at || m.epave_origine === 'abandon' ? 'abandon' : 'epave',
    choix,
    libelleChoix: choix ? LIBELLE_CHOIX[choix] : null,
    enAttente: !!m.epave_demande_at && !choix,
    abandonNom: ab ? [ab.first_name, ab.last_name].filter(Boolean).join(' ') || null : null,
    abandonAt: m.abandon_at || null,
    demandeAt: m.epave_demande_at || null,
    decisionAt: m.epave_decision_at || null,
    decisionPar,
  }
}
