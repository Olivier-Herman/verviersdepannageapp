// src/app/documents/DocumentsClient.tsx
'use client'

import { useState, useEffect, useRef } from 'react'
import AppShell from '@/components/layout/AppShell'
import AssistantDocuments from '@/components/obligations/AssistantDocuments'

// ── Config ─────────────────────────────────────────────────
export const DOC_TYPES = [
  { value: 'id_card',         label: "Carte d'identité",    icon: '🪪' },
  { value: 'driving_license', label: 'Permis de conduire',  icon: '🚗' },
  { value: 'medical',         label: 'Sélection médicale',  icon: '🏥' },
  { value: 'cap',             label: 'CAP (code 95)',       icon: '🎓' },
  { value: 'driver_card',     label: 'Carte de conducteur (tachygraphe)', icon: '💳' },
]

// Types nécessitant recto + verso
const DUAL_PHOTO_TYPES = ['id_card', 'driving_license', 'driver_card']

interface DriverDocument {
  id:              string
  doc_type:        string
  expires_at:      string
  file_url:        string
  file_url_verso?: string
  notes?:          string
  updated_at:      string
}

// ── Utilitaires expiration ─────────────────────────────────
function daysUntilExpiry(expiresAt: string): number {
  const exp  = new Date(expiresAt)
  const now  = new Date()
  exp.setHours(0, 0, 0, 0)
  now.setHours(0, 0, 0, 0)
  return Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
}

function expiryStatus(days: number): 'expired' | 'critical' | 'warning' | 'caution' | 'ok' {
  if (days < 0)   return 'expired'
  if (days <= 30) return 'critical'
  if (days <= 90) return 'warning'
  if (days <= 180) return 'caution'
  return 'ok'
}

const STATUS_CONFIG = {
  expired:  { color: 'text-red-500',    bg: 'bg-red-500/10 border-red-500/30',    label: 'Expiré' },
  critical: { color: 'text-red-400',    bg: 'bg-red-500/10 border-red-500/30',    label: '< 1 mois' },
  warning:  { color: 'text-orange-400', bg: 'bg-orange-500/10 border-orange-500/30', label: '< 3 mois' },
  caution:  { color: 'text-yellow-400', bg: 'bg-yellow-500/10 border-yellow-500/30', label: '< 6 mois' },
  ok:       { color: 'text-green-400',  bg: 'bg-green-500/10 border-green-500/30',   label: 'Valide' },
}

