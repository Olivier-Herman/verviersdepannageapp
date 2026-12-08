'use client'
// src/app/mission/police/PoliceClient.tsx

import AddressSuggestions from '@/components/AddressSuggestions'
import { getPosition } from '@/lib/geo/get-position'
import { useState, useRef, useEffect, useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import VehiclePlateLookup from '@/components/vehicles/VehiclePlateLookup'
import BrandModelPicker, { findOther, OTHER_NAME } from '@/components/vehicles/BrandModelPicker'
import OfficerAutocomplete from '@/components/missions/OfficerAutocomplete'
import ScanButton from '@/components/ScanButton'
import type { VehicleMatch } from '@/types/vehicles'
import { useT } from '@/lib/i18n/I18nProvider'
import { T }    from '@/lib/i18n/T'
import { normalizePlate } from '@/lib/plate'
import { pluginHorsLigne, type FicheHorsLigne } from '@/lib/client/fiches-hors-ligne'
import { openNavigation } from '@/lib/open-navigation'

type MissionType = 'accident' | 'saisie' | 'rodeo' | 'mal_garee' | 'snc' | 'sc' | 'siabis' | 'appel_prive' | 'avp'

const TYPE_CONFIG: Record<MissionType, { label: string; icon: string; color: string; colorLight: string; hidePolice?: boolean; hideOwner?: boolean; hidden?: boolean }> = {
  accident:    { label: 'Police Accident',    icon: '🚨', color: 'bg-red-600',    colorLight: 'bg-red-50 border-red-200' },
  saisie:      { label: 'Saisie',             icon: '⚖️', color: 'bg-purple-600', colorLight: 'bg-purple-50 border-purple-200' },
  rodeo:       { label: 'Rodéo',              icon: '🏎️', color: 'bg-rose-600',   colorLight: 'bg-rose-50 border-rose-200' },
  mal_garee:   { label: 'Mal Garée',          icon: '🚫', color: 'bg-amber-600',  colorLight: 'bg-amber-50 border-amber-200' },
  // Olivier 20/09/2026 : UN SEUL bouton « Siabis » visible — la plaque décide
  // (fiche reçue d'une assistance → on la prend, couverte ou non ; aucune → non
  // couvert). SNC / SC restent en masqué (hidden) pour revenir en arrière facilement.
  siabis:      { label: 'Siabis',             icon: '🛣️', color: 'bg-blue-600',   colorLight: 'bg-blue-50 border-blue-200' },
  snc:         { label: 'Siabis Non Couvert', icon: '🛣️', color: 'bg-blue-600',   colorLight: 'bg-blue-50 border-blue-200', hidden: true },
  sc:          { label: 'Siabis Couvert',     icon: '🛣️', color: 'bg-cyan-600',   colorLight: 'bg-cyan-50 border-cyan-200', hidePolice: true, hideOwner: true, hidden: true },
  appel_prive: { label: 'Appel Privé',        icon: '📞', color: 'bg-green-800',  colorLight: 'bg-green-50 border-green-200', hidePolice: true },
  avp:         { label: 'AVP',                icon: '🔲', color: 'bg-black',     colorLight: 'bg-gray-50 border-gray-200',  hideOwner: true },
}

const TYPE_LABEL_KEYS: Record<MissionType, string> = {
  accident: 'police_v2.type_accident', saisie: 'police_v2.type_saisie', rodeo: 'police_v2.type_rodeo',
  mal_garee: 'police_v2.type_mal_garee', siabis: 'police_v2.type_siabis', snc: 'police_v2.type_snc',
  sc: 'police_v2.type_sc', appel_prive: 'police_v2.type_appel_prive', avp: 'police_v2.type_avp',
}

// « Appel police » = sous-types où un policier est réellement sur place → Zone de
// police + Nom du policier OBLIGATOIRES (Olivier 2026-08-09 : indispensable pour
// la relance réquisitoire, qui email le policier via son contact Odoo).
const POLICE_CALL_TYPES: MissionType[] = ['accident', 'saisie', 'rodeo', 'mal_garee', 'avp']

// Triees alphabetiquement pour la liste affichee. Le defaut (zone la plus
// frequente, Verviers Depannage etant sur Verviers) est Vesdre.
// Olivier 2026-06-02 : les zones de police sont maintenant gerees depuis
// /admin/police-zones (pattern zero-hardcode). Le fallback historique est
// utilise au chargement initial le temps que /api/police-zones reponde.
const POLICE_ZONES_FALLBACK = ['Police Zone Vesdre', 'Police Zone Fagnes']
const DEFAULT_POLICE_ZONE = 'Police Zone Vesdre'

function nowFormatted() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${pad(d.getDate())}-${pad(d.getMonth()+1)}-${d.getFullYear()}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  }
}

// ── Input light ────────────────────────────────────────────────────────────
function LInput({ label, value, onChange, placeholder, type = 'text', required }: {
  label: string; value: string; onChange: (v: string) => void
  placeholder?: string; type?: string; required?: boolean
}) {
  return (
    <div>
      <label className="block text-ink-secondary text-xs font-medium mb-1">{label}{required && <span className="text-critical ml-0.5">*</span>}</label>
      <input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        className="w-full bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft" />
    </div>
  )
}

