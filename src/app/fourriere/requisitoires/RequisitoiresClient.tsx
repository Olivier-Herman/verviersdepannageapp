'use client'

// src/app/fourriere/requisitoires/RequisitoiresClient.tsx
//
// UI de la file d'attente des réquisitoires. Bouton « Traiter les mails
// existants » (rejeu manuel sur fourriere@), onglets par statut, et pour chaque
// réquisitoire : données lues par Claude + PDF + fiches candidates avec bouton
// « Rattacher » (ou rattachement manuel par n° de fiche). Olivier 2026-07-01.

import { useEffect, useState, useCallback } from 'react'
import AppShell         from '@/components/layout/AppShell'
import AmbientBackground from '@/components/AmbientBackground'
import { FileText, Loader2, RefreshCw, Check, X, ExternalLink, Car, MapPin, Calendar, Hash, Shield, Eye } from 'lucide-react'

interface Candidate {
  mission_id: string; mission_number: string | null
  vehicle_plate: string | null; vehicle_vin: string | null
  vehicle_brand: string | null; vehicle_model: string | null
  incident_address: string | null; incident_city: string | null
  incident_at: string | null; status: string | null; dossier_number: string | null
  score: number; reasons: string[]
}
interface Extracted {
  doc_type?: string; is_requisitoire: boolean; pv_number: string | null; plaque: string | null
  vin: string | null; marque: string | null; modele: string | null
  adresse: string | null; date_requisition: string | null; autorite: string | null; raw_quote: string | null
  levee_date?: string | null; levee_type?: 'definitive' | 'temporaire' | null
}
interface Item {
  id: string; from_addr: string | null; subject: string | null; received_at: string | null
  file_name: string | null; doc_url: string | null; extracted: Extracted | null
  candidates: Candidate[]; confidence: string | null; status: string; matched_mission_id: string | null
  doc_type?: string
}

interface AttachOpts { missionId?: string; missionNumber?: string; leveeDate?: string; leveeType?: string }

const STATUS_TABS = [
  { key: 'pending',         label: 'À rattacher' },
  { key: 'to_verify',       label: 'À vérifier' },
  { key: 'attached',        label: 'Rattachés' },
  { key: 'ignored',         label: 'Ignorés' },
  { key: 'not_requisitoire', label: 'Non-réquisitoires' },
  { key: 'all',             label: 'Tous' },
]