// ── Composant principal ────────────────────────────────────
export default function DocumentsClient({ user }: { user: any }) {
  const userRole    = user?.role ?? 'driver'
  const userName    = user?.name ?? ''
  const userModules = (user?.modules ?? []) as string[]

  const [documents,  setDocuments]  = useState<DriverDocument[]>([])
  // Mise à jour par photos, lues par l'app (Olivier 11/12/2026) : les 3 cartes donnent les 5 échéances.
  const [assistant,  setAssistant]  = useState(false)
  const [loading,    setLoading]    = useState(true)
  const [editDoc,    setEditDoc]    = useState<string | null>(null) // doc_type en cours d'édition
  const [viewDoc,    setViewDoc]    = useState<DriverDocument | null>(null)
  const [uploading,  setUploading]  = useState(false)
  const [error,      setError]      = useState<string | null>(null)
  const [success,    setSuccess]    = useState<string | null>(null)

  // Form
  const [formExpiry, setFormExpiry] = useState('')
  const [formNotes,  setFormNotes]  = useState('')
  const [formFile,        setFormFile]        = useState<File | null>(null)
  const [formPreview,     setFormPreview]     = useState<string | null>(null)
  const [formFileVerso,   setFormFileVerso]   = useState<File | null>(null)
  const [formPreviewVerso,setFormPreviewVerso]= useState<string | null>(null)

  const fileRef        = useRef<HTMLInputElement>(null)
  const cameraRef      = useRef<HTMLInputElement>(null)
  const fileVersoRef   = useRef<HTMLInputElement>(null)
  const cameraVersoRef = useRef<HTMLInputElement>(null)

  const loadDocuments = () => {
    setLoading(true)
    fetch('/api/documents')
      .then(r => r.json())
      .then(data => { setDocuments(data || []); setLoading(false) })
  }

  useEffect(() => { loadDocuments() }, [])

  const getDoc = (type: string) => documents.find(d => d.doc_type === type)

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setFormFile(file)
    setFormPreview(URL.createObjectURL(file))
  }

  const uploadFile = async (file: File, docType: string): Promise<string> => {
    // FormData direct — méthode la plus fiable sur iOS (HEIC, documents officiels, galerie)
    const formData = new FormData()
    formData.append('file', file)
    const res = await fetch(`/api/documents/upload?docType=${docType}`, {
      method: 'POST',
      body:   formData,
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error ?? 'Upload échoué')
    return data.url
  }

  const handleSave = async () => {
    if (!editDoc)      return
    if (!formExpiry)   { setError("Veuillez saisir la date d'expiration"); return }
    if (!formFile && !getDoc(editDoc)?.file_url) {
      setError('Veuillez fournir une photo du document'); return
    }

    const isDual = !!(editDoc && DUAL_PHOTO_TYPES.includes(editDoc))
    if (isDual && !formFileVerso && !getDoc(editDoc)?.file_url_verso) {
      setError('Veuillez fournir la photo verso du document'); return
    }
    setUploading(true); setError(null)
    try {
      let fileUrl = getDoc(editDoc)?.file_url ?? ''
      if (formFile) fileUrl = await uploadFile(formFile, editDoc)

      let fileUrlVerso = getDoc(editDoc)?.file_url_verso ?? ''
      if (formFileVerso) fileUrlVerso = await uploadFile(formFileVerso, `${editDoc}_verso`)

      const res = await fetch('/api/documents', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docType:      editDoc,
          expiresAt:    formExpiry,
          fileUrl,
          fileUrlVerso: isDual ? (fileUrlVerso || undefined) : undefined,
          notes:        formNotes || undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)

      setSuccess('Document enregistré ✅')
      setEditDoc(null); setFormFile(null); setFormPreview(null); setFormFileVerso(null); setFormPreviewVerso(null); setFormExpiry(''); setFormNotes('')
      loadDocuments()
      setTimeout(() => setSuccess(null), 3000)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erreur inconnue')
    } finally {
      setUploading(false)
    }
  }

  const openEdit = (type: string) => {
    const existing = getDoc(type)
    setFormExpiry(existing?.expires_at?.split('T')[0] ?? '')
    setFormNotes(existing?.notes ?? '')
    setFormFile(null)
    setFormPreview(null)
    setFormFileVerso(null)
    setFormPreviewVerso(null)
    setError(null)
    setEditDoc(type)
  }

  return (
    <AppShell title="Mes Documents" userRole={userRole} userName={userName} userModules={userModules}>
      <div className="px-4 lg:px-8 py-6 max-w-6xl">

        <button type="button" onClick={() => setAssistant(true)}
          className="mb-5 w-full sm:w-auto min-h-[48px] px-5 rounded-2xl bg-brand text-white font-bold">
          📷 Mettre à jour avec des photos
        </button>
        {assistant && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-[95] bg-page overflow-y-auto">
            <div className="max-w-md mx-auto px-4 py-8">
              <div className="flex justify-end mb-2">
                <button type="button" onClick={() => setAssistant(false)} aria-label="Fermer"
                  className="w-11 h-11 rounded-full border border-default text-ink text-lg">✕</button>
              </div>
              <AssistantDocuments cartes={['id_card', 'driving_license', 'driver_card']}
                onFini={() => { setAssistant(false); loadDocuments() }} />
            </div>
          </div>
        )}

        {success && (
          <div className="bg-green-500/10 border border-green-500/30 text-green-400
                          rounded-xl px-4 py-3 mb-4 text-sm">
            {success}
          </div>
        )}

        {/* Grille des 5 documents */}
        {loading ? (
          <p className="text-ink-muted text-sm text-center py-8">Chargement…</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {DOC_TYPES.map(dt => {
              const trouve = getDoc(dt.value)
              // « Pas de carte de conducteur » déclaré (11/12/2026) : pas d'échéance à afficher.
              const sansCarte = !!(trouve as any)?.absent
              const doc    = sansCarte ? undefined : trouve
              const days   = doc ? daysUntilExpiry(doc.expires_at) : null
              const status = days !== null ? expiryStatus(days) : null
              const cfg    = status ? STATUS_CONFIG[status] : null

              return (
                <div key={dt.value}
                  className={`bg-surface border rounded-2xl p-4 ${
                    cfg ? cfg.bg : 'border'
                  }`}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <span className="text-2xl">{dt.icon}</span>
                      <p className="text-ink font-semibold text-sm">{dt.label}</p>
                    </div>
                    {cfg && (
                      <span className={`text-xs font-semibold ${cfg.color}`}>{cfg.label}</span>
                    )}
                  </div>

                  {sansCarte ? (
                    <p className="text-red-700 dark:text-red-300 text-xs font-semibold mb-3">Pas de carte : obligatoire pour rouler, à avoir toujours sur toi. Le bureau est prévenu.</p>
                  ) : doc ? (
                    <>
                      <div className="space-y-1 mb-3">
                        <p className="text-ink-secondary text-xs">
                          Expire le{' '}
                          <span className={`font-semibold ${cfg?.color ?? 'text-ink'}`}>
                            {new Date(doc.expires_at).toLocaleDateString('fr-BE', {
                              day: '2-digit', month: 'long', year: 'numeric'
                            })}
                          </span>
                        </p>
                        {days !== null && days >= 0 && (
                          <p className="text-ink-faint text-xs">
                            Dans {days} jour{days > 1 ? 's' : ''}
                          </p>
                        )}
                        {days !== null && days < 0 && (
                          <p className="text-red-400 text-xs font-semibold">
                            Expiré depuis {Math.abs(days)} jour{Math.abs(days) > 1 ? 's' : ''}
                          </p>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <button onClick={() => setViewDoc(doc)}
                          className="flex-1 py-2 bg-surface-hover text-ink-secondary rounded-xl text-xs font-medium
                                     hover:bg-surface-2 transition-colors">
                          👁 Voir
                        </button>
                        <button onClick={() => openEdit(dt.value)}
                          className="flex-1 py-2 bg-brand/20 text-brand rounded-xl text-xs font-medium
                                     hover:bg-brand/30 transition-colors">
                          ✏️ Modifier
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="text-ink-faint text-xs mb-3">Aucun document enregistré</p>
                      <button onClick={() => openEdit(dt.value)}
                        className="w-full py-2 bg-brand text-white rounded-xl text-xs font-semibold
                                   hover:bg-brand/90 transition-colors">
                        + Ajouter
                      </button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Modal : voir document */}
        {viewDoc && (
          <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4"
            onClick={() => setViewDoc(null)}>
            <div className="bg-surface rounded-2xl max-w-lg w-full p-5 max-h-[90vh] overflow-y-auto"
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-ink font-bold">
                  {DOC_TYPES.find(d => d.value === viewDoc.doc_type)?.label}
                </h2>
                <button onClick={() => setViewDoc(null)} className="text-ink-muted text-2xl">×</button>
              </div>
              <img src={viewDoc.file_url} alt="Recto"
                className="w-full rounded-xl border border mb-2 object-contain max-h-96 bg-surface" />
              {viewDoc.file_url_verso && (
                <>
                  <p className="text-ink-faint text-xs text-center mb-2">Verso</p>
                  <img src={viewDoc.file_url_verso} alt="Verso"
                    className="w-full rounded-xl border border mb-4 object-contain max-h-96 bg-surface" />
                </>
              )}
              <div className="space-y-2">
                <div className="flex justify-between py-2 border-b border">
                  <span className="text-ink-muted text-sm">Expiration</span>
                  <span className="text-ink text-sm">
                    {new Date(viewDoc.expires_at).toLocaleDateString('fr-BE', {
                      day: '2-digit', month: 'long', year: 'numeric'
                    })}
                  </span>
                </div>
                {viewDoc.notes && (
                  <div className="flex justify-between py-2 border-b border">
                    <span className="text-ink-muted text-sm">Notes</span>
                    <span className="text-ink text-sm text-right max-w-[60%]">{viewDoc.notes}</span>
                  </div>
                )}
                <div className="flex justify-between py-2">
                  <span className="text-ink-muted text-sm">Mis à jour</span>
                  <span className="text-ink-secondary text-sm">
                    {new Date(viewDoc.updated_at).toLocaleDateString('fr-BE')}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Modal : éditer document */}
        {editDoc && (
          <div className="fixed inset-0 bg-black/80 z-50 flex items-end lg:items-center lg:justify-center"
            onClick={() => setEditDoc(null)}>
            <div className="bg-surface w-full lg:max-w-lg rounded-t-3xl lg:rounded-2xl p-6
                            max-h-[90vh] overflow-y-auto"
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-5">
                <h2 className="text-ink font-bold text-lg">
                  {getDoc(editDoc) ? 'Modifier' : 'Ajouter'} —{' '}
                  {DOC_TYPES.find(d => d.value === editDoc)?.label}
                </h2>
                <button onClick={() => setEditDoc(null)} className="text-ink-muted text-2xl">×</button>
              </div>

              {/* Photo recto */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-ink-secondary mb-2">
                  {!!(editDoc && DUAL_PHOTO_TYPES.includes(editDoc)) ? 'Photo recto *' : 'Photo du document'}{!getDoc(editDoc) && ' *'}
                </label>
                {formPreview ? (
                  <div className="rounded-xl overflow-hidden border border mb-2">
                    <img src={formPreview} alt="Aperçu recto" className="w-full max-h-48 object-contain bg-surface" />
                  </div>
                ) : getDoc(editDoc)?.file_url ? (
                  <div className="rounded-xl overflow-hidden border border mb-2">
                    <img src={getDoc(editDoc)!.file_url} alt="Recto actuel"
                      className="w-full max-h-48 object-contain bg-surface" />
                    <p className="text-ink-faint text-xs text-center py-1">Recto actuel</p>
                  </div>
                ) : null}
                <div className="flex gap-2">
                  <button onClick={() => cameraRef.current?.click()}
                    className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium hover:bg-surface-2 transition-colors">
                    📷 Photo
                  </button>
                  <button onClick={() => fileRef.current?.click()}
                    className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium hover:bg-surface-2 transition-colors">
                    🗂️ Galerie
                  </button>
                </div>
                <input ref={cameraRef} type="file" accept="image/jpeg,image/png,image/webp"
                  className="hidden" onChange={handleFile} />
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp"
                  className="hidden" onChange={handleFile} />
              </div>

              {/* Photo verso (uniquement pour id_card, driving_license, driver_card) */}
              {!!(editDoc && DUAL_PHOTO_TYPES.includes(editDoc)) && (
                <div className="mb-4">
                  <label className="block text-sm font-medium text-ink-secondary mb-2">Photo verso *</label>
                  {formPreviewVerso ? (
                    <div className="rounded-xl overflow-hidden border border mb-2">
                      <img src={formPreviewVerso} alt="Aperçu verso" className="w-full max-h-48 object-contain bg-surface" />
                    </div>
                  ) : getDoc(editDoc)?.file_url_verso ? (
                    <div className="rounded-xl overflow-hidden border border mb-2">
                      <img src={getDoc(editDoc)!.file_url_verso} alt="Verso actuel"
                        className="w-full max-h-48 object-contain bg-surface" />
                      <p className="text-ink-faint text-xs text-center py-1">Verso actuel</p>
                    </div>
                  ) : null}
                  <div className="flex gap-2">
                    <button onClick={() => cameraVersoRef.current?.click()}
                      className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium hover:bg-surface-2 transition-colors">
                      📷 Photo
                    </button>
                    <button onClick={() => fileVersoRef.current?.click()}
                      className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium hover:bg-surface-2 transition-colors">
                      🗂️ Galerie
                    </button>
                  </div>
                  <input ref={cameraVersoRef} type="file" accept="image/jpeg,image/png,image/webp"
                    className="hidden" onChange={e => { const f = e.target.files?.[0]; if (!f) return; setFormFileVerso(f); setFormPreviewVerso(URL.createObjectURL(f)) }} />
                  <input ref={fileVersoRef} type="file" accept="image/jpeg,image/png,image/webp"
                    className="hidden" onChange={e => { const f = e.target.files?.[0]; if (!f) return; setFormFileVerso(f); setFormPreviewVerso(URL.createObjectURL(f)) }} />
                </div>
              )}

              {/* Date d'expiration */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-ink-secondary mb-1.5">
                  Date d'expiration *
                </label>
                <input type="date" value={formExpiry}
                  onChange={e => setFormExpiry(e.target.value)}
                  className="w-full bg-surface border border rounded-xl px-4 py-3
                             text-ink focus:outline-none focus:border-brand" />
              </div>

              {/* Notes */}
              <div className="mb-5">
                <label className="block text-sm font-medium text-ink-secondary mb-1.5">
                  Notes <span className="text-ink-faint">(optionnel)</span>
                </label>
                <input type="text" placeholder="Numéro de document, remarques…"
                  value={formNotes} onChange={e => setFormNotes(e.target.value)}
                  className="w-full bg-surface border border rounded-xl px-4 py-3
                             text-ink placeholder-zinc-600 focus:outline-none focus:border-brand" />
              </div>

              {error && (
                <div className="bg-red-950/50 border border-red-900 text-red-300 rounded-xl p-3 text-sm mb-4">
                  {error}
                </div>
              )}

              <div className="flex gap-2">
                <button onClick={() => setEditDoc(null)}
                  className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl font-medium">
                  Annuler
                </button>
                <button onClick={handleSave} disabled={uploading}
                  className="flex-1 py-3 bg-brand text-white rounded-xl font-bold disabled:opacity-50">
                  {uploading ? '⏳ Enregistrement…' : '✅ Enregistrer'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  )
}
