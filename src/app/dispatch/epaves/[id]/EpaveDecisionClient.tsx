'use client'
// Décision « Épave à décider » (Olivier 04/12/2026) : Axel (ou Momo après 48 h) voit les photos et le dossier, puis
// choisit CPR ou Axel. Le premier qui choisit décide ; l'étiquette sort au parc avec la mention écartée barrée.
import { useCallback, useEffect, useState } from 'react'

type Detail = {
  id: string; mission_number: number | null; vehicule: string
  vehicle: { brand: string | null; model: string | null; plate: string | null; vin: string | null; color: string | null }
  dossier: { source: string | null; type: string | null; dossier_number: string | null; statut: string | null; entree_at: string | null; sortie_at: string | null; nuits: number | null; zone: string | null; lieu: string | null; remarques: string | null }
  abandon: { at: string; nom: string; gardiennage_remis: boolean; doc_url: string } | null
  demande: { at: string; par: string | null; origine: string | null; rappel_at: string | null; relais_at: string | null; alerte_at: string | null } | null
  decision: { choix: 'cpr' | 'axel'; libelle: string; at: string; par: string | null } | null
  photos: string[]
}

const fr = (iso?: string | null) => iso ? new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const jour = (iso?: string | null) => iso ? new Date(iso).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'
const ORIGINE: Record<string, string> = { abandon: 'Abandon volontaire signé', epave: 'Mis en épave au parc', parti: 'Déjà parti du parc (relevé ou contrôle) : pas d’étiquette' }

