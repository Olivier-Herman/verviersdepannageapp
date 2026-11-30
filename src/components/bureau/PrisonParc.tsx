'use client'

// Parc « prison » (refonte du bureau, Olivier 29/11/2026 — maquette LBVfTqq1NZH3jJXQGMu99c) : une cellule par véhicule,
// rouge = retenu, vert = peut sortir ; un appui ouvre le dossier. Les actions de terrain (placer, localiser, qualifier)
// restent dans la vue « Actions » (ancien écran du parc).
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { VICE_TITRE } from '@/components/layout/ChromeVice'
import type { CelluleParc } from '@/lib/parc/prison-types'

type Filtre = 'tous' | 'retenu' | 'libre' | 'remarque' | 'du'
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

export default function PrisonParc({ cellules }: { cellules: CelluleParc[] }) {
  const [filtre, setFiltre] = useState<Filtre>('tous')
  const [q, setQ] = useState('')
  const n = {
    tous: cellules.length,
    retenu: cellules.filter(c => c.etat === 'retenu').length,
    libre: cellules.filter(c => c.etat === 'libre').length,
    remarque: cellules.filter(c => c.remarque).length,
    du: cellules.filter(c => c.du).length,
  }
  const vis = useMemo(() => {
    const qq = norm(q)
    return cellules.filter(c =>
      (filtre === 'tous' || (filtre === 'retenu' && c.etat === 'retenu') || (filtre === 'libre' && c.etat === 'libre') || (filtre === 'remarque' && !!c.remarque) || (filtre === 'du' && c.du))
      && (!qq || norm(`${c.plaque || ''} ${c.nom} ${c.source} ${c.place || ''}`).includes(qq)))
  }, [cellules, filtre, q])

  const FILTRES: [Filtre, string, string][] = [
    ['tous', 'Tous', '#ffffff'], ['retenu', 'Retenus', '#ff4d5e'], ['libre', 'Peuvent sortir', '#3dff8a'], ['remarque', 'Remarques', '#ffb347'], ['du', 'À encaisser', '#6fb0ff'],
  ]
  return (
    <div className="max-w-[1500px] mx-auto px-3 lg:px-6 py-5 space-y-4">
      <section className="rounded-3xl p-5 lg:p-7 text-white relative overflow-hidden"
        style={{ background: 'repeating-linear-gradient(90deg, rgba(255,255,255,.07) 0 6px, transparent 6px 46px), radial-gradient(120% 140% at 0% 0%, #4a0d1c 0%, #1a0b16 55%, #0d0716 100%)' }}>
        <p className="text-xs font-mono tracking-widest opacity-75">FOURRIÈRE LEFIN</p>
        <h1 className="text-5xl lg:text-7xl leading-[0.95] tracking-wide mt-1" style={VICE_TITRE}>{n.tous} véhicules<br />sous clé</h1>
        <div className="flex flex-wrap gap-2 mt-5">
          {FILTRES.map(([k, l, c]) => (
            <button key={k} type="button" onClick={() => setFiltre(k)} aria-pressed={filtre === k}
              className={`min-w-[104px] min-h-[64px] rounded-2xl px-4 py-2 text-left border-2 transition-colors ${filtre === k ? 'bg-white/20 border-white' : 'bg-white/8 border-white/15 hover:bg-white/15'}`}>
              <b className="block text-3xl leading-none" style={{ ...VICE_TITRE, color: c }}>{n[k]}</b>
              <span className="text-sm opacity-90">{l}</span>
            </button>
          ))}
        </div>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Plaque, marque, zone…" aria-label="Chercher dans le parc"
          className="mt-4 w-full max-w-md h-12 rounded-xl bg-white/10 border border-white/20 px-4 text-white placeholder:text-white/60 outline-none focus:border-white" />
      </section>

      {vis.length === 0 ? <p className="text-center text-ink-secondary py-10">Aucun véhicule dans ce filtre.</p> : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
          {vis.map(c => {
            const retenu = c.etat === 'retenu'
            return (
              <Link key={c.id} href={`/dispatch/dossier/${c.id}`}
                className={`relative rounded-2xl border-2 p-3.5 flex flex-col gap-1.5 min-w-0 hover:-translate-y-0.5 transition-transform ${retenu ? 'border-red-300 bg-red-50 dark:border-red-500/50 dark:bg-red-500/10' : 'border-emerald-300 bg-emerald-50 dark:border-emerald-500/50 dark:bg-emerald-500/10'}`}
                style={retenu ? { backgroundImage: 'repeating-linear-gradient(90deg, rgba(220,38,38,.14) 0 4px, transparent 4px 28px)' } : undefined}>
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-lg tracking-wide ${retenu ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}`} style={VICE_TITRE}>{retenu ? '🔒 RETENU' : '🔓 PEUT SORTIR'}</span>
                  {c.place && <span className="font-mono text-xs font-bold rounded-md px-1.5 py-0.5 bg-white/80 text-gray-800 dark:bg-surface dark:text-ink border">{c.place}</span>}
                </div>
                <b className="text-gray-900 dark:text-ink text-[15.5px] truncate">{c.nom}</b>
                <span className="text-sm text-gray-700 dark:text-ink-secondary truncate">{c.raison}</span>
                {c.remarque && <span className="text-sm rounded-lg px-2 py-1 bg-orange-100 border border-orange-300 text-orange-900 dark:bg-orange-500/15 dark:border-orange-500/40 dark:text-orange-100 line-clamp-2">⚠ {c.remarque}</span>}
                <div className="flex items-center gap-2 mt-auto pt-1 flex-wrap">
                  {c.plaque && <span className="font-mono text-sm font-bold border-2 border-gray-900 rounded-md px-1.5 bg-white text-black">{c.plaque}</span>}
                  <span className="text-sm text-gray-700 dark:text-ink-secondary">{c.nuits} nuit{c.nuits > 1 ? 's' : ''}</span>
                  {c.du && c.montant != null && <span className="ml-auto text-xs font-bold rounded-full px-2 py-1 bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-200">À encaisser {c.montant.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</span>}
                  {c.du && c.montant == null && <span className="ml-auto text-xs font-bold rounded-full px-2 py-1 bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-200" title="Le propriétaire paie : le montant exact est dans le dossier">À encaisser · voir le dossier</span>}
                </div>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
