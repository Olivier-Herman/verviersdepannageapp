// src/app/api/missions/[id]/scratch/route.ts
//
// POST /api/missions/[id]/scratch { reason? }
//
// Olivier 2026-06-08 : passe un vehicule en epave / scratch cote VD Soft.
//   - status -> 'completed' (sortie du parc)
//   - parc_zone_key/row/slot -> null (libere la position)
//   - completed_at = now
//   - mission_logs action='scratched' pour traceabilite
//
// Optionnel : si odoo_helpdesk_id existe, on tente aussi de pousser
// vers Odoo state_id=24 (Scratch) en best-effort. Si Odoo KO, le
// changement reste valide cote VD Soft.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { scratchMission }    from '@/lib/missions/scratch'
import { demanderDecisionEpave, LIBELLE_CHOIX } from '@/lib/epaves/decision'

export const dynamic = 'force-dynamic'

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const user = session.user as any
  const role = user.role || ''
  const modules: string[] = user.modules || []
  if (!modules.includes('fourriere') && !['admin', 'superadmin'].includes(role)) {
    return NextResponse.json({ error: 'Forbidden : module fourriere requis' }, { status: 403 })
  }

  const body = await req.json().catch(() => ({}))
  const reason = String(body.reason || '').trim() || null

  const sb = createAdminClient()
  const { data: actor } = await sb.from('users').select('id').eq('email', user.email).maybeSingle()

  // Épave à décider (Olivier 04/12/2026) : au parc, « Mettre en épave » ne sort plus le véhicule. Axel décide CPR ou
  // Axel, l'étiquette sort au parc, et le véhicule reste « Épave en attente » jusqu'à « Parti chez … » (partir: true).
  const { data: cur } = await sb.from('incoming_missions').select('status, epave_demande_at, epave_decision').eq('id', params.id).maybeSingle()
  if (!cur) return NextResponse.json({ error: 'Fiche introuvable' }, { status: 404 })
  const decision = (cur as any).epave_decision as 'cpr' | 'axel' | null
  if ((cur as any).status === 'parked' && !decision) {
    if (body.partir) return NextResponse.json({ error: 'Pas encore de décision CPR ou Axel : le véhicule ne peut pas encore partir.' }, { status: 409 })
    const d = await demanderDecisionEpave(sb, params.id, actor?.id || null, 'epave')
    if (!d.ok) return NextResponse.json({ error: d.erreur || 'Demande impossible' }, { status: 500 })
    return NextResponse.json({
      ok: true, en_attente: true, mission_id: params.id,
      message: d.deja ? 'Déjà en attente de la décision CPR ou Axel.' : 'Demande envoyée à Axel. Le véhicule reste au parc en « Épave en attente » ; l’étiquette sortira dès sa décision.',
    })
  }

  const r = await scratchMission(sb, params.id, actor?.id || null, reason || (decision ? `parti chez ${LIBELLE_CHOIX[decision]}` : null))
  if (!r.ok) return NextResponse.json({ error: r.error, ...(r.exit_control_blocked ? { exit_control_blocked: true } : {}) }, { status: r.status })
  const { mission, odooUpdated, odooError } = r
  // Véhicule déjà hors du parc : la décision est demandée pour le suivi, sans étiquette.
  if (!decision) await demanderDecisionEpave(sb, params.id, actor?.id || null, 'parti').catch(() => {})

  return NextResponse.json({
    ok: true,
    mission_id: params.id,
    mission_number: mission.mission_number,
    odoo_updated: odooUpdated,
    odoo_error:   odooError,
    message: `Véhicule ${mission.vehicle_plate || '#' + mission.mission_number} mis en épave${odooUpdated ? ' (Odoo synced)' : ''}`,
  })
}
