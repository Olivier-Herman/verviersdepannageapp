// src/lib/dashboard/actions.ts
// Actions et modules du tableau de bord : UNE liste et UNE règle d'affichage, partagées par l'ancien tableau de bord et
// l'accueil du bureau en menu de jeu (Olivier 30/11/2026 : « version bureau sur mobile, il nous faut nos fonctions comme
// les chauffeurs en menu jeu ; les fonctions qu'on avait sur le dashboard avant »).

export type IconColor = 'brand' | 'success' | 'info' | 'warning' | 'purple' | 'alert'

export const ICON_COLOR_CLASSES: Record<IconColor, string> = {
  brand:   'bg-brand-soft text-brand',
  success: 'bg-success-soft text-success',
  info:    'bg-info-soft text-info',
  warning: 'bg-warning-soft text-warning',
  purple:  'bg-purple-soft text-purple',
  alert:   'bg-alert-soft text-alert',
}

export interface ActionItem {
  id:           string
  label:        string  // fallback FR si i18nKey absent
  subtitle:     string
  href:         string
  icon:         string
  color:        IconColor
  i18nKey?:     string  // cle dictionnaire (dashboard.tile_xxx_label)
  i18nSubKey?:  string  // cle dictionnaire pour le sous-titre
}

export interface ModuleItem {
  id:        string
  label:     string
  href:      string
  icon:      string
  color:     IconColor
  i18nKey?:  string
}

// Section 1 — actions principales (mises en avant, grandes cards)
// `police_mission` est conditionnel sur hasTowsoft (1ère position si présent)
export const MAIN_ACTIONS: ActionItem[] = [
  // Olivier 17/10/2026 : la réunion bureau en un écran — Mobi seul (superadmin), ni Momo ni Jona.
  { id: 'bureau_du_jour',  label: 'Bureau du jour',         subtitle: 'Agents · mails · états de frais · paiements', href: '/bureau-du-jour', icon: '🗂️', color: 'brand', i18nKey: 'dashboard.tile_bureau_label', i18nSubKey: 'dashboard.tile_bureau_subtitle' },
  // Olivier 17/11/2026 : accès direct aux paiements fournisseurs (Mobi : tri ; Momo : lot du jour de 14 h 30).
  { id: 'paiements',       label: 'Paiements',              subtitle: 'Factures à payer · lot du jour', href: '/paiements', icon: '🏦', color: 'success', i18nKey: 'dashboard.tile_paiements_label', i18nSubKey: 'dashboard.tile_paiements_subtitle' },
  // Olivier 18/10/2026 : inventaire terrain des véhicules sans étiquette (tablette).
  { id: 'releve_parc',     label: 'Relevé sans étiquette',  subtitle: 'Inventaire du parc · plaque ou châssis', href: '/fourriere/releve', icon: '📋', color: 'warning', i18nKey: 'dashboard.tile_releve_label', i18nSubKey: 'dashboard.tile_releve_subtitle' },
  { id: 'police_mission',  label: 'Créer une mission',      subtitle: 'Police · Saisie · Mal Garée · SNC', href: '/mission/police', icon: '🚨', color: 'brand',   i18nKey: 'dashboard.tile_police_label',   i18nSubKey: 'dashboard.tile_police_subtitle' },
  { id: 'encaissement',    label: 'Encaissement Chauffeur', subtitle: 'Espèces · Carte · Virement',         href: '/encaissement',   icon: '💳', color: 'success', i18nKey: 'dashboard.tile_cash_label',     i18nSubKey: 'dashboard.tile_cash_subtitle' },
  { id: 'missions',        label: 'Dispatch Missions',      subtitle: 'Pipeline temps réel',                href: '/dispatch',       icon: '📡', color: 'info',    i18nKey: 'dashboard.tile_dispatch_label', i18nSubKey: 'dashboard.tile_dispatch_subtitle' },
  { id: 'driver_missions', label: 'Mes Missions',           subtitle: 'Mes interventions du jour',          href: '/mission',        icon: '🚗', color: 'warning', i18nKey: 'dashboard.tile_missions_label', i18nSubKey: 'dashboard.tile_missions_subtitle' },
  // Raccourci check camion pour tout le personnel (Olivier 30/09/2026).
  { id: 'truck_check',     label: 'Faire un check camion',  subtitle: 'État du camion, kilométrage et anomalies', href: '/check-vehicule/nouveau', icon: '🔧', color: 'info', i18nKey: 'dashboard.tile_truckcheck_label', i18nSubKey: 'dashboard.tile_truckcheck_subtitle' },
  { id: 'matthieu',        label: 'La tête à Matthieu',     subtitle: 'Ton mécano de poche 🔧',             href: '/matthieu',       icon: '🔧', color: 'purple', i18nSubKey: 'dashboard.tile_matthieu_subtitle' },
  // Olivier 28/09/2026 : fiche gardiennage quand un transporteur externe dépose un véhicule.
  { id: 'gardiennage_arrivee', label: 'Véhicule apporté',   subtitle: 'Transporteur externe · gardiennage',  href: '/fourriere/gardiennage/nouveau', icon: '🅿️', color: 'purple', i18nKey: 'dashboard.tile_arrivee_label', i18nSubKey: 'dashboard.tile_arrivee_subtitle' },
  { id: 'avance_fonds',    label: 'Avance de Fonds',        subtitle: 'Demander une avance',                href: '/avance-fonds',   icon: '💰', color: 'success', i18nKey: 'dashboard.tile_advance_label',  i18nSubKey: 'dashboard.tile_advance_subtitle' },
]

