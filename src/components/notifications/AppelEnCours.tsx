'use client'
// src/components/notifications/AppelEnCours.tsx — après avoir pris un appel sur le grand bandeau vert (lignes branchées
// sur VD Soft : Fourrière…), une pastille « En appel » reste à l'écran de la personne qui l'a pris. À la fin, « Appel
// terminé » propose d'écrire un résumé de quelques lignes (Olivier 01/12/2026). Le résumé est noté sur la fiche comme le
// bouton « En appel » (appel_notes) : il se rattache tout seul à l'appel relevé par Microsoft (même personne, même
// moment) et s'affiche dans le bloc Appels de la fiche. Microsoft ne prévient pas VD Soft de la fin d'un appel transféré
// dans Teams : c'est la personne qui le dit, d'un clic.
import { useCallback, useEffect, useState } from 'react'
import { PhoneCall, X, Loader2 } from 'lucide-react'

const CLE = 'vd_appel_en_cours'
const MAX_MS = 3 * 3600e3   // une pastille oubliée disparaît après 3 h
export interface AppelPris { notifId: string; numero: string; missionId: string | null; depuis: number; titre: string }

/** Appelé par le bandeau quand la personne prend l'appel. */
export function retenirAppelPris(a: AppelPris) {
  try { localStorage.setItem(CLE, JSON.stringify(a)); window.dispatchEvent(new Event('vd-appel-pris')) } catch { /* navigateur sans stockage */ }
}
function lire(): AppelPris | null {
  try {
    const a = JSON.parse(localStorage.getItem(CLE) || 'null') as AppelPris | null
    if (!a || Date.now() - a.depuis > MAX_MS) { localStorage.removeItem(CLE); return null }
    return a
  } catch { return null }
}
function oublier() { try { localStorage.removeItem(CLE) } catch { /* */ } }

// Fiche ouverte à l'écran (fiche, dossier ou restitution) : sert si l'appel a été pris sans fiche connue.
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
function ficheALEcran(): string | null {
  if (typeof window === 'undefined') return null
  const p = window.location.pathname
  return /^\/(dispatch|restitution)\//.test(p) ? (p.match(UUID)?.[1] || null) : null
}
const duree = (ms: number) => { const m = Math.floor(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` }

export default function AppelEnCours() {
  const [a, setA] = useState<AppelPris | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [fenetre, setFenetre] = useState(false)
  const recharger = useCallback(() => setA(lire()), [])
  useEffect(() => {
    recharger()
    const t = setInterval(() => setNow(Date.now()), 30_000)
    window.addEventListener('vd-appel-pris', recharger); window.addEventListener('storage', recharger)
    return () => { clearInterval(t); window.removeEventListener('vd-appel-pris', recharger); window.removeEventListener('storage', recharger) }
  }, [recharger])
  if (!a) return null
  const fin = () => { oublier(); setA(null); setFenetre(false) }
  return (
    <>
      <div className="fixed bottom-4 left-4 z-[330] max-w-[calc(100vw-2rem)] flex items-center gap-3 rounded-2xl border-2 border-green-600 bg-green-50 dark:bg-green-950 shadow-xl pl-3 pr-2 py-2">
        <span className="flex-shrink-0 w-9 h-9 rounded-full bg-green-600 text-white grid place-items-center"><PhoneCall size={18} /></span>
        <span className="min-w-0">
          <b className="block text-sm text-green-900 dark:text-green-100 truncate">En appel · {a.numero || 'numéro masqué'}</b>
          <small className="text-green-800 dark:text-green-200">depuis {duree(now - a.depuis)}</small>
        </span>
        <button type="button" onClick={() => setFenetre(true)} className="min-h-[44px] px-4 rounded-xl bg-green-700 text-white text-sm font-semibold hover:bg-green-800 whitespace-nowrap">Appel terminé</button>
      </div>
      {fenetre && <FenetreResume a={a} onFerme={() => setFenetre(false)} onFini={fin} />}
    </>
  )
}

function FenetreResume({ a, onFerme, onFini }: { a: AppelPris; onFerme: () => void; onFini: () => void }) {
  const missionId = a.missionId || ficheALEcran()
  const [motifs, setMotifs] = useState<string[]>([])
  const [motif, setMotif] = useState<string | null>(null)
  const [texte, setTexte] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState(false)
  useEffect(() => {
    if (!missionId) return
    fetch(`/api/appels?mission=${missionId}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => setMotifs(Array.isArray(j?.motifs) ? j.motifs : [])).catch(() => {})
  }, [missionId])
  const enregistrer = async () => {
    if (!missionId) return
    setBusy(true); setErr(null)
    try {
      const r = await fetch('/api/appels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'noter', mission_id: missionId, motif, texte: texte.trim() ? `Résumé : ${texte.trim()}` : '' }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Enregistrement impossible')
      setOk(true); setTimeout(onFini, 1200)
    } catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-[345] flex items-center justify-center bg-black/40 px-4" role="dialog" aria-modal="true" aria-label="Résumé de l’appel">
      <div className="w-full max-w-lg bg-surface rounded-2xl border shadow-xl p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-ink">Appel terminé</h3>
            <p className="text-sm text-ink-secondary">Faire un résumé de l’appel{a.numero ? ` avec le ${a.numero}` : ''} ?</p>
          </div>
          <button type="button" onClick={onFerme} aria-label="Fermer" className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover"><X size={18} /></button>
        </div>
        {ok ? <p className="text-sm text-green-800 bg-green-50 rounded-lg px-3 py-2 dark:bg-green-500/15 dark:text-green-200">Résumé enregistré sur la fiche. Il se rattachera à l’appel dans le bloc Appels.</p> : !missionId ? (
          <p className="text-sm text-amber-900 bg-amber-50 rounded-lg px-3 py-2 dark:bg-amber-500/15 dark:text-amber-200">Ouvrez d’abord la fiche de cet appel, puis touchez à nouveau « Appel terminé » : le résumé s’enregistre sur la fiche ouverte.</p>
        ) : (
          <>
            {motifs.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">Motif (facultatif)</span>
                <div className="flex flex-wrap gap-2">
                  {motifs.map(m => (
                    <button key={m} type="button" onClick={() => setMotif(motif === m ? null : m)}
                      className={`min-h-[44px] px-3 rounded-full text-sm font-medium ${motif === m ? 'bg-blue-700 text-white border border-blue-700' : 'border bg-surface text-ink hover:bg-surface-hover'}`}>{m}</button>
                  ))}
                </div>
              </div>
            )}
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">Résumé</span>
              <textarea value={texte} onChange={e => setTexte(e.target.value)} rows={4} autoFocus placeholder="Quelques lignes : ce que l’appelant voulait, ce qui a été convenu…"
                className="rounded-lg border bg-surface-2 px-3 py-2 text-sm text-ink outline-none" />
            </label>
          </>
        )}
        {err && <p className="text-sm text-red-800 bg-red-50 rounded-lg px-3 py-2">{err}</p>}
        {!ok && (
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={onFini} className="min-h-[44px] px-4 rounded-lg border bg-surface text-sm font-medium text-ink hover:bg-surface-hover">Pas de résumé</button>
            {missionId && (
              <button type="button" disabled={busy || (!motif && !texte.trim())} onClick={enregistrer}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-lg text-sm font-semibold bg-blue-700 text-white hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-700">
                {busy && <Loader2 size={15} className="animate-spin" />}Enregistrer le résumé
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