function LSelect({ label, value, onChange, options, required }: {
  label: string; value: string; onChange: (v: string) => void; options: string[]; required?: boolean
}) {
  return (
    <div>
      <label className="block text-ink-secondary text-xs font-medium mb-1">{label}{required && <span className="text-critical ml-0.5">*</span>}</label>
      <select value={value} onChange={e => onChange(e.target.value)}
        className="w-full bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-blue-500">
        {options.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-surface border border rounded-2xl p-4 shadow-sm space-y-3">
      <p className="text-ink-faint text-xs uppercase tracking-widest font-semibold">{title}</p>
      {children}
    </div>
  )
}

export default function PoliceClient({ userRole = 'driver' }: { userRole?: string }) {
  const router = useRouter()
  const { t } = useT()
  const [selectedType, setSelectedType] = useState<MissionType | null>(null)
  const { date: initDate, time: initTime } = nowFormatted()

  const [date,           setDate]           = useState(initDate)
  const [time,           setTime]           = useState(initTime)
  const [plate,          setPlate]          = useState('')
  const [vin,            setVin]            = useState('')
  // Pré-remplissage plaque quand on arrive depuis l'encaissement (aucune fiche
  // trouvée pour la plaque → redirection ici). Olivier 2026-07-13.
  const searchParams = useSearchParams()
  useEffect(() => {
    const p = searchParams.get('plate')
    if (p) setPlate(normalizePlate(p))
  }, [searchParams])
  // Appel police envoyé par le dispatch (Olivier 18/11/2026) : le chauffeur accepte et voit l'adresse AVANT de choisir
  // le motif (il doit être sur place pour le connaître) ; ensuite, son formulaire habituel avec l'adresse déjà encodée.
  const appelId = searchParams.get('appel')
  const [appel, setAppel] = useState<null | { id: string; address: string; lat: number | null; lng: number | null; note: string | null; status: string }>(null)
  const [appelErr, setAppelErr] = useState<string | null>(null)
  const [appelEtape, setAppelEtape] = useState<'accepter' | 'route' | 'formulaire'>('accepter')
  const [appelBusy, setAppelBusy] = useState(false)
  useEffect(() => {
    if (!appelId) return
    fetch(`/api/appels-police/${appelId}`, { cache: 'no-store' }).then(async r => {
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setAppelErr(j.error || t('police_v2.appel_not_found')); return }
      const a = j.appel
      setAppel(a)
      setAppelEtape(a.status === 'envoye' ? 'accepter' : 'route')
    }).catch(() => setAppelErr(t('police_v2.err_network')))
  }, [appelId])
  const lierAppel = async (missionId: string | null) => {
    if (!appel) return
    try { await fetch(`/api/appels-police/${appel.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'lier', mission_id: missionId }) }) } catch { /* le lien se refera à la main */ }
  }
  const [brand,          setBrand]          = useState('')
  const [model,          setModel]          = useState('')
  const [location,       setLocation]       = useState('')
  const [policeZone,     setPoliceZone]     = useState(DEFAULT_POLICE_ZONE)
  const [policeZones,    setPoliceZones]    = useState<string[]>(POLICE_ZONES_FALLBACK)
  const [officerName,    setOfficerName]    = useState('')
  const [officerPartnerId, setOfficerPartnerId] = useState<number | null>(null)
  const [zoneCompanyMap, setZoneCompanyMap] = useState<Record<string, number | null>>({})
  const [ownerFirstName, setOwnerFirstName] = useState('')
  const [ownerLastName,  setOwnerLastName]  = useState('')
  const [ownerPhone,     setOwnerPhone]     = useState('')
  const [remarks,        setRemarks]        = useState('')
  const [policeBlocked,  setPoliceBlocked]  = useState(false)
  // Saisie : motif obligatoire choisi dans la liste configuree en admin
  // (demande Franck 2026-06-01). Le label apparaitra sur l etiquette parc.
  const [saisieMotifCode,  setSaisieMotifCode]  = useState<string>('')
  const [saisieMotifs,     setSaisieMotifs]     = useState<Array<{ id: string; code: string; label: string; label_short: string | null; icon: string | null }>>([])
  const [loadingSaisieMotifs, setLoadingSaisieMotifs] = useState(false)
  // Mal Garee scenario : 'chargement' (defaut, mise en parc) ou 'deplacement_paye'
  // (client arrive avant chargement, paye le deplacement 125 EUR TVAC, pas de
  // mise en parc, mission close apres encaissement). Olivier 2026-05-26.
  const [malGareeScenario, setMalGareeScenario] = useState<'chargement' | 'deplacement_paye'>('chargement')
  // Note : la levee de saisie Rodeo n est plus saisie depuis le formulaire
  // chauffeur (Olivier 2026-05-24, regle "info levee = service fourriere
  // uniquement"). C est la fiche dispatch / le workflow restitution qui
  // capture la confirmation.
  // SNC (Siabis Non Couvert) + SC (Siabis Couvert) : balisage + scenario
  const [sncRequiresBalisage, setSncRequiresBalisage] = useState(false)
  const [sncScenario, setSncScenario] = useState<'dsp' | 'rem_client' | 'rem_depot' | ''>('')
  // SC uniquement : nom de l assistance qui paye (Touring, Ethias, VAB, etc.)
  const [scAssistanceName, setScAssistanceName] = useState('')
  // Siabis couvert (Olivier 20/09/2026) : jamais créé à la main. La PLAQUE décide :
  // fiche de l'assistance dans Momo Market (3 h) → on la prend ; aucune → Siabis
  // non couvert, le client paie et se fait rembourser par son assurance/assistance.
  const [scCheck, setScCheck] = useState<null | 'loading' | 'error' | { rows: any[]; mine?: any[]; others?: any[]; covered: number; uncovered: number }>(null)
  const [siabisAuto, setSiabisAuto] = useState(false)     // « Siabis » sans fiche reçue → basculé en non couvert
  const [claiming, setClaiming] = useState<string | null>(null)
  const runScCheck = async (): Promise<{ rows: any[]; mine?: any[]; others?: any[]; covered: number; uncovered: number } | null> => {
    if (!plate || plate.replace(/[-.\s_/]/g, '').length < 6) { setScCheck(null); return null }   // plaque complète seulement (KKAS → bascule prématurée, Franck 20/09)
    setScCheck('loading')
    try {
      const r = await fetch(`/api/missions/dispo-summary?plate=${encodeURIComponent(plate)}`, { cache: 'no-store' })
      if (!r.ok) { setScCheck('error'); return null }              // erreur ≠ « aucune fiche » : on ne bascule pas
      const j = await r.json(); setScCheck(j); return j
    } catch { setScCheck('error'); return null }
  }
  useEffect(() => { if (selectedType === 'siabis' || selectedType === 'sc') { setScCheck(null); const t = setTimeout(runScCheck, 1200); return () => clearTimeout(t) } }, [selectedType, plate])   // eslint-disable-line react-hooks/exhaustive-deps
  // Bouton « Siabis » : aucune fiche reçue → le chauffeur CONFIRME d'un bouton
  // (plus de bascule automatique : elle partait sur une plaque à moitié tapée, Franck 20/09).
  const scNone = !!scCheck && scCheck !== 'loading' && scCheck !== 'error' && scCheck.rows.length === 0 && !(scCheck.mine?.length) && !(scCheck.others?.length)
  // Prendre la fiche reçue de l'assistance (Momo Market, fenêtre 3 h depuis cet écran) → fiche pré-remplie.
  const claimFiche = async (id: string) => {
    setClaiming(id); setErr('')
    try {
      const r = await fetch(`/api/missions/${id}/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ via: 'siabis' }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || t('create_mission.siabis_take_error')); return }
      router.push(`/mission/${id}`)
    } catch { setErr(t('create_mission.siabis_take_error')) } finally { setClaiming(null) }
  }
  // Appel Prive : forfait TVAC negocie au tel (optionnel). Si vide, la
  // facturation appliquera le fallback tarif police_accident + majorations.
  const [amountToCollect, setAmountToCollect] = useState('')
  // Appel Prive : type d intervention (DSP ou REM). Pour DSP on n a pas de
  // destination, pour REM on en propose une. Olivier 2026-05-26.
  const [appelPriveType, setAppelPriveType] = useState<'DSP' | 'REM' | ''>('')
  // Appel Prive REM : destination = livraison directe client OU passage par
  // notre depot Pepinster. Si DSP : implicitement 'client'. Si 'depot' :
  // mise en parc Transit + impression etiquette. Si 'client' : pas d
  // etiquette mais owner OBLIGATOIRE (necessaire pour facturation).
  const [appelPriveDestination, setAppelPriveDestination] = useState<'client' | 'depot' | ''>('')
  // Preview tarif Appel Prive (resultat de /api/missions/estimate-preview)
  const [priveEstimate, setPriveEstimate] = useState<{ total_tvac: number; total_htva: number; lines: Array<{ name: string; qty: number; price_unit: number }> } | null>(null)
  const [priveEstimateLoading, setPriveEstimateLoading] = useState(false)
  const [priveEstimateError, setPriveEstimateError] = useState<string | null>(null)
  // Coordonnees GPS de l intervention (capturees via Google Autocomplete) — necessaires
  // pour le preview tarif SNC qui utilise Google Distance Matrix.
  const [locationLat, setLocationLat] = useState<number | null>(null)
  const [locationLng, setLocationLng] = useState<number | null>(null)
  // Destination (pour REM client = obligatoire, REM depot = optionnel pour relivraison future)
  const [destination,     setDestination]     = useState('')
  const [destinationLat,  setDestinationLat]  = useState<number | null>(null)
  const [destinationLng,  setDestinationLng]  = useState<number | null>(null)
  // Preview tarif SNC en live (resultat de /api/snc-preview-tarif)
  const [sncPreview, setSncPreview] = useState<any>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [photos,         setPhotos]         = useState<File[]>([])
  const [previews,       setPreviews]       = useState<string[]>([])
  // App native (Capacitor) : rafale photo — Matthieu 09/09/2026 : « pouvoir faire
  // toutes les photos à la suite et indiquer juste quand toutes sont prises ».
  const [isNative,       setIsNative]       = useState(false)
  const [shooting,       setShooting]       = useState(false)
  useEffect(() => { import('@capacitor/core').then(({ Capacitor }) => setIsNative(Capacitor.isNativePlatform())).catch(() => {}) }, [])
  const [loading,        setLoading]        = useState(false)
  const submittingRef = useRef(false)   // garde synchrone anti double-soumission
  const [err,            setErr]            = useState('')
  const [done,           setDone]           = useState(false)
  // Id mission VD Soft renvoye par /api/towsoft/create. Utilise sur l ecran
  // succes pour construire le lien encaissement precomplete (Olivier 2026-05-26).
  const [createdMissionId, setCreatedMissionId] = useState<string | null>(null)

  // Brands/Models from Odoo
  const [brands,          setBrands]          = useState<{id:number;name:string}[]>([])
  const [models,          setModels]          = useState<{id:number;name:string}[]>([])
  const [selectedBrandId, setSelectedBrandId] = useState<number|null>(null)
  const [loadingBrands,   setLoadingBrands]   = useState(false)
  const [showBrands,      setShowBrands]      = useState(false)
  const [showModels,      setShowModels]      = useState(false)
  const [loadingModels,   setLoadingModels]   = useState(false)

  // Lookup véhicule Odoo par plaque (Phase 1 multi-match via composant partagé)
  const [vehicleFromOdoo, setVehicleFromOdoo] = useState(false)
  const [showLookup,      setShowLookup]      = useState(false)

  /** Trigger onBlur du champ plaque : ouvre la modal lookup. */
  const searchVehicleByPlate = () => {
    const trimmed = plate.trim()
    if (trimmed.length < 4) return
    setShowLookup(true)
  }

  /** Callback : un véhicule existant a été choisi (skip auto si 1 seul). */
  const handleVehicleSelect = (v: VehicleMatch) => {
    if (v.brand) setBrand(v.brand)
    if (v.model) setModel(v.model)
    if (v.vin)   setVin(v.vin)
    setVehicleFromOdoo(true)
    setShowLookup(false)
  }

  /** Callback : "Aucun de ceux-là, créer nouveau" → reset flag + ferme. */
  const handleCreateNewVehicle = () => {
    setShowLookup(false)
    setVehicleFromOdoo(false)
  }

  const locationRef = useRef<HTMLInputElement>(null)
  const destinationRef = useRef<HTMLInputElement>(null)
  const photoRef    = useRef<HTMLInputElement>(null)

  // Load brands on mount
  useEffect(() => {
    setLoadingBrands(true)
    fetch('/api/vehicles?type=brands')
      .then(r => r.json())
      .then(d => setBrands(d || []))
      .finally(() => setLoadingBrands(false))
  }, [])

  // Load models when brand changes
  useEffect(() => {
    if (!selectedBrandId) { setModels([]); return }
    setLoadingModels(true)
    fetch(`/api/vehicles?type=models&brandId=${selectedBrandId}`)
      .then(r => r.json())
      .then(d => setModels(Array.isArray(d) ? d : []))
      .catch(() => setModels([]))
      .finally(() => setLoadingModels(false))
  }, [selectedBrandId])

  // Olivier 08/09/2026 : le chauffeur ne crée plus de marque/modèle. Hors liste →
  // « Autre », et ce qu'il avait tapé part dans les remarques pour le bureau.
  const noteTyped = (what: string, typed: string) => {
    if (!typed) return
    const line = `${what} tapé par le chauffeur : ${typed}`
    setRemarks(r => (r ? `${r}\n${line}` : line))
  }

  // Zone reprise d'une fiche en cours : la zone par défaut, chargée ensuite, ne l'écrase pas.
  const zoneReprise = useRef(false)

  // Google Maps autocomplete — réinitialiser quand le formulaire apparaît
  // Olivier 2026-06-02 : zones de police dynamiques (gerees dans /admin/police-zones)
  useEffect(() => {
    fetch('/api/police-zones')
      .then(r => r.json())
      .then(data => {
        const list = Array.isArray(data?.zones) ? data.zones : []
        if (list.length > 0) {
          setPoliceZones(list.map((z: any) => z.name))
          // Map nom de zone -> ID société Odoo (pour l'autocomplete des agents)
          const map: Record<string, number | null> = {}
          list.forEach((z: any) => { map[z.name] = z.odoo_company_id ?? null })
          setZoneCompanyMap(map)
          const def = list.find((z: any) => z.is_default)
          if (def && !zoneReprise.current) setPoliceZone(def.name)
        }
      })
      .catch(() => {/* fallback hardcode garde */})
  }, [])

  useEffect(() => {
    if (!selectedType || !appel || location) return
    setLocation(appel.address)
    if (appel.lat != null && appel.lng != null) { setLocationLat(appel.lat); setLocationLng(appel.lng) }
  }, [selectedType, appel])   // eslint-disable-line react-hooks/exhaustive-deps

  // Adresses : suggestions Google en gros boutons sous chaque champ (AddressSuggestions), plus le widget Autocomplete
  // (Olivier 01/12/2026, Fred Bovy sur iPhone : « l'autocomplete n'a pas l'air de fonctionner ») — le widget était
  // accroché une seule fois : rien quand « Remorquage » était choisi après le type, ni après « Livraison directe » ↔
  // « Passage par dépôt » (nouveau champ) ; et sa liste réagit mal au toucher sur iPhone. Destination sans position =
  // km à 0 dans le tarif.

  // ──────────── Chargement des motifs de saisie (au passage en type 'saisie') ────────────
  useEffect(() => {
    if (selectedType !== 'saisie') return
    if (saisieMotifs.length > 0 || loadingSaisieMotifs) return
    setLoadingSaisieMotifs(true)
    fetch('/api/saisie-motifs')
      .then(r => r.json())
      .then(d => setSaisieMotifs(d.motifs || []))
      .catch(() => {})
      .finally(() => setLoadingSaisieMotifs(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedType])

  // Reset du motif quand on change de type
  useEffect(() => {
    if (selectedType !== 'saisie') setSaisieMotifCode('')
  }, [selectedType])

  // ──────────── Preview tarif SNC/SC en live ────────────
  // Quand SNC/SC + scenario + coords sont presents, debounce et appel
  // /api/snc-preview-tarif. SC = forfait sans km (variant=sc).
  useEffect(() => {
    const isSiabis = selectedType === 'snc' || selectedType === 'sc'
    if (!isSiabis || !sncScenario || locationLat == null || locationLng == null) {
      setSncPreview(null); setPreviewError(null)
      return
    }
    // REM client : destination obligatoire pour calcul (SNC seulement, pas SC)
    if (sncScenario === 'rem_client' && (destinationLat == null || destinationLng == null)) {
      setSncPreview(null); setPreviewError(null)
      return
    }

    const ctrl = new AbortController()
    const handler = setTimeout(async () => {
      setPreviewLoading(true)
      setPreviewError(null)
      try {
        // Construit intervention_at depuis date+time saisis
        const [dd, mm, yyyy] = (date || '').split('-')
        const [hh, mn] = (time || '00:00').split(':')
        const interventionAt = new Date(`${yyyy}-${mm}-${dd}T${hh}:${mn}:00`).toISOString()
        const res = await fetch('/api/snc-preview-tarif', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            scenario:          sncScenario,
            requires_balisage: sncRequiresBalisage,
            incident_lat:      locationLat,
            incident_lng:      locationLng,
            destination_lat:   destinationLat,
            destination_lng:   destinationLng,
            intervention_at:   interventionAt,
            variant:           selectedType === 'sc' ? 'sc' : 'snc',
          }),
          signal: ctrl.signal,
        })
        const j = await res.json()
        if (!res.ok || !j.ok) {
          setSncPreview(null)
          setPreviewError(j.error || 'Erreur calcul')
        } else {
          setSncPreview(j)
        }
      } catch (e: any) {
        if (e.name !== 'AbortError') {
          setSncPreview(null)
          setPreviewError(e.message || 'Erreur reseau')
        }
      } finally {
        setPreviewLoading(false)
      }
    }, 600)
    return () => { clearTimeout(handler); ctrl.abort() }
  }, [selectedType, sncScenario, sncRequiresBalisage, locationLat, locationLng, destinationLat, destinationLng, date, time])

  // ──────────── Preview tarif Appel Prive en live ────────────
  // Quand selectedType=appel_prive et type DSP/REM choisi, appelle
  // /api/missions/estimate-preview pour afficher au chauffeur le tarif estime
  // (forfait negocie si saisi, sinon fallback tarif source).
  useEffect(() => {
    if (selectedType !== 'appel_prive' || !appelPriveType) {
      setPriveEstimate(null); setPriveEstimateError(null)
      return
    }
    const ctrl = new AbortController()
    const handler = setTimeout(async () => {
      setPriveEstimateLoading(true)
      setPriveEstimateError(null)
      try {
        const [dd, mm, yyyy] = (date || '').split('-')
        const [hh, mn] = (time || '00:00').split(':')
        const interventionAt = new Date(`${yyyy}-${mm}-${dd}T${hh}:${mn}:00`).toISOString()
        const res = await fetch('/api/missions/estimate-preview', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            source:            'prive',
            mission_type:      appelPriveType,
            intervention_at:   interventionAt,
            amount_to_collect: amountToCollect !== '' ? Number(amountToCollect) : null,
          }),
          signal: ctrl.signal,
        })
        const j = await res.json()
        if (!res.ok || !j.ok) {
          setPriveEstimate(null)
          setPriveEstimateError(j.error || 'Tarif indisponible')
        } else {
          setPriveEstimate(j)
        }
      } catch (e: any) {
        if (e.name !== 'AbortError') {
          setPriveEstimate(null)
          setPriveEstimateError(e.message || 'Erreur réseau')
        }
      } finally {
        setPriveEstimateLoading(false)
      }
    }, 500)
    return () => { clearTimeout(handler); ctrl.abort() }
  }, [selectedType, appelPriveType, amountToCollect, date, time])

  // Position du chauffeur → adresse ET coordonnées de l'intervention (sans les
  // coordonnées, la fiche partait sans position : tarif et Waze à l'aveugle).
  // Fred Bovy, 29/09/2026 : « Impossible d'obtenir votre position ».
  const [gpsBusy, setGpsBusy] = useState(false)
  const getGPS = useCallback(async () => {
    setGpsBusy(true)
    try {
      const { lat, lng } = await getPosition()
      setLocationLat(lat); setLocationLng(lng)
      let label = `${lat.toFixed(6)}, ${lng.toFixed(6)}`
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`, { headers: { 'Accept-Language': 'fr' } })
        const data = await res.json()
        if (data?.display_name) label = data.display_name
      } catch { /* adresse lisible indisponible : on garde les coordonnées */ }
      setLocation(label)
    } catch (e: any) {
      alert(e?.message || t('police_v2.position_not_found'))
    } finally { setGpsBusy(false) }
  }, [])

  const compressPhoto = (file: File): Promise<{ blob: Blob; preview: string }> => {
    return new Promise(resolve => {
      const img = new Image()
      const url = URL.createObjectURL(file)
      img.onload = () => {
        const MAX = 1200
        let w = img.width, h = img.height
        if (w > MAX || h > MAX) {
          if (w > h) { h = Math.round(h * MAX / w); w = MAX }
          else       { w = Math.round(w * MAX / h); h = MAX }
        }
        const canvas = document.createElement('canvas')
        canvas.width = w; canvas.height = h
        canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
        canvas.toBlob(blob => {
          const preview = canvas.toDataURL('image/jpeg', 0.8)
          URL.revokeObjectURL(url)
          resolve({ blob: blob!, preview })
        }, 'image/jpeg', 0.8)
      }
      img.src = url
    })
  }

  const addPhotos = (files: FileList | null) => {
    if (!files) return
    Array.from(files).forEach(async f => {
      const { blob, preview } = await compressPhoto(f)
      const compressed = new File([blob], f.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' })
      setPhotos(p => [...p, compressed])
      setPreviews(p => [...p, preview])
    })
  }

  // Rafale : l'appareil photo natif se rouvre après chaque cliché ; « Annuler »
  // (ou Terminer) dans l'appareil = toutes les photos sont prises. Même boucle
  // que la clôture chauffeur (DriverClient).
  const dataUrlToFile = (dataUrl: string, name: string): File => {
    const [meta, b64] = dataUrl.split(',')
    const mime = meta.match(/data:(.*?);base64/)?.[1] || 'image/jpeg'
    const bin = atob(b64); const arr = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
    return new File([arr], name, { type: mime })
  }
  const shootBurst = async (source: 'camera' | 'gallery') => {
    if (!isNative) { photoRef.current?.click(); return }
    setShooting(true)
    try {
      const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera')
      let taken = 0
      while (true) {
        let dataUrl: string | undefined
        try {
          const photo = await Camera.getPhoto({
            source: source === 'camera' ? CameraSource.Camera : CameraSource.Photos,
            resultType: CameraResultType.DataUrl, quality: 85, saveToGallery: false, allowEditing: false, correctOrientation: true,
          })
          dataUrl = photo.dataUrl
        } catch { break }   // Annuler = fin de la rafale
        if (!dataUrl) break
        const raw = dataUrlToFile(dataUrl, `police-${Date.now()}.jpg`)
        const { blob, preview } = await compressPhoto(raw)
        setPhotos(p => [...p, new File([blob], raw.name, { type: 'image/jpeg' })])
        setPreviews(p => [...p, preview])
        taken++
        if (source === 'gallery' && taken >= 30) break
      }
    } catch (e: any) {
      const msg = String(e?.message || '').toLowerCase()
      if (!/cancel|dismiss|no image/.test(msg)) setErr(t('police_v2.camera_err', { m: e?.message || t('police_v2.unavailable') }))
    } finally { setShooting(false) }
  }


  // ── Fiche en cours gardée dans le téléphone (Olivier 04/12/2026, Fred Bovy) ──
  // Siabis non couvert commencé, chauffeur parti faire son dépannage : au retour, l'iPhone avait rechargé la page et
  // tout était à refaire. Textes et choix dans le petit stockage, photos (déjà réduites) dans le stockage des gros
  // fichiers ; reprise à la réouverture avec « Fiche reprise · Tout effacer » ; effacée dès que la fiche est créée ou
  // gardée hors ligne, et au-delà de 24 h. Rien ne part au serveur avant « Envoyer », comme pour l'encaissement.
  const CLE_BROUILLON = 'vd_police_brouillon'
  const FILE_PHOTOS = 'police-brouillon'
  const brouillonPret = useRef(false)
  const [brouillonAt, setBrouillonAt] = useState<number | null>(null)
  const [brouillonRepris, setBrouillonRepris] = useState(false)
  const effacerBrouillon = () => {
    try { localStorage.removeItem(CLE_BROUILLON) } catch { /* stockage indisponible */ }
    import('@/lib/photos/attente').then(m => m.remplacer(FILE_PHOTOS, [])).catch(() => {})
  }
  useEffect(() => {
    (async () => {
      try {
        const b = JSON.parse(localStorage.getItem(CLE_BROUILLON) || 'null')
        const plateParam = searchParams.get('plate')
        const memeContexte = b && (b.appelId || null) === (appelId || null)
          && (!plateParam || normalizePlate(plateParam) === b.v?.plate)
        if (b && Date.now() - Number(b.at || 0) >= 24 * 3_600_000) effacerBrouillon()
        else if (memeContexte && b.v?.selectedType) {
          const v = b.v
          if (v.date) setDate(v.date)
          if (v.time) setTime(v.time)
          if (v.plate) setPlate(v.plate)
          if (v.vin) setVin(v.vin)
          if (v.brand) setBrand(v.brand)
          if (v.model) setModel(v.model)
          if (v.selectedBrandId != null) setSelectedBrandId(v.selectedBrandId)
          if (v.vehicleFromOdoo) setVehicleFromOdoo(true)
          if (v.location) setLocation(v.location)
          if (v.locationLat != null) { setLocationLat(v.locationLat); setLocationLng(v.locationLng ?? null) }
          if (v.policeZone) { zoneReprise.current = true; setPoliceZone(v.policeZone) }
          if (v.officerName) setOfficerName(v.officerName)
          if (v.officerPartnerId != null) setOfficerPartnerId(v.officerPartnerId)
          if (v.ownerFirstName) setOwnerFirstName(v.ownerFirstName)
          if (v.ownerLastName) setOwnerLastName(v.ownerLastName)
          if (v.ownerPhone) setOwnerPhone(v.ownerPhone)
          if (v.remarks) setRemarks(v.remarks)
          if (v.policeBlocked) setPoliceBlocked(true)
          if (v.saisieMotifCode) setSaisieMotifCode(v.saisieMotifCode)
          if (v.malGareeScenario) setMalGareeScenario(v.malGareeScenario)
          if (v.sncRequiresBalisage) setSncRequiresBalisage(true)
          if (v.sncScenario) setSncScenario(v.sncScenario)
          if (v.scAssistanceName) setScAssistanceName(v.scAssistanceName)
          if (v.siabisAuto) setSiabisAuto(true)
          if (v.amountToCollect) setAmountToCollect(v.amountToCollect)
          if (v.appelPriveType) setAppelPriveType(v.appelPriveType)
          if (v.appelPriveDestination) setAppelPriveDestination(v.appelPriveDestination)
          if (v.destination) setDestination(v.destination)
          if (v.destinationLat != null) { setDestinationLat(v.destinationLat); setDestinationLng(v.destinationLng ?? null) }
          if (appelId && v.appelEtape === 'formulaire') setAppelEtape('formulaire')
          setSelectedType(v.selectedType)
          setBrouillonAt(Number(b.at) || Date.now())
          setBrouillonRepris(true)
          const { lister } = await import('@/lib/photos/attente')
          const gardees = await lister(FILE_PHOTOS)
          if (gardees.length) {
            const enUrl = (bl: Blob) => new Promise<string>(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result || '')); r.onerror = () => ok(''); r.readAsDataURL(bl) })
            const urls = await Promise.all(gardees.map(p => enUrl(p.blob)))
            setPhotos(gardees.map((p, i) => new File([p.blob], `police-${p.at}-${i}.jpg`, { type: 'image/jpeg' })))
            setPreviews(urls)
          }
        } else if (!b) {
          // Pas de brouillon : des photos restées d'une fiche abandonnée ne doivent pas revenir sur la suivante.
          import('@/lib/photos/attente').then(m => m.remplacer(FILE_PHOTOS, [])).catch(() => {})
        }
      } catch { /* stockage indisponible : on continue sans brouillon */ }
      brouillonPret.current = true
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!brouillonPret.current || done || gardee || !selectedType) return
    const saisi = [plate, vin, location, officerName, ownerFirstName, ownerLastName, ownerPhone, remarks, destination, amountToCollect].some(s => s && String(s).trim()) || photos.length > 0
    if (!saisi) return
    const v = {
      selectedType, date, time, plate, vin, brand, model, selectedBrandId, vehicleFromOdoo,
      location, locationLat, locationLng, policeZone, officerName, officerPartnerId,
      ownerFirstName, ownerLastName, ownerPhone, remarks, policeBlocked, saisieMotifCode, malGareeScenario,
      sncRequiresBalisage, sncScenario, scAssistanceName, siabisAuto, amountToCollect,
      appelPriveType, appelPriveDestination, destination, destinationLat, destinationLng, appelEtape,
    }
    const minuteur = setTimeout(() => { try { localStorage.setItem(CLE_BROUILLON, JSON.stringify({ at: brouillonAt || Date.now(), appelId: appelId || null, v })) } catch { /* plein ou indisponible */ } }, 400)
    return () => clearTimeout(minuteur)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedType, date, time, plate, vin, brand, model, selectedBrandId, vehicleFromOdoo, location, locationLat, policeZone, officerName, officerPartnerId, ownerFirstName, ownerLastName, ownerPhone, remarks, policeBlocked, saisieMotifCode, malGareeScenario, sncRequiresBalisage, sncScenario, scAssistanceName, siabisAuto, amountToCollect, appelPriveType, appelPriveDestination, destination, destinationLat, appelEtape, photos.length])
  // Photos : la file du téléphone suit la liste à l'écran (ajout, suppression).
  useEffect(() => {
    if (!brouillonPret.current || done || gardee || !selectedType) return
    import('@/lib/photos/attente').then(m => m.remplacer(FILE_PHOTOS, photos)).catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photos])
  // Heure de début gardée d'un enregistrement à l'autre (affichée dans le bandeau de reprise).
  useEffect(() => { if (brouillonPret.current && selectedType && brouillonAt == null && (plate || location || photos.length)) setBrouillonAt(Date.now()) }, [selectedType, plate, location, photos.length, brouillonAt])

  // ── Fiche gardée dans le téléphone quand le réseau manque (Olivier 12/11/2026) ──
  const [horsLigneDispo, setHorsLigneDispo] = useState(false)
  const [gardeEnCours, setGardeEnCours] = useState(false)
  const [gardee, setGardee] = useState(false)
  const garderHorsLigne = async () => {
    const p = pluginHorsLigne(); if (!p || !selectedType) return
    setGardeEnCours(true)
    try {
      const enBase64 = (f: File) => new Promise<string>((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result || '')); r.onerror = ko; r.readAsDataURL(f) })
      const photosB64 = await Promise.all(photos.map(enBase64))
      const [dd, mm, yyyy] = (date || '').split('-'); const [hh, mn] = (time || '00:00').split(':')
      const interventionAt = dd && mm && yyyy ? new Date(`${yyyy}-${mm}-${dd}T${hh}:${mn}:00`).toISOString() : new Date().toISOString()
      const motif = saisieMotifs.find(m => m.code === saisieMotifCode)
      await p.save({
        fiche: {
          id: (crypto as any).randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          createdAt: new Date().toISOString(),
          type: (['snc', 'sc', 'siabis'].includes(selectedType) ? 'siabis' : selectedType) as FicheHorsLigne['type'],
          date, time, interventionAt,
          plate, vin, brand, model, location, lat: locationLat, lng: locationLng,
          policeZone, officerName, ownerFirstName, ownerLastName, ownerPhone, remarks,
          policeBlocked, sncRequiresBalisage, malGareeScenario,
          appelPriveType, appelPriveDestination, destination, amountToCollect,
          saisieMotifCode, saisieMotifLabel: motif?.label_short || motif?.label || '',
        },
        photos: photosB64,
      })
      setGardee(true); setErr(''); effacerBrouillon()
    } catch (e: any) {
      setErr(t('police_v2.offline_err', { m: e?.message || t('police_v2.unknown_error') }))
    } finally { setGardeEnCours(false) }
  }

  const handleSubmit = async () => {
    // Garde synchrone anti double-soumission : le disabled={loading} ne suffit pas
    // contre le double-tap mobile (2 'click' avant le re-render) → 2 fiches créées.
    if (submittingRef.current) return
    if (!selectedType) return
    if (!location.trim()) { setErr(t('police_v2.err_place')); return }
    if (!plate && !vin)   { setErr(t('police_v2.err_plate')); return }
    if (!brand)           { setErr(t('police_v2.err_brand')); return }
    if (!model)           { setErr(t('police_v2.err_model')); return }
    // 3 photos minimum obligatoires à la création (preuve terrain).
    if (photos.length < 3) { setErr(t('police_v2.err_photos')); return }
    // Appel police (accident/saisie/rodéo/mal garée/avp) : zone + nom du policier
    // OBLIGATOIRES (Olivier 2026-08-09 — nécessaires à la relance réquisitoire).
    if (POLICE_CALL_TYPES.includes(selectedType)) {
      if (!policeZone.trim())  { setErr(t('police_v2.err_zone')); return }
      if (!officerName.trim()) { setErr(t('police_v2.err_officer')); return }
    }
    // Siabis (SNC / SC) : le scénario est obligatoire — sans lui, pas de montant
    // ni de clôture possible (Olivier 20/09/2026, 10154068 créée sans scénario).
    // Siabis couvert : jamais à la main. Fiche existante → la prendre ; sinon → SNC.
    if (selectedType === 'sc' || selectedType === 'siabis') {
      const j = scCheck && scCheck !== 'loading' && scCheck !== 'error' ? scCheck : await runScCheck()
      if (!j) { setErr(scCheck === 'error' ? t('create_mission.siabis_check_error') : t('create_mission.sc_need_plate')); return }
      if (j.rows.length > 0 || j.mine?.length || j.others?.length) { setErr(t('create_mission.sc_take_existing')); return }
      setSelectedType('snc' as MissionType); setSiabisAuto(true); setErr(selectedType === 'sc' ? t('create_mission.sc_refused') : ''); return
    }
    // SNC : plus de scénario à la création (Olivier 24/09/2026) — il se choisit
    // sur la fiche, sur place, avec l'encaissement ou la mise en parc qui suit.
    // Saisie : motif obligatoire (demande Franck 2026-06-01).
    if (selectedType === 'saisie' && !saisieMotifCode) {
      setErr(t('police_v2.err_motif')); return
    }
    // Appel Privé : DSP/REM obligatoire, et pour REM le scenario destination
    // doit etre choisi explicitement.
    if (selectedType === 'appel_prive') {
      if (!appelPriveType) { setErr(t('police_v2.err_type')); return }
      if (appelPriveType === 'REM' && !appelPriveDestination) {
        setErr(t('police_v2.err_dest_choice')); return
      }
      // REM client direct : adresse destination OBLIGATOIRE (calcul tarif + livraison).
      if (appelPriveType === 'REM' && appelPriveDestination === 'client' && !destination.trim()) {
        setErr(t('police_v2.err_dest_required')); return
      }
      // Owner : plus jamais obligatoire dans le form chauffeur (Olivier 2026-05-27).
      // Le client sera recupere via le module encaissement (recherche/creation
      // Odoo) qui auto-link a la mission. Plus simple et evite la double saisie.
    }
    // Si plaque vide, utiliser le VIN
    const finalPlate = plate.trim() || vin.trim()

    submittingRef.current = true
    setLoading(true); setErr('')

    // Upload photos vers Supabase
    let photoUrls: string[] = []
    if (photos.length > 0) {
      try {
        const fd = new FormData()
        fd.append('mission_id', `police-${Date.now()}`)
        photos.forEach(f => fd.append('files', f))
        const upRes = await fetch('/api/missions/photos-upload', { method: 'POST', body: fd })
        if (upRes.ok) {
          const upData = await upRes.json()
          photoUrls = upData.urls || []
        }
      } catch (e) { console.error('Upload photos:', e) }
    }

    // Olivier 2026-06-01 — Workflow encaisser-avant-creer :
    // Pour les scenarios avec paiement immediat obligatoire (Mal Garee
    // deplacement_paye, Appel Prive DSP/REM client, SNC DSP/REM client),
    // on cree la mission en mode DRAFT (awaiting_payment=true). Pas d envoi
    // TowSoft / Helpdesk / email tant que le solde n est pas encaisse en
    // totalite. Redirection vers la fiche mission qui sait afficher le
    // bouton "Encaisser solde" puis "Finaliser" quand solde = 0.
    const needsImmediatePaymentLocal =
      (selectedType === 'mal_garee' && malGareeScenario === 'deplacement_paye') ||
      (selectedType === 'appel_prive' && (appelPriveType === 'DSP' || (appelPriveType === 'REM' && appelPriveDestination === 'client')))

    // Olivier 2026-06-03 (audit J-2 W3 high) : try/catch/finally global pour
    // les 2 fetch police. Avant, si le serveur renvoyait du HTML (500 non-JSON)
    // ou si le reseau plantait, l exception non capturee laissait setLoading=true
    // et le bouton bloque eternellement en 'Creation...'. Maintenant on garantit
    // setLoading(false) via finally + message d erreur clair via setErr.
    try {
    // Olivier 2026-06-03/29 : pre-calcul de intervention_at cote browser pour
    // que la timezone soit correctement gerée. Sinon le serveur Node (Vercel UTC)
    // interprete `date`+`time` en UTC au lieu de l'heure Belgique → décalage +2h
    // (heure d'intervention affichée 2h trop tard + perte majoration nuit).
    // Hissé ici pour servir AUSSI le flux towsoft/create (accident/saisie), pas
    // seulement le flux paiement immédiat.
    const [dd0, mm0, yyyy0] = (date || '').split('-')
    const [hh0, mn0] = (time || '00:00').split(':')
    const interventionAtIso = (dd0 && mm0 && yyyy0)
      ? new Date(`${yyyy0}-${mm0}-${dd0}T${hh0}:${mn0}:00`).toISOString()
      : new Date().toISOString()
    if (needsImmediatePaymentLocal) {
      const draftRes = await fetch('/api/missions/police/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: selectedType, date, time, intervention_at: interventionAtIso, plate: finalPlate, vin, brand, model,
          location, policeZone, officerName, officerPartnerId,
          ownerFirstName, ownerLastName, ownerPhone,
          remarks, photoUrls,
          policeBlocked,
          sncRequiresBalisage,
          sncScenario:           sncScenario || null,
          incidentLat:           locationLat,
          incidentLng:           locationLng,
          destination,
          destinationLat,
          destinationLng,
          amountToCollect:       selectedType === 'appel_prive' ? amountToCollect : null,
          appelPriveType:        selectedType === 'appel_prive' ? (appelPriveType || null) : null,
          appelPriveDestination: selectedType === 'appel_prive' ? (appelPriveDestination || null) : null,
          malGareeScenario:      selectedType === 'mal_garee'   ? malGareeScenario : null,
          // saisie n entre pas dans needsImmediatePayment donc rien a passer ici
          saisieMotifCode:       null,
          saisieMotifLabel:      null,
        }),
      })
      const draftData = await draftRes.json()
      if (!draftRes.ok || !draftData.ok) {
        setErr(draftData.error || t('police_v2.err_create_payment'))
        return
      }
      // Redirection directe vers la fiche mission qui pilotera l encaissement
      await lierAppel(draftData.missionId || null)
      effacerBrouillon()
      window.location.href = `/mission/${draftData.missionId}`
      return
    }

    // Flow normal (pas de paiement immediat) : creation directe + hooks externes
    const res = await fetch('/api/towsoft/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: selectedType, date, time, intervention_at: interventionAtIso, plate: finalPlate, vin, brand, model,
        // Policier choisi dans la liste : on garde SON contact (avant, seul le mode
        // « encaissement immédiat » le transmettait — 2 fiches sur 191 reliées, 28/09/2026).
        location, policeZone, officerName, officerPartnerId,
        ownerFirstName, ownerLastName, ownerPhone,
        remarks, photoUrls,
        policeBlocked,
        sncRequiresBalisage,
        sncScenario:             sncScenario || null,
        scAssistanceName:        null,   // le SC chauffeur n'est jamais soumis (refus plus haut)
        // Coordonnees GPS (depuis autocomplete) pour SNC + calcul tarif futur
        incidentLat:             locationLat,
        incidentLng:             locationLng,
        destination,
        destinationLat,
        destinationLng,
        // Appel Prive : forfait TVAC saisi (string vide ou nombre)
        amountToCollect: selectedType === 'appel_prive' ? amountToCollect : null,
        // Appel Prive : type DSP ou REM (defaut REM si pas choisi pour ne pas
        // casser les missions existantes)
        appelPriveType: selectedType === 'appel_prive' ? (appelPriveType || null) : null,
        // Appel Prive REM : 'client' (livraison directe, pas d etiquette) ou
        // 'depot' (Transit + etiquette). DSP : implicitement 'client'.
        appelPriveDestination: selectedType === 'appel_prive' ? (appelPriveDestination || null) : null,
        // Mal Garee scenario : chargement (parc) ou deplacement_paye (encaissement direct).
        malGareeScenario: selectedType === 'mal_garee' ? malGareeScenario : null,
        // Saisie : code + label du motif (label snapshot pour resilience).
        saisieMotifCode:  selectedType === 'saisie' ? saisieMotifCode : null,
        saisieMotifLabel: selectedType === 'saisie'
          ? (saisieMotifs.find(m => m.code === saisieMotifCode)?.label_short
              || saisieMotifs.find(m => m.code === saisieMotifCode)?.label
              || null)
          : null,
      }),
    })

    const data = await res.json()

    if (data.ok) {
      await lierAppel(data.missionId || null)
      effacerBrouillon()
      // SNC : droit sur la fiche, où l'écran « Qu'est-ce qu'on fait ? » attend le
      // chauffeur (DSP / REM client / REM dépôt → encaissement ou parc). 24/09/2026.
      if (selectedType === 'snc' && data.missionId) { router.push(`/mission/${data.missionId}`); return }
      setCreatedMissionId(data.missionId || null)
      setDone(true)
      // Olivier 2026-05-27 : sources avec encaissement OBLIGATOIRE (Mal Garee
      // deplacement_paye + Appel Prive DSP/REM client + SNC dsp/rem_client) =
      // auto-redirect immediat vers /encaissement, sans ecran intermediaire ni
      // bouton "Plus tard". Le chauffeur ne peut PAS skipper.
      // Olivier 2026-06-02 : pour les missions avec mise en parc (mal_garee
      // chargement, snc rem_depot, appel_prive REM depot), PAS d ecran de
      // choix encaissement. Le paiement se fera plus tard via la recherche
      // plaque ou le scan QR quand le client vient recuperer le vehicule.
      // Pour les autres types (accident, saisie, ...) : redirect auto dashboard.
      const goesToParc =
        (selectedType === 'mal_garee'   && malGareeScenario === 'chargement') ||
        (selectedType === 'appel_prive' && appelPriveDestination === 'depot') ||
        (selectedType === 'snc'         && sncScenario === 'rem_depot')
      const needsPayment = ['appel_prive', 'mal_garee', 'snc'].includes(selectedType) && !goesToParc
      const needsImmediatePayment =
        (selectedType === 'mal_garee' && malGareeScenario === 'deplacement_paye') ||
        (selectedType === 'appel_prive' && (appelPriveType === 'DSP' || (appelPriveType === 'REM' && appelPriveDestination === 'client'))) ||
        (selectedType === 'snc' && (sncScenario === 'dsp' || sncScenario === 'rem_client'))

      if (needsImmediatePayment && data.missionId) {
        // Calcul du montant prefill selon source
        const prefillAmt = selectedType === 'mal_garee'
          ? 125
          : selectedType === 'appel_prive' && amountToCollect !== ''
            ? Number(amountToCollect)
            : null
        // Motif label / precision selon source
        const motifLabel = selectedType === 'mal_garee'
          ? 'Mal Garée'
          : selectedType === 'appel_prive'
            ? 'Intervention Privée'
            : 'Siabis'
        const motifPrecision = selectedType === 'mal_garee'
          ? `Déplacement payé — ${(plate || vin || '').trim().toUpperCase()}`
          : selectedType === 'appel_prive'
            ? `${appelPriveType || ''} — ${(plate || vin || '').trim().toUpperCase()}`.trim()
            : `${sncScenario || ''} — ${(plate || vin || '').trim().toUpperCase()}`.trim()
        const url = `/encaissement?prefill_mission_id=${data.missionId}`
          + `&prefill_plate=${encodeURIComponent(plate || vin || '')}`
          + `&prefill_brand=${encodeURIComponent(brand || '')}`
          + `&prefill_model=${encodeURIComponent(model || '')}`
          + (prefillAmt != null ? `&prefill_amount=${prefillAmt}` : '')
          + `&prefill_location=${encodeURIComponent(location || '')}`
          + `&prefill_motif_label=${encodeURIComponent(motifLabel)}`
          + `&prefill_motif_precision=${encodeURIComponent(motifPrecision)}`
          + `&return_to=/mission/${data.missionId}`
        setTimeout(() => { window.location.href = url }, 800)
      } else if (!needsPayment) {
        setTimeout(() => router.push('/dashboard'), 2000)
      }
    } else {
      setErr(data.error || t('police_v2.err_create'))
    }
    } catch (e: any) {
      // Erreur reseau / serveur non-JSON / timeout
      console.error('[PoliceClient] handleSubmit echec:', e?.message || e)
      setErr(t('police_v2.err_network_detail', { m: e?.message || t('police_v2.err_server') }))
      // Pas de réseau (Olivier 12/11/2026) : l'app peut garder la fiche et l'envoyer plus tard.
      if (pluginHorsLigne()) setHorsLigneDispo(true)
    } finally {
      setLoading(false)
      submittingRef.current = false
    }
  }

  const cfg = selectedType ? TYPE_CONFIG[selectedType] : null

  // ── Écran succès ──────────────────────────────────────────────────────────
  // Sources avec encaissement chauffeur direct : on propose un bouton qui
  // ouvre /encaissement precomplete (mission_id + plate + brand + model +
  // amount). Le chauffeur peut choisir d encaisser maintenant ou plus tard.
  if (done) {
    // Olivier 2026-06-02 : les missions qui partent au parc (mise en depot)
    // n ont PAS de proposition d encaissement sur l ecran de succes. Le
    // paiement se fera plus tard via recherche plaque ou scan QR quand le
    // client vient recuperer le vehicule.
    const goesToParcSuccess =
      (selectedType === 'mal_garee'   && malGareeScenario === 'chargement') ||
      (selectedType === 'appel_prive' && appelPriveDestination === 'depot') ||
      (selectedType === 'snc'         && sncScenario === 'rem_depot')
    const needsPayment = selectedType && ['appel_prive', 'mal_garee', 'snc'].includes(selectedType) && !goesToParcSuccess
    const malGareeDeplacementPaye = selectedType === 'mal_garee' && malGareeScenario === 'deplacement_paye'
    // Encaissement OBLIGATOIRE = pas de bouton "Plus tard" (Olivier 2026-05-27).
    // 3 cas : Mal Garee deplacement_paye + Appel Prive DSP/REM client + SNC dsp/rem_client.
    const needsImmediatePaymentSuccess =
      malGareeDeplacementPaye ||
      (selectedType === 'appel_prive' && (appelPriveType === 'DSP' || (appelPriveType === 'REM' && appelPriveDestination === 'client'))) ||
      (selectedType === 'snc' && (sncScenario === 'dsp' || sncScenario === 'rem_client'))
    // Estimation : pour Appel Prive on prefere le total TVAC du preview tarif
    // (forfait negocie OU tarif source). Pour Mal Garee deplacement paye : 125 fixe.
    // Pour les autres on laisse vide, l ecran encaissement re-calculera depuis la mission.
    const prefillAmount = selectedType === 'appel_prive'
      ? (amountToCollect !== '' ? Number(amountToCollect) : (priveEstimate?.total_tvac ?? null))
      : (malGareeDeplacementPaye ? 125 : (selectedType === 'snc' ? (sncPreview?.total_tvac ?? null) : null))
    // Description courte du motif d encaissement selon source (Olivier 2026-05-26).
    // Permet au chauffeur de ne pas re-saisir manuellement la description dans
    // le module encaissement. Olivier 2026-05-27 (Fix H) : ajout motif_label
    // pour auto-selectionner le motif principal dans la liste.
    const motifLabel = malGareeDeplacementPaye
      ? 'Mal Garée'
      : selectedType === 'appel_prive'
        ? 'Intervention Privée'
        : selectedType === 'snc'
          ? 'Siabis'
          : selectedType === 'mal_garee'
            ? 'Mal Garée'
            : ''
    const motifPrecision = malGareeDeplacementPaye
      ? `Déplacement payé — ${(plate || vin || '').trim().toUpperCase()}`
      : selectedType === 'appel_prive'
        ? `${appelPriveType || ''} — ${(plate || vin || '').trim().toUpperCase()}`.trim()
        : selectedType === 'snc'
          ? `${sncScenario || ''} — ${(plate || vin || '').trim().toUpperCase()}`.trim()
          : `${(plate || vin || '').trim().toUpperCase()}`
    const encaissementUrl = createdMissionId
      ? `/encaissement?prefill_mission_id=${createdMissionId}`
        + `&prefill_plate=${encodeURIComponent(plate || vin || '')}`
        + `&prefill_brand=${encodeURIComponent(brand || '')}`
        + `&prefill_model=${encodeURIComponent(model || '')}`
        + (prefillAmount != null ? `&prefill_amount=${prefillAmount}` : '')
        + `&prefill_location=${encodeURIComponent(location || '')}`
        + (motifLabel ? `&prefill_motif_label=${encodeURIComponent(motifLabel)}` : '')
        + `&prefill_motif_precision=${encodeURIComponent(motifPrecision)}`
        // Paiement immédiat : retour sur la fiche, qui montre « Mission terminée »,
        // le paiement reçu et les photos (ajout encore possible 30 min). Avant,
        // retour au tableau de bord : le chauffeur ne revoyait jamais sa fiche
        // et croyait ses photos perdues (2KEG242, Olivier 12/11/2026).
        + `&return_to=${needsImmediatePaymentSuccess ? `/mission/${createdMissionId}` : '/dashboard'}`
      : null
    return (
    <div className="min-h-screen bg-page flex flex-col items-center justify-center px-4">
      <div className="bg-surface rounded-3xl shadow-lg p-8 text-center max-w-sm w-full space-y-4">
        <div className="text-6xl">✅</div>
        <h1 className="text-ink text-2xl font-bold"><T k="create_mission.mission_created" /></h1>
        <p className="text-ink-muted text-sm">{t('police_v2.email_sent')}</p>

        {needsPayment && encaissementUrl && (
          <div className="pt-2 space-y-2">
            {needsImmediatePaymentSuccess && (
              <div className="bg-red-50 border-2 border-red-300 rounded-xl p-3 mb-2">
                <p className="text-red-900 text-sm font-bold">{t('police_v2.payment_required')}</p>
                <p className="text-red-800 text-xs mt-1">
                  {t('police_v2.payment_redirect')}
                </p>
              </div>
            )}
            <button
              type="button"
              onClick={() => router.push(encaissementUrl)}
              className="w-full bg-amber-500 hover:bg-amber-600 text-white font-bold py-3 rounded-2xl shadow-md flex items-center justify-center gap-2"
            >
              {t('police_v2.collect_now')}
              {prefillAmount != null && (
                <span className="font-normal opacity-90 text-sm">— {prefillAmount.toFixed(2)} €</span>
              )}
            </button>
            {/* Bouton "Plus tard" : masque pour les sources encaissement obligatoire
                (Mal Garee deplacement_paye + Privé direct + SNC direct).
                Le client paye sur place avant de partir. */}
            {!needsImmediatePaymentSuccess && (
              <button
                type="button"
                onClick={() => router.push('/dashboard')}
                className="w-full bg-surface-hover hover:bg-page text-ink-muted text-sm py-2 rounded-xl"
              >
                {t('police_v2.later_back')}
              </button>
            )}
          </div>
        )}

        {needsPayment && !encaissementUrl && (
          <button
            type="button"
            onClick={() => router.push('/dashboard')}
            className="w-full bg-blue-500 hover:bg-blue-600 text-white font-bold py-3 rounded-2xl shadow-md"
          >
            {t('police_v2.back_dashboard')}
          </button>
        )}

        {!needsPayment && (
          <div className="mt-6 w-full bg-surface-hover rounded-full h-1">
            <div className="bg-green-500 h-1 rounded-full animate-[width_2s_ease-in-out]" style={{width:'100%',transition:'width 2s'}} />
          </div>
        )}
      </div>
    </div>
    )
  }

  // ── Appel police du dispatch : accepter, puis la route, puis le motif ─────
  if (appelId && !selectedType && (appelErr || !appel || appel.status === 'annule' || appelEtape !== 'formulaire')) {
    const nav = (app: 'waze' | 'gmaps') => openNavigation(app, appel?.lat ?? null, appel?.lng ?? null, appel?.address || '')
    return (
      <div className="min-h-screen bg-page px-4 pt-12 pb-8 flex flex-col gap-4">
        <button onClick={() => router.push('/dashboard')} className="self-start text-ink-muted text-sm flex items-center gap-1 min-h-[44px]">← <T k="encaissement.btn_back" /></button>
        <h1 className="text-ink text-2xl font-bold"><T k="create_mission.appel_titre" /></h1>
        {appelErr && <p className="rounded-xl bg-red-50 text-red-800 font-semibold px-4 py-3">{appelErr === 'Cet appel est confié à un autre chauffeur.' ? <T k="create_mission.appel_autre" /> : appelErr}</p>}
        {!appel && !appelErr && <p className="text-ink-muted flex items-center gap-2"><Loader2 className="animate-spin" size={16} /> …</p>}
        {appel?.status === 'annule' && <p className="rounded-xl bg-amber-50 text-amber-900 font-semibold px-4 py-3"><T k="create_mission.appel_annule" /></p>}
        {appel && appel.status !== 'annule' && (<>
          <div className="rounded-2xl border-2 border-red-600 bg-surface p-4 flex flex-col gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-red-700"><T k="create_mission.appel_adresse" /></span>
            <span className="text-ink text-lg font-bold">{appel.address}</span>
            {appel.note && <span className="text-ink-secondary text-sm"><b><T k="create_mission.appel_mot_dispatch" /> :</b> {appel.note}</span>}
          </div>
          {appelEtape === 'accepter' ? (<>
            <p className="text-ink-secondary text-sm"><T k="create_mission.appel_intro" /></p>
            <button disabled={appelBusy} onClick={async () => {
              setAppelBusy(true)
              try {
                const r = await fetch(`/api/appels-police/${appel.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'accepter' }) })
                const j = await r.json().catch(() => ({}))
                if (!r.ok) { setAppelErr(j.error || t('police_v2.err_generic')); return }
                setAppelEtape('route')
              } catch { setAppelErr(t('police_v2.err_network')) } finally { setAppelBusy(false) }
            }} className="min-h-[56px] rounded-2xl bg-red-700 text-white font-bold text-lg disabled:opacity-50">{appelBusy ? '…' : <T k="create_mission.appel_accepter" />}</button>
          </>) : (<>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => nav('waze')} className="min-h-[52px] rounded-xl bg-sky-700 text-white font-bold">🧭 Waze</button>
              <button onClick={() => nav('gmaps')} className="min-h-[52px] rounded-xl border-2 border-sky-700 text-sky-800 font-bold">🗺️ Google Maps</button>
            </div>
            <button onClick={() => setAppelEtape('formulaire')} className="min-h-[56px] rounded-2xl bg-ink text-surface font-bold text-lg"><T k="create_mission.appel_sur_place" /></button>
          </>)}
        </>)}
      </div>
    )
  }

  // ── Écran sélection type ──────────────────────────────────────────────────
  if (!selectedType) return (
    <div className="min-h-screen bg-page px-4 pt-12 pb-8">
      <button onClick={() => router.push('/dashboard')} className="mb-6 text-ink-muted text-sm flex items-center gap-1">
        ← <T k="encaissement.btn_back" />
      </button>
      <h1 className="text-ink text-2xl font-bold mb-1"><T k="create_mission.title_create" /></h1>
      <p className="text-ink-muted text-sm mb-8"><T k="create_mission.scenario" /></p>
      <div className="space-y-3">
        {(Object.entries(TYPE_CONFIG) as [MissionType, typeof TYPE_CONFIG[MissionType]][]).filter(([, conf]) => !conf.hidden).map(([type, conf]) => (
          <button key={type} onClick={() => setSelectedType(type)}
            className={`w-full flex items-center gap-4 p-5 ${conf.color} rounded-2xl text-left active:scale-[0.98] transition shadow-md`}>
            <span className="text-3xl">{conf.icon}</span>
            <span className="text-white font-bold text-lg">{t(TYPE_LABEL_KEYS[type])}</span>
            <span className="ml-auto text-white/70 text-xl">›</span>
          </button>
        ))}
      </div>
    </div>
  )

  // ── Formulaire ─────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-page pb-32">
      {/* Header */}
      <div className={`${cfg!.color} px-4 pt-12 pb-5 shadow-md`}>
        <button onClick={() => setSelectedType(null)} className="mb-3 text-white/80 text-sm">{t('police_v2.change_type')}</button>
        <h1 className="text-white text-xl font-bold">{cfg!.icon} {t(TYPE_LABEL_KEYS[selectedType])}</h1>
      </div>

      {brouillonRepris && (
        <div className="mx-4 mt-4 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 flex flex-wrap items-center gap-2">
          <span className="flex-1 min-w-0">{t('police_v2.draft_restored', { h: new Date(brouillonAt || Date.now()).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ') })}</span>
          <button type="button" onClick={() => { try { localStorage.removeItem(CLE_BROUILLON) } catch { /* indisponible */ } ; window.location.reload() }}
            className="min-h-[44px] px-3 rounded-lg border border-blue-300 bg-white text-blue-900 text-xs font-semibold">{t('police_v2.draft_clear')}</button>
        </div>
      )}

      <div className="px-4 py-5 space-y-4">

        {/* Date/Heure */}
        <Section title={t('create_mission.section_datetime')}>
          <div className="grid grid-cols-2 gap-3">
            <LInput label={t('police_v2.date')} value={date} onChange={setDate} placeholder="DD-MM-YYYY" />
            <LInput label={t('police_v2.time')} value={time} onChange={setTime} placeholder="HH:MM" />
          </div>
        </Section>

        {/* Véhicule — plaque et VIN sur 2 lignes separees pour laisser de la
            place aux boutons appareil photo (etaient ecrases en grid-cols-2).
            Olivier 2026-05-27. */}
        {/* Bouton « Siabis » (Olivier 20/09/2026) : la plaque décide. Fiche reçue d'une
            assistance (3 h) → on la PREND (couverte ou non), jamais de doublon ; aucune →
            bascule automatique en non couvert (le client paie, se fait rembourser). */}
        {(selectedType === 'siabis' || selectedType === 'sc') && (
          <div className="rounded-xl border border-amber-400 bg-amber-50 px-3 py-3 text-sm text-amber-900 space-y-2">
            <p className="font-semibold"><T k="create_mission.siabis_title" /></p>
            <p className="text-xs"><T k="create_mission.siabis_body" /></p>
            {(!plate || plate.replace(/[-.\s_/]/g, '').length < 6) && <p className="text-xs font-semibold">👇 {t('create_mission.sc_need_plate')}</p>}
            {scNone && (
              <div className="rounded-lg bg-white/70 border border-amber-200 p-2 text-xs space-y-2">
                <p className="font-bold">{t('create_mission.sc_none_title')}</p>
                <p>{t('create_mission.sc_none_body')}</p>
                <button type="button" onClick={() => { setSelectedType('snc' as MissionType); setSiabisAuto(true); setErr('') }}
                  className="w-full py-2.5 rounded-lg bg-amber-600 text-white text-sm font-bold">{t('create_mission.sc_go_snc')}</button>
              </div>
            )}
            {scCheck === 'loading' && <p className="text-xs">⏳ {t('create_mission.sc_checking')}</p>}
            {scCheck === 'error' && (
              <div className="rounded-lg bg-white/70 border border-red-300 p-2 text-xs space-y-1">
                <p className="font-bold text-red-700">{t('create_mission.siabis_check_error')}</p>
                <button type="button" onClick={runScCheck} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold">{t('create_mission.siabis_retry')}</button>
              </div>
            )}
            {scCheck && scCheck !== 'loading' && scCheck !== 'error' && !!scCheck.mine?.length && (
              <div className="rounded-lg bg-white/70 border border-green-400 p-2 text-xs space-y-1">
                <p className="font-bold text-green-800">{t('create_mission.siabis_mine')}</p>
                {scCheck.mine!.map((r: any) => <a key={r.id} href={`/mission/${r.id}`} className="block underline font-semibold">#{r.mission_number} · {String(r.source || '').toUpperCase()}{r.city ? ` · ${r.city}` : ''} →</a>)}
              </div>
            )}
            {scCheck && scCheck !== 'loading' && scCheck !== 'error' && !!scCheck.others?.length && (
              <div className="rounded-lg bg-white/70 border border-red-300 p-2 text-xs space-y-1">
                <p className="font-bold text-red-700">{t('create_mission.siabis_others')}</p>
                {scCheck.others!.map((r: any) => <p key={r.id}>#{r.mission_number} · {String(r.source || '').toUpperCase()} · {r.driver || '?'}{r.city ? ` · ${r.city}` : ''}</p>)}
              </div>
            )}
            {scCheck && scCheck !== 'loading' && scCheck !== 'error' && scCheck.rows.length > 0 && (
              <div className="space-y-2">
                <p className="font-bold text-xs">{t('create_mission.siabis_found')}</p>
                {scCheck.rows.map((r: any) => (
                  <div key={r.id} className={`rounded-lg border-2 p-2.5 bg-white ${r.covered ? 'border-green-500' : 'border-red-400'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-base text-slate-900">{r.vehicle_plate}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${r.covered ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>{r.covered ? '✅ ' + t('create_mission.sc_covered') : '⚠️ ' + t('create_mission.sc_uncovered')}</span>
                    </div>
                    <p className="text-xs text-slate-700 mt-1">#{r.mission_number} · {String(r.source || '').toUpperCase()} · {[r.brand, r.model].filter(Boolean).join(' ')}{r.city ? ` · ${r.city}` : ''}</p>
                    {!r.covered && <p className="text-[11px] text-red-700 mt-1">{t('create_mission.siabis_uncovered_hint')}</p>}
                    <button type="button" disabled={!!claiming} onClick={() => claimFiche(r.id)}
                      className="mt-2 w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-50">
                      {claiming === r.id ? t('create_mission.siabis_taking') : t('create_mission.siabis_take')}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <Section title={t('create_mission.section_vehicle')}>
          <div>
            <label className="block text-ink-secondary text-xs font-medium mb-1">
              {t('police_v2.plate')}<span className="text-critical ml-0.5">*</span>
            </label>
            <div className="flex gap-2">
              <input type="text" value={plate}
                onChange={e => {
                  setPlate(normalizePlate(e.target.value))
                  if (vehicleFromOdoo) setVehicleFromOdoo(false)
                }}
                onBlur={searchVehicleByPlate}
                placeholder="1ABC234"
                className="flex-1 bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft" />
              <ScanButton mode="plate" value={plate} onScan={text => { setPlate(normalizePlate(text)); if (vehicleFromOdoo) setVehicleFromOdoo(false) }}
                className="px-3 bg-brand/10 text-brand rounded-xl text-sm flex items-center justify-center min-w-[48px]" label="📷" />
            </div>
          </div>
          <div>
            <label className="block text-ink-secondary text-xs font-medium mb-1">VIN</label>
            <div className="flex gap-2">
              <input value={vin} onChange={e => setVin(e.target.value.toUpperCase())} placeholder={t('police_v2.optional')}
                className="flex-1 bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft" />
              <ScanButton mode="vin" value={vin} onScan={setVin}
                className="px-3 bg-brand/10 text-brand rounded-xl text-sm flex items-center justify-center min-w-[48px]" label="📷" />
            </div>
          </div>

          {/* Marque */}
          <div>
            <label className="block text-ink-secondary text-xs font-medium mb-1">{t('police_v2.brand')}</label>
            <button onClick={() => setShowBrands(true)}
              className="w-full bg-surface border border-strong rounded-xl px-3 py-2.5 text-left text-sm text-ink flex items-center justify-between">
              <span className={brand ? 'text-ink' : 'text-ink-faint'}>{brand || t('police_v2.pick_brand')}</span>
              <span className="text-ink-faint">▼</span>
            </button>
          </div>

          {/* Modèle */}
          {brand && (
            <div>
              <label className="block text-ink-secondary text-xs font-medium mb-1">{t('police_v2.model')}</label>
              <button onClick={() => setShowModels(true)}
                className="w-full bg-surface border border-strong rounded-xl px-3 py-2.5 text-left text-sm text-ink flex items-center justify-between">
                <span className={model ? 'text-ink' : 'text-ink-faint'}>{model || t('police_v2.pick_model')}</span>
                <span className="text-ink-faint">▼</span>
              </button>
            </div>
          )}

          {vehicleFromOdoo && (
            <div className="bg-orange-50 border border-orange-200 rounded-xl px-3 py-2 text-orange-800 text-xs leading-relaxed">
              {t('police_v2.vehicle_existing')}
            </div>
          )}
        </Section>

        {/* Intervention */}
        <Section title={t('create_mission.section_intervention')}>
          <div>
            <label className="block text-ink-secondary text-xs font-medium mb-1">{t('police_v2.place')} <span className="text-critical">*</span></label>
            <div className="flex gap-2">
              <input ref={locationRef} value={location} onChange={e => { setLocation(e.target.value); if (locationLat != null) { setLocationLat(null); setLocationLng(null) } }}
                placeholder={t('police_v2.place_ph')}
                className="flex-1 bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-blue-500" />
              <button onClick={getGPS} disabled={gpsBusy} aria-label={t('police_v2.use_position')}
                className="min-w-[44px] min-h-[44px] px-3 py-2.5 bg-blue-50 border border-blue-200 rounded-xl text-blue-600 text-sm font-medium disabled:opacity-60">
                {gpsBusy ? '⏳' : '🎯'}
              </button>
            </div>
            {locationLat == null && location.trim().length >= 4 && (
              <div className="mt-2"><AddressSuggestions text={location} gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
                onPick={a => { setLocation(a.label); setLocationLat(a.lat); setLocationLng(a.lng) }} /></div>
            )}
          </div>
          {!cfg!.hidePolice && <LSelect label={t('police_v2.zone')} value={policeZone} onChange={setPoliceZone} options={policeZones} required={POLICE_CALL_TYPES.includes(selectedType)} />}
          {!cfg!.hidePolice && <OfficerAutocomplete label={t('police_v2.officer')} value={officerName} onChange={setOfficerName} onPickPartner={setOfficerPartnerId} companyId={zoneCompanyMap[policeZone] ?? null} required={POLICE_CALL_TYPES.includes(selectedType)} />}
        </Section>

        {/* Propriétaire — toujours optionnel. Pour les sources avec paiement
            direct (Appel Prive, SNC dsp/rem_client, Mal Garee deplacement_paye),
            le client sera lie automatiquement via le module encaissement
            (recherche/creation Odoo). Olivier 2026-05-27. */}
        {!cfg!.hideOwner && (() => {
          const isSnc = selectedType === 'snc'
          const sncDirectPayment = isSnc && (sncScenario === 'dsp' || sncScenario === 'rem_client')
          const priveDirectPayment = selectedType === 'appel_prive' && (
            appelPriveType === 'DSP' || (appelPriveType === 'REM' && appelPriveDestination === 'client')
          )
          const malGareePaye = selectedType === 'mal_garee' && malGareeScenario === 'deplacement_paye'
          const autoLinkViaPayment = sncDirectPayment || priveDirectPayment || malGareePaye
          return (
            <Section title={t('create_mission.section_owner_optional')}>
              {autoLinkViaPayment && (
                <p className="text-blue-800 text-xs bg-blue-50 border border-blue-200 rounded-lg px-2 py-1.5">
                  {t('police_v2.owner_autolink')}
                </p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <LInput label={t('police_v2.first_name')} value={ownerFirstName} onChange={setOwnerFirstName} />
                <LInput label={t('police_v2.last_name')} value={ownerLastName} onChange={setOwnerLastName} />
              </div>
              <LInput label={t('police_v2.phone')} value={ownerPhone} onChange={setOwnerPhone} type="tel" />
            </Section>
          )
        })()}

        {/* Appel Privé : type DSP/REM + forfait TVAC (optionnel) + preview tarif.
            Si forfait vide -> facturation fallback sur tarif Prive en vigueur. */}
        {selectedType === 'appel_prive' && (
          <Section title={t('create_mission.section_private_call')}>
            <div className="space-y-3">
              {/* Type d intervention */}
              <div>
                <label className="text-xs font-medium text-ink-secondary mb-1.5 block">
                  {t('police_v2.interv_type')}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { key: 'DSP', label: '🔧 DSP', desc: t('police_v2.dsp_desc') },
                    { key: 'REM', label: '🚛 REM', desc: t('police_v2.rem_desc') },
                  ] as const).map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        setAppelPriveType(opt.key)
                        // DSP : destination implicitement 'client' (paiement direct, pas de parc).
                        // REM : on reset pour forcer le choix explicite client vs depot.
                        if (opt.key === 'DSP') setAppelPriveDestination('client')
                        else setAppelPriveDestination('')
                      }}
                      className={`p-3 rounded-xl border text-left transition ${
                        appelPriveType === opt.key
                          ? 'border-green-500 bg-green-50 ring-2 ring-green-200'
                          : 'border-strong bg-surface hover:border-green-300'
                      }`}
                    >
                      <div className="text-ink text-sm font-medium">{opt.label}</div>
                      <div className="text-ink-muted text-xs">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Destination REM : livraison directe client OU passage depot.
                  Visible uniquement quand type REM choisi. */}
              {appelPriveType === 'REM' && (
                <div>
                  <label className="text-xs font-medium text-ink-secondary mb-1.5 block">
                    {t('police_v2.tow_dest')}
                  </label>
                  <div className="grid grid-cols-1 gap-2">
                    {([
                      { key: 'client', label: t('police_v2.dest_client'), desc: t('police_v2.dest_client_desc') },
                      { key: 'depot',  label: t('police_v2.dest_depot'), desc: t('police_v2.dest_depot_desc') },
                    ] as const).map(opt => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setAppelPriveDestination(opt.key)}
                        className={`p-3 rounded-xl border text-left transition ${
                          appelPriveDestination === opt.key
                            ? 'border-green-500 bg-green-50 ring-2 ring-green-200'
                            : 'border-strong bg-surface hover:border-green-300'
                        }`}
                      >
                        <div className="text-ink text-sm font-medium">{opt.label}</div>
                        <div className="text-ink-muted text-xs leading-relaxed">{opt.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Adresse de destination : visible si REM (client direct OU depot).
                  Pour REM client direct : OBLIGATOIRE (calcul tarif + livraison).
                  Pour REM depot : OPTIONNEL (relivraison future, pre-remplit etiquette).
                  Olivier 2026-05-27. */}
              {appelPriveType === 'REM' && appelPriveDestination && (
                <div>
                  <label className="text-xs font-medium text-ink-secondary mb-1.5 block">
                    {appelPriveDestination === 'client'
                      ? <>{t('police_v2.dest_addr')} <span className="text-critical">*</span></>
                      : t('police_v2.redelivery_addr')}
                  </label>
                  <input
                    ref={destinationRef}
                    value={destination}
                    onChange={e => { setDestination(e.target.value); if (destinationLat != null) { setDestinationLat(null); setDestinationLng(null) } }}
                    placeholder={t('police_v2.addr_ph')}
                    className="w-full bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-green-500"
                  />
                  {destinationLat == null && destination.trim().length >= 4 && (
                    <div className="mt-2"><AddressSuggestions text={destination} gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
                      onPick={a => { setDestination(a.label); setDestinationLat(a.lat); setDestinationLng(a.lng) }} /></div>
                  )}
                  <p className="text-xs text-ink-muted mt-1">
                    {appelPriveDestination === 'client'
                      ? t('police_v2.dest_hint_client')
                      : t('police_v2.dest_hint_depot')}
                  </p>
                </div>
              )}

              {/* Forfait negocie */}
              <div className="bg-amber-500/10 border-2 border-amber-500/60 rounded-2xl p-3">
                <label className="block text-ink text-sm font-bold mb-1">
                  {t('police_v2.pay_title')}
                </label>
                <p className="text-ink-muted text-xs leading-relaxed mb-2">
                  {t('police_v2.pay_hint')}
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={amountToCollect}
                    onChange={e => setAmountToCollect(e.target.value)}
                    placeholder="0.00"
                    className="flex-1 bg-surface border border-strong rounded-xl px-3 py-2.5 text-ink text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-200"
                  />
                  <span className="text-ink-muted text-sm font-medium">{t('police_v2.eur_tvac')}</span>
                </div>
              </div>

              {/* Preview tarif (visible des qu un type est choisi) */}
              {appelPriveType && (
                <div className="bg-green-50 border border-green-200 rounded-xl p-3">
                  {priveEstimateLoading && (
                    <div className="text-green-800 text-xs flex items-center gap-2">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {t('police_v2.calc_estimate')}
                    </div>
                  )}
                  {!priveEstimateLoading && priveEstimateError && (
                    <div className="text-amber-800 text-xs">⚠️ {priveEstimateError}</div>
                  )}
                  {!priveEstimateLoading && priveEstimate && (
                    <div className="space-y-1">
                      <div className="text-green-900 text-xs font-semibold uppercase tracking-wide">{t('police_v2.estimate')}</div>
                      {priveEstimate.lines?.map((ln, i) => (
                        <div key={i} className="flex justify-between text-green-800 text-xs">
                          <span>{ln.name}{ln.qty > 1 ? ` × ${ln.qty}` : ''}</span>
                          <span className="tabular-nums">{(ln.qty * ln.price_unit).toFixed(2)} €</span>
                        </div>
                      ))}
                      <div className="flex justify-between text-green-900 text-sm font-bold pt-1 border-t border-green-200">
                        <span>{t('police_v2.total_tvac')}</span>
                        <span className="tabular-nums">{priveEstimate.total_tvac.toFixed(2)} €</span>
                      </div>
                      <div className="flex justify-between text-green-700 text-xs">
                        <span>{t('police_v2.htva')}</span>
                        <span className="tabular-nums">{priveEstimate.total_htva.toFixed(2)} €</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </Section>
        )}

        {/* Mal Garee scenario : Chargement normal (parc) ou Deplacement avec
            paiement (125 EUR TVAC, client arrive avant chargement, pas de parc).
            Olivier 2026-05-26. */}
        {selectedType === 'mal_garee' && (
          <Section title={t('create_mission.section_mal_garee')}>
            <div className="grid grid-cols-1 gap-2">
              {([
                { key: 'chargement',      label: t('police_v2.mg_load'),  desc: t('police_v2.mg_load_desc') },
                { key: 'deplacement_paye', label: t('police_v2.mg_paid'),    desc: t('police_v2.mg_paid_desc') },
              ] as const).map(opt => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setMalGareeScenario(opt.key)}
                  className={`p-3 rounded-xl border text-left transition ${
                    malGareeScenario === opt.key
                      ? 'border-amber-500 bg-amber-50 ring-2 ring-amber-200'
                      : 'border-strong bg-surface hover:border-amber-300'
                  }`}
                >
                  <div className="text-ink text-sm font-medium">{opt.label}</div>
                  <div className="text-ink-muted text-xs leading-relaxed">{opt.desc}</div>
                </button>
              ))}
            </div>
          </Section>
        )}

        {/* Motif de saisie — obligatoire pour Police-Saisie (demande Franck 2026-06-01).
            Liste configuree dans /admin/saisie-motifs. Le motif choisi apparait sur l etiquette parc. */}
        {selectedType === 'saisie' && (
          <Section title={t('create_mission.section_saisie_motif')}>
            {loadingSaisieMotifs ? (
              <p className="text-ink-faint text-sm text-center py-4">{t('police_v2.loading')}</p>
            ) : saisieMotifs.length === 0 ? (
              <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-4 text-center">
                <p className="text-amber-900 font-semibold">{t('police_v2.no_motif')}</p>
                <p className="text-amber-700 text-xs mt-1">{t('police_v2.no_motif_hint')}</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-72 overflow-y-auto p-1">
                {saisieMotifs.map(m => {
                  const selected = saisieMotifCode === m.code
                  return (
                    <button key={m.id} type="button"
                      onClick={() => setSaisieMotifCode(m.code)}
                      className={`p-3 rounded-xl border-2 transition text-center ${
                        selected
                          ? 'border-purple-500 bg-purple-50 ring-2 ring-purple-200'
                          : 'border-strong bg-surface hover:border-purple-300'
                      }`}>
                      <div className="text-2xl mb-1">{m.icon || '⚖️'}</div>
                      <div className={`text-xs font-semibold leading-tight ${selected ? 'text-purple-900' : 'text-ink'}`}>{m.label}</div>
                    </button>
                  )
                })}
              </div>
            )}
          </Section>
        )}

        {/* Blocage Police : toggle visible pour les Mal Garees (uniquement scenario
            chargement, pas pour deplacement_paye qui ne va pas en parc).
            Si actif, la restitution exigera une confirmation que le
            proprietaire est bien passe au commissariat. */}
        {selectedType === 'mal_garee' && malGareeScenario === 'chargement' && (
          <Section title={t('create_mission.section_police_block')}>
            <label className="flex items-start gap-3 cursor-pointer p-3 bg-surface border border-strong rounded-xl hover:border-blue-500 transition">
              <input
                type="checkbox"
                checked={policeBlocked}
                onChange={e => setPoliceBlocked(e.target.checked)}
                className="mt-1 w-5 h-5"
              />
              <div className="flex-1">
                <div className="text-ink text-sm font-medium">
                  {t('police_v2.block_title')}
                </div>
                <div className="text-ink-muted text-xs mt-1">
                  {t('police_v2.block_hint')}
                </div>
              </div>
            </label>
          </Section>
        )}

        {/* Remarques */}
        <Section title={t('create_mission.section_remarks')}>
          <textarea value={remarks} onChange={e => setRemarks(e.target.value)} rows={3}
            placeholder={t('police_v2.remarks_ph')}
            className="w-full bg-surface border border-strong rounded-xl px-3 py-3 text-ink text-sm outline-none resize-none focus:border-blue-500" />
        </Section>

        {/* SNC (Siabis Non Couvert) + SC (Siabis Couvert) : scenario + balisage + assistance (SC) */}
        {(selectedType === 'snc' || selectedType === 'sc') && (
          <Section title={selectedType === 'sc' ? t('create_mission.section_sia_covered') : t('create_mission.section_snc')}>
            <div className="space-y-3">
              {siabisAuto && (
                <div className="rounded-xl border border-blue-300 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                  <T k="create_mission.siabis_auto_snc" />
                </div>
              )}

              <div className="rounded-xl border border-blue-300 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                {t('police_v2.scenario_notice')}
              </div>
              <div hidden>
                <label className="text-xs font-medium text-ink-secondary mb-1.5 block">
                  Scénario d&apos;intervention
                </label>
                <div className="grid grid-cols-1 gap-2">
                  {([
                    { key: 'dsp',        label: '🔧 DSP — Dépannage sur place',          desc: selectedType === 'sc' ? 'Réparation sur autoroute, facturée à l\'assistance.' : 'Réparation sur autoroute, client paie en direct au chauffeur.' },
                    ...(selectedType === 'snc' ? [{ key: 'rem_client' as const, label: '🚛 REM avec paiement immédiat',          desc: 'Remorquage vers destination du client, paiement immédiat.' }] : []),
                    { key: 'rem_depot',  label: '🏢 REM vers dépôt Pepinster',            desc: selectedType === 'sc' ? 'Mise en zone Transit, relivraison ultérieure au tarif assistance.' : 'Mise en zone Transit, le client passera au bureau ensuite.' },
                  ] as const).map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setSncScenario(opt.key)}
                      className={`p-3 rounded-xl border text-left transition ${
                        sncScenario === opt.key
                          ? (selectedType === 'sc' ? 'bg-cyan-50 border-cyan-500 ring-2 ring-cyan-200' : 'bg-blue-50 border-blue-500 ring-2 ring-blue-200')
                          : 'bg-surface border-strong hover:border-blue-300'
                      }`}
                    >
                      <div className="text-ink font-medium text-sm">{opt.label}</div>
                      <div className="text-ink-muted text-xs mt-0.5">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-start gap-3 cursor-pointer p-3 bg-surface border border-strong rounded-xl hover:border-blue-500 transition">
                <input
                  type="checkbox"
                  checked={sncRequiresBalisage}
                  onChange={e => setSncRequiresBalisage(e.target.checked)}
                  className="mt-1 w-5 h-5"
                />
                <div className="flex-1">
                  <div className="text-ink text-sm font-medium">
                    {t('police_v2.balisage')}
                  </div>
                  <div className="text-ink-muted text-xs mt-1">
                    {t('police_v2.balisage_hint')}
                  </div>
                </div>
              </label>

              {/* Champ destination (visible si rem_client = obligatoire, rem_depot = optionnel) */}
              {(sncScenario === 'rem_client' || sncScenario === 'rem_depot') && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-ink-secondary block">
                    {sncScenario === 'rem_client'
                      ? t('police_v2.snc_dest_req')
                      : t('police_v2.snc_dest_opt')}
                  </label>
                  <input
                    ref={destinationRef}
                    value={destination}
                    onChange={e => {
                      setDestination(e.target.value)
                      // Si l user efface ou modifie sans selectionner -> clear coords
                      if (destinationLat != null) { setDestinationLat(null); setDestinationLng(null) }
                    }}
                    placeholder={sncScenario === 'rem_client'
                      ? t('police_v2.snc_ph_req')
                      : t('police_v2.snc_ph_opt')}
                    className="w-full bg-surface border border-strong rounded-xl px-3 py-3 text-ink text-sm outline-none focus:border-blue-500"
                  />
                  {sncScenario === 'rem_client' && destinationLat == null && destination.trim() && (
                    <p className="text-xs text-warning">{t('police_v2.pick_suggestion')}</p>
                  )}
                  {destinationLat == null && destination.trim().length >= 4 && (
                    <AddressSuggestions text={destination} gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
                      onPick={a => { setDestination(a.label); setDestinationLat(a.lat); setDestinationLng(a.lng) }} />
                  )}
                </div>
              )}

              {/* Preview tarif live : visible si tous les params requis sont remplis */}
              {sncScenario && locationLat != null && locationLng != null &&
                (sncScenario !== 'rem_client' || (destinationLat != null && destinationLng != null)) && (
                <div className="bg-blue-50 border-2 border-blue-300 rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-bold text-blue-900">{t('police_v2.estimate_icon')}</div>
                    {previewLoading && <Loader2 size={14} className="animate-spin text-blue-600" />}
                  </div>
                  {previewError && (
                    <div className="text-xs text-red-700">{previewError}</div>
                  )}
                  {sncPreview && sncPreview.ok && (
                    <>
                      <div className="space-y-1 text-xs">
                        {sncPreview.lines.map((l: any, i: number) => (
                          <div key={i} className="flex justify-between text-blue-900">
                            <span className="truncate flex-1">{l.name}</span>
                            <span className="font-mono ml-2 flex-shrink-0">
                              {l.qty} × {l.price_unit.toFixed(4)} = <strong>{(l.qty * l.price_unit).toFixed(2)} €</strong>
                            </span>
                          </div>
                        ))}
                      </div>
                      <div className="border-t border-blue-300 pt-2 space-y-0.5 text-xs">
                        <div className="flex justify-between text-blue-700">
                          <span>{t('police_v2.total_htva')}</span>
                          <span className="font-mono">{sncPreview.total_htva.toFixed(2)} €</span>
                        </div>
                        <div className="flex justify-between font-bold text-blue-900 text-sm">
                          <span>{t('police_v2.total_tvac_collect')}</span>
                          <span className="font-mono">{sncPreview.total_tvac.toFixed(2)} €</span>
                        </div>
                      </div>
                      {sncPreview.metrics?.is_majored && (
                        <div className="text-xs text-orange-700 font-medium">{t('police_v2.majored')}</div>
                      )}
                      <div className="text-[10px] text-blue-700 italic">{sncPreview.metrics?.note}</div>
                    </>
                  )}
                </div>
              )}
            </div>
          </Section>
        )}

        {/* Note : pas de section "Levée de saisie" cote chauffeur — c est le
            service fourriere qui gere ca depuis la fiche dispatch / workflow
            restitution (Olivier 2026-05-24). */}

        {/* Photos */}
        <Section title={`${t('create_mission.section_photos')} (${photos.length})`}>
          {previews.length > 0 && (
            <div className="grid grid-cols-3 gap-2 mb-2">
              {previews.map((src, i) => (
                <div key={i} className="aspect-square rounded-xl overflow-hidden relative">
                  <img src={src} className="w-full h-full object-cover" />
                  <button onClick={() => {
                    setPhotos(p => p.filter((_, j) => j !== i))
                    setPreviews(p => p.filter((_, j) => j !== i))
                  }} className="absolute top-1 right-1 w-6 h-6 bg-black/60 rounded-full text-white text-xs flex items-center justify-center">✕</button>
                </div>
              ))}
            </div>
          )}
          <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" onChange={e => addPhotos(e.target.files)} />
          {isNative ? (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <button type="button" disabled={shooting} onClick={() => shootBurst('camera')}
                  className={`flex-1 py-3 border-2 border-dashed rounded-xl text-sm font-semibold disabled:opacity-50 ${
                    photos.length < 3 ? 'border-amber-400 text-amber-600' : 'border-strong text-ink-secondary'
                  }`}>
                  {shooting ? t('police_v2.burst_busy') : t('police_v2.take_photos')}
                </button>
                <button type="button" disabled={shooting} onClick={() => shootBurst('gallery')}
                  className="px-4 py-3 border-2 border-dashed border-strong rounded-xl text-sm text-ink-secondary disabled:opacity-50">🖼️</button>
              </div>
              <p className="text-ink-faint text-xs text-center">{t('police_v2.burst_hint')}</p>
            </div>
          ) : (
            <button onClick={() => photoRef.current?.click()}
              className={`w-full py-3 border-2 border-dashed rounded-xl text-sm ${
                photos.length < 3 ? 'border-amber-400 text-amber-600 hover:border-amber-500' : 'border-strong text-ink-faint hover:border-gray-400'
              }`}>
              {t('police_v2.add_photos')}
            </button>
          )}
          {photos.length < 3 && (
            <p className="text-amber-600 text-xs mt-1.5 text-center">
              {t('police_v2.photos_missing', { n: 3 - photos.length })}
            </p>
          )}
        </Section>

        {err && <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-critical text-sm">{err}</div>}
        {horsLigneDispo && !gardee && (
          <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 space-y-2">
            <p className="text-amber-900 text-sm">{t('police_v2.offline_hint')}</p>
            <button onClick={garderHorsLigne} disabled={gardeEnCours}
              className="w-full min-h-[48px] rounded-xl bg-amber-600 text-white font-semibold disabled:opacity-60">
              {gardeEnCours ? t('police_v2.saving') : t('police_v2.offline_keep')}
            </button>
          </div>
        )}
        {gardee && (
          <div className="bg-emerald-50 border border-emerald-300 rounded-xl px-4 py-3 space-y-2">
            <p className="text-emerald-800 text-sm font-medium">{t('police_v2.offline_kept')}</p>
            <button onClick={() => router.push('/dashboard')} className="w-full min-h-[48px] rounded-xl bg-emerald-700 text-white font-semibold">{t('police_v2.back_home')}</button>
          </div>
        )}
      </div>

      {/* Bottom button — label dynamique selon scenario.
          Olivier 2026-05-27 : pour les sources avec encaissement direct
          chauffeur (Mal Garee deplacement_paye, Appel Prive DSP/REM client,
          SNC dsp/rem_client), le label rend explicite que l etape suivante
          sera l encaissement (auto-redirect immediat sans ecran intermediaire). */}
      {(() => {
        const needsImmediatePayment =
          (selectedType === 'mal_garee' && malGareeScenario === 'deplacement_paye') ||
          (selectedType === 'appel_prive' && (appelPriveType === 'DSP' || (appelPriveType === 'REM' && appelPriveDestination === 'client'))) ||
          (selectedType === 'snc' && (sncScenario === 'dsp' || sncScenario === 'rem_client'))
        // Olivier 2026-06-01 : pour les scenarios a paiement immediat, le
        // bouton dit "Encaisser" (et non "Creer la mission") car la mission
        // est creee en mode DRAFT et le chauffeur encaisse depuis la fiche.
        // Le solde restant + bouton "Finaliser" sont affiches sur la fiche.
        const submitLabel = loading
          ? `⏳ ${t('create_mission.creating')}`
          : needsImmediatePayment
            ? t('police_v2.collect_btn')
            : `${cfg!.icon} ${t('create_mission.create_mission_btn')}`
        return (
          <div className="fixed bottom-0 left-0 right-0 bg-surface border-t border px-4 py-4 shadow-lg">
            <button onClick={handleSubmit} disabled={loading}
              className={`w-full py-4 ${cfg!.color} disabled:opacity-50 text-white font-bold rounded-2xl text-base shadow-md`}>
              {submitLabel}
            </button>
            {needsImmediatePayment && !loading && (
              <p className="text-ink-muted text-xs text-center mt-2">
                {t('police_v2.payment_footer')}
              </p>
            )}
          </div>
        )
      })()}

      {/* Marque / modèle : liste au-dessus du clavier, jamais de création par le chauffeur */}
      <BrandModelPicker open={showBrands} title={t('vehicle_picker.pick_brand')} items={brands} loading={loadingBrands}
        onPick={b => { setBrand(b.name); setSelectedBrandId(b.id); setModel(''); setShowBrands(false) }}
        onOther={typed => { const o = findOther(brands); setBrand(OTHER_NAME); setSelectedBrandId(o?.id ?? null); setModel(OTHER_NAME); noteTyped('Marque', typed); setShowBrands(false) }}
        onClose={() => setShowBrands(false)} />
      <BrandModelPicker open={showModels} title={`${brand} — ${t('vehicle_picker.pick_model')}`} items={models} loading={loadingModels}
        onPick={m => { setModel(m.name); setShowModels(false) }}
        onOther={typed => { setModel(OTHER_NAME); noteTyped('Modèle', typed); setShowModels(false) }}
        onClose={() => setShowModels(false)} />

      <VehiclePlateLookup
        plate={plate}
        open={showLookup}
        onSelect={handleVehicleSelect}
        onCreateNew={handleCreateNewVehicle}
        onCancel={() => setShowLookup(false)}
      />
    </div>
  )
}