// Section 2 — modules secondaires (cards compactes)
export const MODULES: ModuleItem[] = [
  { id: 'check_vehicle', label: 'Check Véhicule',  href: '/check-vehicule', icon: '🔍', color: 'info',    i18nKey: 'dashboard.tile_check_label'   },
  { id: 'tgr',           label: 'TGR Touring',     href: '/services/tgr',   icon: '🛡️', color: 'purple',  i18nKey: 'dashboard.tile_tgr_label'     },
  { id: 'circuit',       label: 'Circuit Spa',     href: '/circuit',        icon: '🏁', color: 'info'   },
  { id: 'francofolies',  label: 'Francofolies',    href: '/francofolies',   icon: '🎪', color: 'brand'  },
  { id: 'finance',       label: 'Finance',         href: '/finance',        icon: '💵', color: 'success', i18nKey: 'dashboard.tile_finance_label' },
  { id: 'admin',         label: 'Réglages',        href: '/admin',          icon: '⚙️', color: 'alert',   i18nKey: 'dashboard.tile_admin_label'   },
  { id: 'depose',        label: 'Dépose Véhicule', href: '/depose',         icon: '🗺️', color: 'warning', i18nKey: 'dashboard.tile_depose_label'  },
]

export interface ContexteActions {
  userRole: string
  userModules: string[]
  sessionUser: any
  hasTowsoft: boolean
  accesPaiements: boolean
  enChauffeur: boolean
}

export function actionVisible(id: string, c: ContexteActions): boolean {
  const { userRole, userModules, sessionUser, hasTowsoft, accesPaiements, enChauffeur } = c
  const isAdmin = ['admin', 'superadmin'].includes(userRole)

    if (id === 'matthieu')       return userRole !== 'garage' && userRole !== 'partner'   // tout le personnel
    if (id === 'police_mission') return hasTowsoft
    if (id === 'check_vehicle' || id === 'truck_check') return userRole !== 'garage' && userRole !== 'partner'   // check camion : tout le personnel (30/09/2026)
    if (id === 'paiements')      return accesPaiements && !enChauffeur
    if (id === 'bureau_du_jour') return userRole === 'superadmin' || (Array.isArray(sessionUser.roles) && sessionUser.roles.includes('superadmin'))
    if (id === 'admin')          return isAdmin && userModules.includes('admin')
    if (id === 'gardiennage_arrivee') return isAdmin || userModules.includes('fourriere')
    if (id === 'releve_parc')    return isAdmin || userModules.includes('fourriere')
    if (id === 'encaissement')   return userModules.includes('encaissement')
    if (id === 'finance')        return userModules.includes('encaissements') || userModules.includes('caisse')
    // Olivier 2026-06-08 : module Circuit Spa accessible aux dispatchers + admins
    // sans avoir besoin d un toggle explicite dans /admin/users.
    if (id === 'circuit')        return ['dispatcher', 'admin', 'superadmin'].includes(userRole)
                                     || (Array.isArray((sessionUser as any).roles) && (sessionUser as any).roles.some((r: string) => ['dispatcher', 'admin', 'superadmin'].includes(r)))
    // Francofolies : staff (admin/superadmin/dispatcher), module dédié, ou chauffeur.
    // Dispatch : même règle que la page (rôle dispatcher ou admin, rôles secondaires compris), pas le module (Olivier 29/11/2026).
    if (id === 'missions') {
      const roles = Array.isArray((sessionUser as any).roles) ? (sessionUser as any).roles : []
      return [userRole, ...roles].some((r: string) => ['admin', 'superadmin', 'dispatcher'].includes(r))
    }
    if (id === 'francofolies') {
      const roles = Array.isArray((sessionUser as any).roles) ? (sessionUser as any).roles : []
      return ['admin', 'superadmin', 'dispatcher'].includes(userRole)
        || userModules.includes('francofolies')
        || userRole === 'driver' || roles.includes('driver') || roles.includes('chauffeur')
    }
    return userModules.includes(id)
}
