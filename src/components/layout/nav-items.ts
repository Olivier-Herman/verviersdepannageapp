// src/components/layout/nav-items.ts
//
// Liste canonique des entrées du menu de gauche, partagée entre tous les
// layouts (AppShell, AdminLayoutClient, Sidebar custom dispatch).
// Chaque entrée a :
//   - moduleId : permission par module (granted dans /admin/users)
//   - role     : permission par role (alternative pour les pages role-based)
//   - moduleId === null + role === undefined → toujours visible (Dashboard)

export interface NavItem {
  href:     string
  label:    string             // Libelle par defaut (francais), affiche si i18nKey absent
  i18nKey?: string             // Cle dans le dictionnaire i18n (cf src/lib/i18n/dictionaries) pour affichage bilingue en mode sq
  icon:     string
  moduleId: string | null
  role?:    'dispatcher_or_admin' | 'superadmin' | 'superadmin_or_rh' | 'non_driver' | 'mail_agent' | 'staff'
  /** Réservé aux comptes nommés (réglage nav_agents_user_ids) : l'AppShell le montre seulement si /api/nav-badges renvoie flags.agents_shortcut. */
  ownerOnly?: boolean
  /** Visible seulement si /api/nav-badges renvoie ce flag à true pour l'utilisateur (ex. max_assistant). */
  flag?: string
}

export const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard',     label: 'Dashboard',        i18nKey: 'nav.dashboard',     icon: '🏠', moduleId: null },
  { href: '/recherche',     label: 'Recherche',        i18nKey: 'nav.search',        icon: '🔍', moduleId: null },
  // Max, l'assistant bureau de Jona (Olivier 14/10/2026) : seulement pour qui y a accès.
  { href: '/assistant-bureau', label: 'Max',          icon: '🧭', moduleId: null, flag: 'max_assistant' },
  // Même règle que la page (rôle dispatcher ou admin) : un chauffeur qui a le module « missions » ne la voit plus (Olivier 29/11/2026).
  { href: '/dispatch',      label: 'Dispatch',         icon: '📡', moduleId: null, role: 'dispatcher_or_admin' },
  // Olivier 2026-06-22 : module en construction → visible superadmin uniquement
  // pour l'instant (repasser sur moduleId 'relivraison' quand opérationnel).
  { href: '/relivraison',   label: 'Relivraison',      icon: '🔁', moduleId: null, role: 'superadmin' },
  { href: '/reception',     label: 'Réception',        icon: '🛎️', moduleId: null, role: 'superadmin' },
  // Olivier 2026-07-31 : module Gestion Achat en test → superadmin uniquement
  // (créer un moduleId 'achats' + rôle Acheteur quand opérationnel).
  { href: '/achats',        label: 'Gestion Achat',    icon: '📦', moduleId: null, role: 'superadmin' },
  // Olivier 2026-08-01 : module Gestion du Personnel / paie en test → superadmin.
  { href: '/personnel',     label: 'Gestion du personnel', icon: '👤', moduleId: null, role: 'superadmin_or_rh' },
  { href: '/mission',          label: 'Mes Missions',        i18nKey: 'nav.my_missions',   icon: '🚗', moduleId: 'driver_missions' },
  { href: '/missions-dispo',   label: 'Momo Market',                                       icon: '🛒', moduleId: 'driver_missions' },
  // Diagnostic OBD hors intervention (Olivier 05/11/2026) : préversion, seulement les pilotes du drapeau obd_diagnostic.
  { href: '/diagnostic',       label: 'Diagnostic',          i18nKey: 'obd.titre',         icon: '🔧', moduleId: null, flag: 'obd_diagnostic' },
  // Olivier 2026-08-03 : « La tête à Matthieu » — accessible à tout le personnel.
  { href: '/matthieu',      label: 'La tête à Matthieu', icon: '🔧', moduleId: null },
  { href: '/services/tgr',  label: 'TGR Touring',      i18nKey: 'nav.services_tgr',  icon: '🛡️', moduleId: 'tgr' },
  { href: '/admin/tgr',     label: 'TGR Gestion',      icon: '📋', moduleId: 'admin' },
  // Déploiement du flux 2 (clôture unifiée) : grille chauffeur × assistance.
  { href: '/admin/flux2',   label: 'Flux 2',           icon: '⚡', moduleId: null, role: 'superadmin' },
  { href: '/facturation',       label: 'Facturation',         icon: '🧾', moduleId: 'facturation' },
  { href: '/missions-terminees', label: 'Missions terminées', i18nKey: 'nav.finished', icon: '📂', moduleId: 'facturation_or_missions' },
  // 11/11/2026 : les pages /admin/* sont réservées aux admins (layout) ; le lien n'est plus montré à la facturation,
  // qu'il renvoyait à l'accueil. Accès inchangés (consigne d'Olivier). Les ventes restent dans Fourrière › Sorties.
  { href: '/admin/amendes',     label: 'Amendes',             icon: '⚠️', moduleId: 'admin' },
  { href: '/admin/ventes',      label: 'Ventes véhicules',    icon: '🚗', moduleId: 'admin' },
  // Olivier 2026-08-31 : Agent Mail en rodage → superadmin uniquement.
  // Le module 'mail_agent' existe déjà en base (désactivé) : pour l'ouvrir à
  // Jona/Momo, réactiver le module et repasser sur moduleId: 'mail_agent'.
  // Olivier 06/10/2026 : raccourci vers les propositions des agents, visible par lui seul.
  { href: '/admin/agents',      label: 'Propositions des agents', icon: '🤖', moduleId: null, role: 'superadmin', ownerOnly: true },
  { href: '/mail-agent',        label: 'Agent Mail',          icon: '📬', moduleId: null, role: 'mail_agent' },   // admin/superadmin + rôle complémentaire « mail_agent » (Jona, 28/09/2026)
  // Courrier papier : retiré du menu le 28/10/2026 (inutilisé depuis le 29/09, décision d'Olivier) ; la page reste.
  // Olivier 2026-06-02 : Dépanneuses retirée de la sidebar globale (fonction
  // secondaire, accessible via /admin → tuile + AdminNav latérale).
  { href: '/finance',           label: 'Finance',             icon: '💵', moduleId: 'finance' },
  { href: '/stats',             label: 'Statistiques',        icon: '📊', moduleId: 'stats' },
  { href: '/fourriere',     label: 'Fourrière',        icon: '🚓', moduleId: 'fourriere' },
  // Module Tâches (28/09/2026) : prise en charge accident police + clés en
  // digibox. En pilote (flag taches_accident) — la page renvoie vers /fourriere
  // ceux qui ne sont pas pilotes.
  { href: '/taches',        label: 'Accident',  icon: '✅', moduleId: 'fourriere', flag: 'taches_accident' },
  { href: '/francofolies',  label: 'Francofolies',     icon: '🎪', moduleId: 'francofolies' },
  { href: '/check-vehicule',label: 'Check Véhicule',   i18nKey: 'nav.check',         icon: '🔧', moduleId: null, role: 'staff' },  // tout le personnel (30/09/2026)
  { href: '/garde',         label: 'Garde',            icon: '🛡️', moduleId: null, role: 'dispatcher_or_admin' },
  { href: '/garage-info',   label: 'Garage Info',      icon: 'ℹ️', moduleId: null, role: 'non_driver' },
  { href: '/admin',         label: 'Réglages',         icon: '⚙️', moduleId: 'admin' },
  { href: '/ma-paie',       label: 'Mes Prestations',  icon: '📋', moduleId: null },
  { href: '/aide',          label: 'Aide',             i18nKey: 'nav.help',          icon: '📖', moduleId: null },
  // Assistant IA (/assistant) : retiré du menu le 28/10/2026, fait doublon avec l'assistant de Mobi (décision d'Olivier) ; la page reste.
  { href: '/journal',       label: 'Journal',          icon: '📓', moduleId: null, role: 'superadmin' },
  { href: '/chantiers',     label: 'Chantiers',        icon: '🧱', moduleId: null, role: 'superadmin' },
  // 'Mon Profil' retire de la sidebar : doublon avec le UserBlock cliquable
  // en bas qui pointe deja vers /profil.
]

