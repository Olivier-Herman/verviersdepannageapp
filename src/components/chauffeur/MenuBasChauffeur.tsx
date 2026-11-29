'use client'
// Menu du bas de l'espace chauffeur (Olivier 29/11/2026, chantier « Vice ») : Missions · Encaisser · Momo Market · Plus.
// Un bouton dont le chauffeur n'a pas le droit disparaît (les autres s'élargissent). « Plus » ouvre le menu habituel.
// Préversion `chauffeur_v2` (Franck, Olivier, Mobi). Sur téléphone seulement ; au-dessus, le menu de gauche suffit.
// Comme la barre d'onglets du bureau, il publie sa hauteur (--vd-tabbar-h + classe vd-tabbar) pour que les boutons
// flottants et les barres d'action fixées en bas remontent au-dessus de lui (globals.css).
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { T } from '@/lib/i18n/T'

export default function MenuBasChauffeur({ encaisser, momo, onPlus }: { encaisser: boolean; momo: boolean; onPlus: () => void }) {
  const path = usePathname() || ''
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement
    const apply = () => { root.style.setProperty('--vd-tabbar-h', `${el.getBoundingClientRect().height}px`); root.classList.add('vd-tabbar') }
    apply()
    const ro = new ResizeObserver(apply); ro.observe(el)
    return () => { ro.disconnect(); root.classList.remove('vd-tabbar'); root.style.removeProperty('--vd-tabbar-h') }
  }, [])
  const onglets = [
    { href: '/mission', k: 'driver_menu.missions', ico: '🚛', actif: path === '/mission' || path.startsWith('/mission/') },
    ...(encaisser ? [{ href: '/encaissement', k: 'driver_menu.collect', ico: '💳', actif: path.startsWith('/encaissement') }] : []),
    ...(momo ? [{ href: '/missions-dispo', k: 'driver_menu.market', ico: '🛒', actif: path.startsWith('/missions-dispo') }] : []),
  ]
  return (
    <nav ref={ref} aria-label="Menu chauffeur"
      className="vd-tabbar-el lg:hidden fixed bottom-0 inset-x-0 z-30 bg-surface/95 backdrop-blur-md border-t safe-bottom shadow-[0_-6px_24px_rgb(0_0_0/0.18)]">
      <div className="grid gap-1 px-2 pt-1.5 pb-2" style={{ gridTemplateColumns: `repeat(${onglets.length + 1}, minmax(0, 1fr))` }}>
        {onglets.map(o => (
          <Link key={o.href} href={o.href} aria-current={o.actif ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[52px] rounded-xl text-[11.5px] font-semibold leading-tight ${o.actif ? 'text-brand bg-brand/10' : 'text-ink-muted'}`}>
            <span className="text-[22px] leading-none" aria-hidden>{o.ico}</span>
            <span className="max-w-full truncate px-0.5"><T k={o.k} /></span>
            {o.actif && <span aria-hidden className="absolute top-0 inset-x-6 h-0.5 rounded-full bg-brand shadow-[0_0_8px_rgb(var(--brand-rgb)/0.8)]" />}
          </Link>
        ))}
        <button type="button" onClick={onPlus}
          className="flex flex-col items-center justify-center gap-0.5 min-h-[52px] rounded-xl text-[11.5px] font-semibold leading-tight text-ink-muted">
          <span className="text-[22px] leading-none" aria-hidden>☰</span>
          <span><T k="driver_menu.more" /></span>
        </button>
      </div>
    </nav>
  )
}
