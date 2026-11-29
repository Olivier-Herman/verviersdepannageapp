'use client'

import MesAppelsPolice from '@/components/dispatch/MesAppelsPolice'
import { useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import type { Session } from 'next-auth'
import AppShell from '@/components/layout/AppShell'
import AmbientBackground from '@/components/AmbientBackground'
import GardeBanner from '@/components/personnel/GardeBanner'
import NightSwitchCard from '@/components/personnel/NightSwitchCard'
import { chauffeurModules } from '@/lib/work-mode-view'
import TalkieEntry from '@/components/personnel/TalkieEntry'
import InterrupteurAssistants from '@/components/assistants/InterrupteurAssistants'
import { T } from '@/lib/i18n/T'
import { useT } from '@/lib/i18n/I18nProvider'

// ─────────────────────────────────────────────────────────
// CONFIGURATION DES SECTIONS
// ─────────────────────────────────────────────────────────

type IconColor = 'brand' | 'success' | 'info' | 'warning' | 'purple' | 'alert'

const ICON_COLOR_CLASSES: Record<IconColor, string> = {
  brand:   'bg-brand-soft text-brand',
  success: 'bg-success-soft text-success',
  info:    'bg-info-soft text-info',
  warning: 'bg-warning-soft text-warning',
  purple:  'bg-purple-soft text-purple',
  alert:   'bg-alert-soft text-alert',
}

interface ActionItem {
  id:           string
  label:        string  // fallback FR si i18nKey absent
  subtitle:     string
  href:         string
  icon:         string
  color:        IconColor
  i18nKey?:     string  // cle dictionnaire (dashboard.tile_xxx_label)
  i18nSubKey?:  string  // cle dictionnaire pour le sous-titre
}

interface ModuleItem {
  id:        string
  label:     string
  href:      string
  icon:      string
  color:     IconColor
  i18nKey?:  string
}

// Section 1 — actions principales (mises en avant, grandes cards)
// `police_mission` est conditionnel sur hasTowsoft (1ère position si présent)
const MAIN_ACTIONS: ActionItem[] = [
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
const MODULES: ModuleItem[] = [
  { id: 'check_vehicle', label: 'Check Véhicule',  href: '/check-vehicule', icon: '🔍', color: 'info',    i18nKey: 'dashboard.tile_check_label'   },
  { id: 'tgr',           label: 'TGR Touring',     href: '/services/tgr',   icon: '🛡️', color: 'purple',  i18nKey: 'dashboard.tile_tgr_label'     },
  { id: 'circuit',       label: 'Circuit Spa',     href: '/circuit',        icon: '🏁', color: 'info'   },
  { id: 'francofolies',  label: 'Francofolies',    href: '/francofolies',   icon: '🎪', color: 'brand'  },
  { id: 'finance',       label: 'Finance',         href: '/finance',        icon: '💵', color: 'success', i18nKey: 'dashboard.tile_finance_label' },
  { id: 'admin',         label: 'Réglages',        href: '/admin',          icon: '⚙️', color: 'alert',   i18nKey: 'dashboard.tile_admin_label'   },
  { id: 'depose',        label: 'Dépose Véhicule', href: '/depose',         icon: '🗺️', color: 'warning', i18nKey: 'dashboard.tile_depose_label'  },
]

// ─────────────────────────────────────────────────────────
// COMPOSANT PRINCIPAL
// ─────────────────────────────────────────────────────────

export default function DashboardClient({
  session,
  hasTowsoft = false,
  accesPaiements = false,
  enChauffeur = false,
}: {
  session: Session
  hasTowsoft?: boolean
  accesPaiements?: boolean
  enChauffeur?: boolean
}) {
  // Mode Chauffeur (Olivier 05/11/2026) : l'accueil d'un chauffeur.
  const sessionUser = (enChauffeur
    ? { ...session.user, role: 'driver', roles: ['driver'], modules: chauffeurModules((session.user as any).modules || []) }
    : session.user) as any
  const userModules: string[] = sessionUser.modules || []
  const userRole: string      = sessionUser.role || ''
  const isAdmin               = ['admin', 'superadmin'].includes(userRole)

  // Si on arrive ici via une notification push (service worker fallback iOS PWA),
  // un query param ?redirect=/mission/abc nous indique où aller vraiment.
  const router = useRouter()
  const searchParams = useSearchParams()
  useEffect(() => {
    const redirect = searchParams.get('redirect')
    if (redirect && redirect.startsWith('/')) {
      router.replace(redirect)
    }
  }, [searchParams, router])

  // ── Filtrage selon les modules accordés ──
  const isVisible = (id: string): boolean => {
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

  const visibleActions = MAIN_ACTIONS.filter(a => isVisible(a.id))
  const visibleModules = MODULES.filter(m => isVisible(m.id))

  const isEmpty = visibleActions.length === 0 && visibleModules.length === 0
  const { t } = useT()

  return (
    <AppShell
      title={t('dashboard.page_title')}
      backHref="/dashboard"
      userRole={userRole}
      userName={session.user?.name ?? ''}
      userEmail={session.user?.email ?? undefined}
      userId={sessionUser.id}
      userModules={userModules}
    >
      <AmbientBackground>
        <div className="px-4 lg:px-8 py-5 lg:py-8 max-w-5xl mx-auto">
          <GardeBanner />
          <MesAppelsPolice />
          {!enChauffeur && <NightSwitchCard />}
          <TalkieEntry />
          {!enChauffeur && <InterrupteurAssistants partie="bandeau" />}

          {/* Hero header — desktop visible, mobile garde le header sticky AppShell */}
          <div className="hidden lg:block mb-8 ambient-fade-up">
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-brand/20 via-purple-500/15 to-info/15 flex items-center justify-center text-2xl shadow-lg shadow-brand/10 flex-shrink-0">
                <span className="ambient-sparkle">👋</span>
              </div>
              <div>
                <h1 className="font-display text-ink text-2xl lg:text-3xl font-bold leading-tight">
                  <T k="dashboard.hello" params={{ name: session.user?.name?.split(' ')[0] || '' }} />
                </h1>
                <p className="text-ink-muted text-sm mt-1"><T k="dashboard.intro" /></p>
              </div>
            </div>
          </div>

          {/* Section 1 — Actions principales */}
          {visibleActions.length > 0 && (
            <section className="mb-8 ambient-fade-up ambient-stagger-1">
              <h2 className="text-ink-muted text-xs font-semibold uppercase tracking-widest mb-3">
                <T k="dashboard.section_main" />
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {visibleActions.map(item => <ActionCard key={item.id} item={item} />)}
              </div>
            </section>
          )}

          {/* Section 2 — Modules */}
          {visibleModules.length > 0 && (
            <section className="mb-8 ambient-fade-up ambient-stagger-2">
              <h2 className="text-ink-muted text-xs font-semibold uppercase tracking-widest mb-3">
                <T k="dashboard.section_modules" />
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {visibleModules.map(item => <ModuleCard key={item.id} item={item} />)}
              </div>
            </section>
          )}

          {/* Mes assistants — sous les modules (Olivier 28/10/2026), Olivier seul */}
          {!enChauffeur && <InterrupteurAssistants partie="bloc" />}

          {/* Appels rapides (Dépannage, Fourrière, Rent a Car) retirés le 28/10/2026 : jamais utilisés (Olivier). */}

          {/* Empty state */}
          {isEmpty && (
            <div className="text-center py-16 border-2 border-dashed rounded-card text-ink-muted ambient-fade-up">
              <p className="text-4xl mb-3" aria-hidden="true">🔒</p>
              <p className="font-display font-semibold text-ink mb-1"><T k="dashboard.empty_title" /></p>
              <p className="text-sm"><T k="dashboard.empty_subtitle" /></p>
            </div>
          )}
        </div>
      </AmbientBackground>
    </AppShell>
  )
}

// ─────────────────────────────────────────────────────────
// SOUS-COMPOSANTS
// ─────────────────────────────────────────────────────────

function ActionCard({ item }: { item: ActionItem }) {
  return (
    <Link
      href={item.href}
      className="group bg-surface border rounded-card shadow-card p-5 flex items-start gap-4 transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md hover:border-strong"
    >
      <div
        aria-hidden="true"
        className={`w-10 h-10 rounded-md flex items-center justify-center text-lg flex-shrink-0 ${ICON_COLOR_CLASSES[item.color]}`}
      >
        {item.icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-display text-ink font-bold text-[15px] leading-tight">
          {item.i18nKey ? <T k={item.i18nKey} /> : item.label}
        </p>
        <p className="text-ink-muted text-xs mt-1">
          {item.i18nSubKey ? <T k={item.i18nSubKey} /> : item.subtitle}
        </p>
        <p className="text-ink-secondary text-xs font-semibold mt-3 group-hover:text-brand transition-colors">
          <T k="dashboard.open" />
        </p>
      </div>
    </Link>
  )
}

function ModuleCard({ item }: { item: ModuleItem }) {
  return (
    <Link
      href={item.href}
      className="bg-surface border rounded-md shadow-card p-4 flex items-center gap-3 transition-all duration-150 hover:-translate-y-px hover:shadow-md hover:border-strong"
    >
      <div
        aria-hidden="true"
        className={`w-8 h-8 rounded-md flex items-center justify-center text-base flex-shrink-0 ${ICON_COLOR_CLASSES[item.color]}`}
      >
        {item.icon}
      </div>
      <span className="text-ink text-sm font-medium truncate">
        {item.i18nKey ? <T k={item.i18nKey} /> : item.label}
      </span>
    </Link>
  )
}
