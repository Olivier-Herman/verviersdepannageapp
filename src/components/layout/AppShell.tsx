'use client'

import { useEspaceChauffeur } from '@/components/theme/EspaceChauffeur'
import { pollWhenVisible } from '@/lib/client/poll'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { signOutCascade } from '@/lib/auth-signout'
import { useState, useEffect, useLayoutEffect, useRef, createContext, useContext } from 'react'
import { Moon, Sun, LogOut, Menu, ChevronRight, ChevronLeft } from 'lucide-react'
import VehicleCheckBanner from '@/components/check-vehicule/VehicleCheckBanner'
import TruckCheckPopup from '@/components/check-vehicule/TruckCheckPopup'
import FinesMonthlyRecap  from '@/components/FinesMonthlyRecap'
import NotificationsProvider from '@/components/notifications/NotificationsProvider'
import { T } from '@/lib/i18n/T'
import WatchPairingBridge from '@/components/watch/WatchPairingBridge'
import { filterNavItems } from './nav-items'
import AppNavV2 from './AppNavV2'
import { useNavV2 } from './useNavV2'
import { useNavEspaces } from './useNavEspaces'
import MobileNavDrawer from './MobileNavDrawer'
import { NavRechercheContext } from './nav-recherche-context'
import AppNavMini from './AppNavMini'
import MobileTabBar from './MobileTabBar'
import ChromeVice from './ChromeVice'
import { buildNavTree } from './nav-tree'
import MenuBasChauffeur from '@/components/chauffeur/MenuBasChauffeur'
import WorkModeButton from './WorkModeButton'
import { chauffeurModules, type WorkMode } from '@/lib/work-mode-view'
import { TruckSwitcherIcon } from '@/components/trucks/TruckSwitcherIcon'
import DispatchAlertBadge from '@/components/notifications/DispatchAlertBadge'
import { useTheme } from '@/components/theme/ThemeProvider'
import { useOnDutyPing } from '@/hooks/useOnDutyPing'
import { useMissionGpsTracking } from '@/hooks/useMissionGpsTracking'
import EspecesAlert from '@/components/especes/EspecesAlert'
import { useSidebarCollapsed } from './useSidebarCollapsed'
import { Avatar } from '@/components/ui/Avatar'

// Un AppShell placé dans un autre (pages admin qui ont gardé le leur, sous la mise en page Administration)
// ne rend que son contenu : jamais deux menus.
const InShell = createContext(false)

const TOOLTIP_CLS =
  'absolute left-full top-1/2 -translate-y-1/2 ml-3 px-3 py-1.5 rounded-md ' +
  'bg-ink text-surface text-xs font-medium shadow-md whitespace-nowrap ' +
  'opacity-0 group-hover:opacity-100 transition-opacity duration-150 ' +
  'pointer-events-none z-[100]'

interface AppShellProps {
  children:     React.ReactNode
  title:        string
  backHref?:    string
  headerExtra?: React.ReactNode
  userRole?:    string
  userName?:    string
  userEmail?:   string
  userId?:      string
  userModules?: string[]
  /** Mode embarqué : rend UNIQUEMENT le contenu (sans sidebar ni header). Sert à
   *  afficher une fiche existante telle quelle dans un groupe de la vue dossier.
   *  Défaut false → aucun impact sur l'affichage normal. */
  embedded?:    boolean
}