function fmtDate(s: string | null): string {
  if (!s) return '—'
  const d = new Date(s); if (isNaN(d.getTime())) return s
  return d.toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

export default function RequisitoiresClient(props: {
  userRole: string; userName: string; userEmail: string; userModules: string[]
  /** Embarqué dans l'écran Documents (16/09/2026) : pas d'AppShell, pas de titre. */
  embedded?: boolean
  /** Préversion ma_journee (lot 4, 11/11/2026) : carte courte, raison de l'arrêt du robot. */
  habille?: boolean
}) {
  const [tab, setTab]         = useState('pending')
  const [items, setItems]     = useState<Item[]>([])
  const [counts, setCounts]   = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [msg, setMsg]         = useState<string>('')

  const load = useCallback(async (status: string) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/requisitoires?status=${status}`)
      const j = await res.json()
      if (res.ok) { setItems(j.items || []); setCounts(j.counts || {}) }
      else setMsg(j.error || 'Erreur de chargement')
    } catch { setMsg('Erreur réseau') }
    setLoading(false)
  }, [])

  useEffect(() => { load(tab) }, [tab, load])

  async function runImport() {
    setRunning(true); setMsg('')
    try {
      const res = await fetch('/api/requisitoires/run', { method: 'POST' })
      const j = await res.json()
      if (res.ok) setMsg(`✅ ${j.captured} réquisitoire(s) capturé(s) · ${j.scanned} mail(s) examiné(s) · ${j.skipped} ignoré(s)${j.errors ? ` · ${j.errors} erreur(s)` : ''}`)
      else setMsg(j.error || 'Erreur')
      await load(tab)
    } catch { setMsg('Erreur réseau') }
    setRunning(false)
  }

  async function attach(id: string, opts: AttachOpts) {
    setMsg('')
    const body: Record<string, any> = opts.missionId ? { mission_id: opts.missionId } : { mission_number: opts.missionNumber }
    if (opts.leveeDate) body.levee_date = opts.leveeDate
    if (opts.leveeType) body.levee_type = opts.leveeType
    const res = await fetch(`/api/requisitoires/${id}/attach`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const j = await res.json()
    if (res.ok) { setMsg(`✅ Document rattaché à la fiche${j.date_adapted ? ' · date adaptée au réquisitoire' : ''}${j.mail_moved ? ' · mail déplacé' : ` · ⚠ mail non déplacé${j.mail_move_error ? ` (${j.mail_move_error})` : ''}`}`); await load(tab) }
    else setMsg(`⚠ ${j.error || 'Échec du rattachement'}`)
  }

  async function ignore(id: string) {
    const res = await fetch(`/api/requisitoires/${id}/ignore`, { method: 'POST' })
    if (res.ok) { setMsg('Document écarté'); await load(tab) }
  }

  async function requalify(id: string) {
    setMsg('')
    const res = await fetch(`/api/requisitoires/${id}/requalify`, { method: 'POST' })
    const j = await res.json().catch(() => ({}))
    if (res.ok) { setMsg(`✅ Requalifié en réquisitoire${j.candidates ? ` · ${j.candidates} fiche(s) proposée(s)` : ''}`); await load(tab) }
    else setMsg(`⚠ ${j.error || 'Échec de la requalification'}`)
  }

  async function del(id: string) {
    const res = await fetch(`/api/requisitoires/${id}/delete`, { method: 'POST' })
    if (res.ok) { setMsg('🗑️ Supprimé'); await load(tab) }
  }

  async function moveAttached() {
    setMsg('')
    setRunning(true)
    try {
      const res = await fetch('/api/requisitoires/move-attached', { method: 'POST' })
      const j = await res.json()
      if (res.ok) setMsg(`📁 ${j.moved} mail(s) déplacé(s) vers « Mail auto-géré »${j.already_or_gone ? ` · ${j.already_or_gone} déjà rangé(s)/introuvable(s)` : ''}${j.failed ? ` · ⚠ ${j.failed} échec(s)${j.errors?.length ? ` (${j.errors[0]})` : ''}` : ''}`)
      else setMsg(`⚠ ${j.error || 'Échec'}`)
    } catch { setMsg('⚠ Erreur réseau') }
    setRunning(false)
  }

  async function createFiche(id: string) {
    setMsg('')
    const res = await fetch(`/api/requisitoires/${id}/create-fiche`, { method: 'POST' })
    const j = await res.json()
    if (res.ok) { setMsg(`✅ Fiche créée${j.mission_number ? ` (#${j.mission_number})` : ''} en parc J, réquisitoire annexé${j.mail_moved ? ' · mail déplacé' : ' · ⚠ mail non déplacé'}`); await load(tab) }
    else setMsg(`⚠ ${j.error || 'Échec de la création'}`)
  }

  const body = (
        <div className={`p-4 lg:p-6 space-y-4 ${props.habille ? 'w-full min-w-0' : 'max-w-5xl'} mx-auto ${props.embedded ? 'pt-2' : 'ambient-fade-up'}`}>

          <div className="flex items-center justify-between flex-wrap gap-3">
            {!props.embedded && <div className="flex items-center gap-2">
              <FileText size={20} className="text-brand" />
              <h1 className="font-display text-xl font-bold text-ink">Documents police (réquisitoires & levées)</h1>
            </div>}
            {props.embedded && <div />}
            <div className="flex items-center gap-2">
              <button onClick={moveAttached} disabled={running}
                title="Déplacer vers « Mail auto-géré » les mails des documents déjà rattachés (nettoyage)"
                className="flex items-center gap-2 px-4 py-2 bg-surface-2 hover:bg-surface-hover border text-ink-secondary hover:text-ink rounded-xl text-sm font-semibold transition disabled:opacity-60">
                📁 Ranger les mails rattachés
              </button>
              <button onClick={runImport} disabled={running}
                className="flex items-center gap-2 px-4 py-2 bg-brand hover:bg-brand-hover text-white rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-60">
                {running ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                Traiter les mails existants
              </button>
            </div>
          </div>

          {!props.embedded && <p className="text-sm text-ink-secondary">
            Les <strong>réquisitoires</strong> et <strong>levées de saisie</strong> arrivés dans la boîte fourrière sont lus
            automatiquement (y compris les levées reçues par simple mail, sans document). Vérifie la fiche proposée puis
            rattache : le réquisitoire ajoute le n° de PV au dossier ; la levée lève le blocage police (pense à vérifier la date).
          </p>}

          {msg && <div className="text-sm bg-surface-2 border rounded-xl px-4 py-2 text-ink">{msg}</div>}

          {/* Onglets statut */}
          <div className="flex items-center gap-2 flex-wrap">
            {STATUS_TABS.map(t => (
              <button key={t.key} onClick={() => setTab(t.key)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition border ${tab === t.key ? 'bg-brand text-white border-brand' : 'bg-surface-2 text-ink-secondary hover:text-ink'}`}>
                {t.label}{counts[t.key] != null && t.key !== 'all' ? ` (${counts[t.key]})` : ''}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="flex items-center gap-2 text-ink-secondary py-8 justify-center"><Loader2 size={18} className="animate-spin" /> Chargement…</div>
          ) : items.length === 0 ? (
            <div className="text-center py-12 text-ink-faint">
              <FileText size={32} className="mx-auto mb-2 opacity-40" />
              Aucun réquisitoire {tab === 'pending' ? 'à rattacher' : 'dans cette catégorie'}.
            </div>
          ) : (
            <div className={props.habille ? `grid grid-cols-[minmax(0,1fr)] ${items.length > 1 ? '2xl:grid-cols-[repeat(2,minmax(0,1fr))]' : ''} gap-4 items-start` : 'space-y-4'}>
              {items.map(item => <RequisitoireCard key={item.id} habille={!!props.habille} item={item} onAttach={attach} onIgnore={ignore} onCreateFiche={createFiche} onRequalify={requalify} onDelete={del} />)}
            </div>
          )}
        </div>
  )
  if (props.embedded) return body
  return (
    <AppShell title="Réquisitoires" userRole={props.userRole} userName={props.userName} userEmail={props.userEmail || undefined} userModules={props.userModules}>
      <AmbientBackground>{body}</AmbientBackground>
    </AppShell>
  )
}

