'use client'
// src/components/documents/EtatDocuments.tsx
//
// Documents des chauffeurs, en alerte (Olivier 11/12/2026 : « c'est quand même important, il faut que ce soit
// comme une alerte pour le dispatch et pour le chauffeur ») — jamais bloquant :
//  - Dispatch : bloc « Documents des chauffeurs » en tête de « À traiter », pastille pleine sur chaque chauffeur,
//    bandeau avant d'attribuer un chauffeur dont un document est périmé ou absent ;
//  - chauffeur : alerte sur son accueil, avec « Mettre à jour ».
// Couleurs : rouge foncé = périmé ou carte absente ; rouge = moins d'un mois ; orange = moins de 3 mois
// (2 mois pour la carte de conducteur) ; jaune = moins de 6 mois ; gris = pas encore enregistrés.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useI18n } from '@/lib/i18n/I18nProvider'

export type Niveau = 'probleme' | 'm1' | 'm3' | 'm6' | 'a_completer' | 'ok'
export interface DetailDocument { type: string; libelle: string; etat: 'perime' | 'absent' | 'manquant' | 'echeance'; date: string | null; jours: number | null }
export interface EtatDocuments { niveau: Niveau; details: DetailDocument[] }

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

const STYLE: Record<Exclude<Niveau, 'ok'>, { pastille: string; bloc: string; court: string }> = {
  probleme:    { pastille: 'bg-red-700 text-white border-red-800', bloc: 'border-red-700 bg-red-50 text-red-900', court: 'Document à régler' },
  m1:          { pastille: 'bg-red-600 text-white border-red-700', bloc: 'border-red-500 bg-red-50 text-red-900', court: 'Expire dans moins d’un mois' },
  m3:          { pastille: 'bg-orange-500 text-white border-orange-600', bloc: 'border-orange-500 bg-orange-50 text-orange-900', court: 'Expire bientôt' },
  m6:          { pastille: 'bg-amber-300 text-amber-950 border-amber-400', bloc: 'border-amber-400 bg-amber-50 text-amber-900', court: 'Expire dans moins de 6 mois' },
  a_completer: { pastille: 'bg-stone-200 text-stone-800 border-stone-300', bloc: 'border-stone-300 bg-stone-50 text-stone-800', court: 'Documents à compléter' },
}
const ORDRE: Niveau[] = ['probleme', 'm1', 'm3', 'm6', 'a_completer', 'ok']

const date = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '')

/** Une ligne par document concerné, lisible par le dispatcheur. */
export function lignesDocuments(e?: EtatDocuments): string[] {
  if (!e) return []
  const graves = e.details.filter(d => d.etat !== 'manquant')
  const manquants = e.details.filter(d => d.etat === 'manquant')
  return [
    ...graves.map(d => d.etat === 'absent' ? `${d.libelle} : pas de carte`
      : d.etat === 'perime' ? `${d.libelle} : périmé depuis le ${date(d.date)}`
      : `${d.libelle} : expire le ${date(d.date)} (dans ${d.jours} j)`),
    ...(manquants.length ? [`Pas encore dans l’app : ${manquants.map(d => d.libelle.toLowerCase()).join(', ')}`] : []),
  ]
}

export function PictoDocuments({ etat, grand = false }: { etat?: EtatDocuments; grand?: boolean }) {
  if (!etat || etat.niveau === 'ok') return null
  const s = STYLE[etat.niveau]
  return (
    <span title={lignesDocuments(etat).join('\n')}
      className={`inline-flex items-center gap-1 rounded-full border font-extrabold whitespace-nowrap ${s.pastille} ${grand ? 'px-3 py-1 text-[13px]' : 'px-2 py-0.5 text-[12px]'}`}>
      ⚠ {s.court}
    </span>
  )
}

/** Bandeau au moment d'attribuer un chauffeur dont un document est périmé ou absent (jamais bloquant). */
export function BandeauDocuments({ nom, etat }: { nom: string; etat?: EtatDocuments }) {
  if (!etat || etat.niveau !== 'probleme') return null
  return (
    <div className="rounded-xl border-2 border-red-700 bg-red-50 px-3 py-2.5 text-red-900">
      <p className="text-sm font-extrabold">⚠ {nom} : un document n’est pas en ordre</p>
      <ul className="mt-1 text-[13px] list-disc pl-5">{lignesDocuments(etat).map(l => <li key={l}>{l}</li>)}</ul>
    </div>
  )
}