export default function AppShell({
  children,
  title,
  backHref = '/dashboard',
  headerExtra,
  userRole = '',
  userName = '',
  userEmail,
  userId,
  userModules = [],
  embedded = false,
}: AppShellProps) {
  const pathname = usePathname()
  // Lit l'ordre personnalise du menu depuis la session (set via /profil).
  // Le refresh de session a chaque page render assure que le drag&drop
  // se reflete immediatement sans relogin.
  const { data: session } = useSession()
  const userNavOrder = (session?.user as any)?.navOrder as string[] | null | undefined
  const userRoles = (session?.user as any)?.roles as string[] | null | undefined

  const [drawerOpen, setDrawerOpen] = useState(false)
  // Compteurs d'attention par entrée de menu (ex. congés en attente sur /personnel).
  const [navBadges, setNavBadges] = useState<Record<string, number>>({})
  // Flag `nav_menu_v2` (menu navigable) — résolu serveur, transporté par la même
  // route que les badges (undefined tant que le fetch n'a pas répondu).
  const [navV2Flag, setNavV2Flag] = useState<boolean | undefined>(undefined)
  const [navEspacesFlag, setNavEspacesFlag] = useState<boolean | undefined>(undefined)
  // Autres flags du user (nav-badges) : masquent les sections `hiddenWhenFlag` (ex. facturation_v2 → « Liste par fiche (ancienne) »).
  const [navFlags, setNavFlags] = useState<Record<string, boolean>>({})
  // Entrées réservées à des comptes nommés (ex. « Propositions des agents », Olivier 06/10/2026).
  // Bouton Chauffeur / Dispatch (Olivier 05/11/2026) : en Chauffeur, menus et alertes d'un chauffeur ; les droits ne changent pas.
  const [work, setWork] = useState<{ available: boolean; mode: WorkMode }>({ available: false, mode: 'dispatch' })
  const enChauffeur = work.available && work.mode === 'chauffeur'
  const navRole = enChauffeur ? 'driver' : userRole
  const navModules = enChauffeur ? chauffeurModules(userModules) : userModules
  const navRoles = enChauffeur ? ['driver'] : userRoles
  const visibleNavAll = filterNavItems({ userModules: navModules, userRole: navRole, userNavOrder, userRoles: navRoles, flags: navFlags })
  const visibleNav = visibleNavAll.filter(i => !i.ownerOnly || navFlags.agents_shortcut)
  // Menu du bas de l'espace chauffeur (préversion chauffeur_v2) : pour un chauffeur (ou en mode Chauffeur), et pour un
  // pilote du bureau sur les écrans chauffeur, afin qu'il puisse l'essayer.
  const espace = useEspaceChauffeur()
  const cheminAS = usePathname() || ''
  const menuChauffeur = espace.nouveautes && (espace.chauffeur || enChauffeur || /^\/(mission|missions-dispo|encaissement|caisse|avance-fonds)(\/|$)/.test(cheminAS))
  // Nouvel / ancien affichage (Olivier 18/11/2026, « l'easter egg sur toutes les pages ») : trois appuis rapides
  // sur le titre de n'importe quelle page basculent TOUTES les préversions de cet appareil (cookie vd_ancien, lu par
  // isPreviewOn). Placé dans l'en-tête commun pour répondre même si un nouvel écran ne s'affiche pas. Seuls les
  // comptes qui ont au moins une préversion (ou qui sont en ancien affichage) peuvent basculer.
  const appuisTitre = useRef<number[]>([])
  const [ancienAff, setAncienAff] = useState(false)
  useEffect(() => { try { setAncienAff(document.cookie.split('; ').includes('vd_ancien=1')) } catch {} }, [])
  const aDesPreversions = ancienAff || ['dispatch_v2', 'facturation_v2', 'ma_journee', 'nav_espaces', 'nav_menu_v2'].some(k => navFlags[k])
  const onTitre = () => {
    if (!aDesPreversions) return
    const t = Date.now()
    appuisTitre.current = [...appuisTitre.current.filter(x => t - x < 900), t]
    if (appuisTitre.current.length < 3) return
    appuisTitre.current = []
    const ancien = document.cookie.split('; ').includes('vd_ancien=1')
    const poser = (versAncien: boolean) => { for (const k of ['vd_ancien', 'vd_dispatch_ancien']) document.cookie = `${k}=${versAncien ? '1' : ''}; path=/; max-age=${versAncien ? 31536000 : 0}; samesite=lax` }
    // Tableau de bord (Olivier 18/11) : les trois appuis mènent à « Ma journée », en nouvel affichage.
    if (pathname === '/dashboard') { poser(false); window.location.href = '/ma-journee'; return }
    poser(!ancien)
    // Depuis « Ma journée », le retour à l'ancien affichage ramène au tableau de bord.
    if (!ancien && pathname === '/ma-journee') { window.location.href = '/dashboard'; return }
    window.location.reload()
  }
  // Tous les titres de page comptent (Olivier 18/11 : « ne fonctionne pas partout ») : les pages habillées ont leur
  // propre grand titre. Un seul écouteur sur le document, pour tout titre principal (h1) ou marqué data-titre-page.
  const onTitreRef = useRef(onTitre); onTitreRef.current = onTitre
  useEffect(() => {
    const h = (e: MouseEvent) => { const t = e.target as Element | null; if (t?.closest?.('h1, [data-titre-page]')) onTitreRef.current() }
    document.addEventListener('click', h)
    return () => document.removeEventListener('click', h)
  }, [])
  // Menu v3 (lot 1) : zone « Maintenant » du rôle + favoris de l'utilisateur.
  const [navNow, setNavNow]   = useState<string[]>([])
  const [navFavs, setNavFavs] = useState<string[]>([])
  // Olivier 10/09/2026 : « le menu bouge beaucoup, il recharge à chaque fois son
  // ordre ». L'AppShell est remonté à chaque page : compteurs, zone « Maintenant »
  // et favoris arrivaient après coup et réorganisaient le menu sous les yeux.
  // On applique la dernière réponse connue AVANT le premier affichage (layout
  // effect, même patron que useNavV2), puis le fetch rafraîchit en silence.
  const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
  useIsoLayoutEffect(() => {
    try {
      const c = JSON.parse(window.localStorage.getItem('vd_nav_cache') || 'null')
      if (c && typeof c === 'object') {
        if (c.badges && typeof c.badges === 'object') setNavBadges(c.badges)
        if (Array.isArray(c.now)) setNavNow(c.now)
        if (Array.isArray(c.favorites)) setNavFavs(c.favorites)
        if (c.work?.available) setWork(c.work)
        // Flags du menu en cache aussi : sans eux, le 1er affichage montre l'ancien menu (Facturation → À facturer) jusqu'à la réponse.
        if (c.flags && typeof c.flags === 'object') { const f = { ...c.flags }; try { if (f.ma_journee && localStorage.getItem('vd_ma_journee_off') === '1') f.ma_journee = false } catch {}; setNavFlags(f); if (typeof f.nav_menu_v2 === 'boolean') setNavV2Flag(f.nav_menu_v2); if (typeof f.nav_espaces === 'boolean') setNavEspacesFlag(f.nav_espaces) }
      }
    } catch { /* stockage indisponible : on attend le fetch */ }
  }, [])
  const toggleFavorite = (href: string) => {
    setNavFavs(prev => {
      const next = prev.includes(href) ? prev.filter(h => h !== href) : [...prev, href]
      fetch('/api/users/nav-preference', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nav_favorites: next }) }).catch(() => {})
      try { const c = JSON.parse(window.localStorage.getItem('vd_nav_cache') || '{}'); window.localStorage.setItem('vd_nav_cache', JSON.stringify({ ...c, favorites: next })) } catch {}
      return next
    })
  }
  useEffect(() => {
    let alive = true
    const load = () => fetch('/api/nav-badges', { cache: 'no-store' }).then(r => r.json())
      .then(d => {
        if (!alive) return
        setNavBadges(d.badges || {})
        setNavV2Flag(!!d.flags?.nav_menu_v2)
        setNavEspacesFlag(!!d.flags?.nav_espaces)
        // « Revenir à l'ancien menu » (préversion ma_journee, 11/11/2026) : réglage du navigateur, réversible depuis Ma journée.
        const f = d.flags && typeof d.flags === 'object' ? { ...d.flags } : {}
        try { if (f.ma_journee && localStorage.getItem('vd_ma_journee_off') === '1') f.ma_journee = false } catch {}
        setNavFlags(f)
        if (d.work) setWork(d.work)
        if (Array.isArray(d.nav?.now)) setNavNow(d.nav.now)
        if (Array.isArray(d.nav?.favorites)) setNavFavs(d.nav.favorites)
        try { window.localStorage.setItem('vd_nav_cache', JSON.stringify({ badges: d.badges || {}, now: d.nav?.now || [], favorites: d.nav?.favorites || [], work: d.work, flags: d.flags || {} })) } catch {}
      }).catch(() => {})
    load()
    const stop = pollWhenVisible(load, 60000, { immediate: false })   // toutes les minutes, onglet visible seulement
    return () => { alive = false; stop() }
  }, [])
  const navV2 = useNavV2(navV2Flag)
  const navEspaces = useNavEspaces(navEspacesFlag) && navV2   // les espaces sont une variante du menu navigable
  // Un seul module de recherche (Olivier 30/11/2026 : « qu'un module de recherche et pas une recherche et une recherche
  // rapide ; un seul module en Ctrl+K qui est en recherche approfondie »). Ctrl K, ⌘K, la loupe, le champ de l'en-tête et
  // « Chercher » ouvrent la page Recherche (écrans, fiches, factures, mails, champs approfondis). Déjà dessus : le champ
  // reprend la main. L'ancienne palette « Aller à » et la recherche rapide en fenêtre ne sont plus ouvertes.
  const routerAS = useRouter()
  const ouvrirRecherche = () => {
    if ((pathname || '').startsWith('/recherche')) window.dispatchEvent(new Event('vd-recherche-focus'))
    else routerAS.push('/recherche')
  }
  const setPaletteOpen = (v: boolean) => { if (v) ouvrirRecherche() }
  // Bureau sans menu latéral (préversion bureau_v2, 29/11/2026) : pas pour un chauffeur ni en mode Chauffeur.
  const bureauVice = espace.bureauVice && !menuChauffeur && !enChauffeur
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); ouvrirRecherche() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])
  const { theme, toggleTheme, mounted } = useTheme()
  const { onDuty, setOnDuty, isLockedByDuty } = useOnDutyPing()
  // GPS piloté par les attributions (économie batterie) — monté UNE seule fois
  // ici (global), pas dans MobileNavDrawer, pour éviter tout double watcher.
  useMissionGpsTracking(userId)
  // Attache tôt les listeners Live Activity (dont le push-to-start token) — no-op hors iOS.
  useEffect(() => { import('@/lib/native/liveActivity').then(m => m.initLiveActivity()).catch(() => {}) }, [])
  const [collapsed, toggleCollapsed] = useSidebarCollapsed()
  const nested = useContext(InShell)
  // Olivier 17/10/2026 : menu replié = menu RETIRÉ (plus de barre d'icônes) ; le bouton ☰ l'affiche par-dessus la page.
  const [peek, setPeek] = useState(false)
  useEffect(() => { setPeek(false) }, [pathname])
  const rail = collapsed && !peek

  // Mode embarqué (groupe de la vue dossier) : uniquement le contenu, sans chrome.
  const navRecherche = { items: visibleNav, userRole: navRole, userModules: navModules, espaces: bureauVice ? true : navEspaces, flags: navFlags }
  const pageAvecNav = <NavRechercheContext.Provider value={navRecherche}>{children}</NavRechercheContext.Provider>
  if (nested) return <>{children}</>
  if (embedded) {
    return (
      <NotificationsProvider userId={userId || null}>
        <div>{pageAvecNav}</div>
      </NotificationsProvider>
    )
  }

  if (bureauVice) {
    return (
     <InShell.Provider value={true}>
     <NotificationsProvider userId={userId || null}>
      <WatchPairingBridge />
      <EspecesAlert />
      <div className="min-h-screen flex flex-col">
        <ChromeVice
          modules={buildNavTree(visibleNav, navRole, navModules, true, navFlags)}
          badges={navBadges}
          userName={userName}
          onPalette={() => setPaletteOpen(true)}
          onEspaces={() => setDrawerOpen(true)}
          outils={<>{work.available && <WorkModeButton mode={work.mode} />}<DispatchAlertBadge userRole={navRole} /><TruckSwitcherIcon /></>}
          profil={<>
            <UserBlock userName={userName} userRole={userRole} userId={userId} userEmail={userEmail} />
            <StatusToggle onDuty={onDuty} setOnDuty={setOnDuty} isLockedByDuty={isLockedByDuty} />
            <FooterActions theme={theme} toggleTheme={toggleTheme} mounted={mounted} />
          </>}
        />
        <MobileNavDrawer
          open={drawerOpen} onClose={() => setDrawerOpen(false)}
          userName={userName} userRole={navRole} userRoles={navRoles} userEmail={userEmail} userId={userId} userModules={navModules}
          navBadges={navBadges} navV2={true} espaces={true} flags={navFlags} navNow={navNow} navFavs={navFavs}
          onToggleFavorite={toggleFavorite} onOpenPalette={() => { setDrawerOpen(false); setPaletteOpen(true) }}
        />
        <VehicleCheckBanner />
        <TruckCheckPopup />
        <FinesMonthlyRecap />
        <main className="flex-1 min-w-0 pb-24 lg:pb-28">
          {/* Pas de titre de charpente : l'onglet allumé dit où l'on est et chaque page a déjà son grand titre (sinon deux fois « À facturer »). */}
          {(headerExtra || ancienAff) && (
            <div className="max-w-[1500px] mx-auto px-3 lg:px-6 pt-5 flex flex-wrap items-end gap-x-4 gap-y-2">
              {ancienAff && <span className="rounded-full bg-stone-200 text-stone-800 text-xs font-semibold px-2 py-0.5">Ancien affichage</span>}
              {headerExtra && <div className="flex-1 min-w-0">{headerExtra}</div>}
            </div>
          )}
          {pageAvecNav}
        </main>
      </div>
     </NotificationsProvider>
     </InShell.Provider>
    )
  }

  return (
   <InShell.Provider value={true}>
   <NotificationsProvider userId={userId || null}>
    <WatchPairingBridge />
    {/* Annonce « Nouveau dans Facturation » (26/07/2026) retirée le 29/11/2026 : elle datait (Olivier). */}
    <EspecesAlert />
    <div className="min-h-screen flex">

      {/* Menu retiré (replié, ou fenêtre trop étroite : il réapparaît seul en écran large) : seul le bouton ☰ reste,
          il affiche le menu complet par-dessus la page. */}
      {!peek && (
        <div className={`hidden lg:flex ${collapsed ? '' : 'xl:hidden'} fixed top-0 left-0 h-full w-14 z-30 bg-surface border-r flex-col items-center pt-3`}>
          <button type="button" onClick={() => setPeek(true)} aria-label="Afficher le menu" title="Afficher le menu"
            className="flex h-11 w-11 items-center justify-center rounded-lg bg-surface-hover text-ink hover:bg-brand-soft hover:text-brand transition-colors">
            <Menu size={20} />
          </button>
        </div>
      )}
      {/* Menu affiché par-dessus : un clic à côté le referme. */}
      {peek && <div className="hidden lg:block fixed inset-0 z-40 bg-black/20" onClick={() => setPeek(false)} aria-hidden />}

      {/* ── SIDEBAR DESKTOP ─────────────────────────────── */}
      <aside
        className={`hidden ${peek ? 'lg:flex' : rail ? '' : 'xl:flex'} flex-col min-h-screen bg-surface border-r flex-shrink-0 fixed top-0 left-0 h-full w-64 ${
          peek ? 'z-50 shadow-2xl' : 'z-30'
        }`}
      >
        <div className={`flex items-center border-b ${rail ? 'px-2 py-3 gap-1 justify-between' : 'px-6 py-5 justify-between'}`}>
          <Link
            href="/dashboard"
            title="Retour au dashboard"
            className="inline-block hover:opacity-80 transition-opacity flex-shrink-0"
          >
            <img
              src="/logo.jpg"
              alt="VD Soft"
              className={`object-contain transition-all duration-200 ${rail ? 'h-7 w-7' : 'h-10 w-auto'}`}
            />
          </Link>
          <button
            type="button"
            onClick={() => { if (peek) { setPeek(false); toggleCollapsed() } else toggleCollapsed() }}
            aria-label={peek ? 'Garder le menu affiché' : 'Retirer le menu'}
            title={peek ? 'Garder le menu affiché' : 'Retirer le menu'}
            className={`flex items-center justify-center rounded-md text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors flex-shrink-0 ${
              rail ? 'w-6 h-6' : 'w-7 h-7'
            }`}
          >
            {peek ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>
        {/* Menu navigable (flag nav_menu_v2) — remplace UNIQUEMENT la liste du menu.
            Sidebar repliée → on garde la version icônes ci-dessous, inchangée. */}
        {navV2 && !rail ? (
          <AppNavV2
            espaces={navEspaces}
            flags={navFlags}
            items={visibleNav}
            userRole={navRole}
            userModules={navModules}
            badges={navBadges}
            now={navNow}
            favorites={navFavs}
            onToggleFavorite={toggleFavorite}
            onOpenPalette={() => setPaletteOpen(true)}
          />
        ) : navV2 && rail ? (
          // Lot 3 : la barre réduite garde le menu v3 (pictogrammes + volets), plus de retour en v1.
          <AppNavMini items={visibleNav} userRole={navRole} userModules={navModules} badges={navBadges} onOpenPalette={() => setPaletteOpen(true)} espaces={navEspaces} flags={navFlags} />
        ) : (
        <nav className={`flex-1 py-4 overflow-y-auto flex flex-col gap-0.5 ${rail ? 'px-2' : 'px-3'}`}>
          {visibleNav.map(item => {
            const active = pathname === item.href || pathname.startsWith(item.href + '/')
            const badge = navBadges[item.href] || 0
            return (
              <Link key={item.href} href={item.href}
                className={`group relative flex items-center rounded-md text-sm font-medium transition-colors ${
                  rail ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2.5'
                } ${
                  active
                    ? 'bg-brand-soft text-brand'
                    : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'
                }`}
              >
                <span className="relative text-base">
                  {item.icon}
                  {/* Badge en pastille sur l'icône quand le menu est replié */}
                  {rail && badge > 0 && (
                    <span className="absolute -top-1.5 -right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-brand text-white text-[9px] font-bold flex items-center justify-center">{badge > 99 ? '99+' : badge}</span>
                  )}
                </span>
                {!rail && (item.i18nKey ? <T k={item.i18nKey} /> : item.label)}
                {!rail && badge > 0 && (
                  <span className="ml-auto min-w-[18px] h-[18px] px-1.5 rounded-full bg-brand text-white text-[11px] font-bold flex items-center justify-center">{badge > 99 ? '99+' : badge}</span>
                )}
                {rail && <span className={TOOLTIP_CLS}>{item.i18nKey ? <T k={item.i18nKey} /> : item.label}</span>}
              </Link>
            )
          })}
        </nav>
        )}

        {/* ── FOOTER 3 ZONES ── */}
        <div className={`py-2 border-t space-y-1 ${rail ? 'px-1.5' : 'px-2'}`}>
          {/* Zone 1 — User block (clic vers /profil) */}
          <UserBlock userName={userName} userRole={userRole} userId={userId} userEmail={userEmail} collapsed={rail} />

          {/* Zone 2 — Status toggle */}
          <StatusToggle onDuty={onDuty} setOnDuty={setOnDuty} isLockedByDuty={isLockedByDuty} collapsed={rail} />

          {/* Zone 3 — Footer actions (Thème + Déconnexion) */}
          <FooterActions theme={theme} toggleTheme={toggleTheme} mounted={mounted} collapsed={rail} />
        </div>
      </aside>

      {/* ── CONTENU PRINCIPAL ────────────────────────────── */}
      <div className={`flex-1 flex flex-col min-h-screen transition-[margin] duration-200 ease-in-out ${collapsed ? 'lg:ml-14' : 'lg:ml-14 xl:ml-64'}`}>

        {/* Header mobile — burger à gauche, logo centré.
            Note (sub-phase 2.3.A bis) : le bouton retour à droite a été retiré
            (anti-pattern UX — le retour appartient au contenu via Link/router.back,
            pas au shell). La prop `backHref` reste dans la signature pour
            rétrocompatibilité avec les pages qui la passent encore. Le menu
            (Dashboard inclus) est accessible via le burger. */}
        <div className="lg:hidden bg-surface border-b px-4 pt-12 pb-3 safe-top sticky top-0 z-20">
          <div className="flex items-center gap-3 mb-2">
            {/* Espace chauffeur revu (Olivier 29/11/2026) : pour un chauffeur, les trois lignes ramènent au tableau de bord
                « menu de jeu » ; sur le tableau de bord lui-même, elles ouvrent le menu complet (comme « Plus »). */}
            {menuChauffeur && espace.chauffeur && cheminAS !== '/dashboard' ? (
              <Link href="/dashboard" aria-label="Tableau de bord"
                className="w-10 h-10 flex items-center justify-center bg-surface-hover rounded-md text-ink flex-shrink-0">
                <Menu size={18} />
              </Link>
            ) : (
            <button onClick={() => setDrawerOpen(true)}
              aria-label="Ouvrir le menu"
              className="w-10 h-10 flex items-center justify-center bg-surface-hover rounded-md text-ink flex-shrink-0">
              <Menu size={18} />
            </button>
            )}
            <Link
              href="/dashboard"
              title="Retour au dashboard"
              className="flex-1 flex justify-center hover:opacity-80 transition-opacity"
            >
              <img src="/logo.jpg" alt="VD Soft" className="h-8 w-auto object-contain" />
            </Link>
            {work.available && <WorkModeButton mode={work.mode} />}
            <DispatchAlertBadge userRole={navRole} />
            <TruckSwitcherIcon />
            <BoutonRecherche onOpen={ouvrirRecherche} />
          </div>
          {/* Sans titre (tableau de bord chauffeur en menu de jeu, 29/11/2026) : pas de ligne vide sous l'en-tête. */}
          {title && <h1 className="font-display text-ink font-bold text-lg select-none">{title}</h1>}
          {ancienAff && <span className="ml-2 rounded-full bg-stone-200 text-stone-800 text-[11px] font-semibold px-2 py-0.5">Ancien</span>}
          {headerExtra}
        </div>

        {/* Drawer mobile (shared) */}
        <MobileNavDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          userName={userName}
          userRole={navRole}
          userRoles={navRoles}
          userEmail={userEmail}
          userId={userId}
          userModules={navModules}
          navBadges={navBadges}
          navV2={navV2}
          espaces={navEspaces}
          flags={navFlags}
          navNow={navNow}
          navFavs={navFavs}
          onToggleFavorite={toggleFavorite}
          onOpenPalette={() => { setDrawerOpen(false); setPaletteOpen(true) }}
        />
        {menuChauffeur ? (
          // Espace chauffeur revu (Olivier 29/11/2026) : Missions · Encaisser · Momo Market · Plus.
          <MenuBasChauffeur onPlus={() => setDrawerOpen(true)}
            encaisser={navModules.includes('encaissement') || ['admin', 'superadmin'].includes(String(navRole))}
            momo={visibleNav.some(i => i.href === '/missions-dispo')} />
        ) : navV2 && navNow.length > 0 && (
          // Lot 3 : barre du bas sur téléphone — les 4 pages « Maintenant » du rôle + Menu.
          <MobileTabBar items={visibleNav} userRole={navRole} userModules={navModules} now={navNow} badges={navBadges} onOpenMenu={() => setDrawerOpen(true)} espaces={navEspaces} flags={navFlags} />
        )}

        {/* Header desktop */}
        <div className="hidden lg:block bg-surface border-b px-8 py-5 sticky top-0 z-20">
          <div className="flex items-center justify-between gap-4">
            <h1 className="font-display text-ink font-bold text-2xl select-none">{title}</h1>
            {ancienAff && <span className="ml-2 inline-block align-middle rounded-full bg-stone-200 text-stone-800 text-xs font-semibold px-2 py-0.5" title="Trois appuis rapides sur le titre pour revenir au nouvel affichage">Ancien affichage</span>}
            {headerExtra && <div className="flex-1 ml-8">{headerExtra}</div>}
            {work.available && <WorkModeButton mode={work.mode} />}
            <DispatchAlertBadge userRole={navRole} />
            <TruckSwitcherIcon />
            <BoutonRecherche onOpen={ouvrirRecherche} />
          </div>
        </div>

        {/* Bannière check véhicule */}
        <VehicleCheckBanner />
        <TruckCheckPopup />

        {/* Récap amendes du mois (profil Driver, le 2 du mois, une fois — gaté côté API) */}
        <FinesMonthlyRecap />

        {/* Contenu */}
        {/* Barre du bas chauffeur : la page lui réserve sa hauteur, sinon le dernier bouton (« Valider » de l'encaissement)
            passait dessous (Olivier 30/11/2026). */}
        <main className={`flex-1 overflow-y-auto ${menuChauffeur ? 'pb-[calc(env(safe-area-inset-bottom,0px)+104px)] lg:pb-28' : navV2 && navNow.length > 0 ? 'pb-20 lg:pb-28' : 'lg:pb-28'}`}>
          {pageAvecNav}
        </main>
      </div>
    </div>
   </NotificationsProvider>
   </InShell.Provider>
  )
}

