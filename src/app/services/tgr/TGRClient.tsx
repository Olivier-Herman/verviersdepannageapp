// src/app/services/tgr/TGRClient.tsx
'use client'

import { useState, useEffect, useRef } from 'react'
import AppShell          from '@/components/layout/AppShell'
import AmbientBackground from '@/components/AmbientBackground'
import { useT } from '@/lib/i18n/I18nProvider'

// ── Types ──────────────────────────────────────────────────
interface Brand  { id: number; name: string }
interface VehicleMatch { id: number; plate: string; brand_text?: string; model_text?: string }

const PRIORITY_OPTIONS = [
  { value: 1, label: 'tgr.p1',  sub: 'tgr.p1_sub',      color: 'text-red-700 dark:text-red-400' },
  { value: 2, label: 'tgr.p2',  sub: 'tgr.p2_sub',   color: 'text-orange-700 dark:text-orange-400' },
  { value: 3, label: 'tgr.p3',  sub: 'tgr.p3_sub',    color: 'text-green-700 dark:text-green-400' },
]

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  pending:   { label: 'tgr.st_pending',  color: 'text-yellow-700 dark:text-yellow-400', bg: 'bg-yellow-500/10 border-yellow-500/30' },
  accepted:  { label: 'tgr.st_accepted',    color: 'text-green-700 dark:text-green-400',  bg: 'bg-green-500/10 border-green-500/30'  },
  refused:   { label: 'tgr.st_refused',     color: 'text-red-700 dark:text-red-400',    bg: 'bg-red-500/10 border-red-500/30'      },
  taken:     { label: 'tgr.st_taken',     color: 'text-blue-700 dark:text-blue-400',   bg: 'bg-blue-500/10 border-blue-500/30'    },
  completed: { label: 'tgr.st_completed',    color: 'text-ink-secondary',   bg: 'bg-ink-faint/10 border-zinc-500/30'    },
}

type TGRView = 'list' | 'new'

// ── Chargeur Google Maps (singleton) ──────────────────────
let gmapsPromise: Promise<void> | null = null

function loadGoogleMaps(): Promise<void> {
  if (gmapsPromise) return gmapsPromise
  if ((window as any).google?.maps?.places) return Promise.resolve()
  gmapsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src   = `https://maps.googleapis.com/maps/api/js?key=${process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY}&libraries=places&region=BE`
    script.async = true
    script.onload  = () => resolve()
    script.onerror = () => reject(new Error('Google Maps failed to load'))
    document.head.appendChild(script)
  })
  return gmapsPromise
}

function initPlacesAutocomplete(
  input:    HTMLInputElement,
  onSelect: (address: string) => void
) {
  const ac = new (window as any).google.maps.places.Autocomplete(input, {
    // Pas de restriction de type — permet adresses ET établissements (garages, concessionnaires…)
    fields: ['formatted_address', 'name', 'geometry'],
  })
  ac.addListener('place_changed', () => {
    const place = ac.getPlace()
    // Pour un établissement : "Nom, Adresse" ; pour une adresse : juste l'adresse
    if (place?.name && place?.formatted_address && !place.formatted_address.includes(place.name)) {
      onSelect(`${place.name}, ${place.formatted_address}`)
    } else if (place?.formatted_address) {
      onSelect(place.formatted_address)
    }
  })
  return ac
}