export default function EpaveDecisionClient({ id }: { id: string }) {
  const [d, setD] = useState<Detail | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<'cpr' | 'axel' | null>(null)
  const [confirme, setConfirme] = useState<'cpr' | 'axel' | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [zoom, setZoom] = useState<number | null>(null)

  const charger = useCallback(async () => {
    try {
      const r = await fetch(`/api/epaves/${id}`, { cache: 'no-store' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || 'Fiche introuvable'); return }
      setD(j); setErr(null)
    } catch { setErr('Pas de réseau : réessaie dans un instant.') }
  }, [id])
  useEffect(() => { charger() }, [charger])

  const decider = async (choix: 'cpr' | 'axel') => {
    setBusy(choix); setErr(null); setMsg(null)
    try {
      const r = await fetch(`/api/epaves/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choix }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || 'Décision impossible'); await charger(); return }
      const e = j.etiquette
      setMsg(!e ? 'Décision enregistrée. Le véhicule est déjà parti : pas d’étiquette.'
        : e.ok ? 'Décision enregistrée. L’étiquette est sortie au parc.'
        : e.enFile ? 'Décision enregistrée. L’imprimante du parc ne répond pas : l’étiquette sortira dès qu’elle revient.'
        : `Décision enregistrée, mais l’étiquette n’a pas pu sortir (${e.erreur}). Préviens le bureau.`)
      await charger()
    } catch { setErr('Pas de réseau : la décision n’est pas partie. Réessaie.') } finally { setBusy(null); setConfirme(null) }
  }

  if (!d) return (
    <div className="p-4 max-w-2xl mx-auto">
      {err ? <p className="rounded-xl border-2 border-red-300 bg-red-50 text-red-800 px-3 py-3 text-sm">{err}</p>
        : <p className="text-sm text-ink-muted">Chargement…</p>}
    </div>
  )

  const v = d.vehicle
  return (
    <div className="p-4 max-w-2xl mx-auto space-y-4 pb-24">
      <div>
        <p className="text-xs uppercase tracking-widest text-ink-faint font-semibold">Épave à décider</p>
        <h1 className="text-xl font-bold text-ink">{[v.brand, v.model].filter(Boolean).join(' ') || 'Véhicule'}</h1>
        <p className="text-sm text-ink-secondary">{[v.plate, v.vin ? `VIN ${v.vin}` : null, d.mission_number ? `fiche #${d.mission_number}` : null].filter(Boolean).join(' · ')}</p>
      </div>

      {/* Décision */}
      {d.decision ? (
        <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-4">
          <p className="text-lg font-bold text-emerald-900">♻️ Part chez {d.decision.libelle}</p>
          <p className="text-sm text-emerald-800">Décidé par {d.decision.par || '—'} le {fr(d.decision.at)}.</p>
        </div>
      ) : d.demande ? (
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 space-y-3">
          <p className="font-bold text-amber-900">Où part ce véhicule ?</p>
          {confirme ? (
            <div className="space-y-2">
              <p className="text-sm text-amber-900">Confirmer : le véhicule part chez <b>{confirme === 'cpr' ? 'CPR' : 'Axel'}</b>{d.demande.origine === 'parti' ? '.' : ' ? L’étiquette sortira au parc avec l’autre mention barrée.'}</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setConfirme(null)} disabled={!!busy} className="min-h-[52px] rounded-xl border-2 border-gray-300 bg-white text-gray-800 font-semibold">Retour</button>
                <button type="button" onClick={() => decider(confirme)} disabled={!!busy} className="min-h-[52px] rounded-xl bg-emerald-700 text-white font-bold disabled:opacity-50">{busy ? '…' : 'Confirmer'}</button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => setConfirme('cpr')} className="min-h-[72px] rounded-2xl bg-gray-900 text-white text-2xl font-extrabold tracking-wider">CPR</button>
              <button type="button" onClick={() => setConfirme('axel')} className="min-h-[72px] rounded-2xl bg-red-700 text-white text-2xl font-extrabold tracking-wider">AXEL</button>
            </div>
          )}
          <p className="text-xs text-amber-800">Demandé le {fr(d.demande.at)}{d.demande.par ? ` par ${d.demande.par}` : ''}{d.demande.relais_at ? ` · Momo prévenu le ${fr(d.demande.relais_at)}` : ''}. Le premier qui choisit décide.</p>
        </div>
      ) : (
        <p className="rounded-xl border bg-surface px-3 py-3 text-sm text-ink-secondary">Aucune demande de décision sur cette fiche.</p>
      )}
      {msg && <p className="rounded-xl border-2 border-emerald-300 bg-emerald-50 text-emerald-900 px-3 py-2 text-sm">{msg}</p>}
      {err && <p className="rounded-xl border-2 border-red-300 bg-red-50 text-red-800 px-3 py-2 text-sm">⚠ {err}</p>}

      {/* Photos */}
      <section className="space-y-2">
        <h2 className="font-semibold text-ink">Photos · {d.photos.length}</h2>
        {!d.photos.length && <p className="text-sm text-ink-muted">Aucune photo sur ce dossier.</p>}
        <div className="grid grid-cols-3 gap-2">
          {d.photos.map((u, i) => (
            <button key={u} type="button" onClick={() => setZoom(i)} className="aspect-square rounded-xl overflow-hidden border bg-surface-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={u} alt={`Photo ${i + 1}`} loading="lazy" className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      </section>

      {/* Dossier */}
      <section className="rounded-2xl border bg-surface p-4 space-y-1 text-sm">
        <h2 className="font-semibold text-ink mb-1">Dossier</h2>
        {d.demande?.origine && <p className="text-ink"><span className="text-ink-muted">Origine : </span>{ORIGINE[d.demande.origine] || d.demande.origine}</p>}
        {d.abandon && <p className="text-ink"><span className="text-ink-muted">Abandon : </span>{d.abandon.nom || '—'} le {jour(d.abandon.at)}{d.abandon.gardiennage_remis ? ' · gardiennage remis à zéro' : ''} · <a href={d.abandon.doc_url} target="_blank" rel="noopener noreferrer" className="underline">document signé</a></p>}
        <p className="text-ink"><span className="text-ink-muted">Entrée au parc : </span>{jour(d.dossier.entree_at)}{d.dossier.nuits != null ? ` · ${d.dossier.nuits} nuit${d.dossier.nuits > 1 ? 's' : ''}` : ''}{d.dossier.sortie_at ? ` · sorti le ${jour(d.dossier.sortie_at)}` : d.dossier.zone ? ` · zone ${d.dossier.zone}` : ''}</p>
        {d.dossier.dossier_number && <p className="text-ink"><span className="text-ink-muted">N° de dossier : </span>{d.dossier.dossier_number}</p>}
        {d.dossier.lieu && <p className="text-ink"><span className="text-ink-muted">Lieu d’intervention : </span>{d.dossier.lieu}</p>}
        {d.dossier.remarques && <p className="text-ink whitespace-pre-line"><span className="text-ink-muted">Remarques : </span>{d.dossier.remarques}</p>}
        <p className="pt-2"><a href={`/dispatch/dossier/${d.id}`} className="text-sm font-semibold underline text-ink">Ouvrir le dossier complet</a></p>
      </section>

      {/* Photo en grand : fermeture par ✕ uniquement */}
      {zoom != null && d.photos[zoom] && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col">
          <div className="flex items-center justify-between p-3 text-white">
            <span className="text-sm">{zoom + 1} / {d.photos.length}</span>
            <button type="button" onClick={() => setZoom(null)} aria-label="Fermer" className="w-12 h-12 rounded-full bg-white/15 text-2xl">✕</button>
          </div>
          <div className="flex-1 flex items-center justify-center px-2 min-h-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={d.photos[zoom]} alt={`Photo ${zoom + 1}`} className="max-w-full max-h-full object-contain" />
          </div>
          <div className="grid grid-cols-2 gap-2 p-3">
            <button type="button" disabled={zoom === 0} onClick={() => setZoom(z => (z ?? 1) - 1)} className="min-h-[52px] rounded-xl bg-white/15 text-white font-semibold disabled:opacity-30">‹ Précédente</button>
            <button type="button" disabled={zoom >= d.photos.length - 1} onClick={() => setZoom(z => (z ?? 0) + 1)} className="min-h-[52px] rounded-xl bg-white/15 text-white font-semibold disabled:opacity-30">Suivante ›</button>
          </div>
        </div>
      )}
    </div>
  )
}