/**
 * Bloc d'alerte du Dispatch : les chauffeurs dont un document est périmé, absent, ou expire dans les 3 mois
 * (2 mois pour la carte de conducteur). Les échéances à 6 mois et les documents à compléter restent en pastille.
 */
export function AlerteDocumentsDispatch({ noms }: { noms: Record<string, string> }) {
  const etats = useEtatDocuments()
  const [ouvert, setOuvert] = useState(true)
  const liste = Object.entries(etats)
    .filter(([id, e]) => noms[id] && ['probleme', 'm1', 'm3'].includes(e.niveau))
    .sort(([, a], [, b]) => ORDRE.indexOf(a.niveau) - ORDRE.indexOf(b.niveau))
  if (!liste.length) return null
  const pire = liste[0][1].niveau as Exclude<Niveau, 'ok'>
  return (
    <div className={`rounded-xl border-2 ${STYLE[pire].bloc} p-2.5`}>
      <button type="button" onClick={() => setOuvert(o => !o)} className="w-full min-h-[40px] flex items-center justify-between gap-2 text-left">
        <b className="text-[14px]">⚠ Documents des chauffeurs · {liste.length}</b>
        <span className="text-[12.5px] font-semibold">{ouvert ? 'Replier' : 'Voir'}</span>
      </button>
      {ouvert && (
        <div className="flex flex-col gap-2 mt-1">
          {liste.map(([id, e]) => (
            <div key={id} className="rounded-lg bg-white/70 px-2.5 py-2">
              <div className="flex items-center justify-between gap-2"><b className="text-[13.5px] text-stone-900">{noms[id]}</b><PictoDocuments etat={e} /></div>
              <ul className="mt-1 text-[12.5px] text-stone-800 list-disc pl-5">{lignesDocuments(e).map(l => <li key={l}>{l}</li>)}</ul>
            </div>
          ))}
          <Link href="/admin/documents" className="min-h-[40px] inline-flex items-center justify-center rounded-lg border border-current text-[13px] font-bold">Voir les documents des chauffeurs</Link>
        </div>
      )}
    </div>
  )
}

/** Alerte du chauffeur sur son accueil (bilingue), avec « Mettre à jour ». */
export function AlerteMesDocuments() {
  const { t } = useI18n()
  const [e, setE] = useState<EtatDocuments | null>(null)
  useEffect(() => {
    let off = false
    fetch('/api/documents/mon-etat', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(d => { if (!off) setE(d) }).catch(() => {})
    return () => { off = true }
  }, [])
  if (!e || e.niveau === 'ok') return null
  const s = STYLE[e.niveau as Exclude<Niveau, 'ok'>]
  const nomDoc = (type: string) => t(`obligations.doc_${type}`)
  const lignes = e.details.filter(d => d.etat !== 'manquant').map(d =>
    d.etat === 'absent' ? t('obligations.alerte_absent', { doc: nomDoc(d.type) })
    : d.etat === 'perime' ? t('obligations.alerte_perime', { doc: nomDoc(d.type), date: date(d.date) })
    : t('obligations.alerte_echeance', { doc: nomDoc(d.type), date: date(d.date), n: d.jours ?? 0 }))
  const titre = e.niveau === 'probleme' ? t('obligations.alerte_titre_probleme')
    : e.niveau === 'a_completer' ? t('obligations.alerte_titre_completer') : t('obligations.alerte_titre_echeance')
  return (
    <div className={`rounded-2xl border-2 ${s.bloc} p-3.5 flex flex-col gap-2`}>
      <b className="text-[15px]">⚠ {titre}</b>
      {lignes.length > 0 && <ul className="text-[13.5px] list-disc pl-5">{lignes.map(l => <li key={l}>{l}</li>)}</ul>}
      <Link href="/documents" className="min-h-[48px] inline-flex items-center justify-center rounded-xl bg-stone-900 text-white font-bold">{t('obligations.alerte_bouton')}</Link>
    </div>
  )
}
