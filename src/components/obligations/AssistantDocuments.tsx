'use client'
// src/components/obligations/AssistantDocuments.tsx
//
// « Complète tes documents » (Olivier 11/12/2026) : pour chaque carte, une photo du recto et une du verso ;
// l'app lit les dates, le chauffeur vérifie et corrige, puis valide. Le permis donne trois échéances :
// le permis lui-même (4b), la sélection médicale (colonne 11) et le CAP (code 95, colonne 12).

import { useRef, useState } from 'react'
import { Camera, Check, RotateCcw, Contact, CreditCard, FileBadge2 } from 'lucide-react'
import { useI18n } from '@/lib/i18n/I18nProvider'

type Carte = 'id_card' | 'driving_license' | 'driver_card'
const CHAMPS: Record<Carte, string[]> = {
  id_card:         ['id_card'],
  driving_license: ['driving_license', 'medical', 'cap'],
  driver_card:     ['driver_card'],
}
const ICONE: Record<Carte, any> = { id_card: Contact, driving_license: FileBadge2, driver_card: CreditCard }

interface Etat {
  recto?: string; verso?: string
  envoi?: 'recto' | 'verso' | null
  lecture?: 'en_cours' | 'faite' | 'echec'
  dates: Record<string, string>
  categories?: string[]; numero?: string | null; brut?: any; remarque?: string | null
  fait?: boolean
}

async function envoyer(file: File, nom: string): Promise<string> {
  const fd = new FormData(); fd.append('file', file)
  const r = await fetch(`/api/documents/upload?docType=${encodeURIComponent(nom)}`, { method: 'POST', body: fd })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.url) throw new Error(j.error || 'envoi')
  return j.url
}

function Photo({ label, url, busy, onFile }: { label: string; url?: string; busy: boolean; onFile: (f: File) => void }) {
  const { t } = useI18n()
  const ref = useRef<HTMLInputElement>(null)
  return (
    <button type="button" onClick={() => ref.current?.click()} disabled={busy}
      className="relative flex-1 min-h-[112px] rounded-2xl border-2 border-dashed border-default bg-surface-hover overflow-hidden flex flex-col items-center justify-center gap-1.5 text-ink-secondary">
      {url ? <img src={url} alt={label} className="absolute inset-0 w-full h-full object-cover" /> : <Camera size={26} />}
      <span className={`relative text-sm font-bold ${url ? 'bg-black/60 text-white rounded-lg px-2 py-0.5' : 'text-ink'}`}>
        {busy ? t('obligations.envoi') : url ? `${label} · ${t('obligations.reprendre')}` : `${label} · ${t('obligations.prendre_photo')}`}
      </span>
      <input ref={ref} type="file" accept="image/*" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f) }} />
    </button>
  )
}

