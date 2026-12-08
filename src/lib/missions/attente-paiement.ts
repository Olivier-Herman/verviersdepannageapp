// Relivraison en attente du paiement du client (Olivier 08/12/2026, 1VJF340 / 10242856 : « on attend le paiement pour
// autoriser la relivraison mais elle est déjà dans le dispatch en attente d'attribution »).
//
// La fiche de relivraison existe (le groupe se facture avec le dossier) mais reste hors de « à attribuer » : pas
// d'attribution, pas de prise par un chauffeur, pas de proposition au marché. Elle repart toute seule quand la facture
// qui la porte est soldée (lib/facturation/paiements.ts), ou à la main au dispatch (« Paiement reçu »).
import type { createAdminClient } from '@/lib/supabase'

type Sb = ReturnType<typeof createAdminClient>

export const MSG_ATTENTE_PAIEMENT = 'Relivraison en attente du paiement du client : clique d’abord sur « Paiement reçu » pour pouvoir l’attribuer.'

const log = (sb: Sb, missionId: string, actorId: string | null, action: string, notes: string, metadata: any = {}) =>
  sb.from('mission_logs').insert({ mission_id: missionId, actor_id: actorId, action, notes, metadata }).then(() => {}, () => {})

/** Met la relivraison en attente du paiement. Seulement une fiche pas encore attribuée. */
export async function mettreEnAttentePaiement(sb: Sb, missionId: string, actor: { id: string | null; name: string }) {
  const { data: m } = await sb.from('incoming_missions').select('id, status, assigned_to, attente_paiement_at, paid_at, payment_state_odoo').eq('id', missionId).maybeSingle()
  if (!m) throw new Error('Mission introuvable.')
  // Une facture déjà soldée ne repasserait jamais par la levée automatique : rien à attendre.
  if ((m as any).paid_at || ['paid', 'in_payment'].includes(String((m as any).payment_state_odoo || ''))) throw new Error('La facture de cette relivraison est déjà payée : rien à attendre.')
  if ((m as any).attente_paiement_at) return { already: true }
  if (!['new', 'dispatching'].includes(String((m as any).status)) || (m as any).assigned_to)
    throw new Error('La mission est déjà attribuée : retire d’abord le chauffeur.')
  const now = new Date().toISOString()
  const { error } = await sb.from('incoming_missions').update({ attente_paiement_at: now, attente_paiement_par: actor.id, updated_at: now }).eq('id', missionId).is('assigned_to', null)
  if (error) throw new Error(error.message)
  await log(sb, missionId, actor.id, 'attente_paiement', `${actor.name} · relivraison en attente du paiement du client — pas d’attribution avant le paiement`)
  return { ok: true }
}

/** Lève l'attente : la relivraison repasse dans « à attribuer ». `via` = qui l'a levée. */
export async function leverAttentePaiement(sb: Sb, missionId: string, actor: { id: string | null; name: string }, via: 'manuel' | 'facture', facture?: string | null) {
  const { data: m } = await sb.from('incoming_missions').select('id, vehicle_plate, mission_number, attente_paiement_at, destination_address').eq('id', missionId).maybeSingle()
  if (!m || !(m as any).attente_paiement_at) return { already: true }
  const now = new Date().toISOString()
  const { data: ok } = await sb.from('incoming_missions').update({ attente_paiement_at: null, attente_paiement_par: null, updated_at: now })
    .eq('id', missionId).not('attente_paiement_at', 'is', null).select('id').maybeSingle()
  if (!ok) return { already: true }
  const quoi = via === 'facture' ? `facture ${facture || ''} soldée`.replace('  ', ' ') : `paiement confirmé par ${actor.name}`
  await log(sb, missionId, actor.id, 'attente_paiement_levee', `Paiement reçu (${quoi}) — relivraison à attribuer`, { via, facture: facture || null })
  try {
    const { sendNotificationToRoles } = await import('@/lib/notifications/send')
    await sendNotificationToRoles(['dispatcher', 'admin', 'superadmin'], 'rel_paiement_recu', {
      title: `💶 Paiement reçu — relivraison ${(m as any).vehicle_plate || ''} à attribuer`.trim(),
      body: `${quoi.charAt(0).toUpperCase() + quoi.slice(1)}. ${(m as any).destination_address ? `Livrer à ${(m as any).destination_address}.` : ''}`.trim(),
      mission_id: missionId, action_url: `/dispatch/${missionId}?assign=1`,
    })
  } catch {}
  return { ok: true }
}