// ─────────────────────────────────────────────────────────
// SOUS-COMPOSANTS DU FOOTER (réutilisés dans MobileNavDrawer)
// ─────────────────────────────────────────────────────────

export function UserBlock({
  userName, userRole, userId, userEmail, onClick, collapsed = false,
}: {
  userName: string
  userRole: string
  userId?: string
  userEmail?: string
  onClick?: () => void
  collapsed?: boolean
}) {
  return (
    <Link
      href="/profil"
      onClick={onClick}
      className={`group relative rounded-md hover:bg-surface-hover transition-colors min-w-0 ${
        collapsed ? 'flex justify-center p-1.5' : 'flex items-center gap-3 px-3 py-2'
      }`}
    >
      <Avatar name={userName || '?'} userId={userId} email={userEmail} size="sm" />
      {!collapsed && (
        <>
          <div className="flex-1 min-w-0">
            <p className="text-ink text-[13px] font-semibold truncate">{userName || 'Utilisateur'}</p>
            <p className="text-ink-muted text-[11px] truncate capitalize">{userRole}</p>
          </div>
          <ChevronRight
            size={14}
            className="text-ink-faint group-hover:text-ink-secondary group-hover:translate-x-0.5 transition-all flex-shrink-0"
          />
        </>
      )}
      {collapsed && <span className={TOOLTIP_CLS}>{userName || 'Mon profil'}</span>}
    </Link>
  )
}