export default function AssistantDocuments({ cartes, onFini, plusTard }: {
  cartes: Carte[]
  onFini: () => void
  plusTard?: { jours: number; onClick: () => void } | null
}) {
  const { t } = useI18n()
  const [i, setI] = useState(0)
  const [etats, setEtats] = useState<Record<string, Etat>>(() => Object.fromEntries(cartes.map(c => [c, { dates: {} }])))
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [sansCarte, setSansCarte] = useState(false)   // confirmation « pas de carte de conducteur »
  const carte = cartes[i]
  const e = etats[carte] || { dates: {} }
  const maj = (p: Partial<Etat>) => setEtats(s => ({ ...s, [carte]: { ...s[carte], ...p } }))

  const lire = async (recto: string, verso: string) => {
    maj({ lecture: 'en_cours' }); setErr('')
    try {
      const r = await fetch('/api/documents/lire', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ carte, recto, verso }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'lecture')
      const dates: Record<string, string> = {}
      for (const k of CHAMPS[carte]) if (j.dates?.[k]) dates[k] = j.dates[k]
      maj({ lecture: j.ok ? 'faite' : 'echec', dates, categories: j.categories, numero: j.numero, brut: j, remarque: j.remarque })
      if (!j.ok) setErr(t('obligations.illisible'))
    } catch { maj({ lecture: 'echec' }); setErr(t('obligations.illisible')) }
  }

  const photo = async (cote: 'recto' | 'verso', f: File) => {
    maj({ envoi: cote }); setErr('')
    try {
      const url = await envoyer(f, `${carte}-${cote}`)
      const suivant = { ...e, [cote]: url, envoi: null }
      maj({ [cote]: url, envoi: null, lecture: undefined })
      if (suivant.recto && suivant.verso) lire(suivant.recto, suivant.verso)
    } catch { maj({ envoi: null }); setErr(t('obligations.erreur_reseau')) }
  }

  const valider = async () => {
    const manque = CHAMPS[carte].find(k => !e.dates[k])
    if (manque) { setErr(t('obligations.date_manque')); return }
    setBusy(true); setErr('')
    try {
      const r = await fetch('/api/documents/enregistrer', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ carte, recto: e.recto, verso: e.verso, dates: e.dates, categories: e.categories, numero: e.numero, lecture: e.brut }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || t('common.error')); return }
      maj({ fait: true }); suivante()
    } catch { setErr(t('obligations.erreur_reseau')) }
    finally { setBusy(false) }
  }

  const suivante = () => { setSansCarte(false); if (i + 1 < cartes.length) setI(i + 1); else onFini() }

  // Pas de carte de conducteur : déclaré, et le bureau est prévenu (Olivier 11/12/2026).
  const declarerSansCarte = async () => {
    setBusy(true); setErr('')
    try {
      const r = await fetch('/api/documents/sans-carte', { method: 'POST' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || t('common.error')); return }
      maj({ fait: true }); suivante()
    } catch { setErr(t('obligations.erreur_reseau')) }
    finally { setBusy(false) }
  }

  const Icone = ICONE[carte]
  const pretALire = !!(e.recto && e.verso)

  return (
    <div className="bg-surface border border-default rounded-3xl p-5 sm:p-6">
      <h1 className="text-xl font-extrabold text-ink">{t('obligations.docs_titre')}</h1>
      <p className="text-ink-secondary text-sm mt-1">{t('obligations.docs_sous')}</p>

      {/* Les cartes à faire, dans l'ordre */}
      <div className="flex gap-2 mt-4">
        {cartes.map((c, k) => (
          <div key={c} className={`flex-1 rounded-xl px-2 py-1.5 text-center text-xs font-bold border ${
            etats[c]?.fait ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-500/40 text-emerald-800 dark:text-emerald-300'
            : k === i ? 'bg-brand/10 border-brand text-ink' : 'border-default text-ink-muted'}`}>
            {etats[c]?.fait ? '✓ ' : ''}{t(`obligations.carte_court_${c}`)}
          </div>
        ))}
      </div>

      <div className="mt-5 flex items-center gap-2">
        <Icone size={22} className="text-brand" />
        <h2 className="text-lg font-bold text-ink">{t(`obligations.carte_${carte}`)}</h2>
      </div>

      <div className="flex gap-3 mt-3">
        <Photo label={t('obligations.recto')} url={e.recto} busy={e.envoi === 'recto'} onFile={f => photo('recto', f)} />
        <Photo label={t('obligations.verso')} url={e.verso} busy={e.envoi === 'verso'} onFile={f => photo('verso', f)} />
      </div>

      {e.lecture === 'en_cours' && <p className="text-ink-secondary text-sm mt-4">{t('obligations.lecture')}</p>}

      {pretALire && e.lecture && e.lecture !== 'en_cours' && (
        <div className="mt-4 space-y-3">
          <p className="text-sm font-bold text-ink">{t('obligations.verifie')}</p>
          {CHAMPS[carte].map(k => (
            <label key={k} className="block">
              <span className="block text-xs font-semibold text-ink-secondary mb-1">{t(`obligations.date_${k}`)}</span>
              <input type="date" value={e.dates[k] || ''} onChange={ev => maj({ dates: { ...e.dates, [k]: ev.target.value } })}
                className="w-full min-h-[48px] rounded-xl border border-strong bg-surface-hover px-3 text-ink text-base" />
            </label>
          ))}
          {carte === 'driving_license' && <p className="text-xs text-ink-muted">{t('obligations.aide_driving_license')}</p>}
          {e.categories && e.categories.length > 0 && (
            <p className="text-xs text-ink-secondary">{t('obligations.categories')} : <b className="text-ink">{e.categories.join(' · ')}</b></p>
          )}
          {e.remarque && <p className="text-xs text-amber-800 dark:text-amber-300">{e.remarque}</p>}
        </div>
      )}

      {err && <p className="mt-4 text-sm text-red-700 dark:text-red-300">{err}</p>}

      <div className="mt-5 flex flex-col gap-2">
        {pretALire && e.lecture === 'echec' && (
          <button type="button" onClick={() => lire(e.recto!, e.verso!)} className="min-h-[48px] rounded-2xl border border-strong text-ink font-semibold inline-flex items-center justify-center gap-2">
            <RotateCcw size={16} /> {t('obligations.relire')}
          </button>
        )}
        <button type="button" onClick={valider} disabled={!pretALire || busy || e.lecture === 'en_cours' || !e.lecture}
          className="min-h-[52px] rounded-2xl bg-brand text-white font-bold disabled:opacity-40 inline-flex items-center justify-center gap-2">
          <Check size={18} /> {busy ? t('obligations.enregistrement') : t('obligations.valider')}
        </button>
        {carte === 'driver_card' && !pretALire && (sansCarte ? (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-3">
            <p className="text-sm text-amber-900 dark:text-amber-200">{t('obligations.sans_carte_texte')}</p>
            <div className="flex gap-2 mt-3">
              <button type="button" onClick={() => setSansCarte(false)} disabled={busy} className="flex-1 min-h-[44px] rounded-xl border border-strong text-ink font-semibold">{t('common.cancel')}</button>
              <button type="button" onClick={declarerSansCarte} disabled={busy} className="flex-1 min-h-[44px] rounded-xl bg-amber-600 text-white font-bold">{busy ? t('obligations.enregistrement') : t('obligations.sans_carte_confirme')}</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setSansCarte(true)} className="min-h-[44px] rounded-2xl border border-default text-ink font-semibold">
            {t('obligations.sans_carte')}
          </button>
        ))}
        {plusTard && (
          <button type="button" onClick={plusTard.onClick} className="min-h-[44px] rounded-2xl text-ink-secondary font-semibold">
            {t('obligations.plus_tard')} · {t('obligations.docs_jours', { n: plusTard.jours })}
          </button>
        )}
      </div>
    </div>
  )
}
