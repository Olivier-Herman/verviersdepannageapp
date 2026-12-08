'use client'
// src/app/mission/new/NewDriverMissionClient.tsx
// Corrections P6b :
// - Google Maps Script chargé localement
// - Confirmation véhicule trouvé (peut avoir changé)
// - Pas de mention Odoo → "notre base de données"
// - Marques/modèles depuis /api/vehicles
// - Status in_progress pour apparaître dans dispatch

import { getPosition } from '@/lib/geo/get-position'
import { useState, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Script from 'next/script'
import ScanButton from '@/components/ScanButton'
import BrandModelPicker, { findOther, OTHER_NAME, type CatalogItem } from '@/components/vehicles/BrandModelPicker'
import { T } from '@/lib/i18n/T'
import SignalerErreur from '@/components/SignalerErreur'
import AddressSuggestions from '@/components/AddressSuggestions'
import { normalizePlate } from '@/lib/plate'
import { parseHighwayAddress } from '@/lib/highways/parse'

// ── Types ─────────────────────────────────────────────────────────────────────

interface OdooVehicle {
  id: number; plate: string; vin: string|false
  brand: string; model: string
}
type Brand = CatalogItem
type Model = CatalogItem

// ── Constantes ────────────────────────────────────────────────────────────────

const SOURCES = [
  { value: 'police', label: 'Police',  icon: '🚔', color: 'border-blue-700  bg-blue-900/40'  },
  { value: 'prive',  label: 'Privé',   icon: '👤', color: 'border-zinc-600  bg-surface-2/40'  },
  { value: 'garage', label: 'Garage',  icon: '🔧', color: 'border-amber-700 bg-amber-900/40' },
  { value: 'autre',  label: 'Autre',   icon: '📋', color: 'border-zinc-600  bg-surface-2/40'  },
]

const TYPES = [
  { value: 'DSP',       label: 'DSP',       sub: 'Dépannage sur place', color: 'border-orange-700 bg-orange-900/30' },
  { value: 'REM',       label: 'REM',       sub: 'Remorquage',          color: 'border-blue-700   bg-blue-900/30'   },
  { value: 'Transport', label: 'Transport', sub: 'Rapatriement',        color: 'border-purple-700 bg-purple-900/30' },
]

// ── Composant Adresse avec Google Maps ───────────────────────────────────────

// Suggestions Google en gros boutons sous le champ, pas le widget Autocomplete (iPhone : sa liste réagit mal au toucher —
// Olivier 01/12/2026, Fred Bovy). La ville est lue dans l'adresse choisie (« …, 4800 Verviers, Belgique »).
function AddressInput({ value, onChange, onSelect, onBlur, mapsReady }: {
  value: string
  onChange: (v: string) => void
  onSelect: (addr: string, lat: number, lng: number, city: string) => void
  onBlur?: () => void
  mapsReady: boolean
}) {
  const [choisi, setChoisi] = useState(false)
  return (
    <div className="space-y-2">
      <input
        value={value}
        onChange={e => { setChoisi(false); onChange(e.target.value) }}
        onBlur={onBlur}
        placeholder="Adresse, ou 'A27 BK22.3 dir. Luxembourg'"
        autoFocus
        autoCorrect="off"
        spellCheck={false}
        className="w-full bg-surface border border rounded-xl px-4 py-4 text-ink text-base focus:outline-none focus:border-brand placeholder:text-ink-faint"
      />
      {mapsReady !== undefined && !choisi && value.trim().length >= 4 && (
        <AddressSuggestions text={value} gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
          onPick={a => {
            setChoisi(true)
            const city = (a.label.match(/\b\d{4}\s+([^,]+)/) || [])[1]?.trim() || ''
            onChange(a.label); onSelect(a.label, a.lat, a.lng, city)
          }} />
      )}
    </div>
  )
}

// ── Composant principal ───────────────────────────────────────────────────────

export default function NewDriverMissionClient() {
  const router = useRouter()

  const [mapsReady, setMapsReady] = useState(false)
  const [step, setStep] = useState<1|2|3|4>(1)

  // Données
  const [source,      setSource]      = useState('')
  const [missionType, setMissionType] = useState('')
  const [address,     setAddress]     = useState('')
  const [addrLat,     setAddrLat]     = useState<number|null>(null)
  const [addrLng,     setAddrLng]     = useState<number|null>(null)
  const [addrCity,    setAddrCity]    = useState('')
  const [addrBorneKm, setAddrBorneKm] = useState('')
  const [addrSens,    setAddrSens]    = useState('')
  const [resolvingBk, setResolvingBk] = useState(false)

  // Résout une adresse autoroute "A27 BK22.3 dir. Luxembourg" (que Google ne
  // géocode pas) via les bornes kilométriques du SPW → coords + ville. Déclenché
  // quand le chauffeur quitte le champ adresse.
  const resolveHighwayBk = async (raw: string) => {
    const p = parseHighwayAddress(raw)
    if (!p.ok || !p.highwayRef || p.km == null) return
    setResolvingBk(true)
    try {
      const res = await fetch(`/api/highways/resolve-bk?address=${encodeURIComponent(raw)}`)
      const j = await res.json()
      if (!j.ok || typeof j.lat !== 'number') return
      let city = ''
      try {
        const g = (window as any).google
        if (g?.maps) {
          const geocoder = new g.maps.Geocoder()
          const results: any[] = await new Promise(resolve => {
            geocoder.geocode({ location: { lat: j.lat, lng: j.lng }, language: 'fr' },
              (r: any[], s: string) => resolve(s === 'OK' && r ? r : []))
          })
          for (const r of results) {
            const c = (r.address_components || []).find((x: any) =>
              x.types.includes('locality') || x.types.includes('postal_town'))
            if (c) { city = c.long_name; break }
          }
        }
      } catch { /* best-effort */ }
      const label = city ? `${p.highwayRef} ${city}` : `${p.highwayRef} (BK ${p.borneLabel})`
      setAddress(label); setAddrLat(j.lat); setAddrLng(j.lng); setAddrCity(city)
      setAddrBorneKm(p.borneLabel || ''); setAddrSens(p.direction || '')
    } catch { /* noop */ } finally { setResolvingBk(false) }
  }

  // Véhicule — recherche
  const [plateQuery,   setPlateQuery]   = useState('')
  const [searching,    setSearching]    = useState(false)
  const [vehicleFound, setVehicleFound] = useState<OdooVehicle|null>(null)
  // 'idle' | 'found' | 'confirmed' | 'rejected' | 'not_found'
  const [vehicleState, setVehicleState] = useState<'idle'|'found'|'confirmed'|'rejected'|'not_found'>('idle')

  // Saisie manuelle
  const [brands,      setBrands]      = useState<Brand[]>([])
  const [models,      setModels]      = useState<Model[]>([])
  const [manualBrand, setManualBrand] = useState('')
  const [manualBrandId, setManualBrandId] = useState<number|null>(null)
  const [manualModel, setManualModel] = useState('')
  const [pick,        setPick]        = useState<'brand' | 'model' | null>(null)
  const [loadingCat,  setLoadingCat]  = useState(false)
  const [vehHints,    setVehHints]    = useState<string[]>([])
  const [manualPlate, setManualPlate] = useState('')
  const [manualVin,   setManualVin]   = useState('')
  const [note,        setNote]        = useState('')

  const [saving,     setSaving]     = useState(false)
  const [error,      setError]      = useState('')
  const [errorId,    setErrorId]    = useState<string | null>(null)
  const [gpsLoading, setGpsLoading] = useState(false)

  // ── Intervention en cours gardée dans le téléphone (Olivier 04/12/2026, Fred Bovy) ──
  // Même protection que l'écran Police et l'encaissement : l'iPhone recharge parfois la page quand le chauffeur
  // revient dans l'app ; tout est repris avec « Fiche reprise · Tout effacer ». Rien ne part avant « Créer ».
  const CLE_BROUILLON = 'vd_intervention_brouillon'
  const brouillonPret = useRef(false)
  const [brouillonAt, setBrouillonAt] = useState<number | null>(null)
  const [brouillonRepris, setBrouillonRepris] = useState(false)
  useEffect(() => {
    try {
      const b = JSON.parse(localStorage.getItem(CLE_BROUILLON) || 'null')
      if (b && Date.now() - Number(b.at || 0) < 24 * 3_600_000 && b.v?.source && b.v.step > 1) {
        const v = b.v
        setSource(v.source)
        if (v.missionType) setMissionType(v.missionType)
        if (v.address) setAddress(v.address)
        if (v.addrLat != null) { setAddrLat(v.addrLat); setAddrLng(v.addrLng ?? null) }
        if (v.addrCity) setAddrCity(v.addrCity)
        if (v.addrBorneKm) setAddrBorneKm(v.addrBorneKm)
        if (v.addrSens) setAddrSens(v.addrSens)
        if (v.plateQuery) setPlateQuery(v.plateQuery)
        if (v.vehicleFound) setVehicleFound(v.vehicleFound)
        if (v.vehicleState) setVehicleState(v.vehicleState)
        if (v.manualBrand) setManualBrand(v.manualBrand)
        if (v.manualBrandId != null) setManualBrandId(v.manualBrandId)
        if (v.manualModel) setManualModel(v.manualModel)
        if (Array.isArray(v.vehHints)) setVehHints(v.vehHints)
        if (v.manualPlate) setManualPlate(v.manualPlate)
        if (v.manualVin) setManualVin(v.manualVin)
        if (v.note) setNote(v.note)
        setStep(v.step)
        setBrouillonAt(Number(b.at) || Date.now())
        setBrouillonRepris(true)
      } else if (b) localStorage.removeItem(CLE_BROUILLON)
    } catch { /* stockage indisponible : on continue sans brouillon */ }
    brouillonPret.current = true
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!brouillonPret.current || !source || step < 2) return
    const at = brouillonAt || Date.now()
    if (!brouillonAt) setBrouillonAt(at)
    const v = { step, source, missionType, address, addrLat, addrLng, addrCity, addrBorneKm, addrSens, plateQuery, vehicleFound, vehicleState, manualBrand, manualBrandId, manualModel, vehHints, manualPlate, manualVin, note }
    const minuteur = setTimeout(() => { try { localStorage.setItem(CLE_BROUILLON, JSON.stringify({ at, v })) } catch { /* plein ou indisponible */ } }, 400)
    return () => clearTimeout(minuteur)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, source, missionType, address, addrLat, addrCity, addrBorneKm, addrSens, plateQuery, vehicleFound, vehicleState, manualBrand, manualBrandId, manualModel, vehHints, manualPlate, manualVin, note])

  // ── Charger marques au montage ────────────────────────────────────────────

  // Olivier 08/09/2026 : liste Odoo (au-dessus du clavier), plus de texte libre ;
  // hors liste → « Autre », le bureau créera le véhicule. (Avant : l'appel sans
  // ?type= renvoyait 400 → l'app retombait toujours sur la saisie libre.)
  useEffect(() => {
    setLoadingCat(true)
    fetch('/api/vehicles?type=brands').then(r => r.json()).then(d => setBrands(Array.isArray(d) ? d : [])).catch(() => {}).finally(() => setLoadingCat(false))
  }, [])
  useEffect(() => {
    if (!manualBrandId) { setModels([]); return }
    setLoadingCat(true)
    fetch(`/api/vehicles?type=models&brandId=${manualBrandId}`).then(r => r.json()).then(d => setModels(Array.isArray(d) ? d : [])).catch(() => setModels([])).finally(() => setLoadingCat(false))
  }, [manualBrandId])
  const noteTyped = (what: string, typed: string) => { if (typed) setVehHints(h => [...h, `${what} tapé par le chauffeur : ${typed}`]) }

  // ── Recherche Odoo ────────────────────────────────────────────────────────

  const searchVehicle = async () => {
    if (plateQuery.length < 3) return
    setSearching(true)
    setVehicleFound(null)
    setVehicleState('idle')
    try {
      const r = await fetch(`/api/odoo/search-vehicle?q=${encodeURIComponent(plateQuery)}`)
      const d = await r.json()
      const vehicles: OdooVehicle[] = d.vehicles || []
      if (vehicles.length > 0) {
        setVehicleFound(vehicles[0])
        setVehicleState('found')
      } else {
        setVehicleState('not_found')
        setManualPlate(plateQuery.toUpperCase())
      }
    } catch {
      setVehicleState('not_found')
      setManualPlate(plateQuery.toUpperCase())
    } finally {
      setSearching(false)
    }
  }

  const confirmVehicle = () => setVehicleState('confirmed')

  const rejectVehicle = () => {
    // Véhicule trouvé mais pas le bon → saisie manuelle avec plaque pré-remplie
    setManualPlate(plateQuery.toUpperCase())
    setVehicleState('rejected')
  }

  // ── GPS position actuelle ────────────────────────────────────────────────

  const handleGPS = async () => {
    setGpsLoading(true)
    setError('')
    let lat: number, lng: number
    try { ({ lat, lng } = await getPosition()) }
    catch (e: any) { setGpsLoading(false); setError(e?.message || 'Position indisponible, réessaye'); return }
    const g = (window as any).google
    if (g?.maps) {
      new g.maps.Geocoder().geocode({ location: { lat, lng } }, (results: any[], status: string) => {
        setGpsLoading(false)
        if (status === 'OK' && results[0]) {
          const addr = results[0].formatted_address
          const cityComp = (results[0].address_components || []).find((c: any) =>
            c.types.includes('locality') || c.types.includes('postal_town')
          )
          setAddress(addr)
          setAddrLat(lat)
          setAddrLng(lng)
          setAddrCity(cityComp?.long_name || '')
        } else {
          setAddress(`${lat.toFixed(6)}, ${lng.toFixed(6)}`)
          setAddrLat(lat); setAddrLng(lng)
        }
      })
    } else {
      setGpsLoading(false)
      setAddress(`${lat.toFixed(6)}, ${lng.toFixed(6)}`)
      setAddrLat(lat); setAddrLng(lng)
    }
  }

  // ── Soumission ────────────────────────────────────────────────────────────

  const handleSubmit = async (skipVehicle = false) => {
    setError(''); setErrorId(null)
    setSaving(true)
    try {
      let plate: string|null = null
      let brand: string|null = null
      let model: string|null = null
      let vin:   string|null = null

      if (!skipVehicle) {
        if (vehicleState === 'confirmed' && vehicleFound) {
          plate = vehicleFound.plate
          brand = vehicleFound.brand
          model = vehicleFound.model
          vin   = vehicleFound.vin || null
        } else if (vehicleState === 'rejected' || vehicleState === 'not_found') {
          plate = manualPlate || null
          brand = manualBrand || null
          model = manualModel || null
          vin   = manualVin   || null
        }
      }

      const r = await fetch('/api/missions/driver-create', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          mission_type:     missionType,
          incident_address: address,
          incident_city:    addrCity || null,
          incident_lat:     addrLat,
          incident_lng:     addrLng,
          incident_borne_km: addrBorneKm || null,
          incident_sens:     addrSens    || null,
          vehicle_plate:    plate,
          vehicle_brand:    brand,
          vehicle_model:    model,
          vehicle_vin:      vin,
          remarks_general:  [note, ...vehHints].filter(Boolean).join('\n') || null,
        }),
      })
      const data = await r.json()
      if (!r.ok) { setError(data.error || 'Erreur'); setErrorId(data.error_id || null); return }
      try { localStorage.removeItem(CLE_BROUILLON) } catch { /* indisponible */ }
      router.push(`/mission/${data.mission.id}`)
    } catch {
      setError('Erreur réseau, réessaye')
    } finally {
      setSaving(false)
    }
  }

  const canSubmit = vehicleState === 'confirmed'
    || vehicleState === 'rejected'
    || vehicleState === 'not_found'

  const progress = ((step - 1) / 3) * 100

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <>
      {/* Chargement Google Maps uniquement si pas déjà présent */}
      <Script
        src={`https://maps.googleapis.com/maps/api/js?key=${process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY}&libraries=places&region=BE`}
        strategy="afterInteractive"
        onLoad={() => setMapsReady(true)}
        onReady={() => setMapsReady(true)}
      />

      <div className="min-h-screen bg-surface pb-32">

        {/* Header sticky */}
        <div className="bg-surface border-b border px-4 pt-12 pb-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 mb-3">
            <button
              onClick={() => step > 1 ? setStep((step - 1) as 1|2|3|4) : router.push('/mission')}
              className="w-10 h-10 flex items-center justify-center bg-surface-hover rounded-xl text-ink text-lg flex-shrink-0">
              ←
            </button>
            <div>
              <h1 className="text-ink font-bold text-lg"><T k="mission_list.new_intervention_title" /></h1>
              <p className="text-ink-muted text-xs">Étape {step} sur 4</p>
            </div>
          </div>
          <div className="h-1 bg-surface-hover rounded-full overflow-hidden">
            <div className="h-full bg-brand rounded-full transition-all duration-300" style={{ width: `${progress}%` }} />
          </div>
        </div>

        {brouillonRepris && (
          <div className="mx-4 mt-4 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 flex flex-wrap items-center gap-2">
            <span className="flex-1 min-w-0"><T k="police_v2.draft_restored" params={{ h: new Date(brouillonAt || Date.now()).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ') }} /></span>
            <button type="button" onClick={() => { try { localStorage.removeItem(CLE_BROUILLON) } catch { /* indisponible */ } ; window.location.reload() }}
              className="min-h-[44px] px-3 rounded-lg border border-blue-300 bg-white text-blue-900 text-xs font-semibold"><T k="police_v2.draft_clear" /></button>
          </div>
        )}

        <div className="px-4 mt-6 space-y-4">

          {/* ── Étape 1 : Source ────────────────────────────────────────── */}
          {step === 1 && (
            <>
              <p className="text-ink-secondary text-xs font-semibold uppercase tracking-widest">Qui fait appel à vous ?</p>
              <div className="grid grid-cols-2 gap-3">
                {SOURCES.map(s => (
                  <button key={s.value}
                    // « Police » = parcours dédié (Police / Saisie / Mal Garée / Siabis) :
                    // l'écran Police crée la fiche avec la bonne source et son parcours
                    // (étiquette, encaissement, scénario Siabis). Une source brute
                    // `police` ici ne passait par aucun d'eux. Olivier 24/09/2026.
                    onClick={() => { if (s.value === 'police') { router.push('/mission/police'); return } setSource(s.value); setStep(2) }}
                    className={`flex flex-col items-center justify-center py-7 rounded-2xl border-2 text-ink font-bold transition active:scale-95 ${
                      source === s.value ? s.color : 'bg-surface border'
                    }`}>
                    <span className="text-4xl mb-2">{s.icon}</span>
                    <span className="text-base">{s.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* ── Étape 2 : Adresse ───────────────────────────────────────── */}
          {step === 2 && (
            <>
              <p className="text-ink-secondary text-xs font-semibold uppercase tracking-widest">Où se trouve la panne ?</p>

              {/* Bouton position actuelle */}
              <button
                onClick={handleGPS}
                disabled={gpsLoading}
                className="w-full flex items-center justify-center gap-2 py-4 bg-blue-600/20 border border-blue-500/40 hover:bg-blue-600/30 disabled:opacity-50 text-blue-300 font-semibold rounded-2xl text-base transition active:scale-95"
              >
                {gpsLoading ? (
                  <><span className="animate-spin">⏳</span> Localisation en cours…</>
                ) : (
                  <><span>📍</span> Utiliser ma position actuelle</>
                )}
              </button>

              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-surface-hover" />
                <span className="text-ink-faint text-xs">ou saisir manuellement</span>
                <div className="flex-1 h-px bg-surface-hover" />
              </div>

              <AddressInput
                value={address}
                onChange={v => { setAddress(v); setAddrBorneKm(''); setAddrSens('') }}
                mapsReady={mapsReady}
                onSelect={(addr, lat, lng, city) => {
                  setAddress(addr); setAddrLat(lat); setAddrLng(lng); setAddrCity(city)
                  setAddrBorneKm(''); setAddrSens('')
                }}
                onBlur={() => { resolveHighwayBk(address) }}
              />
              {!mapsReady && (
                <p className="text-ink-faint text-xs">⏳ Chargement de la recherche d&apos;adresse…</p>
              )}
              {resolvingBk && (
                <p className="text-ink-faint text-xs">📍 Localisation de la borne autoroute…</p>
              )}
              {address && addrLat && (
                <div className="flex items-center gap-2 bg-green-500/10 border border-green-500/20 rounded-xl px-4 py-3 text-green-400 text-sm">
                  <span>✓</span>
                  <span className="truncate">
                    {address}
                    {addrBorneKm && <span className="text-green-300/80"> · BK {addrBorneKm}{addrSens ? ` · ${addrSens}` : ''}</span>}
                  </span>
                </div>
              )}
            </>
          )}

          {/* ── Étape 3 : Type ──────────────────────────────────────────── */}
          {step === 3 && (
            <>
              <p className="text-ink-secondary text-xs font-semibold uppercase tracking-widest">Type d&apos;intervention</p>
              <div className="space-y-3">
                {TYPES.map(t => (
                  <button key={t.value}
                    onClick={() => { setMissionType(t.value); setStep(4) }}
                    className={`w-full flex items-center gap-4 px-5 py-4 rounded-2xl border-2 text-left transition active:scale-[0.98] ${
                      missionType === t.value ? t.color : 'bg-surface border'
                    }`}>
                    <div className="flex-1">
                      <p className="text-ink font-bold text-xl">{t.label}</p>
                      <p className="text-ink-secondary text-sm">{t.sub}</p>
                    </div>
                    <span className="text-ink-faint text-2xl">→</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* ── Étape 4 : Véhicule ──────────────────────────────────────── */}
          {step === 4 && (
            <div className="space-y-4">
              <p className="text-ink-secondary text-xs font-semibold uppercase tracking-widest">Véhicule à prendre en charge</p>

              {/* Recherche plaque */}
              {vehicleState === 'idle' && (
                <div>
                  <label className="block text-ink text-sm font-medium mb-2">Recherche par plaque</label>
                  <div className="flex gap-2">
                    <input
                      value={plateQuery}
                      onChange={e => setPlateQuery(normalizePlate(e.target.value))}
                      onKeyDown={e => e.key === 'Enter' && searchVehicle()}
                      placeholder="Ex: 1-ABC-123"
                      className="flex-1 bg-surface border border rounded-xl px-4 py-3.5 text-ink font-mono text-base uppercase focus:outline-none focus:border-brand placeholder:text-ink-faint placeholder:normal-case"
                    />
                    <ScanButton mode="plate" value={plateQuery} onScan={t => setPlateQuery(normalizePlate(t))}
                      className="px-4 py-3.5 bg-brand/10 text-brand rounded-xl font-medium text-sm" label="📷" />
                    <button onClick={searchVehicle} disabled={searching || plateQuery.length < 3}
                      className="px-4 py-3.5 bg-brand disabled:opacity-40 text-white rounded-xl font-medium text-sm transition">
                      {searching ? '⏳' : '🔍'}
                    </button>
                  </div>
                </div>
              )}

              {/* Véhicule trouvé — demande confirmation */}
              {vehicleState === 'found' && vehicleFound && (
                <div className="space-y-3">
                  <div className="bg-surface border border rounded-2xl p-4">
                    <p className="text-ink-secondary text-xs mb-3">Véhicule trouvé pour la plaque <span className="font-mono text-ink">{plateQuery}</span> :</p>
                    <div className="flex items-start gap-3 mb-4">
                      <span className="text-2xl">🚘</span>
                      <div>
                        <p className="text-ink font-bold text-lg">{vehicleFound.brand} {vehicleFound.model}</p>
                        <p className="text-ink-secondary font-mono text-sm">{vehicleFound.plate}</p>
                        {vehicleFound.vin && <p className="text-ink-muted text-xs mt-0.5">VIN : {vehicleFound.vin}</p>}
                      </div>
                    </div>
                    <p className="text-ink-secondary text-sm font-medium mb-3">C&apos;est bien ce véhicule ?</p>
                    <div className="flex gap-2">
                      <button onClick={confirmVehicle}
                        className="flex-1 py-3 bg-green-600 hover:bg-green-700 text-ink font-bold rounded-xl text-sm transition">
                        ✅ Oui, c&apos;est le bon
                      </button>
                      <button onClick={rejectVehicle}
                        className="flex-1 py-3 bg-surface-hover hover:bg-surface-2 text-ink-secondary font-medium rounded-xl text-sm transition">
                        ❌ Non, autre véhicule
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Confirmé */}
              {vehicleState === 'confirmed' && vehicleFound && (
                <div className="bg-green-500/10 border border-green-500/30 rounded-2xl p-4 flex items-start gap-3">
                  <span className="text-green-400 text-xl">✓</span>
                  <div className="flex-1">
                    <p className="text-ink font-bold">{vehicleFound.brand} {vehicleFound.model}</p>
                    <p className="text-green-400 font-mono text-sm">{vehicleFound.plate}</p>
                    {vehicleFound.vin && <p className="text-ink-muted text-xs mt-0.5">VIN : {vehicleFound.vin}</p>}
                  </div>
                  <button onClick={() => { setVehicleState('idle'); setVehicleFound(null) }}
                    className="text-ink-muted text-xs hover:text-ink">Changer</button>
                </div>
              )}

              {/* Refusé ou pas trouvé → saisie manuelle */}
              {(vehicleState === 'rejected' || vehicleState === 'not_found') && (
                <div className="space-y-3">
                  {vehicleState === 'not_found' ? (
                    <div className="bg-surface border border rounded-xl px-4 py-3 text-ink-secondary text-sm">
                      Plaque <span className="font-mono text-ink">{plateQuery}</span> non connue dans notre base de données — remplis les informations manuellement.
                    </div>
                  ) : (
                    <div className="bg-surface border border rounded-xl px-4 py-3 text-ink-secondary text-sm">
                      Remplis les informations du véhicule réel.
                    </div>
                  )}

                  {/* Marque / modèle : liste au-dessus du clavier, « Autre » si absent */}
                  <div>
                    <label className="block text-ink-muted text-xs mb-1.5"><T k="vehicle_picker.brand" /> *</label>
                    <button type="button" onClick={() => setPick('brand')}
                      className="w-full bg-surface border border rounded-xl px-3 py-3 text-sm text-left flex items-center justify-between">
                      <span className={manualBrand ? 'text-ink' : 'text-ink-faint'}>{manualBrand || <T k="vehicle_picker.pick_brand" />}</span><span className="text-ink-faint">▼</span>
                    </button>
                  </div>
                  <div>
                    <label className="block text-ink-muted text-xs mb-1.5"><T k="vehicle_picker.model" /> *</label>
                    <button type="button" onClick={() => setPick('model')} disabled={!manualBrand}
                      className="w-full bg-surface border border rounded-xl px-3 py-3 text-sm text-left flex items-center justify-between disabled:opacity-40">
                      <span className={manualModel ? 'text-ink' : 'text-ink-faint'}>{manualModel || <T k="vehicle_picker.pick_model" />}</span><span className="text-ink-faint">▼</span>
                    </button>
                  </div>
                  <BrandModelPicker open={pick === 'brand'} title="Marque" items={brands} loading={loadingCat}
                    onPick={x => { setManualBrandId(x.id); setManualBrand(x.name); setManualModel(''); setPick(null) }}
                    onOther={typed => { const o = findOther(brands); setManualBrandId(o?.id ?? null); setManualBrand(OTHER_NAME); setManualModel(OTHER_NAME); noteTyped('Marque', typed); setPick(null) }}
                    onClose={() => setPick(null)} />
                  <BrandModelPicker open={pick === 'model'} title={manualBrand} items={models} loading={loadingCat}
                    onPick={x => { setManualModel(x.name); setPick(null) }}
                    onOther={typed => { setManualModel(OTHER_NAME); noteTyped('Modèle', typed); setPick(null) }}
                    onClose={() => setPick(null)} />

                  {/* Plaque */}
                  <div>
                    <label className="block text-ink-muted text-xs mb-1.5">Plaque *</label>
                    <div className="flex gap-1.5">
                      <input value={manualPlate} onChange={e => setManualPlate(e.target.value.toUpperCase())}
                        placeholder="1-ABC-123"
                        className="flex-1 bg-surface border border rounded-xl px-3 py-3 text-ink font-mono text-sm uppercase focus:outline-none focus:border-brand" />
                      <ScanButton mode="plate" value={manualPlate} onScan={setManualPlate}
                        className="px-3 bg-brand/10 text-brand rounded-xl text-sm flex items-center" label="📷" />
                    </div>
                  </div>

                  {/* VIN */}
                  <div>
                    <label className="block text-ink-muted text-xs mb-1.5">
                      VIN / Châssis <span className="text-ink-faint">(souhaité)</span>
                    </label>
                    <div className="flex gap-1.5">
                      <input value={manualVin} onChange={e => setManualVin(e.target.value.toUpperCase())}
                        placeholder="WBA3A5C55DF..."
                        className="flex-1 bg-surface border border rounded-xl px-3 py-3 text-ink font-mono text-xs uppercase focus:outline-none focus:border-brand" />
                      <ScanButton mode="vin" value={manualVin} onScan={setManualVin}
                        className="px-3 bg-brand/10 text-brand rounded-xl text-sm flex items-center" label="📷" />
                    </div>
                  </div>
                </div>
              )}

              {/* Note */}
              <div>
                <label className="block text-ink-muted text-xs mb-1.5">
                  Note rapide <span className="text-ink-faint">(optionnel)</span>
                </label>
                <input value={note} onChange={e => setNote(e.target.value)}
                  placeholder="Voie rapide, conducteur seul, clés dans le véhicule…"
                  className="w-full bg-surface border border rounded-xl px-3 py-3 text-ink text-sm focus:outline-none focus:border-brand" />
              </div>
            </div>
          )}

          {error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3 text-sm text-red-400">
              ⚠️ {error}
              <SignalerErreur message={error} where="creation" errorId={errorId}
                context={{ plaque: vehicleFound?.plate || manualPlate || null, adresse: address || null, type: missionType || null, source: source || null }} />
            </div>
          )}
        </div>

        {/* ── Boutons fixes ────────────────────────────────────────────────── */}
        <div className="fixed bottom-0 left-0 right-0 bg-surface border-t border px-4 py-4 space-y-2">

          {step === 2 && (
            <button onClick={() => { if (address) setStep(3) }} disabled={!address}
              className="w-full py-4 bg-brand disabled:opacity-40 text-white font-bold rounded-2xl text-base transition">
              <T k="encaissement.btn_continue" /> →
            </button>
          )}

          {step === 4 && (
            <>
              {canSubmit && (
                <button onClick={() => handleSubmit(false)} disabled={saving}
                  className="w-full py-4 bg-green-600 hover:bg-green-700 disabled:opacity-40 text-ink font-bold rounded-2xl text-base transition">
                  {saving ? '⏳ Création en cours…' : <>✅ <T k="create_mission.create_mission_btn" /></>}
                </button>
              )}
              <button onClick={() => handleSubmit(true)} disabled={saving}
                className="w-full py-2.5 bg-surface border border text-ink-secondary hover:text-ink rounded-2xl text-sm transition">
                Continuer sans véhicule
              </button>
            </>
          )}
        </div>
      </div>
    </>
  )
}