export function StatusToggle({
  onDuty, setOnDuty, isLockedByDuty, collapsed = false,
}: {
  onDuty: boolean
  setOnDuty: (v: boolean) => void
  isLockedByDuty: boolean
  collapsed?: boolean
}) {
  // Verrouillé si planning forcé (schedule_day/night actif sur l'horaire courant)
  // → on bloque le passage off, mais on peut toujours cliquer pour passer on.
  const lockedOff = isLockedByDuty && onDuty
  const titleAttr = isLockedByDuty
    ? 'Statut verrouillé par votre planning de travail'
    : (onDuty ? 'Cliquer pour passer hors service' : 'Cliquer pour passer en service')
  const label = onDuty ? 'En service' : 'Hors service'

  return (
    <button
      type="button"
      onClick={() => setOnDuty(!onDuty)}
      disabled={lockedOff}
      title={collapsed ? '' : titleAttr}
      aria-pressed={onDuty}
      className={`group relative w-full rounded-md text-left transition-colors ${
        lockedOff ? 'cursor-help' : 'hover:bg-surface-hover'
      } ${collapsed ? 'flex items-center justify-center p-2' : 'flex items-center gap-2.5 px-3 py-2'}`}
    >
      <span
        className={`w-2 h-2 rounded-full flex-shrink-0 ${onDuty ? 'bg-success-fill' : 'bg-ink-faint'}`}
        style={{
          boxShadow: onDuty
            ? '0 0 0 3px var(--color-success-soft)'
            : '0 0 0 3px var(--bg-surface-hover)',
        }}
      />
      {!collapsed && (
        <>
          <span className={`text-xs font-semibold flex-1 ${onDuty ? 'text-success' : 'text-ink-muted'}`}>
            {label}
          </span>
          {isLockedByDuty && (
            <span className="text-[10px] opacity-60" aria-hidden="true">🔒</span>
          )}
        </>
      )}
      {collapsed && (
        <span className={TOOLTIP_CLS}>
          {label}{isLockedByDuty ? ' 🔒' : ''}
        </span>
      )}
    </button>
  )
}