function ConfidenceBadge({ c }: { c: string | null }) {
  const map: Record<string, string> = {
    high: 'bg-green-100 dark:bg-green-500/15 text-green-800 dark:text-green-200',
    low:  'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200',
    none: 'bg-gray-100 dark:bg-gray-500/15 text-gray-700 dark:text-gray-300',
  }
  const label: Record<string, string> = { high: 'Correspondance forte', low: 'À vérifier', none: 'Aucune correspondance' }
  const k = c || 'none'
  return <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${map[k] || map.none}`}>{label[k] || label.none}</span>
}

// S2 (lot 4) : pourquoi le robot ne l'a pas rattaché seul. Miroir de lib/requisitoire/match.ts
// (clé forte unique → « forte » ; + adresse précise + date à ≤ 1 jour → rattachement automatique).
function raisonArret(item: Item): string | null {
  if (!(item.status === 'pending' || item.status === 'to_verify')) return null
  if ((item as any).error) return `Le robot a essayé de le rattacher et a été refusé : ${(item as any).error}`
  const ex = item.extracted
  if ((item.doc_type || ex?.doc_type) === 'levee_saisie') return 'Une levée arrête le gardiennage : le robot ne la confirme seul que si tout concorde (plaque, date de levée, une seule fiche).'
  const top = item.candidates[0], second = item.candidates[1]
  if (!top) return 'Aucune fiche ne ressemble : ni plaque, ni châssis, ni adresse.'
  const forte = top.reasons.some(r => r.startsWith('Plaque') || r.startsWith('VIN'))
  if (!forte) return 'Ni la plaque ni le châssis ne correspondent : la fiche proposée ne ressemble que par la marque ou l\'adresse.'
  if (second && top.score - second.score < 20) return 'Plusieurs fiches se ressemblent autant : le robot ne choisit pas.'
  if (!top.reasons.includes('Adresse précise')) return 'La plaque correspond, mais pas l\'adresse de l\'enlèvement : le robot attend une confirmation.'
  const dd = ex?.date_requisition && top.incident_at ? Math.abs(Date.parse(ex.date_requisition) - Date.parse(top.incident_at)) / 86_400_000 : null
  if (dd != null && dd > 1.5) return `La date du document est à ${Math.round(dd)} jours de celle de la fiche : le robot attend une confirmation.`
  return null
}

function RequisitoireCard({ item, onAttach, onIgnore, onCreateFiche, onRequalify, onDelete, habille = false }: {
  habille?: boolean
  item: Item
  onAttach: (id: string, opts: AttachOpts) => void
  onIgnore: (id: string) => void
  onCreateFiche: (id: string) => void
  onRequalify: (id: string) => void
  onDelete: (id: string) => void
}) {
  const ex = item.extracted
  const isLevee = (item.doc_type || ex?.doc_type) === 'levee_saisie'
  const [manual, setManual]   = useState('')
  const [showPdf, setShowPdf] = useState(false)
  const [lvDate, setLvDate]   = useState(ex?.levee_date || '')
  const [lvType, setLvType]   = useState<'definitive' | 'temporaire'>(ex?.levee_type || 'definitive')
  const isActionable = item.status === 'pending' || item.status === 'to_verify'
  const [autres, setAutres] = useState(false)
  const raison = habille ? raisonArret(item) : null
  const montres = habille && !autres ? item.candidates.slice(0, 1) : item.candidates

  const leveeOpts = (): AttachOpts => isLevee ? { leveeDate: lvDate, leveeType: lvType } : {}

  return (
    <div className={habille ? `bg-surface border border-l-[8px] ${item.status === 'attached' ? 'border-l-green-500' : item.confidence === 'high' ? 'border-l-emerald-500' : item.status === 'to_verify' ? 'border-l-amber-500' : 'border-l-sky-500'} rounded-2xl p-4 space-y-3 shadow-sm min-w-0` : 'bg-surface border rounded-2xl p-4 space-y-3'}>
      {/* Entête mail */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <span className={`inline-block mb-1 text-xs font-bold px-2 py-0.5 rounded-full ${isLevee ? 'bg-purple-100 dark:bg-purple-500/15 text-purple-800 dark:text-purple-200' : 'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-200'}`}>
            {isLevee ? '🔓 Levée de saisie' : '📋 Réquisitoire'}
          </span>
          <div className="text-sm font-semibold text-ink truncate">{item.subject || '(sans objet)'}</div>
          <div className="text-xs text-ink-faint">De {item.from_addr || '—'} · reçu le {fmtDate(item.received_at)}</div>
        </div>
        <div className="flex items-center gap-2">
          <ConfidenceBadge c={item.confidence} />
          {item.doc_url && (
            <>
              <button onClick={() => setShowPdf(v => !v)}
                className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
                <Eye size={13} /> {showPdf ? 'Masquer' : 'Aperçu'}
              </button>
              <a href={item.doc_url} target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
                <ExternalLink size={13} /> Ouvrir
              </a>
            </>
          )}
        </div>
      </div>

      {/* Aperçu PDF (pour vérifier avant de rattacher) */}
      {showPdf && item.doc_url && (
        <iframe src={item.doc_url} title="Réquisitoire" className="w-full h-[480px] rounded-xl border bg-white" />
      )}

      {item.status === 'to_verify' && (
        <div className="text-sm bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 rounded-xl px-3 py-2">
          ⚠ Ni plaque ni VIN exploitables lus dans le document — à vérifier manuellement (ouvre l'aperçu et rattache à la bonne fiche).
        </div>
      )}

      {/* Données lues */}
      {ex && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1 text-sm bg-surface-2 rounded-xl p-3">
          <Info icon={<Hash size={13} />} label="Plaque" value={ex.plaque} />
          <Info icon={<Car size={13} />} label="VIN" value={ex.vin} />
          {isLevee ? (
            <>
              <Info icon={<Calendar size={13} />} label="Date de levée" value={fmtDate(ex.levee_date ?? null)} />
              <Info icon={<Shield size={13} />} label="Type" value={ex.levee_type === 'temporaire' ? 'Temporaire' : ex.levee_type === 'definitive' ? 'Définitive' : null} />
            </>
          ) : (
            <>
              <Info icon={<Shield size={13} />} label="N° PV" value={ex.pv_number} />
              <Info icon={<Calendar size={13} />} label="Date" value={fmtDate(ex.date_requisition)} />
            </>
          )}
          <Info icon={<Car size={13} />} label="Véhicule" value={[ex.marque, ex.modele].filter(Boolean).join(' ') || null} />
          <Info icon={<MapPin size={13} />} label="Adresse" value={ex.adresse} />
          {ex.autorite && <Info icon={<Shield size={13} />} label="Autorité" value={ex.autorite} />}
        </div>
      )}

      {/* Fiches candidates */}
      {isActionable && (
        <div className="space-y-2">
          {isLevee && (
            <div className="flex items-end gap-3 flex-wrap bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/40 rounded-xl p-3">
              <label className="text-xs text-purple-900 dark:text-purple-200">
                <span className="block font-semibold mb-1">Date de levée *</span>
                <input type="date" value={lvDate || ''} onChange={e => setLvDate(e.target.value)}
                  className="bg-white dark:bg-surface border rounded-md px-2 py-1 text-sm text-ink" />
              </label>
              <label className="text-xs text-purple-900 dark:text-purple-200">
                <span className="block font-semibold mb-1">Type</span>
                <select value={lvType} onChange={e => setLvType(e.target.value as any)}
                  className="bg-white dark:bg-surface border rounded-md px-2 py-1 text-sm text-ink">
                  <option value="definitive">Définitive</option>
                  <option value="temporaire">Temporaire</option>
                </select>
              </label>
              <span className="text-xs text-purple-800 dark:text-purple-200 pb-1">La date pilote le gardiennage — vérifie-la avant de lever.</span>
            </div>
          )}
          {raison && <div className="text-sm bg-sky-50 border border-sky-200 text-sky-900 dark:bg-sky-500/10 dark:border-sky-500/30 dark:text-sky-200 rounded-xl px-3 py-2"><b>Pourquoi pas rattaché seul :</b> {raison}</div>}
          <div className="text-xs font-semibold text-ink-secondary uppercase tracking-wide">{habille && item.candidates.length ? 'Fiche proposée' : 'Fiches proposées'}</div>
          {item.candidates.length === 0 ? (
            <div className="text-sm text-ink-faint">Aucune fiche ne correspond automatiquement. Rattache manuellement ci-dessous.</div>
          ) : montres.map((c, ci) => (
            <div key={c.mission_id} className={`flex items-center justify-between gap-3 border rounded-xl px-3 py-2 flex-wrap ${habille && ci === 0 ? 'border-emerald-300 bg-emerald-50/60 dark:border-emerald-500/40 dark:bg-emerald-500/10' : ''}`}>
              <div className="min-w-0 text-sm">
                <span className="font-semibold text-ink">Fiche {c.mission_number || c.mission_id.slice(0, 8)}</span>
                <span className="text-ink-secondary"> · {c.vehicle_plate || '—'} · {[c.vehicle_brand, c.vehicle_model].filter(Boolean).join(' ') || '—'}</span>
                <div className="text-xs text-ink-faint">
                  {c.incident_city || c.incident_address || '—'} · {fmtDate(c.incident_at)} · <span className="text-brand font-medium">{c.reasons.join(', ')}</span>
                </div>
              </div>
              <button onClick={() => onAttach(item.id, { missionId: c.mission_id, ...leveeOpts() })}
                className="flex items-center gap-1 px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm font-semibold transition shrink-0">
                <Check size={14} /> {isLevee ? 'Lever la saisie' : 'Rattacher'}
              </button>
            </div>
          ))}
          {habille && item.candidates.length > 1 && (
            <button onClick={() => setAutres(v => !v)} className="min-h-[40px] text-sm font-semibold text-brand hover:underline">
              {autres ? 'Masquer les autres fiches' : `Voir les ${item.candidates.length - 1} autre${item.candidates.length > 2 ? 's' : ''} fiche${item.candidates.length > 2 ? 's' : ''}`}
            </button>
          )}

          {/* Rattachement manuel + ignorer */}
          <div className="flex items-center gap-2 flex-wrap pt-1">
            <input value={manual} onChange={e => setManual(e.target.value)} placeholder="Rattacher à une autre fiche (n° de fiche)"
              className="flex-1 min-w-[200px] bg-surface-2 border rounded-md px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:border-brand" />
            <button onClick={() => manual.trim() && onAttach(item.id, { missionNumber: manual.trim(), ...leveeOpts() })} disabled={!manual.trim()}
              className="px-3 py-1.5 bg-brand hover:bg-brand-hover text-white rounded-lg text-sm font-semibold transition disabled:opacity-50">
              {isLevee ? 'Lever la saisie' : 'Rattacher'}
            </button>
            {!isLevee && (
              <button onClick={() => onCreateFiche(item.id)}
                title="Créer une nouvelle fiche (véhicule saisi) en parc J, préremplie et réquisitoire annexé"
                className="flex items-center gap-1 px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-semibold transition">
                ＋ Créer la fiche (parc J)
              </button>
            )}
            <button onClick={() => onIgnore(item.id)}
              className="flex items-center gap-1 px-3 py-1.5 bg-surface-2 hover:bg-surface-hover border text-ink-secondary hover:text-ink rounded-lg text-sm font-semibold transition">
              <X size={14} /> Ignorer
            </button>
          </div>
        </div>
      )}

      {item.status === 'attached' && item.matched_mission_id && (
        <div className="text-sm text-green-700 dark:text-green-300 flex items-center gap-1"><Check size={14} /> Rattaché à une fiche</div>
      )}

      {/* Non-réquisitoire : requalifier (l'IA a mal classé) ou ignorer définitivement. */}
      {item.status === 'not_requisitoire' && (
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={() => onRequalify(item.id)}
            className="flex items-center gap-1 px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-semibold transition">
            🔄 Requalifier en réquisitoire
          </button>
          <button onClick={() => onIgnore(item.id)}
            className="flex items-center gap-1 px-3 py-1.5 bg-surface-2 hover:bg-surface-hover border text-ink-secondary hover:text-ink rounded-lg text-sm font-semibold transition">
            <X size={14} /> Ignorer
          </button>
        </div>
      )}

      {/* Ignoré : le remettre en file (requalifier) ou le SUPPRIMER (masquer). */}
      {item.status === 'ignored' && (
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={() => onRequalify(item.id)}
            className="flex items-center gap-1 px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-semibold transition">
            🔄 Requalifier en réquisitoire
          </button>
          <button onClick={() => onDelete(item.id)}
            title="Masquer définitivement cet item de la liste"
            className="flex items-center gap-1 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold transition">
            <X size={14} /> Supprimer
          </button>
        </div>
      )}
    </div>
  )
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string | null }) {
  return (
    <div className="flex items-start gap-1.5 min-w-0">
      <span className="text-ink-faint shrink-0 mt-0.5">{icon}</span>
      <span className="text-ink-faint shrink-0">{label} :</span>
      <span className="text-ink font-medium break-words min-w-0">{value || '—'}</span>
    </div>
  )
}
