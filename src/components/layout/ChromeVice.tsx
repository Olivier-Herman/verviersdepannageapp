'use client'

// Bureau sans menu latéral (refonte du bureau, Olivier 29/11/2026 — maquette https://claude.ai/artifact/LBVfTqq1NZH3jJXQGMu99c).
// Réservé aux pilotes de la préversion « bureau_v2 » (Olivier Herman, Mobi, Jona) ; les autres gardent l'AppShell actuel.
//
//  - en haut : le logo (retour à l'accueil), les ESPACES (Opérations, Fourrière, Facturation, Finance, Équipe, Achats,
//    Réglages), la recherche, le profil ;
//  - dessous : les ONGLETS de l'espace courant, groupés par intertitre comme dans la maquette ;
//  - sur téléphone : une barre du bas Accueil · Dispatch · Fourrière · Chercher · Espaces.
// Espaces et onglets viennent de buildNavTree(…, espaces = true) : exactement les mêmes droits que le menu actuel,
// alignés le 29/11/2026 sur ce que chaque page accepte (une entrée sans accès ne s'affiche jamais).

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BuiltModule, NavSection } from './nav-tree'

// Couleur de chaque espace (maquette).
const TEINTE: Record<string, string> = {
  operations: '#ff2e88', fourriere: '#ff4d5e', facturation: '#2de2e6', finance: '#3dff8a',
  equipe: '#ffb347', achats: '#c39bff', reglages: '#8f7eb3',
}
// En mode clair, ces néons ne se lisent pas sur fond blanc : version foncée de chaque teinte (relevé du 29/11).
const TEINTE_CLAIR: Record<string, string> = {
  operations: '#c2185b', fourriere: '#c0182b', facturation: '#0e7490', finance: '#047857',
  equipe: '#b45309', achats: '#6d28d9', reglages: '#5b4a85',
}
export const VICE_TITRE = { fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }

/** L'onglet qui correspond le mieux à l'adresse (le plus long début commun). */
function meilleur(path: string, hrefs: string[]): string | null {
  let best: string | null = null
  for (const h of hrefs) {
    const base = h.split('?')[0]
    if (path === base || path.startsWith(base + '/')) { if (!best || base.length > best.split('?')[0].length) best = h }
  }
  return best
}

