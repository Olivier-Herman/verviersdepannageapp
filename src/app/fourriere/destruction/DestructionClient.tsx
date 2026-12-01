'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import AppShell from '@/components/layout/AppShell'
import AmbientBackground from '@/components/AmbientBackground'
import PhotoLightbox from '@/components/ui/PhotoLightbox'
import {
  Trash2, Camera, RefreshCw, ArrowLeft, Check, Loader2, AlertTriangle, 
} from 'lucide-react'

const QRScanner = dynamic(() => import('@/components/fourriere/QRScanner'), { ssr: false })

interface Fees {
  days:        number
  forfaitHtva: number
  gardienHtva: number
  totalHtva:   number
  totalTvac:   number
}

interface Eligible {
  id:                string
  mission_number?:   number | null
  external_id:       string | null
  dossier_number:    string | null
  vehicle_plate:     string | null
  vehicle_brand:     string | null
  vehicle_model:     string | null
  vehicle_vin:       string | null
  client_name:       string | null
  parc_zone_key:     string | null
  parc_row_number:   number | null
  parc_slot_index:   number | null
  entry_date:        string | null
  intervention_date: string | null
  received_at:       string | null
  driver_photos:     string[] | null
  odoo_helpdesk_id:  number | null
  days_in_parc:      number
  photo_count:       number
  fees:              Fees
}

interface Props {
  userRole:    string
  userName:    string
  userEmail?:  string | null
  userModules: string[]
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })
  } catch { return iso }
}

