'use client'

// Accueil du bureau revu en « menu de jeu » (Olivier 29/11/2026, maquette LBVfTqq1NZH3jJXQGMu99c) : bonjour, ce qui
// attend, ce qui roule, puis les espaces et TOUS leurs écrans à un appui. Pas de menu sur le côté.
// Espaces et écrans = buildNavTree(…, espaces = true), mêmes droits que la barre du haut.
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { filterNavItems } from '@/components/layout/nav-items'
import { buildNavTree } from '@/components/layout/nav-tree'
import { VICE_TITRE } from '@/components/layout/ChromeVice'
import { ETAPES_ROUTE, type AccueilBureau as Donnees } from '@/lib/bureau/accueil-types'
import GardeBanner from '@/components/personnel/GardeBanner'
import MesAppelsPolice from '@/components/dispatch/MesAppelsPolice'
import NightSwitchCard from '@/components/personnel/NightSwitchCard'
import InterrupteurAssistants from '@/components/assistants/InterrupteurAssistants'

const TEINTE: Record<string, string> = {
  operations: '#ff2e88', fourriere: '#ff4d5e', facturation: '#2de2e6', finance: '#3dff8a',
  equipe: '#ffb347', achats: '#c39bff', reglages: '#8f7eb3',
}

function salut(d: Date) {
  // Heure de Bruxelles (toLocaleString renvoyait « 18 h », que Number ne lisait pas : « Bonjour » à 18 h 46).
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Brussels' }).format(d))
  return h < 5 || h >= 18 ? 'Bonsoir' : 'Bonjour'
}

export type ActionBureau = { id: string; label: string; subtitle: string; href: string; icon: string }
// Teintes des tuiles d'action, dans l'ordre (menu de jeu, comme l'accueil des chauffeurs).
const TEINTES_ACTIONS = ['#ff2e88', '#3dff8a', '#2de2e6', '#ffb347', '#c39bff', '#ff4d5e', '#ffd23f', '#6fb0ff']