export default function ChromeVice({ modules, badges, userName, onPalette, onEspaces, outils, profil }: {
  modules: BuiltModule[]
  badges: Record<string, number>
  userName: string
  onPalette: () => void
  onEspaces: () => void
  /** Boutons de l'en-tête actuel (Chauffeur / Dispatch, alertes, camion) : gardés tels quels. */
  outils?: React.ReactNode
  /** Contenu du menu du profil (profil, en service, thème, déconnexion). */
  profil: React.ReactNode
}) {
  const path = usePathname() || ''
  const espaces = useMemo(() => modules.filter(m => m.visibleSections.length > 0 || m.href), [modules])
  // Espace courant : celui dont un onglet correspond à l'adresse.
  const courant = useMemo(() => {
    let best: { m: BuiltModule; h: string } | null = null
    for (const m of espaces) {
      const hrefs = m.visibleSections.length ? m.visibleSections.map(s => s.href) : m.href ? [m.href] : []
      const h = meilleur(path, hrefs)
      if (h && (!best || h.length > best.h.length)) best = { m, h }
    }
    return best
  }, [espaces, path])
  const lien = (m: BuiltModule) => m.visibleSections[0]?.href || m.href || '/dashboard'
  // Total de l'espace = somme des pastilles de SES onglets, chaque travail compté une fois : un onglet parent (/facturation)
  // ne s'ajoute pas à son sous-onglet qui compte la même chose (/facturation/dossiers) — 30/11/2026, compteurs incohérents.
  const compte = (m: BuiltModule) => {
    const secs = m.visibleSections.length ? m.visibleSections : [{ href: m.href || '' } as NavSection]
    return secs.filter(s => !secs.some(o => o.href !== s.href && o.href.startsWith(s.href + '/') && (badges[o.href] || 0) > 0))
      .reduce((n, s) => n + (badges[s.href] || 0), 0)
  }

  const [ouvert, setOuvert] = useState(false)
  const refProfil = useRef<HTMLDivElement>(null)
  useEffect(() => { setOuvert(false) }, [path])
  useEffect(() => {
    if (!ouvert) return
    const h = (e: MouseEvent) => { if (refProfil.current && !refProfil.current.contains(e.target as Node)) setOuvert(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [ouvert])

  const initiale = (userName || '?').trim().charAt(0).toUpperCase()
  const onglets = courant?.m.visibleSections || []

  // Hauteur de la barre du bas publiée comme MobileTabBar : globals.css (.vd-tabbar) remonte d'autant toute barre
  // d'action fixée en bas (« Créer le lot » des paiements était caché dessous — Olivier 10/12/2026).
  const barreRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = barreRef.current
    if (!el) return
    const root = document.documentElement
    const apply = () => { root.style.setProperty('--vd-tabbar-h', `${el.getBoundingClientRect().height}px`); root.classList.add('vd-tabbar') }
    apply()
    const ro = new ResizeObserver(apply); ro.observe(el)
    return () => { ro.disconnect(); root.classList.remove('vd-tabbar'); root.style.removeProperty('--vd-tabbar-h') }
  }, [])

  return (
    <>
      <header className="sticky top-0 z-30 bg-surface backdrop-blur border-b safe-top">
        <div className="max-w-[1500px] mx-auto px-3 lg:px-6 h-16 flex items-center gap-3 min-w-0">
          <Link href="/dashboard" aria-label="Accueil" className="shrink-0 text-2xl leading-none tracking-wide text-ink" style={VICE_TITRE}>
            VD<span className="text-brand">SOFT</span>
          </Link>
          {/* Espaces : visibles en écran large ; sur téléphone, la barre du bas et le bouton Espaces. */}
          <nav aria-label="Espaces" className="hidden lg:flex items-center gap-1 min-w-0 overflow-x-auto">
            {espaces.map(m => {
              const actif = courant?.m.key === m.key
              const n = compte(m)
              return (
                <Link key={m.key} href={lien(m)} aria-current={actif ? 'page' : undefined}
                  style={{ ['--k' as any]: TEINTE[m.key] || 'rgb(var(--brand-rgb))' }}
                  className={`relative shrink-0 inline-flex items-center gap-1.5 h-11 px-3 rounded-xl text-[15px] font-semibold transition-colors ${actif ? 'bg-surface-2 text-ink shadow-[inset_0_-3px_0_var(--k)]' : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'}`}>
                  <span aria-hidden>{m.icon}</span>{m.label}
                  {n > 0 && <span title={`${n} à traiter dans ${m.label} (total des onglets)`} className="min-w-[20px] h-5 px-1.5 rounded-full bg-brand text-white text-[11px] font-bold grid place-items-center">{n > 99 ? '99+' : n}</span>}
                </Link>
              )
            })}
          </nav>
          <div className="ml-auto flex items-center gap-2 shrink-0">
            <button type="button" onClick={onPalette}
              className="hidden md:inline-flex items-center gap-2 h-11 px-3 rounded-xl border bg-surface-2 text-ink-muted hover:text-ink text-sm min-w-[220px]">
              <span aria-hidden>🔎</span><span className="flex-1 text-left">Plaque, dossier, écran…</span>
              <kbd className="text-[11px] font-mono border rounded px-1.5 py-0.5">Ctrl K</kbd>
            </button>
            <button type="button" onClick={onPalette} aria-label="Chercher" className="md:hidden w-11 h-11 rounded-xl border bg-surface-2 grid place-items-center">🔎</button>
            {outils}
            <div className="relative" ref={refProfil}>
              <button type="button" onClick={() => setOuvert(o => !o)} aria-label="Mon profil" aria-expanded={ouvert}
                className="w-11 h-11 rounded-full bg-brand text-white font-bold grid place-items-center text-lg" style={VICE_TITRE}>{initiale}</button>
              {ouvert && (
                <div className="absolute right-0 top-[52px] w-72 bg-surface border rounded-2xl shadow-2xl p-2 z-50 space-y-1">
                  <div className="flex justify-end"><button type="button" onClick={() => setOuvert(false)} aria-label="Fermer" className="w-9 h-9 rounded-lg text-ink-secondary hover:bg-surface-hover">✕</button></div>
                  {profil}
                </div>
              )}
            </div>
          </div>
        </div>
        {/* Onglets de l'espace courant (groupés par intertitre). */}
        {courant && onglets.length > 0 && (
          <nav aria-label="Écrans de l'espace" className="border-t bg-surface">
            <div className="max-w-[1500px] mx-auto px-3 lg:px-6 flex items-center gap-1 overflow-x-auto py-1.5">
              <span className="shrink-0 pr-2 text-sm font-bold vd-teinte" style={{ ...VICE_TITRE, ['--k' as any]: TEINTE[courant.m.key], ['--kc' as any]: TEINTE_CLAIR[courant.m.key] }}>
                {courant.m.icon} {courant.m.label.toUpperCase()}
              </span>
              {onglets.map(s => {
                const actif = s.href === courant.h
                const n = badges[s.href] || 0
                return (
                  <span key={s.href} className="shrink-0 inline-flex items-center gap-1">
                    {s.heading && <><span className="w-px h-6 bg-[rgb(var(--border-rgb,0_0_0)/0.15)] border-l mx-1" aria-hidden /><span className="text-[11px] uppercase tracking-wider text-ink-muted font-semibold pr-1">{s.heading}</span></>}
                    <Link href={s.href} aria-current={actif ? 'page' : undefined}
                      className={`inline-flex items-center gap-1.5 h-10 px-3 rounded-lg text-sm font-semibold transition-colors ${actif ? 'bg-ink text-surface' : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'}`}>
                      {s.label}
                      {n > 0 && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-brand text-white text-[10px] font-bold grid place-items-center">{n > 99 ? '99+' : n}</span>}
                    </Link>
                  </span>
                )
              })}
            </div>
          </nav>
        )}
      </header>

      {/* Barre du bas (téléphone). */}
      <nav ref={barreRef} aria-label="Raccourcis" className="vd-tabbar-el lg:hidden fixed bottom-0 inset-x-0 z-30 bg-surface backdrop-blur border-t grid grid-flow-col auto-cols-fr pb-[env(safe-area-inset-bottom)]">
        {[
          { k: 'accueil', i: '🏠', l: 'Accueil', href: '/dashboard', actif: path === '/dashboard' },
          { k: 'operations', i: '📡', l: 'Dispatch', href: espaces.find(m => m.key === 'operations') ? lien(espaces.find(m => m.key === 'operations')!) : null, actif: courant?.m.key === 'operations' },
          { k: 'fourriere', i: '🚓', l: 'Fourrière', href: espaces.find(m => m.key === 'fourriere') ? lien(espaces.find(m => m.key === 'fourriere')!) : null, actif: courant?.m.key === 'fourriere' },
        ].filter(b => b.href).map(b => (
          <Link key={b.k} href={b.href!} aria-current={b.actif ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-0.5 h-16 text-[11px] font-semibold ${b.actif ? 'text-brand' : 'text-ink-secondary'}`}>
            <span className="text-xl" aria-hidden>{b.i}</span>{b.l}
          </Link>
        ))}
        <button type="button" onClick={onPalette} className="flex flex-col items-center justify-center gap-0.5 h-16 text-[11px] font-semibold text-ink-secondary"><span className="text-xl" aria-hidden>🔎</span>Chercher</button>
        <button type="button" onClick={onEspaces} className="flex flex-col items-center justify-center gap-0.5 h-16 text-[11px] font-semibold text-ink-secondary"><span className="text-xl" aria-hidden>☰</span>Espaces</button>
      </nav>
    </>
  )
}
