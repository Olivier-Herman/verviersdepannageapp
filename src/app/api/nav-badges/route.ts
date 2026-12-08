// src/app/api/nav-badges/route.ts
//
// Compteurs d'attention pour le menu de gauche : renvoie un objet { href: count }
// des éléments à traiter, selon le rôle du user. Le menu affiche un petit badge.
// Léger et no-store — appelé au montage de l'AppShell.
//
// Renvoie AUSSI les flags d'affichage du menu ({ flags: { nav_menu_v2 } }), déjà
// résolus côté serveur pour le rôle du user (off / superadmin / all). Ça évite une
// requête supplémentaire par page : l'AppShell appelle déjà cette route au montage.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient }  from '@/lib/supabase'
import { isPersonnelStaff }   from '@/lib/rh-access'
import { isPreviewOn }        from '@/lib/feature-flags'
import { readAxaHealth }      from '@/lib/axa/health'
import { getBusinessList }    from '@/lib/settings/business'
import { sourcesWithTag }     from '@/lib/missions/source-catalog'
import { readTodoCount }      from '@/lib/dossier/todo-count'
import { readWorkMode }       from '@/lib/work-mode'

export const dynamic    = 'force-dynamic'
export const fetchCache = 'force-no-store'

export async function GET() {
  const session = await getServerSession(authOptions)
  const u = session?.user as any
  if (!u?.id) return NextResponse.json({ badges: {}, flags: { nav_menu_v2: false, nav_espaces: false } })
  const sb = createAdminClient()
  const badges: Record<string, number> = {}
  const roles0: string[] = [u.role || '', ...(Array.isArray(u.roles) ? u.roles : [])]
  // go&assist déconnecté → pastille sur Admin › AXA (superadmin). Audit 10/09/2026.
  if (u.role === 'superadmin' || (Array.isArray(u.roles) && u.roles.includes('superadmin'))) {
    const h = await readAxaHealth().catch(() => null)
    if (h && !h.ok && h.consecutive_failures >= 3) badges['/admin/axa'] = 1
  }
  const agentsOwner = await getBusinessList('nav_agents_user_ids').then(ids => ids.includes(u.id)).catch(() => false)
  if (agentsOwner) {
    // Propositions et questions des agents en attente (Olivier 06/10/2026).
    const { count } = await sb.from('agent_proposals').select('id', { count: 'exact', head: true }).eq('status', 'to_validate')
    if (count) badges['/admin/agents'] = count
  }
  const { canUseBureau } = await import('@/lib/assistant/bureau')
  const maxAssistant = await canUseBureau({ email: u.email, role: u.role, roles: Array.isArray(u.roles) ? u.roles : [] }).catch(() => false)
  const veilleAlerte = !maxAssistant && await import('@/lib/assistant/access').then(m => m.inVeilleAlerte(u.email)).catch(() => false)
  const flags = { agents_shortcut: agentsOwner, max_assistant: maxAssistant, veille_alerte: veilleAlerte, nav_menu_v2: await isPreviewOn('nav_menu_v2', u.role, u.id), nav_espaces: await isPreviewOn('nav_espaces', u.role, u.id), facturation_v2: await isPreviewOn('facturation_v2', u.role, u.id), obd_diagnostic: await isPreviewOn('obd_diagnostic', u.role, u.id), ma_journee: await isPreviewOn('ma_journee', u.role, u.id), dispatch_v2: await isPreviewOn('dispatch_v2', u.role, u.id), taches_accident: await isPreviewOn('taches_accident', u.role, u.id) }   // diagnostic OBD : préversion Mobi, Olivier, Franck (05/11/2026)   // facturation_v2 : éteint « Liste par fiche (ancienne) » dans le menu (temps 3, 21/09/2026)   // espaces : pilotes Olivier + Jona (16/09/2026)   // u.id : les pilotes nommés (Jona) voient le menu v3

  // Gestion du personnel : congés en attente de traitement (pending + annulation demandée).
  if (isPersonnelStaff(u)) {
    const { count } = await sb.from('conge_requests').select('id', { count: 'exact', head: true })
      .in('status', ['pending', 'cancel_requested'])
    if (count) badges['/personnel'] = count
  }

  // Agent Mail : cartes à décider + rejets prêts (Olivier 23/09/2026, jour 3).
  if (roles0.some((r: string) => ['admin', 'superadmin', 'mail_agent'].includes(r))) {
    const { count } = await sb.from('mail_agent_items').select('id', { count: 'exact', head: true }).in('status', ['to_decide', 'ready'])
    if (count) badges['/mail-agent'] = count
  }
  // TGR Gestion : demandes non traitées (statut « pending »).
  if ((u.modules || []).includes('admin') || u.role === 'superadmin') {
    const { count } = await sb.from('tgr_missions').select('id', { count: 'exact', head: true })
      .eq('status', 'pending')
    if (count) badges['/admin/tgr'] = count
  }

  // Dispatch : les missions EN COMMANDE, c'est-à-dire l'onglet « En commande »
  // du tableau (statut `new`). Olivier 2026-08-31 : « il doit compter les
  // missions en commande, c'est tout ».
  //
  // Avant, il comptait les fiches dont la tarification Siabis n'était pas
  // tranchée. Mauvais compteur pour deux raisons : ça ne correspond à aucun
  // onglet, et le drapeau survit à la clôture — une mission `completed` gardait
  // le badge allumé indéfiniment, en pointant vers un tableau où elle
  // n'apparaît plus. (Cas vu ce jour-là : #10103551, dépannage A27 du 07/08,
  // badge bloqué depuis 24 jours.)
  //
  // Mêmes filtres que l'onglet, sinon le badge annonce un chiffre qu'on ne
  // retrouve pas en cliquant : archivées exclues (filtre global de la liste) et
  // VHU exclu (il a son propre onglet).
  const roles = [u.role, ...(u.roles || [])]
  if ((u.modules || []).includes('missions') || roles.some((r: string) => ['dispatcher', 'admin', 'superadmin'].includes(r))) {
    const { VHU_SOURCE } = await import('@/lib/missions/vhu')
    const estSuperadmin = roles.includes('superadmin')
    // Nouveau Dispatch (préversion dispatch_v2) : la pastille compte EXACTEMENT la colonne « À traiter » de l'écran
    // (en commande + en attente, mêmes filtres que /api/dispatch/v2/board), sinon on lit 3 dans le menu et 9 dans la
    // page (vérification du bureau revu, 30/11/2026). Ancien Dispatch : les missions en commande, comme avant.
    const dispatchV2 = await isPreviewOn('dispatch_v2', u.role, u.id)
    let q = sb.from('incoming_missions').select('id', { count: 'exact', head: true })
      .in('status', dispatchV2 ? ['new', 'dispatching'] : ['new'])
      .neq('source', VHU_SOURCE)              // VHU → onglet dédié
      .is('archived_at', null)
      .is('attente_paiement_at', null)        // relivraison en attente du paiement : rien à faire (08/12/2026)
      // Mêmes filtres anti-parasites que /api/missions/list, sinon le badge
      // annonce un chiffre qu'on ne retrouve pas en cliquant : sans eux on
      // comptait 49 fiches là où l'onglet en montre une poignée (corps vides,
      // expéditeur inconnu, parsing trop incertain).
      .not('external_id', 'like', 'PROCESSING_%')
      .not('external_id', 'like', 'UNKNOWN_SENDER_%')
      .or('parse_confidence.is.null,parse_confidence.gte.0.3,assigned_to.not.is.null')
    // Les fiches de test ne sont visibles qu'au superadmin, badge compris.
    if (!estSuperadmin) q = q.or('vehicle_plate.is.null,vehicle_plate.not.ilike.TEST')
    if (dispatchV2) {
      const seuilRdv = new Date(Date.now() + 12 * 3600_000).toISOString()
      q = q.eq('dossier_leg', false).is('touring_missing_since', null)
        .or(`intervention_date.is.null,intervention_date.lte.${seuilRdv},status.eq.new`)
    }
    const { count } = await q
    if (count) badges['/dispatch'] = count
  }

  // ── Menu v3, lot 1 (09/09/2026) : compteurs sur les pages de décision ──────
  const isFourriere = roles.some((r: string) => ['admin', 'superadmin'].includes(r)) || (u.modules || []).includes('fourriere')
  const isDispatch  = (u.modules || []).includes('missions') || roles.some((r: string) => ['dispatcher', 'admin', 'superadmin'].includes(r))
  const isFactu     = (u.modules || []).includes('facturation') || roles.some((r: string) => ['admin', 'superadmin'].includes(r))
  try {
    if (isDispatch) {
      // À relivrer : véhicules au parc dans une zone de relivraison (K, K1, SNC…).
      const { data: zones } = await sb.from('parc_zones').select('key').eq('active', true).eq('zone_type', 'relivraison')
      const keys = (zones || []).map((z: any) => z.key)
      if (keys.length) {
        // Même règle que l'onglet Relivraison : une fiche dont la relivraison existe déjà ne compte plus.
        const { data: parked } = await sb.from('incoming_missions').select('id')
          .eq('status', 'parked').eq('dossier_leg', false).in('parc_zone_key', keys).is('archived_at', null)
        const ids: string[] = (parked || []).map((r: any) => String(r.id))
        if (ids.length) {
          const { data: kids } = await sb.from('incoming_missions').select('parent_mission_id')
            .in('parent_mission_id', ids).eq('dossier_leg', false).not('status', 'in', '("cancelled","ignored")')
          const withChild = new Set((kids || []).map((k: any) => k.parent_mission_id))
          const n = ids.filter(id => !withChild.has(id)).length
          if (n) badges['/relivraison'] = n
        }
      }
    }
    if (isFourriere) {
      // Réquisitoires à relancer : sources à réquisitoire, sans réquisitoire reçu, véhicule au parc.
      const reqSources = await sourcesWithTag('requisitoire')
      if (reqSources.length) {
        const { count } = await sb.from('incoming_missions').select('id', { count: 'exact', head: true })
          .in('source', reqSources).is('requisitoire_at', null).eq('status', 'parked').eq('dossier_leg', false)
        if (count) badges['/fourriere/relance-requisitoire'] = count
      }
      // Sortie AVP : abandons au parc depuis 60 jours ou plus (même seuil que la page).
      const limit = new Date(Date.now() - 60 * 86_400_000).toISOString()
      const { count } = await sb.from('incoming_missions').select('id', { count: 'exact', head: true })
        .eq('source', 'police_avp').in('status', ['parked', 'delivering']).eq('dossier_leg', false).lte('intervention_date', limit)
      if (count) badges['/fourriere/destruction'] = count
    }
    if (isFactu) {
      // À facturer : fiches terminées en attente de facture (même filtre que la
      // Facturation par dossier), SANS ce qui se facture via Touring COMEX
      // (Olivier 10/09/2026 : « on est dépendant de Touring, il ne faut pas les
      // compter ») — sources Touring et fiches facturées à Touring (Siabis couvert).
      const touringSources = await sourcesWithTag('touring')
      const { data: rows } = await sb.from('incoming_missions').select('id, source, billed_to_name')
        .eq('status', 'to_invoice').eq('dossier_leg', false).is('archived_at', null).not('external_id', 'like', 'PROCESSING_%').limit(2000)
      const n = (rows || []).filter((r: any) => !touringSources.includes(String(r.source || '')) && !/touring/i.test(String(r.billed_to_name || ''))).length
      if (n) badges['/facturation'] = n
      // Facturation par dossier : LE chiffre de la puce « Toutes (hors Touring) »
      // de la page, calculé par son moteur et mis en cache (page + cron 15 min).
      // Olivier 10/09/2026 : la pastille disait 17 (fiches brutes) là où la puce
      // disait 3 (dossiers, déjà facturés par postes et circuits Parquet écartés).
      const cached = await readTodoCount(sb)
      if (cached && cached.count > 0) badges['/facturation/dossiers'] = cached.count
    }
  } catch (e: any) {
    console.warn('[nav-badges] compteurs menu v3 :', e?.message || e)
  }

  // Bouton Chauffeur / Dispatch (Olivier 05/11/2026) : en Chauffeur, ni raccourcis ni favoris du bureau, comme un chauffeur.
  const work = await readWorkMode(u).catch(() => ({ available: false, mode: 'dispatch' as const }))
  if (work.mode === 'chauffeur') { flags.max_assistant = false; return NextResponse.json({ badges, flags, nav: { now: [], favorites: [] }, work }) }

  // ── Zone « Maintenant » (réglage par rôle) + favoris de l'utilisateur ───────
  let now: string[] = []
  try {
    if (roles.includes('superadmin')) now = await getBusinessList('nav_now_superadmin')
    else if (isDispatch) now = await getBusinessList('nav_now_dispatcher')
    else if ((u.modules || []).includes('facturation')) now = await getBusinessList('nav_now_facturation')
  } catch (e: any) {
    console.warn('[nav-badges] réglage « Maintenant » manquant :', e?.message || e)
  }
  // Préversion « Ma journée » (Olivier, 11/11/2026) : elle passe en tête des raccourcis du menu.
  if (flags.ma_journee) now = ['/ma-journee', ...now.filter(h => h !== '/ma-journee')]
  let favorites: string[] = []
  try {
    const { data: me } = await sb.from('users').select('nav_favorites').eq('id', u.id).maybeSingle()
    favorites = Array.isArray((me as any)?.nav_favorites) ? (me as any).nav_favorites : []
  } catch { /* colonne absente → pas de favoris */ }

  return NextResponse.json({ badges, flags, nav: { now, favorites }, work })
}
