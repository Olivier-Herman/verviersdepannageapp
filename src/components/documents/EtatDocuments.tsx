'use client'
// src/components/documents/EtatDocuments.tsx
//
// Pastille « documents » d'un chauffeur au Dispatch (Olivier 11/12/2026) : rien si tout est en ordre,
// jaune à 6 mois d'une échéance, orange à 3 mois, rouge à 1 mois, rouge foncé si un document est périmé
// ou si la carte de conducteur manque. Gris : documents pas encore enregistrés. Jamais bloquant.

import { useEffect, useState } from 'react'

export type Niveau = 'probleme' | 'm1' | 'm3' | 'm6' | 'a_completer' | 'ok'
export interface EtatDocuments { niveau: Niveau; details: { type: string; libelle: string; etat: 'perime' | 'absent' | 'manquant' | 'echeance'; date: string | null; jours: number | null }[] }

// Une seule lecture partagée par tous les écrans ouverts, renouvelée au plus toutes les 5 minutes.
let memo: { at: number; data: Record<string, EtatDocuments> } | null = null
let enCours: Promise<Record<string, EtatDocuments>> | null = null
function charger(): Promise<Record<string, EtatDocuments>> {
  if (memo && Date.now() - memo.at < 5 * 60_000) return Promise.resolve(memo.data)
  if (!enCours) enCours = fetch('/api/documents/etat-chauffeurs', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : {})).catch(() => ({}))
    .then(d => { memo = { at: Date.now(), data: d || {} }; enCours = null; return memo.data })
  return enCours
}

export function useEtatDocuments(): Record<string, EtatDocuments> {
  const [etat, setEtat] = useState<Record<string, EtatDocuments>>(memo?.data || {})
  useEffect(() => { let off = false; charger().then(d => { if (!off) setEtat(d) }); return () => { off = true } }, [])
  return etat
}

const STYLE: Record<Exclude<Niveau, 'ok'>, { cls: string; court: string }> = {
  probleme:    { cls: 'bg-red-100 text-red-800 border-red-300', court: 'Document à régler' },
  m1:          { cls: 'bg-red-50 text-red-700 border-red-200', court: 'Échéance < 1 mois' },
  m3:          { cls: 'bg-orange-100 text-orange-800 border-orange-300', court: 'Échéance < 3 mois' },
  m6:          { cls: 'bg-amber-100 text-amber-800 border-amber-300', court: 'Échéance < 6 mois' },
  a_completer: { cls: 'bg-stone-100 text-stone-700 border-stone-300', court: 'Documents à compléter' },
}

const date = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '')

/** Une ligne par document concerné, lisible par le dispatcheur. */
export function lignesDocuments(e?: EtatDocuments): string[] {
  if (!e) return []
  const graves = e.details.filter(d => d.etat !== 'manquant')
  const manquants = e.details.filter(d => d.etat === 'manquant')
  return [
    ...graves.map(d => d.etat === 'absent' ? `${d.libelle} : pas de carte`
      : d.etat === 'perime' ? `${d.libelle} : périmé depuis le ${date(d.date)}`
      : `${d.libelle} : expire le ${date(d.date)} (${d.jours} j)`),
    ...(manquants.length ? [`Pas encore dans l'app : ${manquants.map(d => d.libelle.toLowerCase()).join(', ')}`] : []),
  ]
}

export function PictoDocuments({ etat, grand = false }: { etat?: EtatDocuments; grand?: boolean }) {
  if (!etat || etat.niveau === 'ok') return null
  const s = STYLE[etat.niveau]
  return (
    <span title={lignesDocuments(etat).join('\n')}
      className={`inline-flex items-center gap-1 rounded-full border font-bold whitespace-nowrap ${s.cls} ${grand ? 'px-2.5 py-1 text-[12.5px]' : 'px-1.5 py-0.5 text-[11px]'}`}>
      📄 {s.court}
    </span>
  )
}

/** Bandeau d'information au moment d'attribuer un chauffeur dont un document pose problème (jamais bloquant). */
export function BandeauDocuments({ nom, etat }: { nom: string; etat?: EtatDocuments }) {
  if (!etat || etat.niveau !== 'probleme') return null
  return (
    <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-red-800">
      <p className="text-sm font-bold">📄 {nom} : un document n'est pas en ordre</p>
      <ul className="mt-1 text-[13px] list-disc pl-5">{lignesDocuments(etat).map(l => <li key={l}>{l}</li>)}</ul>
    </div>
  )
}