function fmtEur(n: number | null | undefined): string {
  if (n == null) return '—'
  return n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

export default function DestructionClient({ userRole, userName, userEmail, userModules, embedded = false, releveCommune = false }: Props & { embedded?: boolean
  /** Préversion ma_journee (Olivier 11/11/2026) : abandon signé = hors relevé ; AVP mis en épave ailleurs = à déclarer. */
  releveCommune?: boolean }) {
  const [eligibles, setEligibles] = useState<Eligible[]>([])
  const [pending, setPending] = useState<{ id: string; vehicle_plate: string | null; vehicle_brand: string | null; vehicle_model: string | null; vehicle_vin: string | null; entry_date: string | null; scratched_at: string | null }[]>([])
  const [checkedPending, setCheckedPending] = useState<Set<string>>(new Set())
  // Olivier 10/09/2026 : les photos s'ouvrent dans la visionneuse in-app (‹ › /
  // swipe), plus dans un onglet du navigateur qui n'en montrait qu'une.
  const [gallery, setGallery] = useState<string[] | null>(null)
  const [checked, setChecked]     = useState<Set<string>>(new Set())
  const [loading, setLoading]     = useState(true)
  const [err, setErr]             = useState<string | null>(null)
  const [villeEmail, setVilleEmail] = useState<string | null>(null)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [format, setFormat] = useState<'xlsx' | 'pdf'>('xlsx')
  const [done, setDone] = useState<{ count: number; emailSent: boolean; emailTo: string | null } | null>(null)

  async function load() {
    setLoading(true)
    setErr(null)
    try {
      const res = await fetch(releveCommune ? '/api/fourriere/destruction?regle=commune' : '/api/fourriere/destruction')
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || 'Erreur')
      setEligibles(j.eligible || [])
      if (releveCommune) { setPending(j.pending || []); setCheckedPending(new Set((j.pending || []).map((p: any) => p.id))) }
      setVilleEmail(j.ville_destruction_email || null)
    } catch (e: any) {
      setErr(e.message || 'Erreur de chargement')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { load() }, [])

  function toggleChecked(id: string) {
    setChecked(prev => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id); else n.add(id)
      return n
    })
  }

  function checkAll() {
    setChecked(new Set(eligibles.map(e => e.id)))
  }
  function uncheckAll() {
    setChecked(new Set())
  }

  /** Scan QR : extract helpdesk_id depuis l URL /v/<id>, retrouve la mission dans la liste, coche. */
  function handleQrScan(payload: string) {
    const text = (payload || '').trim()
    // Nouvelle étiquette VD Soft : /qr/mission/<n° ou uuid> (Olivier 10/09/2026 : « QR non
    // reconnu » sur une étiquette imprimée par l'app). Anciens formats : /v/<ticket>, ou un n° seul.
    const mm = text.match(/\/qr\/mission\/([A-Za-z0-9-]+)/i)
    let found: Eligible | undefined
    let what = ''
    if (mm) {
      const key = mm[1]
      found = /^\d+$/.test(key) ? eligibles.find(e => String(e.mission_number ?? '') === key) : eligibles.find(e => e.id === key)
      what = /^\d+$/.test(key) ? `Fiche #${key}` : `Fiche ${key.slice(0, 8)}`
    } else {
      let helpdeskId: number | null = null
      const matchUrl = text.match(/\/v\/(\d+)/)
      if (matchUrl) helpdeskId = parseInt(matchUrl[1], 10)
      else if (/^\d+$/.test(text)) helpdeskId = parseInt(text, 10)
      if (!helpdeskId) { alert(`QR non reconnu : ${text.slice(0, 100)}`); return }
      found = eligibles.find(e => e.odoo_helpdesk_id === helpdeskId) || eligibles.find(e => e.mission_number === helpdeskId)
      what = `Ticket #${helpdeskId}`
    }
    if (!found) {
      alert(`${what} non trouvé dans la liste des AVP éligibles à la destruction (plus de 60 jours, source AVP).`)
      return
    }

    if (checked.has(found.id)) {
      alert(`${found.vehicle_plate || '?'} déjà coché.`)
      return
    }

    setChecked(prev => new Set(prev).add(found.id))
  }

  async function validateDestruction() {
    if (checked.size === 0 && checkedPending.size === 0) return
    if (!confirming) { setConfirming(true); return }

    setSubmitting(true)
    setErr(null)
    try {
      const res = await fetch('/api/fourriere/destruction', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ mission_ids: Array.from(checked), pending_ids: releveCommune ? Array.from(checkedPending) : [], format }),
      })
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || 'Erreur')

      // Telecharge une copie locale du rapport (xlsx ou pdf)
      if (j.file_base64 && j.file_name) {
        try {
          const bin = atob(j.file_base64)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          const blob = new Blob([bytes], { type: j.file_mime || 'application/octet-stream' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = j.file_name
          document.body.appendChild(a)
          a.click()
          a.remove()
          URL.revokeObjectURL(url)
        } catch { /* download best-effort */ }
      }

      setDone({ count: j.count, emailSent: Boolean(j.email_sent), emailTo: j.email_to })
      setChecked(new Set()); setCheckedPending(new Set())
      // Refresh la liste (les véhicules sortis ont disparu)
      await load()
    } catch (e: any) {
      setErr(e.message || 'Erreur')
    } finally {
      setSubmitting(false)
      setConfirming(false)
    }
  }

  const allChecked = useMemo(() => eligibles.length > 0 && eligibles.every(e => checked.has(e.id)), [eligibles, checked])

  const body = (
    <>
        <div className={`p-4 lg:p-6 space-y-4 max-w-4xl mx-auto ${embedded ? 'pt-2' : 'ambient-fade-up'}`}>

          {/* Header */}
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              {!embedded && <Link href="/fourriere"
                className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition">
                <ArrowLeft size={14} />
                Fourrière
              </Link>}
              <div>
                {!embedded && <h1 className="text-lg font-semibold text-ink flex items-center gap-2">
                  <Trash2 size={18} className="text-critical" />
                  Sortie AVP
                </h1>}
                <p className="text-ink-muted text-sm">
                  Véhicules AVP en parc depuis ≥ 60 jours. Mise en épave + rapport (frais arrêtés) envoyé à la Ville.
                </p>
              </div>
            </div>
            <button onClick={load} disabled={loading}
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition disabled:opacity-50">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Rafraîchir
            </button>
          </div>

          {/* Alerte si pas d email Ville configure */}
          {!villeEmail && !loading && (
            <div className="bg-warning/10 border border-warning/40 rounded-2xl p-3 text-sm text-warning">
              ⚠ Email de la Ville de Verviers non configuré. Va dans <Link href="/admin/parc" className="underline font-medium">/admin/parc</Link> pour le définir avant de valider la sortie AVP.
            </div>
          )}

          {/* Succès dernier envoi */}
          {done && (
            <div className="bg-success/10 border border-success/40 rounded-2xl p-3 text-sm text-success space-y-1">
              ✅ <strong>{done.count}</strong> véhicule{done.count > 1 ? 's' : ''} sorti{done.count > 1 ? 's' : ''} en épave (rapport téléchargé).
              {done.emailSent
                ? <> Rapport aussi envoyé à <code>{done.emailTo}</code>.</>
                : <> ⚠️ Rapport NON envoyé par mail (config manquante ou erreur).</>}
              <button onClick={() => setDone(null)} className="ml-2 text-xs underline">Fermer</button>
            </div>
          )}

          {err && (
            <div className="bg-critical/10 border border-critical/40 rounded-2xl p-3 text-sm text-critical">
              {err}
            </div>
          )}

          {/* Relevé commune : AVP déjà mis en épave par une autre porte (préversion) */}
          {releveCommune && pending.length > 0 && (
            <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/40 rounded-2xl p-3 space-y-2 text-amber-900 dark:text-amber-200">
              <p className="text-sm font-bold">{pending.length} AVP déjà mis en épave, à déclarer dans le relevé de la commune</p>
              <p className="text-xs">Sortis par un autre bouton (fiche, relevé sans étiquette). Ils partent dans le prochain relevé avec leur vraie date de sortie ; ils ne sont pas ressortis du parc.</p>
              <div className="divide-y divide-amber-200">
                {pending.map(p => (
                  <label key={p.id} className="flex items-center gap-3 py-2 min-h-[44px] text-sm cursor-pointer">
                    <input type="checkbox" className="w-5 h-5" checked={checkedPending.has(p.id)} onChange={() => setCheckedPending(prev => { const n = new Set(prev); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n })} />
                    <span className="font-mono font-bold">{p.vehicle_plate || 'SANS PLAQUE'}</span>
                    <span className="flex-1 min-w-0 truncate">{[p.vehicle_brand, p.vehicle_model].filter(Boolean).join(' ') || '—'}</span>
                    <span className="text-xs">entrée {fmtDate(p.entry_date)} · épave {fmtDate(p.scratched_at)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Actions bulk */}
          {eligibles.length > 0 && (
            <div className="bg-surface border rounded-2xl p-3 flex items-center justify-between gap-2 flex-wrap">
              <div className="text-sm text-ink-secondary">
                <strong>{checked.size}</strong> / {eligibles.length} cochés
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCameraOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-2 bg-brand hover:bg-brand-hover text-white rounded-xl text-sm font-medium transition"
                >
                  <Camera size={14} /> Scanner QR
                </button>
                <button
                  onClick={allChecked ? uncheckAll : checkAll}
                  className="flex items-center gap-1.5 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-sm transition"
                >
                  {allChecked ? 'Tout décocher' : 'Tout cocher'}
                </button>
              </div>
            </div>
          )}

          {/* Tableau eligibles */}
          {loading ? (
            <div className="bg-surface border rounded-2xl p-8 text-center text-ink-muted text-sm">
              Chargement…
            </div>
          ) : eligibles.length === 0 ? (
            <div className="bg-surface border rounded-2xl p-8 text-center">
              <div className="text-3xl mb-2">✨</div>
              <p className="text-ink font-medium">Aucun véhicule éligible à la destruction</p>
              <p className="text-ink-muted text-sm mt-1">
                Aucune AVP n&apos;a dépassé les 60 jours de gardiennage à ce jour.
              </p>
            </div>
          ) : (
            <div className="bg-surface border rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-surface-2 border-b">
                    <tr className="text-left text-xs uppercase tracking-wide text-ink-muted">
                      <th className="px-3 py-2.5 w-10"></th>
                      <th className="px-3 py-2.5 font-medium">Plaque / VIN</th>
                      <th className="px-3 py-2.5 font-medium">Véhicule</th>
                      <th className="px-3 py-2.5 font-medium">Emplacement</th>
                      <th className="px-3 py-2.5 font-medium">Date entrée</th>
                      <th className="px-3 py-2.5 font-medium text-right">Jours</th>
                      <th className="px-3 py-2.5 font-medium text-right">Frais TVAC</th>
                      <th className="px-3 py-2.5 font-medium">📷</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink/5">
                    {eligibles.map(e => {
                      const isChecked = checked.has(e.id)
                      return (
                        <tr
                          key={e.id}
                          onClick={() => toggleChecked(e.id)}
                          className={`hover:bg-surface-hover cursor-pointer transition ${
                            isChecked ? 'bg-success/5' : ''
                          }`}
                        >
                          <td className="px-3 py-2.5">
                            {/* La ligne entiere gere le toggle (onClick tr). La case
                                ne fait que refleter l etat : onChange no-op pour ne
                                pas basculer 2x (double-toggle = aucun effet). */}
                            <input type="checkbox" checked={isChecked} readOnly className="w-4 h-4 pointer-events-none" />
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="font-mono font-bold text-ink">{e.vehicle_plate || '—'}</span>
                            {e.vehicle_vin && (
                              <div className="text-[10px] text-ink-muted font-mono">{e.vehicle_vin}</div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-ink-secondary">
                            {[e.vehicle_brand, e.vehicle_model].filter(Boolean).join(' ') || '—'}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="inline-flex items-center px-2 py-0.5 bg-info/15 border border-info/40 text-info text-xs font-mono font-semibold rounded-md">
                              {e.parc_zone_key}{e.parc_row_number || ''}-{e.parc_slot_index || ''}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-ink-secondary text-xs">{fmtDate(e.entry_date || e.intervention_date || e.received_at)}</td>
                          <td className="px-3 py-2.5 text-right">
                            <span className={`font-bold ${e.days_in_parc >= 90 ? 'text-critical' : 'text-warning'}`}>
                              {e.days_in_parc} j
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <span className="font-semibold text-ink">{fmtEur(e.fees?.totalTvac)}</span>
                            {e.fees && (
                              <div className="text-[10px] text-ink-muted">
                                forfait + {e.fees.days}j gard.
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            {e.photo_count > 0 ? (
                              <button type="button" onClick={ev => { ev.stopPropagation(); setGallery(e.driver_photos || []) }}
                                className="text-brand hover:underline text-xs">
                                📷 {e.photo_count} photo{e.photo_count > 1 ? 's' : ''}
                              </button>
                            ) : (
                              <span className="text-ink-muted text-xs">—</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Footer : choix format + valider + envoi rapport */}
          {(eligibles.length > 0 || (releveCommune && pending.length > 0)) && (
            <div className="sticky bottom-0 bg-surface border rounded-2xl p-3 shadow-lg space-y-2">
              {/* Choix du format de rapport */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs text-ink-muted">Format du rapport envoyé à la Ville :</span>
                <div className="inline-flex rounded-lg border overflow-hidden">
                  <button
                    onClick={() => setFormat('xlsx')}
                    className={`px-3 py-1.5 text-xs font-medium transition ${format === 'xlsx' ? 'bg-brand text-white' : 'bg-surface-2 text-ink-secondary hover:text-ink'}`}
                  >
                    Excel (.xlsx)
                  </button>
                  <button
                    onClick={() => setFormat('pdf')}
                    className={`px-3 py-1.5 text-xs font-medium transition ${format === 'pdf' ? 'bg-brand text-white' : 'bg-surface-2 text-ink-secondary hover:text-ink'}`}
                  >
                    PDF
                  </button>
                </div>
              </div>

              {!confirming ? (
                <button
                  onClick={validateDestruction}
                  disabled={(checked.size === 0 && checkedPending.size === 0) || submitting}
                  className="w-full py-3 bg-critical hover:bg-critical/90 text-white rounded-xl text-sm font-bold transition disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <Trash2 size={16} />
                  {checked.size > 0 ? `Sortir ${checked.size} véhicule${checked.size > 1 ? 's' : ''} (épave)` : 'Envoyer le relevé'}{checkedPending.size > 0 ? ` + ${checkedPending.size} déjà en épave` : ''}
                </button>
              ) : (
                <>
                  <div className="bg-warning/10 border border-warning/40 rounded-lg p-3 text-warning text-sm flex items-start gap-2">
                    <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" />
                    <div>
                      <strong>Action irréversible.</strong> Les {checked.size} véhicule{checked.size > 1 ? 's' : ''} sortiront du parc et recevront le tampon <strong>ÉPAVE</strong> (date du jour). Aucune facture n&apos;est émise.
                      {villeEmail
                        ? <> Le rapport <strong>{format.toUpperCase()}</strong> sera envoyé à <code>{villeEmail}</code>.</>
                        : <> ⚠️ Email Ville non configuré : le rapport sera seulement téléchargé.</>}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setConfirming(false)}
                      disabled={submitting}
                      className="py-2.5 bg-surface-2 hover:bg-surface-hover border text-ink-secondary hover:text-ink rounded-xl text-sm transition"
                    >
                      Annuler
                    </button>
                    <button
                      onClick={validateDestruction}
                      disabled={submitting}
                      className="py-2.5 bg-critical hover:bg-critical/90 text-white rounded-xl text-sm font-bold transition disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {submitting ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                      Confirmer + envoyer Ville
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

        </div>
      {gallery && gallery.length > 0 && <PhotoLightbox photos={gallery} startIndex={0} onClose={() => setGallery(null)} />}

      {cameraOpen && (
        <QRScanner
          paused={false}
          onClose={() => setCameraOpen(false)}
          onScan={(payload) => {
            setCameraOpen(false)
            handleQrScan(payload)
          }}
        />
      )}
    </>
  )
  if (embedded) return body
  return (
    <AppShell title="Sortie AVP" userRole={userRole} userName={userName} userEmail={userEmail || undefined} userModules={userModules}>
      <AmbientBackground>{body}</AmbientBackground>
    </AppShell>
  )
}
