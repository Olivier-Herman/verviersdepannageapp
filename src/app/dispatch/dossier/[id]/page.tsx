// src/app/dispatch/dossier/[id]/page.tsx
//
// Vue DOSSIER (Olivier 07/09/2026) : un dossier = la fiche REM racine + ses
// séjours au parc (fiches gardiennage) + ses relivraisons, chaque action = un
// groupe lettré (10114107A, B, C…). Client de facturation par groupe, estimation
// de tout le dossier dans chaque groupe, mails sans action en lignes fines.
// La fiche dispatch complète reste disponible dans chaque groupe (embed).
// Accès : superadmin toujours ; les autres si flag 'dossier_view' = all.
// /dispatch/[id] reste inchangée.

import { facturesDuDossier } from '@/lib/facturation/paiements'
import { getServerSession }  from 'next-auth'
import { redirect }          from 'next/navigation'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { isPreviewOn }       from '@/lib/feature-flags'
import { buildDossier }      from '@/lib/dossier/build'
import { loadMissionFiche }  from '@/lib/missions/load-fiche-props'
import AppShell              from '@/components/layout/AppShell'
import DossierGroups         from './DossierGroups'
import { lireEnteteV2 }      from '@/lib/dossier/entete-v2'
import { lireMentionEpave }  from '@/lib/epaves/mention'

export const dynamic    = 'force-dynamic'
export const revalidate = 0

export default async function DossierPage({ params, searchParams }: { params: { id: string }; searchParams?: { open?: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')
  const u    = session.user as any
  const role = u.role || ''

  const allowed = role === 'superadmin' || (await isPreviewOn('dossier_view', role, u.id))
  const restitutionV2 = await isPreviewOn('restitution_v2', role, u.id)
  const bureauV2 = await isPreviewOn('bureau_v2', role, u.id)   // refonte du bureau : Olivier Herman, Mobi, Jona (29/11/2026)
  if (!allowed) redirect(`/dispatch/${params.id}`)

  const sb = createAdminClient()
  // Tout ce qui ne dépend pas du dossier part en parallèle avec sa construction.
  const [dossier, { data: drivers }, { data: catalogSources }, meRow] = await Promise.all([
    // Léger d'abord (montants figés, 0,6 s) ; les tarifs se recalculent en
    // arrière-plan une fois la page affichée (Olivier 07/09 : « qu'il ouvre la
    // fiche et calcule les tarifs quand elle est ouverte »).
    buildDossier(params.id, { light: true }),
    sb.from('users').select('id, name, avatar_url').eq('active', true)
      .or('role.in.(driver,admin,superadmin),roles.ov.{driver,admin,superadmin}').order('name'),
    sb.from('mission_source_catalog').select('key, label, display_color, group_key').eq('active', true).order('label'),
    u.id ? sb.from('users').select('odoo_api_key, restitution_responsable').eq('id', u.id).maybeSingle().then(r => r.data) : Promise.resolve(null),
  ])
  if (!dossier) redirect('/dispatch')
  const userHasOdooAccess = Boolean((meRow as any)?.odoo_api_key)

  // Données de chaque fiche pour l'embed « Ouvrir la fiche complète ».
  const fiches: Record<string, any> = {}
  await Promise.all(dossier.legs.map(async l => { fiches[l.mission_id] = await loadMissionFiche(l.mission_id) }))

  const shared = {
    drivers:       drivers || [],
    sources:       catalogSources || [],
    userName:      u.name || '',
    userEmail:     u.email || undefined,
    userId:        u.id || undefined,
    userRole:      role,
    userModules:   u.modules || [],
    userHasOdooAccess,
    googleMapsKey: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || '',
  }

  // Bureau revu : montants du calcul COMPLET (le calcul rapide garde des montants figés : 1 331 € dans l'en-tête contre
  // 2 268,47 € dans le bandeau, vérification du 29/11). ~1,2 s de plus, seulement pour les pilotes.
  // Paiement lu dans l'ERP à l'ouverture, avant le calcul complet : une facture acquittée débloque la sortie tout de
  // suite, sans attendre le robot des paiements (Olivier 30/11/2026, 2FVZ006 : « ça doit être instantané »).
  const factures = bureauV2 ? await facturesDuDossier(sb, dossier.legs.map(l => l.mission_id)).catch(() => []) : []
  const complet = bureauV2 ? await buildDossier(params.id).catch(() => null) : null
  const ref = complet || dossier
  const sorti = ref.legs.some(l => l.kind === 'out' && !l.open)
  const entete = bureauV2
    ? await lireEnteteV2(sb, dossier.root_id, dossier.legs.map(l => l.mission_id), ref.totals, !!(ref as any).paid || (factures.length > 0 && factures.every(f => f.payee)), sorti, factures, ref.legs).catch(() => null)
    : null
  // Lever un blocage police = responsables seulement (règle du 28/09/2026) : le dossier montre le bon bouton.
  if (entete) entete.responsable = !!(meRow as any)?.restitution_responsable
  // Abandon ou épave (CPR / Axel) : bandeau à part, pour tout le monde (Olivier 07/12/2026).
  const epave = await lireMentionEpave(sb, dossier.legs.map(l => l.mission_id)).catch(() => null)
  // Relivraison pas encore attribuée : attente du paiement du client, ou bouton pour l'y mettre (Olivier 08/12/2026).
  const legsRel = dossier.legs.filter(l => l.kind === 'rel')
  const { data: relLibres } = legsRel.length
    ? await sb.from('incoming_missions').select('id, attente_paiement_at, paid_at, payment_state_odoo').in('id', legsRel.map(l => l.mission_id)).in('status', ['new', 'dispatching']).is('assigned_to', null)
    : { data: [] as any[] }
  const relAttente = ((relLibres || []) as any[])
    .filter(r => r.attente_paiement_at || !(r.paid_at || ['paid', 'in_payment'].includes(String(r.payment_state_odoo || ''))))
    .map(r => ({ missionId: r.id as string, lettre: legsRel.find(l => l.mission_id === r.id)?.letter || '', depuisIso: (r.attente_paiement_at as string | null) || null }))
  const vehicule = [dossier.vehicle?.brand, dossier.vehicle?.model].filter(Boolean).join(' ') || null

  // ?open=<mission_id> (QR étiquette → gardiennage en cours) ; sinon le dernier groupe.
  const openId = searchParams?.open || params.id
  const startCollapsed = searchParams?.open === 'none'   // recherche : tous les groupes repliés

  return (
    <AppShell title={`Dossier ${dossier.ref}`} userName={u.name || ''} userEmail={u.email || undefined} userId={u.id} userRole={role} userModules={u.modules || []}>
      {/* La largeur du dossier ne pousse plus la page (téléphone : tout débordait à droite, en-tête compris). */}
      <div className="w-full min-w-0 max-w-full overflow-x-hidden [contain:inline-size]">
      <DossierGroups initial={dossier} fiches={fiches} shared={shared} isSuperadmin={role === 'superadmin'} openMissionId={startCollapsed ? params.id : openId} startCollapsed={startCollapsed} restitutionV2={restitutionV2} bureauV2={bureauV2} epave={epave} relAttente={relAttente}
        enteteV2={entete ? { d: entete, plaque: dossier.vehicle?.plate || null, vehicule, reference: dossier.ref } : null} />
      </div>
    </AppShell>
  )
}