// ── Composant principal ────────────────────────────────────
export default function TGRClient({ user }: { user: any }) {
  const { t } = useT()
  const userRole    = (user as any)?.role ?? 'partner'
  const userName    = user?.name ?? ''
  const userModules = ((user as any)?.modules ?? []) as string[]
  const isAdmin     = ['admin', 'superadmin', 'dispatcher'].includes(userRole)

  const [view,       setView]      = useState<TGRView>('list')
  const [missions,   setMissions]  = useState<any[]>([])
  const [loading,    setLoading]   = useState(true)
  const [selected,   setSelected]  = useState<any | null>(null)
  const [submitting, setSubmitting]= useState(false)
  const [error,      setError]     = useState<string | null>(null)
  const [success,    setSuccess]   = useState(false)

  // Form state
  const [reference,       setReference]       = useState('')
  const [plate,           setPlate]           = useState('')
  const [plateSearching,  setPlateSearching]  = useState(false)
  const [vehicleMatch,    setVehicleMatch]    = useState<VehicleMatch | null>(null)
  const [vehicleConfirmed,setVehicleConfirmed]= useState(false)
  const [brand,           setBrand]           = useState('')
  const [model,           setModel]           = useState('')
  const [brands,          setBrands]          = useState<Brand[]>([])
  const [models,          setModels]          = useState<Brand[]>([])
  const [loadingBrands,   setLoadingBrands]   = useState(false)
  const [isRolling,       setIsRolling]       = useState(true)
  const [pickupAddress,   setPickupAddress]   = useState('')
  const [deliveryAddress, setDeliveryAddress] = useState('')
  const [priority,        setPriority]        = useState<1|2|3>(2)
  const [remarks,         setRemarks]         = useState('')

  const pickupRef   = useRef<HTMLInputElement>(null)
  const deliveryRef = useRef<HTMLInputElement>(null)

  // Google Places — initialiser quand le formulaire est affiché
  useEffect(() => {
    if (view !== 'new') return
    let acPickup:   any = null
    let acDelivery: any = null

    loadGoogleMaps().then(() => {
      if (pickupRef.current) {
        acPickup = initPlacesAutocomplete(pickupRef.current, setPickupAddress)
      }
      if (deliveryRef.current) {
        acDelivery = initPlacesAutocomplete(deliveryRef.current, setDeliveryAddress)
      }
    }).catch(err => console.error('[Google Places]', err))

    return () => {
      // Cleanup: supprimer les dropdowns Places si présents
      if (acPickup)   (window as any).google?.maps?.event?.clearInstanceListeners?.(acPickup)
      if (acDelivery) (window as any).google?.maps?.event?.clearInstanceListeners?.(acDelivery)
    }
  }, [view])

  const loadMissions = () => {
    setLoading(true)
    fetch('/api/tgr')
      .then(r => r.json())
      .then(data => { setMissions(data || []); setLoading(false) })
  }

  useEffect(() => { loadMissions() }, [])

  // Recherche plaque
  const handlePlateLookup = async () => {
    const normalized = plate.replace(/[-.\s]/g, '').toUpperCase().trim()
    if (!normalized) return
    setPlateSearching(true)
    try {
      const res  = await fetch(`/api/advances/lookup?plate=${encodeURIComponent(normalized)}`)
      const data = await res.json()
      if (data.found) {
        setVehicleMatch(data)
        setVehicleConfirmed(false)
        // Ne pas pré-remplir — attendre confirmation utilisateur
      } else {
        setVehicleMatch(null)
        setVehicleConfirmed(false)
      }
    } catch { setVehicleMatch(null); setVehicleConfirmed(false) }
    finally  { setPlateSearching(false) }
  }

  // Charger les marques
  const loadBrands = async () => {
    if (brands.length > 0) return
    setLoadingBrands(true)
    try {
      const res = await fetch('/api/vehicles?type=brands')
      setBrands(await res.json() || [])
    } finally { setLoadingBrands(false) }
  }

  // Charger les modèles
  const loadModels = async (brandId: number) => {
    setModels([])
    const res = await fetch(`/api/vehicles?type=models&brandId=${brandId}`)
    setModels(await res.json() || [])
  }

  const handleSubmit = async () => {
    if (!plate || !brand || !model || !pickupAddress || !deliveryAddress) {
      const missing = []
      if (!plate)           missing.push(t('tgr.f_plate'))
      if (!brand)           missing.push(t('tgr.f_brand'))
      if (!model)           missing.push(t('tgr.f_model'))
      if (!pickupAddress)   missing.push(t('tgr.f_pickup'))
      if (!deliveryAddress) missing.push(t('tgr.f_delivery'))
      setError(t('tgr.missing', { list: missing.join(', ') }))
      return
    }
    setSubmitting(true); setError(null)
    try {
      const res = await fetch('/api/tgr', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reference:       reference.trim() || undefined,
          plate:           plate.replace(/[-.\s]/g, '').toUpperCase().trim(),
          brand,
          model,
          isRolling,
          pickupAddress,
          deliveryAddress,
          priority,
          remarks: remarks || undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      setSuccess(true)
      loadMissions()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('tgr.unknown_err'))
    } finally {
      setSubmitting(false)
    }
  }

  const resetForm = () => {
    setReference(''); setPlate(''); setBrand(''); setModel('')
    setVehicleMatch(null); setIsRolling(true)
    setPickupAddress(''); setDeliveryAddress('')
    setPriority(2); setRemarks(''); setError(null); setSuccess(false)
    setView('list')
  }

  // ── LISTE ─────────────────────────────────────────────────
  if (view === 'list') return (
    <AppShell title={t('tgr.title')} userRole={userRole} userName={userName} userModules={userModules}>
      <AmbientBackground>
      <div className="px-4 lg:px-8 py-6 max-w-4xl ambient-fade-up">

        {/* Header Touring */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-4">
            <img src="/logo-touring.png" alt="Touring" className="h-8 w-auto object-contain" />
            <div className="w-px h-8 bg-surface-hover" />
            <div>
              <p className="text-ink font-semibold text-sm">{t('tgr.transport')}</p>
              <p className="text-ink-muted text-xs">{t(missions.length > 1 ? 'tgr.mission_n' : 'tgr.mission_1', { n: missions.length })}</p>
            </div>
          </div>
          <button onClick={() => setView('new')}
            className="px-4 py-2 bg-brand text-white rounded-xl font-semibold text-sm hover:bg-brand/90">
            {t('tgr.new_btn')}
          </button>
        </div>

        {loading ? (
          <p className="text-ink-muted text-sm text-center py-8">{t('tgr.loading')}</p>
        ) : missions.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-4xl mb-3">🚗</p>
            <p className="text-ink font-medium mb-1">{t('tgr.empty')}</p>
            <p className="text-ink-faint text-sm">{t('tgr.empty_hint')}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {missions.map(m => {
              const cfg = STATUS_CONFIG[m.status] ?? STATUS_CONFIG.pending
              const pri = PRIORITY_OPTIONS.find(p => p.value === m.priority)
              return (
                <button key={m.id} onClick={() => setSelected(m)}
                  className={`w-full bg-surface border rounded-2xl p-4 text-left
                               hover:border-brand transition-all ${cfg.bg}`}>
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <p className="text-ink font-bold font-mono">{m.reference}</p>
                      <p className="text-ink-secondary text-sm">{m.plate} — {m.brand} {m.model}</p>
                    </div>
                    <span className={`text-xs font-semibold ${cfg.color}`}>{t(cfg.label)}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-ink-faint mt-1">
                    <span className="truncate max-w-[70%]">{m.pickup_address?.split(',')[0]} → {m.delivery_address?.split(',')[0]}</span>
                    <span className={pri?.color}>{pri && t(pri.label)}</span>
                  </div>
                  {isAdmin && m.partner && (
                    <p className="text-ink-faint text-xs mt-1">{t('tgr.requester', { name: m.partner.name })}</p>
                  )}
                  {m.distance_km && (
                    <p className="text-ink-faint text-xs mt-0.5">{m.distance_km} km</p>
                  )}
                  <p className="text-ink-faint text-xs mt-1">
                    {new Date(m.created_at).toLocaleDateString('fr-BE')}
                  </p>
                </button>
              )
            })}
          </div>
        )}
      </div>
      </AmbientBackground>

      {selected && (
        <MissionModal mission={selected} isAdmin={isAdmin}
          onClose={() => setSelected(null)}
          onRefresh={() => { loadMissions(); setSelected(null) }} />
      )}
    </AppShell>
  )

  // ── SUCCÈS ─────────────────────────────────────────────────
  if (success) return (
    <AppShell title={t('tgr.sent_title')} userRole={userRole} userName={userName} userModules={userModules}>
      <AmbientBackground>
      <div className="flex flex-col items-center justify-center min-h-[60vh] p-6 text-center gap-6 max-w-md mx-auto ambient-fade-up">
        <div className="text-7xl ambient-sparkle">✅</div>
        <img src="/logo-touring.png" alt="Touring" className="h-6 w-auto opacity-60" />
        <div>
          <h2 className="text-ink font-bold text-xl mb-2">{t('tgr.sent_h')}</h2>
          <p className="text-ink-secondary text-sm">
            {t('tgr.sent_text')}
          </p>
        </div>
        <button onClick={resetForm}
          className="w-full max-w-xs py-3 bg-brand text-white rounded-xl font-semibold">
          {t('tgr.back_missions')}
        </button>
      </div>
      </AmbientBackground>
    </AppShell>
  )

  // ── FORMULAIRE ─────────────────────────────────────────────
  return (
    <AppShell title={t('tgr.new_title')} userRole={userRole} userName={userName} userModules={userModules}>
      <AmbientBackground>
      <div className="lg:hidden px-4 pt-3 pb-1">
        <button onClick={() => setView('list')} className="text-ink-secondary hover:text-ink text-sm">{t('tgr.back')}</button>
      </div>
      <div className="px-4 lg:px-8 py-4 max-w-xl flex flex-col gap-5 pb-10 ambient-fade-up">

        {/* Logo Touring */}
        <div className="flex items-center gap-3 bg-surface border border rounded-xl px-4 py-3">
          <img src="/logo-touring.png" alt="Touring" className="h-7 w-auto object-contain" />
          <div className="w-px h-6 bg-surface-hover" />
          <p className="text-ink-secondary text-xs">{t('tgr.new_sub')}</p>
        </div>

        {/* Référence dossier */}
        <div>
          <label className="block text-sm font-medium text-ink-secondary mb-1.5">
            {t('tgr.ref_label')}{' '}
            <span className="text-ink-faint">{t('tgr.ref_opt')}</span>
          </label>
          <input type="text" placeholder="2026BE131221" value={reference}
            onChange={e => setReference(e.target.value.toUpperCase())}
            className="w-full bg-surface border border rounded-xl px-4 py-3
                       text-ink font-mono placeholder-zinc-700 focus:outline-none focus:border-brand" />
          <p className="text-ink-faint text-xs mt-1">
            {t('tgr.ref_hint')}
          </p>
        </div>

        {/* Véhicule */}
        <div className="bg-surface border border rounded-2xl p-4 flex flex-col gap-3">
          <p className="text-ink-secondary text-xs font-semibold uppercase tracking-widest">{t('tgr.vehicle')}</p>

          {/* Plaque + lookup */}
          <div>
            <label className="block text-xs text-ink-muted mb-1">{t('tgr.plate_label')}</label>
            <div className="flex gap-2">
              <input type="text" autoCapitalize="characters" placeholder="1ABC234"
                value={plate} onChange={e => { setPlate(e.target.value.toUpperCase()); setVehicleMatch(null); setVehicleConfirmed(false); setBrand(''); setModel('') }}
                onBlur={handlePlateLookup}
                className="flex-1 bg-surface border border-strong rounded-xl px-4 py-2.5
                           text-ink font-mono tracking-widest placeholder-zinc-700
                           focus:outline-none focus:border-brand" />
              <button onClick={handlePlateLookup} disabled={plateSearching || !plate.trim()}
                className="px-3 py-2.5 bg-surface-hover text-ink-secondary rounded-xl text-sm hover:bg-surface-2 disabled:opacity-40">
                {plateSearching ? '⏳' : '🔍'}
              </button>
            </div>
          </div>

          {/* Véhicule trouvé — confirmation */}
          {vehicleMatch && !vehicleConfirmed && (
            <div className="bg-surface border border-brand/30 rounded-xl p-3">
              <p className="text-brand text-xs font-semibold mb-2">{t('tgr.found')}</p>
              <p className="text-ink font-mono font-bold text-lg">{vehicleMatch.plate}</p>
              {(vehicleMatch.brand_text || vehicleMatch.model_text) ? (
                <p className="text-ink-secondary text-sm mt-0.5">
                  {vehicleMatch.brand_text} {vehicleMatch.model_text}
                </p>
              ) : (
                <p className="text-ink-faint text-xs mt-1 italic">
                  {t('tgr.no_brand_model')}
                </p>
              )}
              <p className="text-ink-muted text-xs mt-2">{t('tgr.is_it')}</p>
              <div className="flex gap-2 mt-2">
                <button onClick={() => {
                  setVehicleConfirmed(true)
                  if (vehicleMatch.brand_text) setBrand(vehicleMatch.brand_text)
                  if (vehicleMatch.model_text) setModel(vehicleMatch.model_text)
                }}
                  className="flex-1 py-2.5 bg-green-700 text-ink rounded-xl text-sm font-bold">
                  {t('tgr.yes_it')}
                </button>
                <button onClick={() => { setVehicleMatch(null); setVehicleConfirmed(false) }}
                  className="flex-1 py-2.5 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium">
                  {t('tgr.no_manual')}
                </button>
              </div>
            </div>
          )}

          {/* Véhicule confirmé */}
          {vehicleMatch && vehicleConfirmed && (
            <div className="bg-green-900/20 border border-green-800 rounded-xl px-3 py-2.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-green-400">✅</span>
                <div>
                  <p className="text-green-300 text-sm font-mono font-bold">{vehicleMatch.plate}</p>
                  {(brand || model) && (
                    <p className="text-green-400/70 text-xs">{brand} {model}</p>
                  )}
                </div>
              </div>
              <button onClick={() => { setVehicleMatch(null); setVehicleConfirmed(false); setBrand(''); setModel('') }}
                className="text-ink-faint hover:text-ink-secondary text-xs">{t('tgr.change')}</button>
            </div>
          )}

          {/* Marque + Modèle — toujours affichés, pré-remplis si véhicule trouvé */}
          {(!vehicleMatch || !vehicleConfirmed || true) && (
            <>
              <div>
                <label className="block text-xs text-ink-muted mb-1">{t('tgr.brand_label')}</label>
                {loadingBrands ? (
                  <p className="text-ink-faint text-xs">{t('tgr.loading')}</p>
                ) : (
                  <div className="flex gap-2">
                    <select value={brand}
                      onChange={e => {
                        setBrand(e.target.value)
                        setModel('')
                        const b = brands.find(b => b.name === e.target.value)
                        if (b) loadModels(b.id)
                      }}
                      onFocus={loadBrands}
                      className="flex-1 bg-surface border border-strong rounded-xl px-4 py-2.5
                                 text-ink text-sm outline-none appearance-none focus:border-brand">
                      <option value="">{t('tgr.pick_brand')}</option>
                      {brands.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                    </select>
                    {!brands.length && (
                      <button onClick={loadBrands}
                        className="px-3 py-2.5 bg-surface-hover text-ink-secondary rounded-xl text-xs hover:bg-surface-2">
                        {t('tgr.load')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs text-ink-muted mb-1">{t('tgr.model_label')}</label>
                {models.length > 0 ? (
                  <select value={model} onChange={e => setModel(e.target.value)}
                    className="w-full bg-surface border border-strong rounded-xl px-4 py-2.5
                               text-ink text-sm outline-none appearance-none focus:border-brand">
                    <option value="">{t('tgr.pick_model')}</option>
                    {models.map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
                  </select>
                ) : (
                  <input type="text" placeholder={t('tgr.model_ph')}
                    value={model} onChange={e => setModel(e.target.value)}
                    className="w-full bg-surface border border-strong rounded-xl px-4 py-2.5
                               text-ink placeholder-zinc-700 focus:outline-none focus:border-brand" />
                )}
              </div>
            </>
          )}

          {/* Roulant */}
          <div>
            <label className="block text-xs text-ink-muted mb-2">{t('tgr.state_label')}</label>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setIsRolling(true)}
                className={`py-2.5 rounded-xl text-sm font-medium transition-all ${
                  isRolling ? 'bg-green-700 text-ink' : 'bg-surface border border-strong text-ink-secondary'
                }`}>
                {t('tgr.rolling')}
              </button>
              <button onClick={() => setIsRolling(false)}
                className={`py-2.5 rounded-xl text-sm font-medium transition-all ${
                  !isRolling ? 'bg-red-900 text-ink' : 'bg-surface border border-strong text-ink-secondary'
                }`}>
                {t('tgr.not_rolling')}
              </button>
            </div>
          </div>
        </div>

        {/* Adresses avec Google Places */}
        <div className="flex flex-col gap-3">
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-1.5">{t('tgr.pickup_label')}</label>
            <input ref={pickupRef} type="text" placeholder={t('tgr.addr_ph')}
              value={pickupAddress}
              onChange={e => setPickupAddress(e.target.value)}
              className="w-full bg-surface border border rounded-xl px-4 py-3
                         text-ink placeholder-zinc-700 focus:outline-none focus:border-brand" />
          </div>
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-1.5">{t('tgr.delivery_label')}</label>
            <input ref={deliveryRef} type="text" placeholder={t('tgr.addr_ph')}
              value={deliveryAddress}
              onChange={e => setDeliveryAddress(e.target.value)}
              className="w-full bg-surface border border rounded-xl px-4 py-3
                         text-ink placeholder-zinc-700 focus:outline-none focus:border-brand" />
          </div>
        </div>

        {/* Priorité */}
        <div>
          <label className="block text-sm font-medium text-ink-secondary mb-2">{t('tgr.priority_label')}</label>
          <div className="flex flex-col gap-2">
            {PRIORITY_OPTIONS.map(p => (
              <button key={p.value} onClick={() => setPriority(p.value as 1|2|3)}
                className={`w-full text-left px-4 py-3 rounded-xl border transition-all ${
                  priority === p.value
                    ? 'bg-brand/10 border-brand text-ink'
                    : 'bg-surface border text-ink-secondary hover:border-zinc-500'
                }`}>
                <p className={`font-semibold text-sm ${priority === p.value ? 'text-ink' : p.color}`}>
                  {t(p.label)}
                </p>
                <p className="text-ink-muted text-xs mt-0.5">{t(p.sub)}</p>
              </button>
            ))}
          </div>
        </div>

        {/* Remarques */}
        <div>
          <label className="block text-sm font-medium text-ink-secondary mb-1.5">
            {t('tgr.remarks')} <span className="text-ink-faint">{t('tgr.optional')}</span>
          </label>
          <textarea rows={3}
            placeholder={t('tgr.remarks_ph')}
            value={remarks} onChange={e => setRemarks(e.target.value)}
            className="w-full bg-surface border border rounded-xl px-4 py-3
                       text-ink placeholder-zinc-700 focus:outline-none focus:border-brand resize-none" />
        </div>

        {error && (
          <div className="bg-red-950/50 border border-red-900 text-red-300 rounded-xl p-3 text-sm">
            {error}
          </div>
        )}

        <button onClick={handleSubmit} disabled={submitting}
          className="w-full py-4 bg-brand hover:bg-brand/90 disabled:bg-surface-2
                     text-ink rounded-2xl font-bold text-lg transition-colors">
          {submitting
            ? <span className="flex items-center justify-center gap-2"><span className="animate-spin">⏳</span> {t('tgr.sending')}</span>
            : t('tgr.submit')}
        </button>
      </div>
      </AmbientBackground>
    </AppShell>
  )
}

// ── Modal détail mission ───────────────────────────────────
function MissionModal({
  mission, isAdmin, onClose, onRefresh
}: {
  mission: any; isAdmin: boolean; onClose: () => void; onRefresh: () => void
}) {
  const { t } = useT()
  const [acting, setActing] = useState(false)
  const [error,  setError]  = useState<string | null>(null)
  const cfg = STATUS_CONFIG[mission.status] ?? STATUS_CONFIG.pending
  const pri = PRIORITY_OPTIONS.find(p => p.value === mission.priority)

  const deadlineStr = mission.deadline_date
    ? `${new Date(mission.deadline_date).toLocaleDateString('fr-BE', { weekday: 'long', day: '2-digit', month: 'long' })} ${
        mission.deadline_slot === 'before_noon' ? t('tgr.before_noon') :
        mission.deadline_slot === 'during_day'  ? t('tgr.during_day') : ''
      }`
    : t('tgr.asap')

  const doAction = async (action: 'accept' | 'refuse') => {
    setActing(true); setError(null)
    try {
      const res  = await fetch(`/api/tgr/${mission.id}`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ action }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      onRefresh()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('tgr.err'))
    } finally {
      setActing(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/80 z-50 flex items-end lg:items-center lg:justify-center"
      onClick={onClose}>
      <div className="bg-surface w-full lg:max-w-lg rounded-t-3xl lg:rounded-2xl p-6 max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <img src="/logo-touring.png" alt="Touring" className="h-4 w-auto opacity-70" />
            </div>
            <h2 className="text-ink font-bold text-lg font-mono">{mission.reference}</h2>
            <span className={`text-xs font-semibold ${cfg.color}`}>{t(cfg.label)}</span>
          </div>
          <button onClick={onClose} className="text-ink-muted text-2xl">×</button>
        </div>

        <div className="space-y-2 mb-5">
          {[
            [t('tgr.r_vehicle'),    `${mission.plate} — ${mission.brand} ${mission.model}`],
            [t('tgr.r_state'),        mission.is_rolling ? t('tgr.rolling') : t('tgr.not_rolling')],
            [t('tgr.r_pickup'),     mission.pickup_address],
            [t('tgr.r_delivery'),   mission.delivery_address],
            [t('tgr.r_distance'),    mission.distance_km ? `${mission.distance_km} km` : null],
            [t('tgr.r_priority'),    pri ? t(pri.label) + ' — ' + t(pri.sub) : 'undefined — undefined'],
            [t('tgr.r_deadline'),    deadlineStr],
            [t('tgr.r_requester'),   mission.partner?.name],
            [t('tgr.r_accepted_by'), mission.acceptedBy?.name],
            [t('tgr.r_taken_by'),  mission.taken_by_name],
            [t('tgr.r_quote'),       mission.odoo_quote_name],
            [t('tgr.r_remarks'),   mission.remarks],
            [t('tgr.r_date'),        new Date(mission.created_at).toLocaleString('fr-BE')],
          ].filter(r => r[1]).map(([label, value]) => (
            <div key={label as string} className="flex justify-between py-2 border-b border">
              <span className="text-ink-muted text-sm flex-shrink-0">{label}</span>
              <span className="text-ink text-sm text-right max-w-[60%]">{value}</span>
            </div>
          ))}
        </div>

        {error && (
          <div className="bg-red-950/50 border border-red-900 text-red-300 rounded-xl p-3 text-sm mb-4">{error}</div>
        )}

        {isAdmin && mission.status === 'pending' && (
          <div className="flex gap-2">
            <button onClick={() => doAction('refuse')} disabled={acting}
              className="flex-1 py-3 bg-red-900/40 border border-red-800 text-red-300 rounded-xl font-medium text-sm disabled:opacity-50">
              {acting ? '…' : t('tgr.refuse')}
            </button>
            <button onClick={() => doAction('accept')} disabled={acting}
              className="flex-1 py-3 bg-green-700 hover:bg-green-600 text-ink rounded-xl font-bold text-sm disabled:opacity-50">
              {acting ? '…' : t('tgr.accept')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