/**
 * Filtre les NAV_ITEMS selon les modules accordés à l'utilisateur et son rôle.
 * Retourne les items visibles dans l'ordre d'affichage.
 *
 * Si `userNavOrder` est fourni (array de hrefs personnalises par l'user via
 * drag & drop dans /profil), les items autorises sont rendus dans cet ordre.
 * Les nouveaux items (ajoutes apres la personnalisation) viennent a la fin
 * dans leur ordre par defaut.
 */
export function filterNavItems(opts: {
  userModules:  string[]
  userRole:     string
  userNavOrder?: string[] | null
  userRoles?:   string[] | null
  /** Flags du user (nav-badges) : sans eux, les entrées `flag` restent cachées. */
  flags?:       Record<string, boolean>
}): NavItem[] {
  const { userModules, userRole, userNavOrder, userRoles } = opts
  const roleList     = [userRole, ...(Array.isArray(userRoles) ? userRoles : [])]
  // Rôles secondaires compris, comme les pages (roles[]).
  const isAdmin      = roleList.some(r => ['admin', 'superadmin'].includes(r as string))
  const isDispatcher = roleList.some(r => ['dispatcher', 'admin', 'superadmin'].includes(r as string))
  const isSuperadmin = userRole === 'superadmin'
  const isRH         = roleList.includes('rh')

  const visible = NAV_ITEMS.filter(item => {
    if (item.flag) return !!opts.flags?.[item.flag]
    if (item.role === 'superadmin')          return isSuperadmin
    if (item.role === 'superadmin_or_rh')    return isSuperadmin || isRH
    if (item.role === 'mail_agent')          return isAdmin || roleList.includes('mail_agent')
    if (item.role === 'dispatcher_or_admin') return isDispatcher
    if (item.role === 'non_driver')          return userRole !== 'driver' && userRole !== 'garage'
    if (item.role === 'staff')               return userRole !== 'garage' && userRole !== 'partner'
    if (item.moduleId === null) return true
    if (item.moduleId === 'admin') return isAdmin
    if (item.moduleId === 'finance') {
      return userModules.includes('encaissement')
          || userModules.includes('encaissements')
          || userModules.includes('caisse')
          || userModules.includes('avance_fonds')
          || userModules.includes('relances')
    }
    if (item.moduleId === 'facturation_or_missions') {
      return userModules.includes('facturation') || userModules.includes('missions')
    }
    if (item.moduleId === 'facturation_or_admin') {
      return isAdmin || userModules.includes('facturation')
    }
    return userModules.includes(item.moduleId)
  })

  // Si l'user a un ordre personnalise → applique-le, avec les items
  // non-presents dans l'ordre custom a la fin (cas d'un nouveau menu
  // ajoute apres la personnalisation).
  if (Array.isArray(userNavOrder) && userNavOrder.length > 0) {
    const visibleByHref = new Map(visible.map(item => [item.href, item]))
    const ordered: NavItem[] = []
    const seen = new Set<string>()
    for (const href of userNavOrder) {
      const item = visibleByHref.get(href)
      if (item) { ordered.push(item); seen.add(href) }
    }
    // Items visibles non-presents dans l'ordre custom -> a la fin
    for (const item of visible) {
      if (!seen.has(item.href)) ordered.push(item)
    }
    return ordered
  }

  return visible
}
