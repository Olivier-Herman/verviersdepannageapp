'use client'

import MesAppelsPolice from '@/components/dispatch/MesAppelsPolice'
import { AlerteMesDocuments } from '@/components/documents/EtatDocuments'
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
import { ICON_COLOR_CLASSES, MAIN_ACTIONS, MODULES, actionVisible, type ActionItem, type ModuleItem } from '@/lib/dashboard/actions'

// ─────────────────────────────────────────────────────────
// CONFIGURATION DES SECTIONS
// ─────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────
// COMPOSANT PRINCIPAL
// ─────────────────────────────────────────────────────────

export default function DashboardClient({
  session,
  hasTowsoft = false,
  accesPaiements = false,
  masquees = [],
  enChauffeur = false,
}: {
  session: Session
  hasTowsoft?: boolean
  accesPaiements?: boolean
  masquees?: string[]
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

  const isVisible = (id: string) => !masquees.includes(id) && actionVisible(id, { userRole, userModules, sessionUser, hasTowsoft, accesPaiements, enChauffeur })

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
          <AlerteMesDocuments />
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
