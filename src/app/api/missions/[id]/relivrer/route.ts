// src/app/api/missions/[id]/relivrer/route.ts
//
// Crée une mission de relivraison (REL) à partir d'une mission parc-ée.
// Déclenché par le dispatcher via le bouton "Relivrer" sur la fiche d'une
// mission en statut 'parked'. Idempotent : si une REL existe déjà pour
// cette mission parente, retourne son id.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { createRelivraisonMission } from '@/lib/missions/create-relivraison'
import { assertExitAllowed, isAssistanceSource } from '@/lib/missions/exit-control'

const ALLOWED_ROLES = ['dispatcher', 'admin', 'superadmin']

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const u = session.user as any
  const userRoles: string[] = Array.isArray(u.roles) ? u.roles : (u.role ? [u.role] : [])
  if (!userRoles.some(r => ALLOWED_ROLES.includes(r))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Body optionnel :
  //   - redelivery_address : adresse de relivraison si pas capturee au parc
  //   - source_override    : source tarifaire de la REL (cas Appel Prive
  //                          repris par assistance : REM reste 'prive',
  //                          REL passe en 'touring'/'ethias'/etc.)
  //   - driver_comments    : instructions chauffeur (une par ligne) à semer sur
  //                          la nouvelle fiche REL → pop-up à l'acceptation.
  //   - attente_paiement   : la REL est créée (facturable avec le dossier) mais
  //                          ne s'attribue qu'après le paiement du client (08/12/2026).
  let body: { redelivery_address?: string; source_override?: string | null; driver_comments?: string; imposed_htva?: number | null; attente_paiement?: boolean } = {}
  try { body = await req.json() } catch {}

  const sb = createAdminClient()

  // Lire la mission parente — elle doit être en statut 'parked' avec
  // une redelivery_address déjà définie (= ancienne destination).
  const { data: parent } = await sb
    .from('incoming_missions')
    .select('id, status, source, destination_address, destination_lat, destination_lng, redelivery_address, redelivery_source, redelivery_driver_comments, redelivery_imposed_htva, park_stage_name')
    .eq('id', params.id)
    .single()
  if (!parent) return NextResponse.json({ error: 'Mission introuvable' }, { status: 404 })

  // Reprise choisie avec l'adresse (Olivier 18/11/2026) : vaut choix si rien n'est envoyé maintenant.
  if (!body.source_override && (parent as any).redelivery_source) body.source_override = (parent as any).redelivery_source
  if (!String(body.driver_comments || '').trim() && (parent as any).redelivery_driver_comments) body.driver_comments = (parent as any).redelivery_driver_comments
  if (!(Number(body.imposed_htva) > 0) && Number((parent as any).redelivery_imposed_htva) > 0) body.imposed_htva = Number((parent as any).redelivery_imposed_htva)
  if (parent.status !== 'parked') {
    return NextResponse.json({ error: 'La mission n\'est pas en parc' }, { status: 422 })
  }
  // Siabis (couvert / non couvert) ne se facture jamais une relivraison : la REL
  // est reprise par une assistance, choisie OBLIGATOIREMENT (règle de la fiche,
  // Olivier 2026-07-06 ; imposée côté serveur depuis l'audit dispatch B7, 08/09/2026).
  if (['police_snc', 'sia_couvert'].includes(String((parent as any).source || '').toLowerCase()) && !body.source_override) {
    return NextResponse.json({ error: 'Choisis l\'assistance qui reprend la relivraison : une REL ne peut pas rester Siabis.' }, { status: 422 })
  }
  // Contrôle de sortie (épave gérée par un bureau d'expertise) : la REL est
  // une sortie du parc → chemin « autre sortie » / « assistance » requis.
  // Olivier 2026-09-05.
  // Exception (Olivier 2026-09-05) : une REL créée AVEC une assistance choisie
  // dans le sélecteur = reprise par cette assistance → vaut accord, on laisse
  // passer ; la fiche passera en chemin « assistance » toute seule.
  if (!isAssistanceSource(body.source_override)) {
    const gate = await assertExitAllowed(sb, params.id, { via: 'relivraison' })
    if (!gate.ok) return NextResponse.json({ error: gate.error, exit_control_blocked: true }, { status: 409 })
  }

  // À ce stade, destination_address contient l'adresse du parc (vu depuis park),
  // et redelivery_address contient l'adresse originale que l'on veut atteindre.
  let redelivery = parent.redelivery_address
  if (!redelivery && body.redelivery_address) {
    // Le dispatcher fournit l'adresse manuellement, on la sauve avant de continuer
    const newAddr = body.redelivery_address.trim()
    if (newAddr) {
      const { error: upErr } = await sb
        .from('incoming_missions')
        .update({ redelivery_address: newAddr })
        .eq('id', params.id)
      if (upErr) {
        return NextResponse.json({ error: `Sauvegarde adresse: ${upErr.message}` }, { status: 500 })
      }
      redelivery = newAddr
    }
  }
  if (!redelivery) {
    return NextResponse.json({ error: 'Aucune adresse de relivraison enregistrée' }, { status: 422 })
  }

  const result = await createRelivraisonMission({
    parentMissionId:   params.id,
    parkAddress:       parent.destination_address || '',
    parkLat:           parent.destination_lat ?? null,
    parkLng:           parent.destination_lng ?? null,
    redeliveryAddress: redelivery,
    sourceOverride:    body.source_override || null,
    // Tarif imposé sur la REL, quelle que soit la source (Olivier 2026-08-31 :
    // « pas en obligatoire ; si pas défini, le calcul normal se fait »). Le
    // garde-fou « uniquement si source = privé » n'avait pas lieu d'être : un
    // montant convenu se convient avec n'importe quel donneur d'ordre. La fiche
    // d'origine, elle, garde son tarif calculé.
    imposedHtva:       Number(body.imposed_htva) > 0 ? Number(body.imposed_htva) : null,
  })

  if (!result.id) {
    return NextResponse.json({ error: result.error || 'Création REL échouée' }, { status: 500 })
  }

  // Instructions chauffeur pour la REL : une par ligne non vide → pop-up à
  // l'acceptation de la mission REL. Olivier 2026-07-10.
  const lines = String(body.driver_comments || '')
    .split('\n').map(l => l.trim()).filter(Boolean)
  if (lines.length > 0) {
    const { data: actor } = await sb.from('users').select('id').eq('email', session.user!.email!).maybeSingle()
    await sb.from('mission_driver_instructions').insert(
      lines.map(text => ({ mission_id: result.id, text, created_by: actor?.id ?? null })),
    )
  }

  // Relivraison en attente du paiement du client (Olivier 08/12/2026, 1VJF340) : hors de « à attribuer » jusqu'au paiement.
  let attente = false
  if (body.attente_paiement) {
    const { mettreEnAttentePaiement } = await import('@/lib/missions/attente-paiement')
    const u2 = session.user as any
    try { await mettreEnAttentePaiement(sb, result.id, { id: u2.id || null, name: u2.name || 'Dispatch' }); attente = true }
    catch (e: any) { return NextResponse.json({ ok: true, mission_id: result.id, attente_paiement: false, warning: `Relivraison créée, mais pas mise en attente du paiement : ${e?.message || e}` }) }
  }

  return NextResponse.json({ ok: true, mission_id: result.id, attente_paiement: attente })
}