export default function AccueilBureau({ d, prenom, actions = [] }: { d: Donnees; prenom: string; actions?: ActionBureau[] }) {
  const { data: session } = useSession()
  const u = (session?.user || {}) as any
  const [flags, setFlags] = useState<Record<string, boolean>>({})
  const [badges, setBadges] = useState<Record<string, number>>({})
  useEffect(() => { try { const c = JSON.parse(localStorage.getItem('vd_nav_cache') || '{}'); setFlags(c.flags || {}); setBadges(c.badges || {}) } catch {} }, [])
  const espaces = useMemo(() => {
    if (!u.role) return []
    const vis = filterNavItems({ userModules: u.modules || [], userRole: u.role, userRoles: u.roles || [], userNavOrder: null, flags } as any)
    return buildNavTree(vis, u.role, u.modules || [], true, flags).filter(m => m.visibleSections.length > 0 && TEINTE[m.key])
  }, [u.role, u.modules, u.roles, flags])
  const total = espaces.reduce((n, m) => n + m.visibleSections.length, 0)
  const [maintenant, setMaintenant] = useState<Date | null>(null)
  useEffect(() => { setMaintenant(new Date()); const t = setInterval(() => setMaintenant(new Date()), 60000); return () => clearInterval(t) }, [])
  const quand = maintenant ? maintenant.toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).toUpperCase() : ''

  const chiffres: Record<string, [string, string | number][]> = {
    operations: [['Sur la route', d.enRoute.length], ['À attribuer', d.aAttribuerNb]],
    fourriere: [['Retenus', d.retenus], ['Peuvent sortir', d.libres]],
    facturation: [['À facturer', d.aFacturer]],
  }
  const aTraiter = [
    ...d.aAttribuer.map(a => ({ ico: '📥', k: '#ff4d5e', titre: a.titre, detail: `${a.detail} · sans chauffeur`, href: `/dispatch/${a.id}`, bouton: 'Ouvrir' })),
    ...(d.aFacturer ? [{ ico: '🧾', k: '#2de2e6', titre: `${d.aFacturer} dossier${d.aFacturer > 1 ? 's' : ''} à facturer`, detail: 'Facturation', href: '/facturation/dossiers', bouton: 'Ouvrir' }] : []),
  ]

  return (
    <div className="max-w-[1500px] mx-auto px-3 lg:px-6 py-5 space-y-6 min-w-0 overflow-x-clip">
      <GardeBanner />
      <MesAppelsPolice />
      <NightSwitchCard />
      <InterrupteurAssistants partie="bandeau" />

      <section className="rounded-3xl p-5 lg:p-8 text-white overflow-hidden relative" style={{ background: 'radial-gradient(120% 120% at 0% 0%, #ff2e88 0%, #7a1fa2 45%, #140b22 100%)' }}>
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto] gap-6 items-end relative min-w-0">
          <div>
            <p className="text-xs font-mono tracking-widest opacity-80">{quand}</p>
            <h1 className="text-5xl lg:text-7xl leading-[0.95] tracking-wide mt-2" style={VICE_TITRE}>{maintenant ? salut(maintenant) : 'Bonjour'} {prenom}.<br />Où vas-tu ?</h1>
            <p className="mt-3 opacity-85 max-w-xl">Tout le bureau en un écran : ce qui attend, puis les espaces et leurs {total} écrans.</p>
          </div>
          <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-2 lg:gap-3 min-w-0">
            {[['Sur la route', d.enRoute.length, '/dispatch'], ['Retenus', d.retenus, '/fourriere'], ['À facturer', d.aFacturer, '/facturation/dossiers']].map(([l, n, h]) => (
              <Link key={String(l)} href={String(h)} className="rounded-2xl bg-white/12 hover:bg-white/20 backdrop-blur px-2 sm:px-3 lg:px-5 py-3 text-center min-w-0 lg:min-w-[96px]">
                <b className="block text-4xl lg:text-5xl leading-none" style={VICE_TITRE}>{n}</b>
                <span className="text-xs lg:text-sm opacity-90">{l}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Mes fonctions (Olivier 30/11/2026) : celles de l'ancien tableau de bord, en grandes tuiles comme le menu de jeu
          des chauffeurs — d'abord pour le téléphone, où il n'y a pas de barre d'espaces. */}
      {actions.length > 0 && (
        <section>
          <h2 className="text-2xl tracking-wide text-ink" style={VICE_TITRE}>MES FONCTIONS</h2>
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] md:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(6,minmax(0,1fr))] gap-2.5 sm:gap-3 mt-3">
            {actions.map((a, i) => {
              const k = TEINTES_ACTIONS[i % TEINTES_ACTIONS.length]
              return (
                <Link key={a.id} href={a.href} className="min-w-0 overflow-hidden min-h-[104px] rounded-2xl border bg-surface p-3 sm:p-3.5 flex flex-col gap-1 hover:-translate-y-0.5 transition-transform active:scale-[0.98]"
                  style={{ borderTop: `5px solid ${k}`, boxShadow: `inset 0 0 0 1px ${k}22` }}>
                  <span className="text-3xl leading-none" aria-hidden>{a.icon}</span>
                  <b className="text-[15px] sm:text-lg leading-tight tracking-wide text-ink mt-1 break-words hyphens-auto" lang="fr" style={VICE_TITRE}>{a.label.toUpperCase()}</b>
                  {a.subtitle && <small className="text-xs text-ink-secondary leading-snug line-clamp-2">{a.subtitle}</small>}
                </Link>
              )
            })}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
        <section className="bg-surface border rounded-2xl p-4 min-w-0">
          <h2 className="text-xl tracking-wide text-ink mb-3" style={VICE_TITRE}>⚡ À TRAITER MAINTENANT <span className="text-ink-muted">{aTraiter.length}</span></h2>
          {aTraiter.length === 0 ? <p className="text-ink-secondary text-sm py-6 text-center">Rien en attente. Belle journée.</p> : (
            <div className="space-y-2">
              {aTraiter.map((a, i) => (
                <div key={i} className="flex items-center gap-3 rounded-xl border bg-surface-2 px-3 py-2.5" style={{ borderLeft: `5px solid ${a.k}` }}>
                  <span className="text-2xl" aria-hidden>{a.ico}</span>
                  <span className="flex-1 min-w-0"><b className="block text-ink truncate">{a.titre}</b><small className="block text-ink-secondary truncate">{a.detail}</small></span>
                  <Link href={a.href} className="shrink-0 h-11 px-4 rounded-xl bg-brand text-white font-semibold grid place-items-center">{a.bouton}</Link>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="bg-surface border rounded-2xl p-4 min-w-0">
          <h2 className="text-xl tracking-wide text-ink mb-3" style={VICE_TITRE}>🚚 SUR LA ROUTE <span className="text-ink-muted">{d.enRoute.length}</span></h2>
          {d.enRoute.length === 0 ? <p className="text-ink-secondary text-sm py-6 text-center">Aucune dépanneuse en mission.</p> : (
            <div className="space-y-2">
              {d.enRoute.slice(0, 6).map(m => (
                <Link key={m.id} href={`/dispatch/dossier/${m.id}`} className="relative block rounded-xl border bg-surface-2 pl-4 pr-3 py-2.5 hover:border-brand overflow-hidden">
                  <span aria-hidden className={`absolute left-0 inset-y-0 w-[5px] ${m.couleur || 'bg-brand'}`} />
                  <div className="flex items-center gap-3">
                    {m.plaque && <span className="font-mono text-sm font-bold border-2 border-ink rounded-md px-1.5 bg-white text-black shrink-0">{m.plaque}</span>}
                    <span className="flex-1 min-w-0"><b className="block text-ink truncate">{m.vehicule || 'Véhicule'}</b><small className="block text-ink-secondary truncate">{[m.chauffeur, m.ville, m.source].filter(Boolean).join(' · ')}</small></span>
                    <span className="shrink-0 text-xs font-bold rounded-full px-2 py-1 bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-200">{ETAPES_ROUTE[m.etape]}</span>
                  </div>
                  <div className="grid grid-cols-6 gap-1 mt-2" aria-label={`Étape : ${ETAPES_ROUTE[m.etape]}`}>
                    {ETAPES_ROUTE.map((l, i) => <span key={l} className={`h-1.5 rounded-full ${i < m.etape ? 'bg-emerald-500' : i === m.etape ? 'bg-amber-400' : 'bg-gray-300/60'}`} />)}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>

      <section>
        <h2 className="text-2xl tracking-wide text-ink" style={VICE_TITRE}>LES ESPACES <small className="text-sm text-ink-muted font-sans tracking-normal">{total} écrans, rien ne disparaît</small></h2>
        <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] md:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(4,minmax(0,1fr))] gap-3 mt-3">
          {espaces.map(m => {
            const n = m.visibleSections.reduce((s, x) => s + (badges[x.href] || 0), 0)
            return (
              <Link key={m.key} href={m.visibleSections[0].href} className="relative min-w-0 overflow-hidden rounded-2xl border bg-surface p-4 hover:-translate-y-0.5 transition-transform" style={{ borderTop: `5px solid ${TEINTE[m.key]}` }}>
                {n > 0 && <span className="absolute top-3 right-3 min-w-[24px] h-6 px-2 rounded-full bg-brand text-white text-xs font-bold grid place-items-center">{n}</span>}
                <span className="text-3xl" aria-hidden>{m.icon}</span>
                <h3 className="text-xl sm:text-2xl tracking-wide text-ink mt-1 break-words" style={VICE_TITRE}>{m.label.toUpperCase()}</h3>
                <ul className="mt-2 space-y-0.5 text-sm">
                  {/* Espaces sans chiffre dédié : les pastilles de leurs onglets (mêmes chiffres que le menu), sinon « rien en attente ». */}
                  {(chiffres[m.key] || (() => {
                    const l = m.visibleSections.filter(x => (badges[x.href] || 0) > 0).slice(0, 3).map(x => [x.label, badges[x.href]] as [string, number])
                    return l.length ? l : [['Rien en attente', '✓'] as [string, string]]
                  })()).map(([l, v]) => <li key={l} className="flex justify-between gap-2 text-ink-secondary min-w-0"><span className="truncate">{l}</span><b className="text-ink shrink-0">{v}</b></li>)}
                </ul>
              </Link>
            )
          })}
        </div>
      </section>

      <section>
        <h2 className="text-2xl tracking-wide text-ink" style={VICE_TITRE}>TOUS LES ÉCRANS <small className="text-sm text-ink-muted font-sans tracking-normal">un appui</small></h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 mt-3 min-w-0">
          {espaces.map(m => (
            <section key={m.key} className="rounded-2xl border bg-surface p-4 min-w-0">
              <h3 className="text-lg tracking-wide mb-2 text-ink" style={{ ...VICE_TITRE, borderLeft: `4px solid ${TEINTE[m.key]}`, paddingLeft: 8 }}>{m.icon} {m.label.toUpperCase()} <span className="text-ink-muted">{m.visibleSections.length}</span></h3>
              <div className="flex flex-wrap gap-1.5">
                {m.visibleSections.map(s => <Link key={s.href} href={s.href} className="h-10 px-3 rounded-lg border bg-surface-2 text-sm font-semibold text-ink-secondary hover:text-ink grid place-items-center">{s.label}</Link>)}
              </div>
            </section>
          ))}
        </div>
      </section>

      <p className="text-center text-sm text-ink-muted"><Link href="/dashboard?vue=ancien" className="underline">Ancien tableau de bord</Link></p>
    </div>
  )
}