export function FooterActions({
  theme, toggleTheme, mounted, onClose, collapsed = false,
}: {
  theme: 'light' | 'dark'
  toggleTheme: () => void
  mounted: boolean
  onClose?: () => void
  collapsed?: boolean
}) {
  const btnCls = collapsed
    ? 'group relative w-full flex items-center justify-center p-2 rounded-md text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors'
    : 'flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors'

  // Les noms restent « Clair » et « Sombre » : l'allure Vice vaut pour les deux modes (Olivier 29/11/2026).
  const sombre = 'Mode sombre'
  const themeLabel = theme === 'light' ? sombre : 'Mode clair'

  return (
    <div className={collapsed ? 'flex flex-col gap-1' : 'flex gap-1'}>
      <button
        type="button"
        onClick={() => { toggleTheme(); onClose?.() }}
        aria-label={theme === 'light' ? `Passer en ${sombre.toLowerCase()}` : 'Passer en mode clair'}
        title={collapsed ? '' : themeLabel}
        className={btnCls}
      >
        {mounted && (theme === 'light' ? <Moon size={14} /> : <Sun size={14} />)}
        {!collapsed && <span>{mounted ? (theme === 'light' ? 'Sombre' : 'Clair') : 'Thème'}</span>}
        {collapsed && <span className={TOOLTIP_CLS}>{themeLabel}</span>}
      </button>
      <button
        type="button"
        onClick={() => signOutCascade({ callbackUrl: '/login' })}
        title={collapsed ? '' : 'Déconnexion'}
        aria-label="Déconnexion"
        className={btnCls}
      >
        <LogOut size={14} />
        {!collapsed && <span>Déconnexion</span>}
        {collapsed && <span className={TOOLTIP_CLS}>Déconnexion</span>}
      </button>
    </div>
  )
}

// Loupe de l'en-tête (ancienne enveloppe) : ouvre le module unique de recherche (Olivier 30/11/2026).
function BoutonRecherche({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} title="Rechercher (Ctrl K)"
      className="flex items-center gap-2 min-h-[40px] px-3 py-1.5 rounded-xl bg-brand/10 hover:bg-brand/20 border border-brand/30 text-ink-secondary hover:text-ink text-sm">
      <span aria-hidden>🔎</span><span className="hidden sm:inline">Rechercher</span>
      <kbd className="hidden lg:inline text-[10px] font-mono border rounded px-1 py-0.5 text-ink-muted">Ctrl K</kbd>
    </button>
  )
}
