'use client'
// DriverClient v4 — spec figée — DSP/REM, stops, mise en parc, realtime

import ContratAssistance from '@/components/missions/ContratAssistance'
import { useState, useRef, useEffect, useCallback } from 'react'
import { sncDepotEstFinal } from '@/lib/snc/depot-final'
import { useRouter } from 'next/navigation'
import { createClient } from '@supabase/supabase-js'
import { formatEur } from '@/lib/format'
import PhotosApresPaiement, { photosApresPaiementOuvert } from './PhotosApresPaiement'
import { buildEncaissementUrl } from '@/lib/missions/encaissement-url'
import { useGarageClosure } from '@/lib/useGarageClosures'
import AmbientBackground from '@/components/AmbientBackground'
import { DISCHARGE_TYPES, getDischarge as getDischargeFallback, type DischargeEntry, type DischargeType } from '@/lib/decharges'
import DamageSchemaPad, { type DamageSchemaUrls } from '@/components/decharges/DamageSchemaPad'
import OcrScanModal from '@/components/OcrScanModal'
import VehiclePlateLookup from '@/components/vehicles/VehiclePlateLookup'
import BrandModelPicker, { isOther, OTHER_NAME, type CatalogItem } from '@/components/vehicles/BrandModelPicker'
import type { VehicleMatch } from '@/types/vehicles'
import { KEY_LOCATIONS } from '@/lib/key-location'
import { KeyTag } from '@/components/missions/KeyInfoCard'
import { TtsButton } from '@/components/audio/TtsButton'
import { openNavigation } from '@/lib/open-navigation'
import CopiloteNavSheet from '@/components/missions/CopiloteNavSheet'
import SignalerErreur from '@/components/SignalerErreur'
import MissionTruckModal from '@/components/missions/MissionTruckModal'
import PointagesAttente from '@/components/missions/PointagesAttente'
import NumeroClientSam from '@/components/missions/NumeroClientSam'
import { POINTAGES_DIFFERABLES, estErreurReseau, mettreEnAttente, etatAvecAttente, dejaEnAttente } from '@/lib/client/pointage-queue'
import AddressField, { verifyAddressViaPlaces } from '@/components/AddressField'
import { T }    from '@/lib/i18n/T'
import { isTransport, isRemorquage, isRemRel } from '@/lib/missions/mission-types'
import { depotFerme, type HorairesDepot } from '@/lib/missions/horaires-depot'
import { transportGabaritLabel } from '@/lib/tarifs/transport-gabarits'
import { useT } from '@/lib/i18n/I18nProvider'
import GarageAgreePicker from '@/components/touring/GarageAgreePicker'
import PrixClientSiabis from '@/components/missions/PrixClientSiabis'
import EtapeVrVab from '@/components/mission/EtapeVrVab'
import dynamicImport from 'next/dynamic'
const DiagnosticPanel = dynamicImport(() => import('@/components/obd/DiagnosticPanel'), { ssr: false })
import ParamToast from '@/components/missions/ParamToast'
import MissionPauseTransfer from '@/components/missions/MissionPauseTransfer'
import SigPad from '@/components/mission/SigPad'
import VrContratCard from '@/components/mission/VrContratCard'
import ActionScreen, { type OutcomeKey, type PriseEnCharge } from '@/components/cloture/ActionScreen'
import CloseScreen from '@/components/cloture/CloseScreen'
import { CompleterAdresseTerminee } from '@/components/cloture/DestinationLivraison'
import { adresseComplete } from '@/lib/address-parts'
import {
  startForMission, updateForMission, endForMission,
  missionToLAState, isActiveMissionStatus,
} from '@/lib/native/liveActivity'
import { canUseMatthieu } from '@/lib/mecano/access'
import { cleanVin, isPlausibleVin } from '@/lib/mecano/vin'
import { useSourceLabel } from '@/lib/missions/source-tags-client'
import AddressSuggestions from '@/components/AddressSuggestions'
import MamieJosiane, { etapeJosiane } from '@/components/mission/MamieJosiane'
import { useEspaceChauffeur } from '@/components/theme/EspaceChauffeur'
import BarreEtapes from '@/components/chauffeur/BarreEtapes'
import PourToi from '@/components/chauffeur/PourToi'
import MissionReussie from '@/components/chauffeur/MissionReussie'
import PinInput from '@/components/ui/PinInput'
import { matchDepot } from '@/lib/parc/relivraison-zone'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)

// ─── Types ────────────────────────────────────────────────────────────────────
type NavApp = 'gmaps' | 'waze' | 'apple'
type Screen = 'main' | 'photos' | 'decharge' | 'sig' | 'encaissement' | 'close' | 'add-stop' | 'modify-addr' | 'onsite-chooser'

interface Stop {
  id: string; type: string; label: string; address: string
  lat: number | null; lng: number | null; arrived_at: string | null; on_way_at?: string | null; sort_order: number
}
interface Mission {
  id: string; status: string; mission_type?: string
  siabis_couvert_requested_at?: string | null; siabis_couvert_decided_at?: string | null; siabis_couvert_decision?: string | null   // demande couvert → dispatch (20/09/2026)
  snc_dpr_requested_at?: string | null; snc_dpr_decided_at?: string | null; snc_dpr_decision?: string | null   // SNC client parti → validation dispatch par code (26/10/2026)
  address_change?: { new_address?: string; new_name?: string | null; old_address?: string | null; decided_at?: string | null } | null   // adresse modifiée par l'assistance (05/10/2026)
  incident_type?: string                                       // 'relivraison' = REL
  parent_mission_id?: string | null                            // si REL, lien vers la mission parente parc
  key_location?: string | null; saisie_key_hook?: string | null // emplacement clé (hérité du parc pour une REL)
  saisie_motif_code?: string | null   // 'SAISIE_JUDICIAIRE' → choix J / LABO à la mise en parc
  client_name?: string; client_phone?: string; client_address?: string | null; client_email?: string | null; billed_to_id?: number | null
  billed_to_name?: string; source?: string; dossier_number?: string; external_id?: string
  vehicle_brand?: string; vehicle_model?: string; vehicle_plate?: string; vehicle_vin?: string
  incident_address?: string; incident_city?: string; incident_lat?: number; incident_lng?: number
  // Autoroute : BK + sens de circulation saisis par le dispatcher quand
  // l adresse contient une autoroute. Olivier 2026-06-05.
  incident_borne_km?: string | null
  incident_sens?:     string | null
  incident_description?: string; remarks_general?: string
  // Particularites/warnings choisies par le dispatcher a la creation
  // (ex: Complexe, Vehicule electrique, Cle absente, etc.). INFO CRITIQUE
  // pour le chauffeur : doit etre tres visible.
  warnings?: string[] | null
  // Infos transmises par le dispatch lors de la creation, a afficher
  // au chauffeur. Olivier 2026-05-26.
  vehicle_class?: 'car' | 'moto' | string | null
  distance_km?: number | null
  duration_min?: number | null
  snc_scenario?: 'dsp' | 'rem_client' | 'rem_depot' | 'rem_direct' | string | null
  snc_requires_balisage?: boolean | null
  snc_remorque?: boolean | null
  police_blocked?: boolean | null
  remarks_billing?: string | null
  // Transport / rapatriement (Olivier 21/09/2026) : gabarit choisi par le bureau.
  transport_vehicle_category?: string | null
  destination_address?: string; destination_name?: string; destination_lat?: number; destination_lng?: number; redelivery_address?: string
  destination_borne_km?: string | null
  destination_sens?:     string | null
  intervention_date?: string; received_at?: string
  accepted_at?: string; on_way_at?: string; on_site_at?: string
  loaded_at?: string
  completed_at?: string; parked_at?: string; delivering_at?: string
  amount_guaranteed?: number; amount_currency?: string; amount_to_collect?: number
  payment_collected_at?: string | null; payment_mode?: string | null; payment_amount?: number | null
  park_stage_name?: string; extra_addresses?: Stop[]; driver_photos?: string[]
  photo_categories_covered?: string[]  // categories du wizard photos couvertes (persiste en BDD, multi-device)
  // Workflow encaisser-avant-creer (Olivier 2026-06-01).
  // true : mission creee en draft, en attente du paiement complet avant
  // declenchement des hooks externes (TowSoft/Helpdesk/email).
  awaiting_payment?: boolean | null
}
interface VrLoc { id: string; name: string; address: string; lat: number | null; lng: number | null; is_default?: boolean }
interface Props { mission: Mission; currentUserId?: string; userRole?: string; isReadOnly?: boolean; navApp?: NavApp; defaultParcZone?: string | null; encaissementChauffeur?: boolean; paiementApp?: boolean; consigneSource?: { fr: string; sq: string | null; horaires: HorairesDepot | null } | null; flux2?: boolean; onsiteV2?: boolean; parentClosingNote?: string | null; parentPanne?: string | null; parentPhotos?: string[]; relKey?: { location: string | null; hook: string | null } | null; reportClient?: string | null; josiane?: boolean; garageAgree?: 'a_choisir' | 'choisi' | null; obdDiag?: boolean }

// Photos prises à l'ENLÈVEMENT (mission parente), en lecture seule sur une
// relivraison : le chauffeur voit l'état du véhicule tel qu'il a été chargé et
// n'ajoute que les photos de sa relivraison. Olivier 28/09/2026.
function ParentPhotosStrip({ urls, className = '' }: { urls: string[]; className?: string }) {
  const [open, setOpen] = useState(false)
  const [zoom, setZoom] = useState<string | null>(null)
  if (!urls.length) return null
  const shown = open ? urls : urls.slice(0, 6)
  return (
    <div className={`bg-surface border rounded-2xl px-4 py-3 ${className}`}>
      <div className="flex items-center gap-3">
        <span className="text-2xl flex-shrink-0">📷</span>
        <div className="min-w-0 flex-1">
          <p className="text-ink-muted text-[11px] font-bold uppercase tracking-wide"><T k="parent_photos.title" /></p>
          <p className="text-ink text-sm font-semibold leading-snug mt-0.5"><T k="parent_photos.count" params={{ n: urls.length }} /></p>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 mt-3">
        {shown.map((u, i) => (
          <button key={i} type="button" onClick={() => setZoom(u)} className="relative aspect-square rounded-xl overflow-hidden bg-surface-2">
            <img src={u} alt="" loading="lazy" className="w-full h-full object-cover" />
          </button>
        ))}
      </div>
      {urls.length > 6 && (
        <button type="button" onClick={() => setOpen(o => !o)} className="mt-2 text-sm font-semibold text-ink-muted underline">
          {open ? <T k="parent_photos.less" /> : <T k="parent_photos.more" params={{ n: urls.length - 6 }} />}
        </button>
      )}
      {zoom && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col">
          <div className="flex justify-end p-4 pt-12"><button type="button" onClick={() => setZoom(null)} className="w-10 h-10 rounded-full bg-white/15 text-white text-xl">✕</button></div>
          <div className="flex-1 flex items-center justify-center px-2 pb-8"><img src={zoom} alt="" className="max-w-full max-h-full object-contain" /></div>
        </div>
      )}
    </div>
  )
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
// Olivier 2026-06-18 : null-safe. Le defaut `= ''` ne couvre QUE undefined ;
// si le dispatcher n'a pas saisi de plaque, vehicle_plate vaut null -> plate(null)
// faisait `null.replace(...)` -> crash client "Application error" a l'arrivee.
const plate = (v?: string | null) => (v || '').replace(/[-.\s]/g, '').toUpperCase()
// REM ou Transport (les 2 impliquent un transport vehicule). Insensible casse,
// gere les variants REM/REMORQUAGE/rem/remorquage.
const isREM = (t: string | null | undefined = '') => {
  const n = (t ?? '').toLowerCase().trim()
  return ['rem', 'remorquage', 'transport'].includes(n)
}
// REL = mission de relivraison (vehicule en parc -> client). Detect via :
//  1. mission_type = 'relivraison' / 'REL' : REL creee manuellement par le
//     dispatcher dans NewMissionClient (normalisee par normalizeMissionType
//     -> 'relivraison' en BDD).
//  2. incident_type = 'relivraison'         : conventions Kaze (Olivier 2026-05-20).
//  3. parent_mission_id non null            : REL auto-creee par
//     createRelivraisonMission depuis une mission parc.
// C est techniquement proche d une REM mais avec un workflow legerement
// adapte (skip "Sur place", on demarre du parc charge).
const isRELMission = (m: Mission) => {
  const mt = (m.mission_type || '').toLowerCase().trim()
  // Une fiche enfant n'est une relivraison QUE si son type ne dit pas le contraire :
  // le chaînage Touring rattache aussi une 2e intervention (REM après DSP clôturé)
  // à la 1re — HL617PH, 20/09/2026 : Franck voyait « véhicule déjà en parc ».
  const explicitOther = ['remorquage', 'rem', 'depannage', 'dsp', 'reparation_place', 'transport', 'trajet_vide', 'rem+rel'].includes(mt)
  return mt === 'relivraison' || mt === 'rel'
      || m.incident_type === 'relivraison'
      || (!!m.parent_mission_id && !explicitOther)
}
// Olivier 2026-06-16 : capture GPS au moment d'un pointage (lieu de pointage
// sur la carte trajet dispatch). STRICTEMENT non bloquant : cap ~2s, renvoie
// null sur le moindre échec/refus/timeout → le pointage part quand même.
async function captureGeo(): Promise<{ lat: number; lng: number } | null> {
  try {
    return await Promise.race([
      (async (): Promise<{ lat: number; lng: number } | null> => {
        try {
          const { Capacitor } = await import('@capacitor/core')
          if (Capacitor.isNativePlatform()) {
            const { Geolocation } = await import('@capacitor/geolocation')
            const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: false, timeout: 1800 })
            return { lat: pos.coords.latitude, lng: pos.coords.longitude }
          }
        } catch { /* fallback web */ }
        if (typeof navigator === 'undefined' || !navigator.geolocation) return null
        return await new Promise(resolve => {
          navigator.geolocation.getCurrentPosition(
            p  => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
            () => resolve(null),
            { enableHighAccuracy: false, maximumAge: 30_000, timeout: 1800 }
          )
        })
      })(),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 2000)),
    ])
  } catch { return null }
}

/** Distance en mètres entre deux points GPS (haversine). */
function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, toRad = (d: number) => d * Math.PI / 180
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng)
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

// Actions de pointage pour lesquelles on enregistre le lieu GPS.
const GEO_POINTAGE_ACTIONS = new Set([
  'accept', 'on_way', 'on_site', 'load_vehicle', 'park', 'completed',
  'start_delivery', 'complete_delivery',
])

const TYPE_BADGE: Record<string, [string, string]> = {
  DSP: ['DSP', 'bg-brand'], REM: ['REM', 'bg-blue-600'], DPR: ['DPR', 'bg-ink-faint'],
  REL: ['REL', 'bg-purple-600'],
  depannage: ['DSP', 'bg-brand'], remorquage: ['REM', 'bg-blue-600'],
  reparation_place: ['DSP', 'bg-brand'], transport: ['REM', 'bg-blue-600'],
}
// [label fallback FR, classe Tailwind bg, cle i18n optionnelle]
const STATUS_BADGE: Record<string, [string, string, string?]> = {
  assigned:    ['À accepter',  'bg-blue-600',   'mission_list.status_to_accept'],
  accepted:    ['Acceptée',    'bg-indigo-600', 'mission_list.status_accepted'],
  in_progress: ['En cours',    'bg-orange-500', 'mission_list.status_in_progress'],
  parked:      ['En dépôt',    'bg-amber-600',  'mission_detail.status_parked'],
  delivering:  ['En livraison','bg-teal-600'],
  completed:   ['Terminée',    'bg-green-600',  'mission_list.status_completed'],
}
const STOP_COLORS: Record<string, string> = {
  client: '#7c3aed', vr: '#0f766e', dest: '#2563eb', depot: '#d97706', custom: '#64748b',
}

// Motifs de DPR (Déplacement Pour Rien) typés.
// "Autre" requiert un texte libre. Stocké dans closing_data.dpr_motif côté API.
const DPR_MOTIFS = [
  { id: 'vehicule_absent',   icon: '🚫', label: 'Véhicule absent / introuvable' },
  { id: 'refus_proprio',     icon: '🙅', label: 'Propriétaire refuse l\'intervention' },
  { id: 'acces_impossible',  icon: '🚧', label: 'Accès impossible (terrain privé, fourrière)' },
  { id: 'deja_deplace',      icon: '🚗', label: 'Véhicule déjà dépanné / déplacé' },
  { id: 'deja_au_garage',    icon: '🏁', label: 'Véhicule déjà au garage' },   // Olivier 13/11/2026
  { id: 'pas_de_panne',      icon: '✅', label: 'Pas de panne constatée' },
  { id: 'annulation_client', icon: '📞', label: 'Demande d\'annulation client' },
  // Refus À DESTINATION (véhicule déjà chargé, revient en parc) — Olivier 2026-07-09
  { id: 'garage_refuse',     icon: '🙅', label: 'Garage a refusé le véhicule' },
  { id: 'garage_ferme',      icon: '🔒', label: 'Garage fermé' },
  { id: 'autre',             icon: '✍️', label: 'Autre' },
] as const

// Motifs proposés quand le refus a lieu À DESTINATION (véhicule chargé → parc).
const DEST_REFUSAL_MOTIF_IDS = ['garage_refuse', 'garage_ferme', 'autre']
type DprMotifId = typeof DPR_MOTIFS[number]['id']

// ─── Autoroute : BK + sens (saisis par le dispatcher, doivent etre TRES
//     visibles cote chauffeur — sinon il arrive a la mauvaise borne ou dans
//     le mauvais sens). Bandeau jaune. Olivier 2026-06-05.
function HighwayInfo({ bk, sens }: { bk?: string | null; sens?: string | null }) {
  const hasBk   = !!bk   && String(bk).trim().length   > 0
  const hasSens = !!sens && String(sens).trim().length > 0
  if (!hasBk && !hasSens) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-xs font-semibold">
      <span>🛣️</span>
      {hasBk && <span>BK {bk}</span>}
      {hasBk && hasSens && <span className="opacity-50">·</span>}
      {hasSens && <span>{sens}</span>}
    </div>
  )
}

// ─── Stepper visuel : étapes du workflow chauffeur ────────────────────────────
// 3 variantes :
//   DSP : Accepter → En route → Sur place → Clôture (4)
//   REM : Accepter → En route → Sur place → Chargé → Destination → Clôture (6)
//   REL : Accepter → En route → Chargé → Destination → Clôture (5)
//         (skip Sur place, on demarre du parc directement charge)
function Stepper({ status, onSite, loaded, isRem, isRel }: {
  status: string; onSite: boolean; loaded: boolean; isRem: boolean; isRel?: boolean
}) {
  const labels = isRel
    ? ['Accepter', 'En route', 'Chargé', 'Destination', 'Clôture']
    : isRem
      ? ['Accepter', 'En route', 'Sur place', 'Chargé', 'Destination', 'Clôture']
      : ['Accepter', 'En route', 'Sur place', 'Clôture']

  // 'to_invoice' = mission terminee cote chauffeur (en attente facturation).
  // Pour les checks d'UI chauffeur, on le traite comme 'completed'.
  const done = status === 'completed' || status === 'to_invoice'

  const step = isRel
    ? (
        status === 'assigned'                                    ? 0 :
        status === 'accepted'                                    ? 1 :
        (status === 'in_progress' && !loaded)                    ? 2 :  // En route / chargement au parc
        (loaded && !done && status !== 'parked')                  ? 3 : // En cours de livraison
        done || status === 'parked'                               ? 4 : 0
      )
    : isRem
      ? (
          status === 'assigned'                                    ? 0 :
          status === 'accepted'                                    ? 1 :
          (status === 'in_progress' && !onSite)                    ? 2 :
          (onSite && !loaded && status !== 'delivering')           ? 3 :
          (status === 'delivering' || (loaded && !done && status !== 'parked')) ? 4 :
          (done || status === 'parked')                            ? 5 : 0
        )
      : (
          status === 'assigned'                                    ? 0 :
          status === 'accepted'                                    ? 1 :
          (status === 'in_progress' && !onSite)                    ? 2 :
          onSite                                                   ? 3 :
          done                                                     ? 4 : 0
        )

  return (
    <div className="flex items-center gap-1 mt-3">
      {labels.map((label, i) => {
        const done    = i < step
        const current = i === step
        return (
          <div key={i} className="flex-1 flex items-center gap-1">
            <div className={`flex-1 flex flex-col items-center gap-1 ${current ? 'opacity-100' : done ? 'opacity-90' : 'opacity-40'}`}>
              <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${
                done    ? 'bg-green-600 text-ink' :
                current ? 'bg-brand text-white ring-2 ring-brand/40' :
                          'bg-surface-hover text-ink-muted'
              }`}>
                {done ? '✓' : i + 1}
              </div>
              <p className={`text-[9px] font-medium leading-tight text-center ${
                current ? 'text-ink' : done ? 'text-green-400' : 'text-ink-muted'
              }`}>{label}</p>
            </div>
            {i < labels.length - 1 && (
              <div className={`h-0.5 flex-shrink-0 w-2 -mt-3 ${done ? 'bg-green-600' : 'bg-surface-hover'}`} />
            )}
          </div>
        )
      })}
    </div>
  )
}

// ─── SigPad ───────────────────────────────────────────────────────────────────
// Pad de signature : pointer events (touch + souris + stylet), fond blanc
// fixe (papier), trait noir fixe (encre). Independant du theme dark/light.

// ─── AddrInput ────────────────────────────────────────────────────────────────
// Suggestions Google en gros boutons sous le champ, pas le widget Autocomplete (iPhone : sa liste réagit mal au
// toucher — Olivier 01/12/2026, Fred Bovy). Taper efface la position ; toucher une suggestion la pose.
function AddrInput({ value, onChange, onPick, placeholder }: {
  value: string; onChange: (v: string) => void
  onPick: (addr: string, lat: number, lng: number) => void; placeholder?: string
}) {
  const [choisi, setChoisi] = useState(false)
  return (
    <div className="space-y-2">
      <input value={value} onChange={e => { setChoisi(false); onChange(e.target.value) }} placeholder={placeholder || 'Adresse ou établissement…'}
        className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none placeholder:text-ink-faint" />
      {!choisi && value.trim().length >= 4 && (
        <AddressSuggestions text={value} gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
          onPick={a => { setChoisi(true); onChange(a.label); onPick(a.label, a.lat, a.lng) }} />
      )}
    </div>
  )
}

// ─── VehSheet ─────────────────────────────────────────────────────────────────
function VehSheet({ m, onSave, onClose, isNative }: {
  m:        Mission
  // odooId : véhicule Odoo sélectionné dans la liste proposée (lien direct).
  // createNew : aucun ne correspond → créer un nouveau véhicule dans Odoo.
  // hint : ce que le chauffeur avait tapé quand il a dû choisir « Autre » (pour le bureau).
  onSave:   (p: string, b: string, mo: string, v: string, odooId: number | null, createNew: boolean, hint: string | null) => void
  onClose:  () => void
  isNative: boolean
}) {
  const { t } = useT()
  const [p, setP]   = useState(plate(m.vehicle_plate))
  const [b, setB]   = useState(m.vehicle_brand || '')
  const [mo, setMo] = useState(m.vehicle_model || '')
  const [v, setV]   = useState(m.vehicle_vin || '')
  const [scan, setScan] = useState<'plate' | 'vin' | null>(null)
  const [lookupOpen, setLookupOpen] = useState(false)

  // Olivier 08/09/2026 : marque/modèle = liste (au-dessus du clavier), plus de
  // texte libre ; hors liste → « Autre », le bureau créera le véhicule.
  const [brands, setBrands]   = useState<CatalogItem[]>([])
  const [models, setModels]   = useState<CatalogItem[]>([])
  const [brandId, setBrandId] = useState<number | null>(null)
  const [pick, setPick]       = useState<'brand' | 'model' | null>(null)
  const [loadingCat, setLoadingCat] = useState(false)
  const [hints, setHints]     = useState<string[]>([])
  useEffect(() => {
    setLoadingCat(true)
    fetch('/api/vehicles?type=brands').then(r => r.json()).then(d => {
      const list: CatalogItem[] = Array.isArray(d) ? d : []
      setBrands(list)
      const cur = list.find(x => x.name.trim().toLowerCase() === (m.vehicle_brand || '').trim().toLowerCase())
      if (cur) setBrandId(cur.id)
    }).catch(() => {}).finally(() => setLoadingCat(false))
  }, [m.vehicle_brand])
  useEffect(() => {
    if (!brandId) { setModels([]); return }
    setLoadingCat(true)
    fetch(`/api/vehicles?type=models&brandId=${brandId}`).then(r => r.json()).then(d => setModels(Array.isArray(d) ? d : [])).catch(() => setModels([])).finally(() => setLoadingCat(false))
  }, [brandId])
  const noteTyped = (what: string, typed: string) => { if (typed) setHints(h => [...h, `${what} tapé par le chauffeur : ${typed}`]) }

  // Modif détectée vs valeurs initiales → on ne touche à Odoo QUE si modif.
  const isModified =
    plate(p) !== plate(m.vehicle_plate || '') ||
    b  !== (m.vehicle_brand || '') ||
    mo !== (m.vehicle_model || '') ||
    v  !== (m.vehicle_vin   || '')

  const handleSave = () => {
    // Pas de modif → comportement actuel (on ne fait rien côté Odoo).
    if (!isModified) { onClose(); return }
    // Modif → on lance la recherche Odoo (proposition des véhicules trouvés).
    // VehiclePlateLookup résout seul : 1 match exact → onSelect, 0 → onCreateNew,
    // plusieurs → affiche la liste au chauffeur.
    setLookupOpen(true)
  }

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
      <div className="bg-surface w-full rounded-t-3xl p-6 space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between"><h2 className="text-ink font-semibold text-lg">Modifier le véhicule</h2><button onClick={onClose} className="text-ink-muted text-2xl">×</button></div>

        {/* Plaque : input + bouton scan (app native uniquement) */}
        <div>
          <p className="text-ink-muted text-xs mb-1.5">Plaque</p>
          <div className="flex gap-2">
            <input value={p} onChange={e => setP(e.target.value)}
              className="flex-1 bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none" />
            {isNative && (
              <button type="button" onClick={() => setScan('plate')}
                className="px-3 py-3 bg-brand/10 text-brand rounded-xl text-sm font-medium flex items-center gap-1.5">
                📷 Scan
              </button>
            )}
          </div>
        </div>

        <div><p className="text-ink-muted text-xs mb-1.5">{t('vehicle_picker.brand')}</p>
          <button type="button" onClick={() => setPick('brand')}
            className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-sm text-left flex items-center justify-between">
            <span className={b ? 'text-ink' : 'text-ink-faint'}>{b || t('vehicle_picker.pick_brand')}</span><span className="text-ink-faint">▼</span>
          </button></div>

        <div><p className="text-ink-muted text-xs mb-1.5">{t('vehicle_picker.model')}</p>
          <button type="button" onClick={() => setPick('model')} disabled={!b}
            className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-sm text-left flex items-center justify-between disabled:opacity-40">
            <span className={mo ? 'text-ink' : 'text-ink-faint'}>{mo || t('vehicle_picker.pick_model')}</span><span className="text-ink-faint">▼</span>
          </button></div>
        {(isOther(b) || isOther(mo)) && <p className="text-amber-700 text-xs">{t('vehicle_picker.other_hint')}</p>}

        {/* VIN : input + bouton scan */}
        <div>
          <p className="text-ink-muted text-xs mb-1.5">VIN (optionnel)</p>
          <div className="flex gap-2">
            <input value={v} onChange={e => setV(e.target.value)}
              className="flex-1 bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none font-mono" />
            {isNative && (
              <button type="button" onClick={() => setScan('vin')}
                className="px-3 py-3 bg-brand/10 text-brand rounded-xl text-sm font-medium flex items-center gap-1.5">
                📷 Scan
              </button>
            )}
          </div>
        </div>

        <div className="flex gap-3 pt-1">
          <button onClick={onClose} className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">Annuler</button>
          <button onClick={handleSave} className="flex-1 py-3 bg-brand text-white font-semibold rounded-2xl text-sm">Enregistrer</button>
        </div>
      </div>

      {/* Recherche Odoo par plaque (déclenchée à l'enregistrement si modif) :
          propose les véhicules trouvés, lie l'existant ou crée le nouveau.
          On conserve les valeurs saisies par le chauffeur (sa correction). */}
      <VehiclePlateLookup
        plate={plate(p)}
        open={lookupOpen}
        onSelect={(veh: VehicleMatch) => { setLookupOpen(false); onSave(plate(p), b, mo, v, veh.id, false, hints.join(' · ') || null) }}
        onCreateNew={() => { setLookupOpen(false); onSave(plate(p), b, mo, v, null, true, hints.join(' · ') || null) }}
        onCancel={() => setLookupOpen(false)}
      />

      <BrandModelPicker open={pick === 'brand'} title={t('vehicle_picker.pick_brand')} items={brands} loading={loadingCat}
        onPick={x => { setB(x.name); setBrandId(x.id); setMo(''); setPick(null) }}
        onOther={typed => { const o = brands.find(x => x.name.trim().toLowerCase() === 'autre'); setB(OTHER_NAME); setBrandId(o?.id ?? null); setMo(OTHER_NAME); noteTyped('Marque', typed); setPick(null) }}
        onClose={() => setPick(null)} />
      <BrandModelPicker open={pick === 'model'} title={`${b} — ${t('vehicle_picker.pick_model')}`} items={models} loading={loadingCat}
        onPick={x => { setMo(x.name); setPick(null) }}
        onOther={typed => { setMo(OTHER_NAME); noteTyped('Modèle', typed); setPick(null) }}
        onClose={() => setPick(null)} />

      {scan && (
        <OcrScanModal
          mode={scan}
          current={scan === 'plate' ? p : v}
          onPick={txt => {
            if (scan === 'plate') setP(plate(txt))
            else                  setV(txt)
          }}
          onClose={() => setScan(null)}
        />
      )}
    </div>
  )
}

// ─── NavModal ─────────────────────────────────────────────────────────────────
function NavModal({ onPick }: { onPick: (a: NavApp) => void }) {
  return (
    <div className="fixed inset-0 bg-black/80 z-50 flex items-end">
      <div className="bg-surface w-full rounded-t-3xl p-6 space-y-2">
        <p className="text-ink font-semibold text-base mb-4">App de navigation</p>
        {([['gmaps', '🗺️', 'Google Maps'], ['waze', '🧭', 'Waze'], ['apple', '📍', 'Plans']] as [NavApp, string, string][]).map(([id, ic, lb]) => (
          <button key={id} onClick={() => onPick(id)} className="w-full flex items-center gap-4 px-4 py-3.5 bg-surface border border rounded-2xl">
            <span className="text-2xl">{ic}</span><span className="text-ink font-medium">{lb}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

// ─── AddrActionModal — tap adresse ────────────────────────────────────────────
function AddrActionModal({ title, address, onNavigate, onModify, onClose }: {
  title: string; address: string; onNavigate: () => void; onModify?: () => void; onClose: () => void
}) {
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
      <div className="bg-surface w-full rounded-t-3xl p-6 space-y-3" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-start">
          <div><p className="text-ink-muted text-xs">{title}</p><p className="text-ink font-medium text-sm mt-0.5">{address}</p></div>
          <button onClick={onClose} className="text-ink-muted text-2xl ml-4">×</button>
        </div>
        <button onClick={onNavigate} className="w-full py-3.5 bg-blue-600 text-ink font-semibold rounded-2xl text-sm">🗺️ Naviguer</button>
        {onModify && (
          <button onClick={onModify} className="w-full py-3.5 bg-surface-hover text-ink-secondary font-medium rounded-2xl text-sm">✏️ Modifier l'adresse</button>
        )}
      </div>
    </div>
  )
}

// ─── Screen wrapper ───────────────────────────────────────────────────────────
function ScreenWrap({ title, sub, back, children }: { title: string; sub?: string; back: () => void; children: React.ReactNode }) {
  return (
    <div data-screen-wrap className="fixed inset-0 bg-surface z-40 flex flex-col">
      <div className="bg-surface border-b border px-4 pt-12 pb-4 flex-shrink-0">
        <div className="flex items-center gap-3">
          <button onClick={back} className="w-9 h-9 flex items-center justify-center bg-surface-hover rounded-xl text-ink">←</button>
          <div className="flex-1 min-w-0"><p className="text-ink font-semibold truncate">{title}</p>
            {sub && <p className="text-ink-muted text-xs truncate">{sub}</p>}</div>
          {/* Bouton « Aide » (Sam / Sonic) déposé ici : en haut, il ne cache aucun bouton. */}
          <div id="sam-aide-slot" className="flex-shrink-0" />
        </div>
      </div>
      {children}
    </div>
  )
}

// ─── Briefing audio : un seul bouton qui lit l essentiel de la mission ─────
// (type + adresse + vehicule + montant + alertes). Utile pour conduite,
// gants, ou chauffeur non-lecteur.

function BriefingTtsButton({ mission }: { mission: Mission }) {
  const parts: string[] = []
  const typeLabel = useSourceLabel(mission.source, 'tts') || mission.source || 'Mission'
  parts.push(`Mission ${typeLabel}.`)
  const addr = [mission.incident_address, mission.incident_city].filter(Boolean).join(', ')
  if (addr) parts.push(`Adresse : ${addr}.`)
  if (mission.destination_address) parts.push(`Destination : ${mission.destination_address}.`)
  const veh = [mission.vehicle_brand, mission.vehicle_model].filter(Boolean).join(' ')
  if (veh || mission.vehicle_plate) {
    parts.push(`Véhicule : ${veh}${mission.vehicle_plate ? `, plaque ${mission.vehicle_plate.toUpperCase()}` : ''}.`)
  }
  if (mission.amount_to_collect && mission.amount_to_collect > 0) {
    parts.push(`Montant à encaisser : ${mission.amount_to_collect} euros.`)
  }
  if (Array.isArray(mission.warnings) && mission.warnings.length > 0) {
    parts.push(`Particularités : ${mission.warnings.join(', ')}.`)
  }
  if (mission.incident_description) parts.push(`Description : ${mission.incident_description}.`)

  const briefing = parts.join(' ')

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-2xl p-3 flex items-center gap-3">
      <TtsButton text={briefing} size="lg" />
      <div className="flex-1 text-left">
        <p className="text-blue-900 text-sm font-semibold leading-tight">Écouter le briefing</p>
        <p className="text-blue-700 text-xs">Type, adresse, véhicule, montant, particularités</p>
      </div>
    </div>
  )
}

// ─── Composant principal ──────────────────────────────────────────────────────
export default function DriverClient({ mission: init, currentUserId, userRole, isReadOnly = false, navApp: initNav, defaultParcZone = null, encaissementChauffeur = false, paiementApp = false, consigneSource = null, flux2 = false, onsiteV2 = false, parentClosingNote = null, parentPanne = null, parentPhotos = [], relKey = null, reportClient = null, josiane = false, garageAgree: garageAgreeInit = null, obdDiag = false }: Props) {
  const canMatthieu = canUseMatthieu(userRole, currentUserId)
  const router = useRouter()
  const { t, lang } = useT()   // traductions FR/albanais pour les messages d'erreur (strings)
  // Destination Touring « réseau agréé » : garage choisi dans la liste Touring (Olivier 29/10/2026).
  const [garageAgree, setGarageAgree] = useState(garageAgreeInit)
  const [diagOpen, setDiagOpen] = useState(false)
  const [garagePicker, setGaragePicker] = useState(false)
  // Lien « Ouvrir la liste des garages » de Sam (…?garages=1) : la liste s'ouvre directement (Olivier 10/11/2026).
  useEffect(() => {
    const u = new URL(window.location.href)
    if (u.searchParams.get('garages') !== '1') return
    u.searchParams.delete('garages')
    window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash)
    if (garageAgreeInit === 'a_choisir' && !isReadOnly) setGaragePicker(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const matSq = lang === 'sq'
  const MAT = matSq ? {
    tileTitle: 'Një pyetje për këtë automjet? Pyet mekanikun.',
    hello: 'Tung, jam Matthieu 👋 Bëj pyetjen tënde për këtë automjet.',
    q: ['Si ta hap këtë automjet të kyçur?', 'Defektet e shpeshta te ky model?', 'Pikat e lidhjes / mënyra e rimorkimit?', 'Ndërprerja e tensionit të lartë (elektrik/hibrid)?'],
    ph: 'Pyetja jote…', thinking: 'Matthieu po mendon…', photoReady: 'Fotoja gati — bëj pyetjen ose dërgo.', open: 'hap',
    yearPh: 'Viti (opsional)', vinPh: 'VIN / shasia (opsional)', vinHint: 'Viti dhe VIN ndihmojnë Matthieun të gjejë gjeneratën e saktë.',
  } : {
    tileTitle: 'Une question sur ce véhicule ? Demande au mécano.',
    hello: 'Salut, c\'est Matthieu 👋 Pose ta question sur ce véhicule.',
    q: ['Comment ouvrir ce véhicule verrouillé ?', 'Pannes fréquentes sur ce modèle ?', 'Points d\'ancrage / mode remorquage ?', 'Coupure haute tension (électrique/hybride) ?'],
    ph: 'Ta question…', thinking: 'Matthieu réfléchit…', photoReady: 'Photo prête — pose ta question ou envoie.', open: 'ouvrir',
    yearPh: 'Année (option.)', vinPh: 'VIN / châssis (option.)', vinHint: 'Année et VIN aident Matthieu à viser la bonne génération.',
  }

  const [M, setM]               = useState<Mission>(init)
  // Pointages faits sans réseau, pas encore partis : la fiche les montre déjà comme faits (28/10/2026).
  useEffect(() => { setM(m => etatAvecAttente(m as any)) }, [])
  const [screen, setScreen]     = useState<Screen>('main')
  // Écran exact transmis à Sam par le bouton Aide (Olivier 03/10/2026).
  useEffect(() => {
    const names: Record<string, string> = { main: 'fiche', sig: 'signature', encaissement: 'encaissement', 'add-stop': 'ajout d’un arrêt', 'modify-addr': 'modification d’adresse', close: 'clôture' }
    ;(window as any).__samEcran = `Fiche mission #${(init as any).mission_number ?? ''} · écran ${names[screen] || screen} · statut ${init.status}`
    return () => { (window as any).__samEcran = undefined }
  }, [screen])   // eslint-disable-line react-hooks/exhaustive-deps
  // ── FLUX 2 — clôture unifiée « Action ». Entièrement gaté par la prop `flux2`
  //    (testeur ET assistance ouverte). Faux ⇒ pas un seul de ces écrans ne
  //    s'affiche et tout le flux historique ci-dessous reste inchangé.
  const [f2Screen, setF2Screen] = useState<'none' | 'action' | 'close'>('none')
  const [f2Outcome, setF2Outcome] = useState<OutcomeKey | null>(null)
  const [f2Prise, setF2Prise]     = useState<PriseEnCharge>(
    init.source === 'sia_couvert' ? 'sia_couvert' : init.source === 'police_snc' ? 'police_snc' : 'standard')
  // Balisage : « Non » par défaut (Olivier 2026-08-12). Il entre dans le tarif
  // Siabis, donc chaque changement repart aussitôt au serveur, qui recalcule
  // amount_to_collect — sinon le montant présenté au client serait faux.
  const [f2Balisage, setF2Balisage] = useState<boolean>(!!(init as any).snc_requires_balisage)
  const [f2Dpr, setF2Dpr]         = useState<{ code: string; label: string }[]>([])
  // Memorise l ecran d origine avant d entrer dans 'photos' pour pouvoir y
  // retourner apres save/retour. Sans ca, on revenait toujours sur 'main'
  // meme si on venait de 'close'.
  const [photosFrom, setPhotosFrom] = useState<Screen>('main')
  const goPhotos = (from: Screen = 'main') => { setPhotosFrom(from); setScreen('photos') }
  // Alertes fermeture garage (règles dynamiques depuis /admin/garage-closures).
  const garageNotice = useGarageClosure()
  const [loading, setLoading]   = useState(false)
  // Message du client (espace client, Olivier 10/10/2026) : affiché à l'acceptation, le chauffeur confirme l'avoir lu.
  const [msgClient, setMsgClient] = useState<null | 'accept' | 'lire'>(null)
  const [encaisserAutrement, setEncaisserAutrement] = useState(false)
  // Consigne du garage (Olivier 10/10/2026) : rien pour un dépannage sur place ou dans le créneau de dépôt du
  // garage ; dès que la mission est un remorquage hors créneau (soir, week-end, férié), alerte à confirmer.
  // Mamie Josiane (blague, Olivier 15/10/2026) : une apparition par nouvelle étape franchie, mémorisée par
  // mission dans le téléphone (le rechargement après chaque pointage ne la fait pas revenir deux fois).
  const [josianeStep, setJosianeStep] = useState<number | null>(null)
  const josianeVue = (n: number) => {
    if (!josiane || isReadOnly) return
    const k = `vd_josiane_${init.id}`
    let deja = 0
    try { deja = Number(localStorage.getItem(k) || 0) } catch { /* stockage indisponible */ }
    if (n <= deja) return
    try { localStorage.setItem(k, String(n)) } catch { /* idem */ }
    setJosianeStep(n)
  }
  const [horloge, setHorloge] = useState(() => Date.now())
  const [derogOuvert, setDerogOuvert] = useState(false)
  const [derogNom, setDerogNom] = useState('')
  const [derogEnvoi, setDerogEnvoi] = useState(false)
  useEffect(() => {
    if (!consigneSource?.horaires) return
    const t = setInterval(() => setHorloge(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [consigneSource])
  const [err, setErr]           = useState('')
  const [navApp, setNavApp]     = useState<NavApp>(initNav || 'gmaps')
  // Olivier 08/09/2026 (mission de Franck) : une fiche sans coordonnées (Kaze en
  // donne une fois sur deux) envoyait un texte à Waze, qui ne trouvait rien. On
  // géocode dans le navigateur juste avant d'ouvrir la navigation, on garde les
  // coordonnées sur la fiche, et l'app de navigation reçoit un point précis.
  const navTo = async (app: NavApp, lat: number | null | undefined, lng: number | null | undefined, addr: string | null | undefined, fieldRaw?: string) => {
    const field = fieldRaw === 'incident' || fieldRaw === 'destination' || fieldRaw === 'redelivery' ? fieldRaw : undefined   // stops : pas de colonne à persister
    if ((lat == null || lng == null) && addr && process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY) {
      try {
        const r = await Promise.race([verifyAddressViaPlaces(addr, process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY), new Promise<null>(res => setTimeout(() => res(null), 4000))])
        if (r) {
          lat = r.lat; lng = r.lng
          if (field) {
            const body = { [`${field}_lat`]: r.lat, [`${field}_lng`]: r.lng }
            fetch(`/api/missions/${M.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {})
            setM(m => ({ ...m, ...body } as any))
          }
        }
      } catch { /* on ouvre avec le texte nettoyé */ }
    }
    openNavigation(app, lat, lng, addr)
  }
  const [showNav, setShowNav]   = useState(false)
  // Copilote au départ (Olivier 19/10/2026) : « En route » puis chargement → Sam / Sonic propose le GPS.
  const [copilote, setCopilote] = useState<null | 'on_way' | 'dest'>(null)
  const [truckSkip, setTruckSkip] = useState(false)   // aucun camion configuré : on ne bloque pas
  useEffect(() => {
    try {
      const k = `vd_copilote_${init.id}`
      if (sessionStorage.getItem(k) === 'dest') { sessionStorage.removeItem(k); setCopilote('dest') }
    } catch { /* stockage indisponible */ }
  }, [init.id])
  const [showVeh, setShowVeh]   = useState(false)
  const [showGrid, setShowGrid] = useState(false)
  // Petit mot d'accueil à l'acceptation d'une mission — du décor, rien de plus.
  const [boutade, setBoutade] = useState<string | null>(null)
  // La boutade est demandée AVANT le reload de page (accept) puis stockée en
  // sessionStorage ; on l'affiche ici au montage suivant (sinon le reload la tue).
  useEffect(() => {
    try {
      const k = `vd_boutade_pending_${init.id}`
      const t = sessionStorage.getItem(k)
      if (t) { setBoutade(t); sessionStorage.removeItem(k) }
    } catch { /* sessionStorage indisponible */ }
  }, [init.id])
  const [showPark, setShowPark] = useState(false)
  const [dischFrom, setDischFrom] = useState<Screen>('main')
  const [addrModal, setAddrModal] = useState<{ title: string; address: string; lat?: number; lng?: number; field?: string } | null>(null)

  // Modify address
  const [modField, setModField] = useState('')
  const [modVal, setModVal] = useState('')
  const [modLat, setModLat] = useState<number|null>(null); const [modLng, setModLng] = useState<number|null>(null)

  // Draft
  const DKEY = `vd4_${M.id}`
  const getDraft = () => { try { return JSON.parse(localStorage.getItem(DKEY) || '{}') } catch { return {} } }
  const saveDraft = (u: object) => { try { localStorage.setItem(DKEY, JSON.stringify({ ...getDraft(), ...u })) } catch {} }
  const clearDraft = () => { try { localStorage.removeItem(DKEY) } catch {} }

  // Collected data
  const [photos, setPhotos]       = useState<File[]>([])
  const [photoUrls, setPhotoUrls] = useState<string[]>([])
  const [previews, setPreviews]   = useState<string[]>([])
  // Refs pour l'upload photo « offline-first » (voir bgFlush) — évite les
  // closures périmées dans les timers/retries. Olivier 2026-07-25.
  const photosRef    = useRef<File[]>([]);   photosRef.current    = photos
  const photoUrlsRef = useRef<string[]>([]); photoUrlsRef.current = photoUrls
  const bgBusyRef    = useRef(false)
  // Photos non envoyées gardées sur le téléphone, dans le stockage des gros fichiers (lib/photos/attente.ts) —
  // 0AGB096, 28/11/2026 : l'ancienne copie (petit stockage, ≈ 5 Mo) échouait en silence dès la première photo et la
  // page rechargée après « Véhicule chargé » les perdait. `gardePhotosRef` = dernière sauvegarde en cours : on l'attend
  // avant tout rechargement de la page.
  const PHOTOS_FILE = `mission:${M.id}`
  const gardePhotosRef = useRef<Promise<void>>(Promise.resolve())
  const photosPretesRef = useRef(false)
  const reduitesRef = useRef(new WeakMap<File, Blob>())
  const [photosNonGardees, setPhotosNonGardees] = useState(false)
  /** Recharge la page APRÈS avoir gardé les photos pas encore envoyées (jamais de perte au rechargement). */
  const recharger = (href?: string) => {
    gardePhotosRef.current.catch(() => {}).finally(() => { if (href) window.location.href = href; else recharger() })
  }
  const [sig, setSig]             = useState<string>('')
  const [disch, setDisch]         = useState<DischargeEntry[]>([])
  const [paid, setPaid]           = useState(false)
  // Appel Prive : flag local pour signaler que le client n a pas pu payer
  // sur place (revele le bandeau "Mise en parc Transit"). Toggle par bouton
  // dans le bandeau Appel Prive. Pas persiste en BDD (info ephemere).
  const [paymentImpossible, setPaymentImpossible] = useState(false)
  // Montant calcule via estimate-price (utilise par le bandeau Appel Prive
  // quand requiredAmount=0 pour montrer le tarif applique : forfait
  // negocie OU fallback police_accident, en HT et TVAC).
  const [estimatedAmount, setEstimatedAmount] = useState<{ htva: number; tvac: number } | null>(null)
  // Etat reel persiste : DB > state local (le state local sert de quick-feedback
  // pendant les 3s avant redirect retour depuis /encaissement)
  const hasAnyPayment   = paid || !!M.payment_collected_at
  // 'unpaid' = mode "A facturer" → considere comme resolu (le bureau facturera)
  const isToInvoice     = hasAnyPayment && M.payment_mode === 'unpaid'
  // Montant a afficher : SOMME de tous les encaissements lies a la mission
  const paidAmount      = M.payment_amount != null ? M.payment_amount : M.amount_to_collect
  // Paiement complet : pas de montant a encaisser, OU mode "A facturer", OU somme >= total prevu
  const requiredAmount  = M.amount_to_collect || 0
  const paymentComplete = requiredAmount <= 0
    || isToInvoice
    || (hasAnyPayment && (M.payment_amount ?? 0) + 0.001 >= requiredAmount)  // +0.001 = tolerance arrondi
  // paidEffective = encaisse ET complet (utilise pour les annotations "Payee" / "Facture a envoyer")
  const paidEffective   = hasAnyPayment && paymentComplete
  // Paiement partiel : au moins un encaissement mais total insuffisant
  const partiallyPaid   = hasAnyPayment && !paymentComplete

  // Olivier 2026-07-09 : Siabis NON COUVERT en direct (DSP / REM client — le
  // client paie sur place) → encaissement OBLIGATOIRE avant clôture directe.
  // REM vers dépôt = facultatif (le client règle au bureau). On NE remet PAS
  // awaiting_payment (sinon la mission repartirait sur SncMissionFiche) :
  // on bloque seulement la clôture directe (Terminer / Arrivé à destination),
  // pas la mise en parc. amount_to_collect n'est > 0 que pour le non couvert
  // hors dépôt (couvert = null, dépôt = null), donc le garde-fou ne touche
  // que les cas voulus.
  const isSiabisMission = M.source === 'police_snc' || M.source === 'sia_couvert'
  // Dépannage PRIVÉ : « il faut que le chauffeur encaisse » (Olivier 2026-08-21).
  // Le client paie sur place comme un Siabis non couvert ; le montant vient du
  // dispatch, encodé sur la fiche ou communiqué au chauffeur par téléphone. Le
  // garde-fou ne se déclenche donc que s'il y a un montant à encaisser.
  //
  // GARAGE (`garage`, `garage_*`) : jamais d'encaissement — « pour garage on
  // facture au garage directement ». Ces sources ne portent pas de montant à
  // encaisser, donc rien ici ne leur en réclame.
  // Clients des garages sans assistance (tag « encaissement_chauffeur ») : même règle que le privé.
  const isPrive = M.source === 'prive' || encaissementChauffeur
  // Mal garée « déplacement payé » (trajet à vide) : le propriétaire paie sur place.
  const isMgDeplacement = M.source === 'police_mg' && M.mission_type === 'trajet_vide'
  const sncPaymentDue =
    (isSiabisMission || isPrive || isMgDeplacement)
    // Dépôt : payé au bureau, SAUF plaque étrangère (le dépôt est le stop final). Olivier 17/10/2026.
    && (M.snc_scenario !== 'rem_depot' || sncDepotEstFinal(M.vehicle_plate))
    && requiredAmount > 0
    && !paymentComplete

  // Privé SANS montant : le dispatch ne l'a pas encodé. Le chauffeur peut l'avoir
  // reçu par téléphone — on ALERTE sans bloquer, et on lui ouvre la saisie du
  // montant plutôt que de le laisser clôturer une course impayée.
  const privePasDeMontant = isPrive && requiredAmount <= 0 && !paymentComplete
    && (M as any).amount_to_collect_manual !== true

  // Anomalie : SNC NON COUVERT (police_snc) avec un scénario à encaissement
  // (dsp / rem_client / rem_direct) mais AUCUN montant calculé (coords incident
  // manquantes, tarif KO…, typiquement une mission convertie depuis Touring).
  // On l'affiche en PERMANENCE pour que le chauffeur n'aille pas clôturer impayé
  // sans le savoir → il prévient le dispatch qui fixe le montant. Olivier 2026-07-13.
  const sncAmountUnresolved =
    M.source === 'police_snc'
    && ['dsp', 'rem_client', 'rem_direct'].includes(M.snc_scenario || '')
    && requiredAmount <= 0
    // ⚠️ …SAUF si quelqu'un l'a fixé exprès. Olivier a mis 0 € via « Montant
    // communiqué » et l'app criait quand même « montant non calculé » : un
    // avertissement qui se trompe est pire que pas d'avertissement.
    && (M as any).amount_to_collect_manual !== true

  // ── Pourquoi le montant ne se calcule pas ─────────────────────────────────
  // « On ne peut pas risquer d'avoir une mission dont le calcul ne peut pas se
  // faire avant la fin de l'intervention » (Olivier 2026-08-13). Le tarif Siabis
  // se calcule sur des COORDONNÉES : sans elles, pas de montant, et on s'en
  // aperçoit quand le client est déjà parti. On dit donc tout de suite ce qui
  // manque, en clair, avec le bouton pour le corriger — pas un message générique.
  const sncNeedsDest = String(M.mission_type || '').toLowerCase().includes('remorquage')
    || ['rem_client', 'rem_direct'].includes(M.snc_scenario || '')
  const sncBlockers: { text: string; action?: () => void; cta?: string }[] = []
  // Refonte flux sur place (onsiteV2) : on ne réclame PAS de destination/montant
  // tant que le chauffeur n'a pas choisi de scénario (avant, le bandeau rouge
  // « montant impossible » s'affichait dès l'ouverture de la fiche). 2026-08-20.
  if (M.source === 'police_snc' && !paidEffective && requiredAmount <= 0 && (!onsiteV2 || !!M.snc_scenario)) {
    if (M.incident_lat == null || M.incident_lng == null) {
      sncBlockers.push({
        text: "le lieu d'intervention n'a pas de position GPS (adresse tapée à la main, sans choisir la suggestion Google)",
        cta:  "📍 Réencoder le lieu d'intervention",
        action: () => { setModField('incident'); setModVal(M.incident_address || ''); setModLat(null); setModLng(null); setScreen('modify-addr') },
      })
    }
    if (sncNeedsDest && (M.destination_lat == null || M.destination_lng == null)) {
      sncBlockers.push({
        text: M.destination_address
          ? "l'adresse de destination n'a pas de position GPS"
          : "l'adresse de destination n'est pas encore encodée",
        cta:  '🏁 Encoder la destination',
        action: () => { setModField('destination'); setModVal(M.destination_address || ''); setModLat(null); setModLng(null); setScreen('modify-addr') },
      })
    }
  }

  // ── Dérogation paiement (5-tap caché sur banderole rouge) ──────────────────
  // UX : pas de bouton visible (briefing vocal a l equipe). 5 taps rapides
  // (< 2s entre chaque) sur la banderole "A encaisser" → modal s ouvre.
  // Feedback discret a partir du 3e tap (compteur "3/5").
  const [derogTapCount, setDerogTapCount] = useState(0)
  const [derogTapTimer, setDerogTapTimer] = useState<NodeJS.Timeout | null>(null)
  const [derogModalOpen, setDerogModalOpen] = useState(false)
  const [derogMotive, setDerogMotive] = useState('')
  const [derogSubmitting, setDerogSubmitting] = useState(false)
  const [derogPending, setDerogPending] = useState<{ id: string; motive: string; requested_at: string } | null>(null)
  // Modal "Reponse a votre derogation" : declenche par realtime quand le dispatcheur decide
  const [derogResult, setDerogResult] = useState<{
    decision: 'cancelled_amount' | 'adjusted' | 'refused'
    new_amount: number | null
    note: string | null
  } | null>(null)
  const [derogManageOpen, setDerogManageOpen] = useState(false)
  const handleDerogTap = () => {
    const next = derogTapCount + 1
    setDerogTapCount(next)
    if (derogTapTimer) clearTimeout(derogTapTimer)
    if (next >= 5) {
      setDerogTapCount(0)
      // Si une demande existe deja : modal de gestion (modifier / annuler / nouveau)
      if (derogPending) {
        setDerogManageOpen(true)
      } else {
        setDerogModalOpen(true)
      }
      return
    }
    setDerogTapTimer(setTimeout(() => setDerogTapCount(0), 2000))
  }
  const cancelDerogation = async () => {
    if (!derogPending) return
    setDerogSubmitting(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}/payment-derogation`, { method: 'DELETE' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setDerogPending(null)
      setDerogManageOpen(false)
    } catch (e: any) {
      setErr(e.message || 'Erreur')
    } finally {
      setDerogSubmitting(false)
    }
  }

  // ── Set amount_to_collect (geste 5-taps cache sur Dossier) ──────────────────
  // Cas inverse de la derogation : mission envoyee SANS montant a encaisser mais
  // qui s avere finalement payante sur place. Le chauffeur ajoute le montant.
  const [setAmtTapCount, setSetAmtTapCount] = useState(0)
  const [setAmtTapTimer, setSetAmtTapTimer] = useState<NodeJS.Timeout | null>(null)
  const [setAmtModalOpen, setSetAmtModalOpen] = useState(false)
  const [setAmtValue, setSetAmtValue] = useState('')
  const [setAmtSubmitting, setSetAmtSubmitting] = useState(false)
  // Contrôle « montant sous le prévu » : demande le code du chauffeur.
  const [setAmtPinMode, setSetAmtPinMode] = useState(false)   // true = on affiche le champ code
  const [setAmtPin, setSetAmtPin] = useState('')
  const [setAmtNoPin, setSetAmtNoPin] = useState(false)       // le chauffeur n'a pas de code → renvoyer vers /profil
  const handleSetAmtTap = () => {
    const next = setAmtTapCount + 1
    setSetAmtTapCount(next)
    if (setAmtTapTimer) clearTimeout(setAmtTapTimer)
    if (next >= 5) {
      setSetAmtTapCount(0)
      setSetAmtValue(String(M.amount_to_collect || ''))
      setSetAmtPinMode(false); setSetAmtPin(''); setSetAmtNoPin(false); setErr('')
      setSetAmtModalOpen(true)
      return
    }
    setSetAmtTapTimer(setTimeout(() => setSetAmtTapCount(0), 2000))
  }
  /** Ouverture DIRECTE du modal montant — sans le geste caché : sur un privé sans
   *  montant, le chauffeur doit pouvoir entrer celui que le dispatch lui a donné
   *  au téléphone, et un geste secret ne s'apprend pas au bord de la route. */
  const openSetAmount = () => {
    setSetAmtValue(String(M.amount_to_collect || ''))
    setSetAmtPinMode(false); setSetAmtPin(''); setSetAmtNoPin(false); setErr('')
    setSetAmtModalOpen(true)
  }
  const expectedTvac = estimatedAmount?.tvac || 0
  const submitSetAmount = async () => {
    const n = parseFloat(setAmtValue)
    if (Number.isNaN(n) || n < 0) { setErr('Montant invalide'); return }
    setSetAmtSubmitting(true); setErr('')
    try {
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: M.id, action: 'set_amount_to_collect', amount: n,
          expected_tvac: expectedTvac || undefined,
          pin: setAmtPinMode && setAmtPin ? setAmtPin : undefined,
        }),
      })
      const j = await r.json()
      if (!r.ok) {
        // Montant sous le prévu → le serveur exige le code du chauffeur.
        if (j.code === 'pin_required' || j.code === 'pin_invalid') { setSetAmtPinMode(true); setSetAmtNoPin(false); setErr(j.code === 'pin_invalid' ? 'Code incorrect, réessaie.' : ''); return }
        if (j.code === 'no_pin')       { setSetAmtNoPin(true); setSetAmtPinMode(false); setErr(''); return }
        throw new Error(j.error || 'Erreur')
      }
      setSetAmtModalOpen(false)
      setSetAmtValue(''); setSetAmtPin(''); setSetAmtPinMode(false); setSetAmtNoPin(false)
      recharger()
    } catch (e: any) {
      setErr(e.message || 'Erreur')
    } finally {
      setSetAmtSubmitting(false)
    }
  }
  // « Encaisser le montant manquant » : on remonte le montant au prévu et on soumet.
  const collectFullExpected = () => { if (expectedTvac > 0) { setSetAmtValue(expectedTvac.toFixed(2)); setSetAmtPinMode(false); setSetAmtPin(''); setErr('') } }

  // ── « La tête à Matthieu » — assistant mécano ──────────────────────────────
  const [matOpen, setMatOpen]   = useState(false)
  const [matMsgs, setMatMsgs]   = useState<{ role: 'user' | 'assistant'; content: string; attachments?: { title: string; url: string; section?: string }[] }[]>([])
  const [matInput, setMatInput] = useState('')
  const [matYear, setMatYear]   = useState('')
  // VIN prérempli depuis la fiche mission si l'assistance l'a fourni ET qu'il est
  // structurellement réel (17 car., pas un VIN factice) → pris en compte direct.
  const [matVin, setMatVin]     = useState(() => isPlausibleVin(init.vehicle_vin) ? cleanVin(init.vehicle_vin) : '')
  const [matBusy, setMatBusy]   = useState(false)
  const [matImg, setMatImg]     = useState<{ data: string; media_type: string } | null>(null)
  const matFileRef = useRef<HTMLInputElement>(null)
  const attachMatPhoto = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => { const s = String(reader.result || ''); const c = s.split(',')[1]; if (c) setMatImg({ data: c, media_type: file.type || 'image/jpeg' }) }
    reader.readAsDataURL(file)
  }
  const [matLoaded, setMatLoaded] = useState(false)
  const openMatthieu = async () => {
    setMatOpen(true)
    if (matLoaded) return
    setMatLoaded(true)
    try {
      const r = await fetch(`/api/mecano/chat?mission_id=${M.id}`, { cache: 'no-store' })
      const j = await r.json()
      if (Array.isArray(j.messages) && j.messages.length) setMatMsgs(j.messages)
    } catch { /* silencieux */ }
  }
  const askMatthieu = async (q: string) => {
    const question = q.trim()
    if ((!question && !matImg) || matBusy) return
    const label = question + (matImg ? (question ? ' ' : '') + '📷 [photo jointe]' : '')
    const next = [...matMsgs, { role: 'user' as const, content: label }]
    setMatMsgs(next); setMatInput('')
    const imgs = matImg ? [matImg] : []
    setMatImg(null); setMatBusy(true)
    try {
      const r = await fetch('/api/mecano/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, year: matYear.trim(), vin: matVin.trim(), messages: next.map(m => ({ role: m.role, content: m.content })), images: imgs }),
      })
      const j = await r.json()
      setMatMsgs(m => [...m, { role: 'assistant', content: j.answer || j.error || 'Pas de réponse.', attachments: j.attachments }])
    } catch {
      setMatMsgs(m => [...m, { role: 'assistant', content: 'Réseau KO — réessaie.' }])
    } finally { setMatBusy(false) }
  }
  // Charge l etat de derogation pending au mount + refresh sur changement mission
  useEffect(() => {
    let cancelled = false
    fetch(`/api/missions/${M.id}/payment-derogation`)
      .then(r => r.json())
      .then(j => { if (!cancelled) setDerogPending(j.derogation || null) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [M.id, M.amount_to_collect])

  // Fetch estimation tarif (utilisee par bandeau Appel Prive quand pas de
  // montant pre-saisi : on affiche le total calcule HT + TVAC pour que le
  // chauffeur sache quel montant proposer au client). Best-effort, silent.
  useEffect(() => {
    let cancelled = false
    fetch(`/api/missions/${M.id}/price-estimate?calcul=oui`)
      .then(r => r.json())
      .then(j => {
        if (cancelled) return
        if (j?.ok && typeof j.total_eur === 'number' && j.total_eur > 0) {
          const htva = j.total_eur
          const tvac = Math.round(htva * 1.21 * 100) / 100
          setEstimatedAmount({ htva, tvac })
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [M.id])

  // Polling 5s en fallback du Realtime : si Realtime ne fire pas (config Supabase
  // douteuse, websocket flap), le chauffeur voit la decision en max 5s.
  useEffect(() => {
    if (!derogPending) return
    let cancelled = false
    const tick = async () => {
      try {
        const r = await fetch(`/api/missions/${M.id}/payment-derogation?latest=1`)
        const j = await r.json()
        if (cancelled) return
        if (j.derogation) {
          // Toujours pending → maj du motif si modifie ailleurs
          setDerogPending(j.derogation)
        } else if (j.recent_decided) {
          // Decision rendue → modal verdict
          setDerogPending(null)
          setDerogResult({
            decision:   j.recent_decided.status,
            new_amount: j.recent_decided.new_amount ?? null,
            note:       j.recent_decided.decision_note ?? null,
          })
        }
      } catch {}
    }
    const id = setInterval(tick, 5000)
    return () => { cancelled = true; clearInterval(id) }
  }, [derogPending?.id, M.id])
  const submitDerogation = async () => {
    const motive = derogMotive.trim()
    if (motive.length < 5) { setErr('Motif trop court'); return }
    setDerogSubmitting(true); setErr('')
    try {
      // Si une demande pending existe deja → PATCH (modifier le motif).
      // Sinon → POST (nouvelle demande).
      const method = derogPending ? 'PATCH' : 'POST'
      const r = await fetch(`/api/missions/${M.id}/payment-derogation`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motive }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setDerogModalOpen(false)
      setDerogMotive('')
      // Re-fetch immediat pour afficher l etat pending
      const r2 = await fetch(`/api/missions/${M.id}/payment-derogation`)
      const j2 = await r2.json()
      setDerogPending(j2.derogation || null)
    } catch (e: any) {
      setErr(e.message || 'Erreur')
    } finally {
      setDerogSubmitting(false)
    }
  }
  const [closeType, setCloseType] = useState<'dsp'|'rem'|'rel'|'dpr'|'park'>(() => (
    isRELMission(init) ? 'rel'
    : isREM(init.mission_type || '') ? 'rem'
    : 'dsp'
  ))
  const [parkDepot, setParkDepot] = useState<VrLoc | null>(null)
  const [closeNote, setCloseNote] = useState('')
  // Workflow specifique Police Accident : le chauffeur indique si le vehicule
  // est roulant + dans le bon sens. Si oui+oui -> zone A, sinon -> Transit.
  // L admin parc verra la zone suggeree au moment de l inventaire.
  const [isRollable,        setIsRollable]        = useState<boolean | null>(null)
  const [isRightDirection,  setIsRightDirection]  = useState<boolean | null>(null)
  // Override manuel de la zone (Saisie : J par defaut, mais le chauffeur peut
  // basculer en Transit s il n y a plus de place en J).
  const [parkZoneOverride,  setParkZoneOverride]  = useState<string | null>(null)
  // Saisie judiciaire : avant de parquer, le chauffeur choisit J ou LABO dans
  // un modal une touche. On mémorise le dépôt visé le temps du choix.
  const [judicialPrompt,    setJudicialPrompt]    = useState<VrLoc | null>(null)
  // Position au dépôt X alors que le chauffeur a choisi le dépôt Y (Olivier 11/12/2026) : il confirme lequel.
  const [depotEcart,        setDepotEcart]        = useState<null | { proche: VrLoc; choisi: VrLoc; vrArg: VrLoc; zone?: string; geo: { lat: number; lng: number }; distance: number }>(null)
  // Emplacement de la clé à la mise en parc (Olivier 2026-06-18).
  // Rien de coché d'office : le chauffeur DOIT choisir (Olivier 30/11/2026 : « il faut obliger le chauffeur à renseigner
  // la clé ») — avant, « Dans le véhicule » était présélectionné et la règle ne bloquait jamais.
  const [keyLocation,       setKeyLocation]       = useState<string>('')

  // Motif DPR (Deplacement Pour Rien)
  const [dprMotif,        setDprMotif]        = useState<DprMotifId | ''>('')
  const [dprMotifAutre,   setDprMotifAutre]   = useState('')
  /** Motif DPR déjà choisi dans le flux 2 — on ne le redemande pas. */
  const [f2DprMotif,      setF2DprMotif]      = useState<{ code: string; label: string } | null>(null)
  const [garageReopenDate, setGarageReopenDate] = useState('')   // garage fermé → réouverture
  const [showDprMotif,    setShowDprMotif]    = useState(false)
  const [showSncDpr,      setShowSncDpr]      = useState(false)   // SNC client parti → demande au dispatch (26/10/2026)
  const [sncDprNote,      setSncDprNote]      = useState('')
  const [dprFromRem,      setDprFromRem]      = useState(false)  // true si conversion depuis refus REM
  // true = refus À DESTINATION (véhicule chargé) → au lieu d'une clôture DPR,
  // on met le véhicule EN PARC en conservant le motif de refus. Olivier 2026-07-09.
  const [dprToPark,       setDprToPark]       = useState(false)

  // Signature destinataire (REM uniquement, optionnelle)
  const [destSig,         setDestSig]         = useState('')
  // Rapport client joint à la facture (EBAC, Centracar…) : signataire obligatoire.
  const [signerLast,  setSignerLast]  = useState<string>(((init as any).signer_last_name as string) || '')
  const [signerFirst, setSignerFirst] = useState<string>(((init as any).signer_first_name as string) || '')
  // Lieu de la signature : position du téléphone au moment où la personne signe.
  const [sigGeo, setSigGeo] = useState<{ lat: number; lng: number; place: string | null } | null>(null)
  const locateSignature = async (fallback?: { lat: number; lng: number } | null) => {
    const g = fallback || await captureGeo()
    if (!g) return null
    let place: string | null = null
    try {
      const gm = (window as any).google?.maps
      if (gm?.Geocoder) place = await new Promise<string | null>(res => {
        const t = setTimeout(() => res(null), 4000)
        new gm.Geocoder().geocode({ location: g }, (r: any[], st: string) => { clearTimeout(t); res(st === 'OK' && r?.[0]?.formatted_address ? r[0].formatted_address : null) })
      })
    } catch { /* adresse lisible facultative : on garde les coordonnées */ }
    const v = { lat: g.lat, lng: g.lng, place }
    setSigGeo(v); return v
  }
  const [showDestSigPad,  setShowDestSigPad]  = useState(false)
  const [mounted,   setMounted]   = useState(false)

  // Instructions chauffeur (pop-up séquentiels à l'acceptation). Olivier 2026-07-10.
  const [instrQueue, setInstrQueue] = useState<Array<{ id: string; text: string }>>([])
  const [instrIdx,   setInstrIdx]   = useState(0)
  const [instrAcking, setInstrAcking] = useState(false)

  // OCR plaque/VIN depuis les photos, à la clôture si un champ est vide. On lit
  // via Claude serveur (iOS+Android), le chauffeur CONFIRME/corrige. Olivier 2026-07-10.
  const [ocrModal, setOcrModal] = useState<null | {
    plate?: { value: string; img: string }
    vin?:   { value: string; img: string }
    plateFromVin?: boolean
  }>(null)
  const [ocrTried,   setOcrTried]   = useState(false)
  const [ocrPlateVal, setOcrPlateVal] = useState('')
  const [ocrVinVal,   setOcrVinVal]   = useState('')
  const [ocrSaving,  setOcrSaving]  = useState(false)

  // Traduction de la description d'incident (NL/EN/… → FR). Olivier 2026-07-10.
  const [descTranslated,  setDescTranslated]  = useState<string | null>(null)
  const [descTranslating, setDescTranslating] = useState(false)
  const [descShowTrans,   setDescShowTrans]   = useState(false)
  const translateDesc = async () => {
    if (descTranslating) return
    if (descTranslated) { setDescShowTrans(s => !s); return }  // déjà traduit → bascule
    setDescTranslating(true)
    try {
      const r = await fetch('/api/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: M.incident_description }),
      })
      const j = await r.json()
      if (j.ok) { setDescTranslated(j.translation || ''); setDescShowTrans(true) }
    } catch { /* silencieux */ }
    finally { setDescTranslating(false) }
  }

  // Monter côté client seulement
  useEffect(() => { setMounted(true) }, [])

  // Charge les instructions chauffeur et, si la mission a été acceptée, affiche
  // en pop-up celles NON encore accusées (acknowledged_at null). Le clic
  // « Accepter » recharge la page → au montage suivant (accepted_at posé) les
  // pop-ups apparaissent. Olivier 2026-07-10.
  useEffect(() => {
    if (isReadOnly || !M.accepted_at) return
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch(`/api/missions/${M.id}/driver-instructions`)
        const j = await r.json()
        if (cancelled || !j.ok) return
        const pending = (j.instructions || [])
          .filter((it: any) => !it.acknowledged_at)
          .map((it: any) => ({ id: it.id, text: it.text }))
        if (pending.length > 0) { setInstrQueue(pending); setInstrIdx(0) }
      } catch { /* silencieux */ }
    })()
    return () => { cancelled = true }
  }, [M.id, M.accepted_at, isReadOnly])

  // OK sur un pop-up : accuse (horodate) puis passe au suivant.
  const ackInstruction = async () => {
    const cur = instrQueue[instrIdx]
    if (!cur || instrAcking) return
    setInstrAcking(true)
    try {
      await fetch(`/api/missions/driver-instructions/${cur.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledge: true }),
      })
    } catch { /* on avance quand même : l'accusé se retentera si besoin */ }
    finally {
      setInstrAcking(false)
      setInstrIdx(i => i + 1)  // >= length → plus de pop-up → on entre dans la mission
    }
  }

  // À la clôture : si plaque ou VIN vide et qu'on a des photos → on OCR (serveur
  // Claude) et on propose au chauffeur de confirmer/corriger. Olivier 2026-07-10.
  useEffect(() => {
    if (screen !== 'close' || ocrTried || isReadOnly) return
    const plateEmpty = !plate(M.vehicle_plate)
    const vinEmpty   = !((M.vehicle_vin || '').trim())
    if (!plateEmpty && !vinEmpty) return
    const imgs = previews.filter(Boolean).slice(0, 6)
    if (imgs.length === 0) return
    setOcrTried(true)
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch(`/api/missions/${M.id}/ocr-vehicle`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ images: imgs }),
        })
        const j = await r.json()
        if (cancelled || !j.ok) return
        const cand: { plate?: any; vin?: any; plateFromVin?: boolean } = {}
        if (vinEmpty && j.vin)     cand.vin   = { value: j.vin.value,   img: imgs[j.vin.image - 1]   || imgs[0] }
        if (plateEmpty && j.plate) cand.plate = { value: j.plate.value, img: imgs[j.plate.image - 1] || imgs[0] }
        // Repli : aucune plaque détectée + immat vide + VIN connu → 5 derniers du châssis.
        const knownVin = j.vin?.value || (M.vehicle_vin || '').trim()
        if (plateEmpty && !cand.plate && knownVin.length >= 5) {
          cand.plate = { value: knownVin.slice(-5), img: cand.vin?.img || imgs[0] }
          cand.plateFromVin = true
        }
        if (cand.plate || cand.vin) {
          setOcrVinVal(cand.vin?.value || '')
          setOcrPlateVal(cand.plate?.value || '')
          setOcrModal(cand)
        }
      } catch { /* silencieux : le chauffeur saisit à la main comme avant */ }
    })()
    return () => { cancelled = true }
  }, [screen, ocrTried, isReadOnly, M.id, M.vehicle_plate, M.vehicle_vin, previews])

  const saveOcrVehicle = async () => {
    if (ocrSaving) return
    setOcrSaving(true)
    try {
      const payload: any = { mission_id: M.id }
      if (ocrModal?.plate && ocrPlateVal.trim()) payload.vehicle_plate = ocrPlateVal.trim()
      if (ocrModal?.vin   && ocrVinVal.trim())   payload.vehicle_vin   = ocrVinVal.trim()
      if (payload.vehicle_plate || payload.vehicle_vin) {
        const r = await fetch('/api/missions/update-vehicle', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const j = await r.json().catch(() => ({}))
        if (r.ok && j.mission) setM(prev => ({ ...prev, ...j.mission }))
      }
      setOcrModal(null)
    } finally { setOcrSaving(false) }
  }

  // Charger le draft côté client — DB prioritaire sur localStorage
  const hydratedRef = useRef(false)
  useEffect(() => {
    // driver_photos vient de la DB (source of truth)
    const dbPhotos: string[] = Array.isArray((M as any).driver_photos) ? (M as any).driver_photos : []
    const d = getDraft()
    const uploaded = dbPhotos.length ? dbPhotos : (Array.isArray(d.photoUrls) ? d.photoUrls : [])
    // Photos capturées mais PAS encore envoyées (persistées en base64) : elles
    // survivent au kill/reboot de l'app + à un réseau coupé. On les restaure et
    // l'auto-upload (bgFlush) les enverra dès que possible. Olivier 2026-07-25.
    const pending: string[] = Array.isArray(d.pendingB64) ? d.pendingB64 : []
    if (uploaded.length || pending.length) {
      setPhotoUrls(uploaded)
      setPreviews([...uploaded, ...pending])
      if (pending.length) setPhotos(pending.map((b64, i) => dataUrlToFile(b64, `restored-${Date.now()}-${i}.jpg`)))
    }
    // Photos gardées dans le stockage durable (28/11/2026) : elles remplacent l'ancienne copie base64 si elles existent.
    ;(async () => {
      try {
        const { lister } = await import('@/lib/photos/attente')
        const gardees = await lister(PHOTOS_FILE)
        if (gardees.length) {
          const fichiers = gardees.map((g, i) => new File([g.blob], `garde-${g.at}-${i}.jpg`, { type: g.blob.type || 'image/jpeg' }))
          fichiers.forEach((f, i) => reduitesRef.current.set(f, gardees[i].blob))
          setPhotos(fichiers)
          setPreviews([...uploaded, ...fichiers.map(f => URL.createObjectURL(f))])
        }
      } catch { /* stockage indisponible : on garde la copie base64 éventuelle */ }
      finally { photosPretesRef.current = true; setPhotos(p => [...p]) }
    })()
    if (d.sig)   setSig(d.sig)
    if (d.disch) setDisch(Array.isArray(d.disch) ? d.disch : d.disch ? [d.disch] : [])
    // ⚠️ L'ÉCRAN AUSSI SE MÉMORISE (Olivier 2026-08-21). L'app peut être fermée
    // en pleine intervention — appel entrant, écran verrouillé, batterie vide.
    // Le chauffeur doit RETROUVER son écran, pas repartir de la fiche et refaire
    // le chemin. On ne restaure que les écrans « en cours » : jamais la clôture
    // finale, ni un écran devenu impossible entre-temps.
    const REPRISABLES = ['photos', 'encaissement', 'decharge', 'sig']
    if (d.screen && REPRISABLES.includes(d.screen)) setScreen(d.screen as Screen)
    hydratedRef.current = true
  }, [])

  // Mémorise l'écran courant : c'est lui qu'on retrouvera à la réouverture.
  useEffect(() => {
    if (!hydratedRef.current) return
    saveDraft({ screen })
  }, [screen])

  // Persiste en continu les photos NON envoyées (base64) dans le brouillon, pour
  // qu'elles ne soient jamais perdues (app tuée en arrière-plan pendant le trajet).
  // Garde : ne pas écrire avant la ré-hydratation (sinon on écraserait le draft).
  // 28/11/2026 : dans le stockage des gros fichiers, photos réduites (l'ancienne copie base64 dépassait la place).
  useEffect(() => {
    if (!photosPretesRef.current) return
    const lot = [...photos]
    gardePhotosRef.current = gardePhotosRef.current.catch(() => {}).then(async () => {
      const { remplacer, reduire } = await import('@/lib/photos/attente')
      const blobs: Blob[] = []
      for (const f of lot) {
        let b = reduitesRef.current.get(f)
        if (!b) { b = await reduire(f); reduitesRef.current.set(f, b) }
        blobs.push(b)
      }
      const ok = await remplacer(PHOTOS_FILE, blobs)
      setPhotosNonGardees(!ok && lot.length > 0)
      if (ok) saveDraft({ pendingB64: [] })   // l'ancienne copie n'est plus utile
    })
  }, [photos]) // eslint-disable-line

  // Décharge — flow type → champs dynamiques → signature
  const [dTypeKey, setDTypeKey] = useState<string>('')  // '' = ecran de selection
  const [dMotif, setDMotif] = useState(''); const [dName, setDName] = useState('')
  const [dSig, setDSig]     = useState(''); const [showDSig, setShowDSig] = useState(false)
  const [dPhotos, setDPhotos] = useState<string[]>([])  // urls (apres upload) ou data URLs (temp)
  const [dSchemas, setDSchemas] = useState<DamageSchemaUrls>({})
  const [showSchemaPad, setShowSchemaPad] = useState(false)
  // Catalogue de types : charge depuis l API + Realtime pour propagation immediate
  // des modifs admin. Fallback fige (DISCHARGE_TYPES) si API echoue.
  const [dTypes, setDTypes] = useState<DischargeType[]>(DISCHARGE_TYPES as DischargeType[])
  useEffect(() => {
    let cancelled = false
    const fetchTypes = () => {
      fetch('/api/decharges')
        .then(r => r.json())
        .then(j => { if (!cancelled && j.types) setDTypes(j.types) })
        .catch(() => {})
    }
    fetchTypes()
    // Realtime : INSERT/UPDATE/DELETE sur discharge_types → re-fetch
    const ch = sb.channel('discharge_types-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'discharge_types' }, () => fetchTypes())
      .subscribe()
    return () => { cancelled = true; sb.removeChannel(ch) }
  }, [])
  const getDischarge = (key: string): DischargeType | null =>
    dTypes.find(d => d.key === key) ?? getDischargeFallback(key)
  const resetDischargeForm = () => {
    setDTypeKey(''); setDMotif(''); setDName(''); setDSig(''); setDPhotos([]); setDSchemas({}); setShowDSig(false); setShowSchemaPad(false)
  }

  // Add stop
  const [newStopAddr, setNewStopAddr]   = useState('')
  const [newStopLat, setNewStopLat]     = useState<number|null>(null)
  const [newStopLng, setNewStopLng]     = useState<number|null>(null)
  const [newStopLabel, setNewStopLabel] = useState('')
  // editStopId null = mode creation, sinon id du stop a remplacer dans extra_addresses
  const [editStopId, setEditStopId]     = useState<string|null>(null)

  // VR locations
  const [vrLocs, setVrLocs] = useState<VrLoc[]>([])

  const photoRef = useRef<HTMLInputElement>(null)
  const totPh    = photos.length + photoUrls.length
  // Rapport client (tag de source rapport_facture) : 4 photos, signataire nommé,
  // signature, adresse de livraison si REM/REL. Pas pour un DPR. 29/09/2026.
  const reportNeeded = !!reportClient && ['dsp', 'rem', 'rel'].includes(closeType)
  const minPh = reportNeeded ? 4 : 3
  const reportMissing: string[] = reportNeeded ? ([
    totPh < 4 && t('close.report_m_photos', { n: totPh }),
    !sig && t('close.report_m_sig'),
    !signerLast.trim() && t('close.report_m_last'),
    !signerFirst.trim() && t('close.report_m_first'),
    (closeType === 'rem' || closeType === 'rel') && !M.destination_address && t('close.report_m_delivery'),
  ].filter(Boolean) as string[]) : []
  const mType    = M.mission_type || ''
  const rem      = isREM(mType)
  const rel      = isRELMission(M)         // REL = relivraison depuis le parc
  const onSite   = !!M.on_site_at
  // « Demander un VR » : missions REM Touring dont le contrat accorde un VR
  // (vr_proposed). Ouvert à TOUS les chauffeurs depuis le 22/09/2026 — il était
  // coincé derrière la bêta des écrans de clôture, et Fred Bovy ne l'avait donc
  // pas sur le 2HKJ698. La demande part chez Touring sans toucher au statut de la
  // mission : elle ne dépend pas du parcours de clôture.
  const canTouringVr   = (M as any).source_format === 'comex' && rem && (M as any).vr_proposed === true
  const [vrEnvoi, setVrEnvoi] = useState(false)
  // Écran supplémentaire Touring (vrai écran, source COMEX). Trois actions :
  //  • 'dsp'     : clôture de la fiche dépannage (fin 00) AVANT la clôture VD Soft
  //                (sortie bloquée) → ensuite écran de clôture VD Soft DSP.
  //  • 'dsp2rem' : DSP→REM — clôture fiche dépannage +REM (02) / +REM+VR (03) ; la
  //                jambe remorquage part au dispatch → on transforme la mission VD Soft.
  //  • 'vr'      : mission déjà REM, demande de VR (+VR pré-coché).
  //  • 'remclose': REM à l'arrivée destination avec action de suivi non clôturée →
  //                on clôture le seq actif chez Touring (écran pré-rempli) avant la
  //                clôture VD Soft.
  const loaded   = !!M.loaded_at || M.status === 'delivering' || M.status === 'parked'

  // Refonte flux sur place (onsiteV2) : dès que le chauffeur est SUR PLACE sur une
  // fiche Siabis sans scénario choisi, on ouvre l'écran PLEIN & BLOQUANT « Qu'est-ce
  // qu'on fait ? ». Piloté par un effet (pas par le bouton) → robuste aux reloads
  // de la page (l'état d'écran est reconstruit à chaque montage). 2026-08-20.
  // Verrou : une fois que le chauffeur a choisi un scénario sur l'écran bloquant,
  // on ne le renvoie plus dessus (sinon REM — qui passe par la saisie de
  // destination sur la fiche, sans scénario encore posé — rebondirait en boucle).
  // Réinitialisé au montage (donc l'écran revient après un reload si toujours
  // aucun scénario). 2026-08-20.
  const chooserPickedRef = useRef(false)
  useEffect(() => {
    if (onsiteV2 && onSite && !M.snc_scenario && !rel && !isReadOnly
        && !chooserPickedRef.current
        && (M.status === 'in_progress' || M.status === 'delivering')
        && (M.source === 'police_snc' || M.source === 'sia_couvert')
        && screen === 'main') {
      setScreen('onsite-chooser')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onsiteV2, onSite, M.snc_scenario, rel, isReadOnly, M.status, M.source, screen])

  // ── Geofence « Sur place ? » (suggestion) ──────────────────────────────────
  // Suggère de pointer « Sur place » dès que le chauffeur est à ~200 m de
  // l'incident. Non bloquant (il confirme d'un tap) → pas besoin d'attendre un
  // arrêt : le risque de faux positif est nul. 100 % GPS (gratuit). Olivier 2026-07-28.
  // Étendu le 28/10/2026 (Olivier, maquette validée) : un vrai écran « Il semblerait que tu arrives… » au lieu du
  // bandeau, et aussi à la destination (150 m) — même calcul, toujours confirmé par le chauffeur. Demandé une seule
  // fois par étape, même après un rechargement de la fiche.
  const [geoSuggest, setGeoSuggest] = useState<null | { kind: 'sur_place' | 'dest'; m: number }>(null)
  const geoKind: 'sur_place' | 'dest' | null =
    M.status === 'in_progress' && !onSite && !rel ? 'sur_place'
    : M.status === 'delivering' && !!M.loaded_at ? 'dest' : null
  useEffect(() => {
    const target = geoKind === 'sur_place'
      ? (M.incident_lat != null && M.incident_lng != null ? { lat: Number(M.incident_lat), lng: Number(M.incident_lng) } : null)
      : geoKind === 'dest'
        ? (M.destination_lat != null && M.destination_lng != null ? { lat: Number(M.destination_lat), lng: Number(M.destination_lng) } : null)
        : null
    if (!target || !geoKind) return
    const cle = `vd_arrivee_${M.id}_${geoKind}`
    try { if (sessionStorage.getItem(cle)) return } catch { /* stockage indisponible */ }
    const rayon = geoKind === 'sur_place' ? 200 : 150
    let cancelled = false
    const tick = async () => {
      const pos = await captureGeo()
      if (cancelled || !pos) return
      const d = distanceMeters(pos, target)
      // Destination : seulement si le bouton « Arrivé à destination » est à l'écran (sinon rien à confirmer).
      if (d <= rayon && (geoKind === 'sur_place' || document.getElementById('btn-arrivee-dest'))) {
        cancelled = true
        try { sessionStorage.setItem(cle, '1') } catch { /* rien */ }
        setGeoSuggest({ kind: geoKind, m: Math.max(10, Math.round(d / 10) * 10) })
      }
    }
    const iv = setInterval(tick, 20000)
    tick()
    return () => { cancelled = true; clearInterval(iv) }
  }, [geoKind, M.id, M.incident_lat, M.incident_lng, M.destination_lat, M.destination_lng])
  // Olivier 2026-06-03 : logging temporaire pour diagnostiquer la boucle.
  // JSON.stringify pour que les valeurs soient visibles en texte (sinon
  // la console affiche juste "Object" qu il faut cliquer pour expand).
  if (typeof window !== 'undefined') {
    console.log('[DriverClient]', JSON.stringify({
      st: M.status, mt: M.mission_type, src: M.source,
      snc: (M as any).snc_scenario,
      onSite_at: M.on_site_at, loaded_at: M.loaded_at, delivering_at: M.delivering_at,
      onSite, loaded, rem, rel,
      awaiting: M.awaiting_payment,
      paid: M.payment_amount, due: M.amount_to_collect,
      url: typeof window !== 'undefined' ? window.location.href : '',
    }))
  }
  const stops    = [...(M.extra_addresses || [])].sort((a, b) => a.sort_order - b.sort_order)
  // Si dest-final existe déjà dans stops, pas besoin d'ajouter __dest__
  const destFinalInStops = stops.find(s => s.id === 'dest-final')
  const allPoints = [
    ...stops,
    ...(!destFinalInStops && M.destination_address ? [{
      id: '__dest__', type: 'dest',
      label: `Destination${M.destination_name ? ` · ${M.destination_name}` : ''}`,
      // Olivier 2026-06-05 : avant lat/lng etaient hardcodes null -> bug
      // navigation app (l adresse n etait pas transferee dans Maps/Waze).
      address: M.destination_address,
      lat:     M.destination_lat ?? null,
      lng:     M.destination_lng ?? null,
      // Pas d'horodatage par étape : les pointages vivent sur la mission
      // (on_way_at / on_site_at / completed_at). Inventaire 07/09/2026.
      arrived_at: null as null,
      on_way_at:  null as null,
      sort_order: stops.length,
    }] : []),
  ]
  const movePoint = (from: number, to: number) => {
    if (to < 0 || to >= allPoints.length) return
    const pts = [...allPoints]
    const [removed] = pts.splice(from, 1)
    pts.splice(to, 0, removed)
    // Inclure la destination comme un vrai stop si elle a été réordonnée
    const newStops = pts.map((p, i) => ({
      id:         p.id === '__dest__' ? crypto.randomUUID() : p.id,
      type:       p.id === '__dest__' ? 'dest' : p.type,
      label:      p.label,
      address:    p.address,
      lat:        p.lat,
      lng:        p.lng,
      arrived_at: p.arrived_at,
      sort_order: i,
    }))
    // La nouvelle destination = dernier stop de type dest, sinon conserver l'ancienne
    const lastDest = [...newStops].reverse().find(s => s.type === 'dest')
    setM(prev => ({
      ...prev,
      extra_addresses: newStops,
      destination_address: lastDest?.address ?? prev.destination_address,
    }))
    apiSilent('update_stops', { stops: newStops })
  }
  // REL override : si c est une relivraison, on affiche le badge REL (violet)
  // plutot que REM (bleu), meme si techniquement c est mission_type='remorquage'.
  const [tbl, tbg] = rel ? TYPE_BADGE.REL : (TYPE_BADGE[mType] || ['AUT', 'bg-ink-faint'])
  const statusStr  = M.status === 'parked' ? 'En dépôt' : M.on_site_at ? 'Sur place'
    : M.on_way_at && M.status === 'in_progress' ? 'En route' : STATUS_BADGE[M.status]?.[0] || M.status
  const statusBg   = M.status === 'parked' ? 'bg-amber-600' : M.on_site_at ? 'bg-orange-500'
    : M.on_way_at && M.status === 'in_progress' ? 'bg-amber-500' : STATUS_BADGE[M.status]?.[1] || 'bg-ink-faint'
  const statusI18nKey = M.status === 'parked' ? 'mission_detail.status_parked'
    : M.on_site_at ? 'mission_detail.status_on_site'
    : M.on_way_at && M.status === 'in_progress' ? 'mission_detail.status_on_way'
    : STATUS_BADGE[M.status]?.[2] || null

  // Google Maps
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY; if (!key || document.getElementById('gm-v4')) return
    const s = document.createElement('script'); s.id = 'gm-v4'
    s.src = `https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places&region=BE&language=fr`
    document.head.appendChild(s)
  }, [])

  // VR locations
  useEffect(() => {
    // Liste des dépôts physiques où le chauffeur peut déposer un véhicule.
    // /api/depots = dépôts Verviers Dépannage (Pépinster par défaut, Aywaille, etc.).
    fetch('/api/depots').then(r => r.json()).then(d => setVrLocs(Array.isArray(d) ? d : [])).catch(() => {})
  }, [])

  // ⚠ Plus d'auto-accept : le chauffeur doit cliquer "Accepter la mission" en bas.
  // Ouvrir la fiche n'engage pas le chauffeur (il peut consulter avant de prendre).

  // Mission retiree au chauffeur (assigned_to passe a un autre user ou null)
  const [unassignedModal, setUnassignedModal] = useState(false)

  // Realtime subscription
  useEffect(() => {
    const ch = sb.channel(`mission-v4-${M.id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'incoming_missions', filter: `id=eq.${M.id}` },
        payload => {
          const next = payload.new as Partial<Mission> & { assigned_to?: string | null }
          // Si la mission est retiree (assigned_to change pour quelqu un d autre
          // ou devient null) le chauffeur doit etre prevenu et rebascule
          // sur la liste de ses missions.
          if (currentUserId && next.assigned_to !== undefined && next.assigned_to !== currentUserId) {
            setUnassignedModal(true)
            return
          }
          setM(prev => ({ ...prev, ...next }))
        })
      // Derogation : si le dispatcheur decide, le row passe de pending a une
      // decision. Le chauffeur voit une modal explicite avec le verdict + OK
      // qui force le reload pour repartir d un etat sain.
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_derogations', filter: `mission_id=eq.${M.id}` },
        (payload: any) => {
          const row = payload.new
          if (!row) return
          if (row.status === 'pending') {
            // Nouveau pending (cas rare : autre device meme chauffeur) → fetch
            fetch(`/api/missions/${M.id}/payment-derogation`)
              .then(r => r.json())
              .then(j => setDerogPending(j.derogation || null))
              .catch(() => {})
          } else {
            // Decision rendue → modal pour le chauffeur
            setDerogPending(null)
            setDerogResult({
              decision:   row.status,
              new_amount: row.new_amount ?? null,
              note:       row.decision_note ?? null,
            })
          }
        })
      .subscribe()
    return () => { sb.removeChannel(ch) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [M.id])

  useEffect(() => {
    if (isReadOnly || !(M as any).driver_message || (M as any).driver_message_ack_at) return
    if ((M as any).assigned_to === currentUserId && ['accepted', 'in_progress', 'delivering'].includes(M.status)) setMsgClient(c => c || 'lire')
  }, [M.status, (M as any).driver_message_ack_at]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── API statuts simples (avec reload) ───────────────────────────────────
  const api = async (action: string, extra: Record<string, any> = {}) => {
    console.log(`[api] CALL action=${action}`, { extra, currentStatus: M.status, currentLoaded: !!M.loaded_at })
    // Pointage déjà gardé sur le téléphone (pas de réseau) : il partira tout seul, ne pas le doubler.
    if (POINTAGES_DIFFERABLES.has(action) && dejaEnAttente(M.id, action)) return
    setLoading(true); setErr('')
    // La carte « verrouillée » de l'écran iPhone (démarrée à distance à l'attribution) ne peut pas être
    // fermée par le serveur (il n'a pas son jeton) : on la ferme ICI, sur le téléphone, avant l'acceptation ;
    // le serveur démarre ensuite la carte complète (15/10/2026 — cartes en double sur HB224LG).
    if (action === 'accept') {
      try { await Promise.race([endForMission(M.id, missionToLAState({ status: 'assigned', incident_city: (M as any).incident_city } as any)), new Promise(r => setTimeout(r, 1500))]) } catch { /* jamais bloquant */ }
    }
    const tPointage = new Date().toISOString()   // heure réelle, si le pointage doit attendre le réseau
    let geo: { lat: number; lng: number } | null = null
    try {
      // Lieu de pointage : on tente d'attacher la position GPS (non bloquant,
      // cap 2s) sauf si l'appelant a déjà fourni lat/lng.
      if (GEO_POINTAGE_ACTIONS.has(action) && (extra as any).lat == null) {
        geo = await captureGeo()
      }
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, action, ...(geo || {}), ...extra }),
      })
      const j = await r.json()
      console.log(`[api] RES action=${action} ok=${r.ok}`, { newStatus: j.mission?.status, newLoadedAt: j.mission?.loaded_at, newDeliveringAt: j.mission?.delivering_at })
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(j.mission)
      // Mission acceptée : un mot pour la route (Olivier 2026-08-13). Silencieux
      // si l'appel échoue, et jamais deux fois pour la même mission.
      // Réservé à Franck (Olivier 2026-08-13).
      //
      // Coupées le 04/09, RÉACTIVÉES le 05/09 mais réduites à deux vannes
      // préparées — une batterie, une crevaison — qui partent une seule fois
      // chacune. C'est la route qui décide et qui tient le compteur ; ici on se
      // contente de demander, et de ne rien afficher quand elle répond null.
      // Véhicule chargé → en route vers la destination : le copilote s'ouvre après le rechargement.
      if (action === 'load_vehicle' && j.mission?.status === 'delivering') { try { sessionStorage.setItem(`vd_copilote_${M.id}`, 'dest') } catch {} }
      const BOUTADES_ACTIVES = false   // arrêtée pour tout le monde (Olivier 03/10/2026)
      if (BOUTADES_ACTIVES && action === 'accept' && currentUserId === 'de9a37aa-41b5-4a56-894b-cc304f601d1a') {
        try {
          const seen = `vd_boutade_${M.id}`
          if (!localStorage.getItem(seen)) {
            localStorage.setItem(seen, '1')
            // ⚠️ La page se recharge juste après (window.location.href plus bas) →
            // on ATTEND la vanne et on la stocke en sessionStorage pour l'afficher
            // APRÈS le reload (sinon setBoutade est tué avant tout affichage).
            // Timeout court pour ne pas retarder l'accept si l'IA traîne.
            const d = await fetch(`/api/missions/${M.id}/boutade`, { cache: 'no-store', signal: AbortSignal.timeout(4000) })
              .then(x => x.json()).catch(() => null)
            if (d?.text) sessionStorage.setItem(`vd_boutade_pending_${M.id}`, String(d.text))
          }
        } catch { /* storage/API indisponible → tant pis */ }
      }
      // Olivier 2026-06-03 : preserve les searchParams existants (notamment
      // ?legacy=1 utilise par SNC/SC) pour eviter le re-bascule sur SncMissionFiche
      // apres chaque action (boucle infinie Vehicule charge ↔ Arrivee destination).
      {
        const __url = new URL(window.location.href)
        __url.searchParams.set('t', String(Date.now()))
        console.log(`[api] RELOAD URL=${__url.toString()}`)
        recharger(__url.toString())
      }
    } catch (e: any) {
      console.error(`[api] ERR action=${action}:`, e?.message || e)
      // Pas de réseau : un pointage simple attend sur le téléphone avec son heure réelle (Olivier 28/10/2026).
      if (POINTAGES_DIFFERABLES.has(action) && estErreurReseau(e)) {
        mettreEnAttente({ mission_id: M.id, action, extra: { ...(geo || {}), ...extra }, client_at: tPointage })
        setM(m => ({ ...m,
          ...(action === 'on_way' ? { status: 'in_progress', on_way_at: tPointage } : {}),
          ...(action === 'on_site' ? { status: 'in_progress', on_site_at: tPointage } : {}),
          ...(action === 'load_vehicle' ? { status: 'delivering', loaded_at: tPointage } : {}),
        } as any))
        return
      }
      setErr(e.message || 'Erreur')
    }
    finally { setLoading(false) }
  }

  // « En route » touché sur le tableau de bord chauffeur (Olivier 29/11/2026) : la fiche s'ouvre avec ?go=on_way et fait
  // exactement ce que fait son propre bouton « En route » (choix du GPS / copilote), une seule fois.
  const goOnWayFait = useRef(false)
  useEffect(() => {
    if (goOnWayFait.current || isReadOnly || M.status !== 'accepted') return
    const u = new URL(window.location.href)
    if (u.searchParams.get('go') !== 'on_way') return
    goOnWayFait.current = true
    u.searchParams.delete('go'); window.history.replaceState(null, '', u.toString())
    if (!rel && M.incident_address) setCopilote('on_way')
    else if (initNav) api('on_way')
    else setShowNav(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [M.status])

  // ── API silencieuse (sans reload — pour réordonnement) ───────────────────
  const apiSilent = async (action: string, extra = {}) => {
    try {
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, action, ...extra }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(j.mission)
      if (action === 'load_vehicle' && j.mission?.status === 'delivering') setCopilote('dest')
    } catch (e: any) { setErr(e.message || 'Erreur') }
  }

  // ── Live Activity iOS : mission active → Dynamic Island / écran verrouillé ──
  // Démarre l'activité quand la mission est active, la met à jour à chaque
  // changement d'étape, la termine à la clôture. No-op hors iOS natif.
  const laStartedRef = useRef(false)
  useEffect(() => {
    const laState = missionToLAState({
      status: M.status, on_site_at: M.on_site_at, loaded_at: M.loaded_at,
      mission_type: M.mission_type, incident_address: M.incident_address, incident_city: (M as any).incident_city,
      destination_address: M.destination_address, driver_eta_minutes: null,
    })
    // Pas encore acceptée = mission verrouillée (Olivier 14/10/2026) : l'activité démarre à
    // l'acceptation, avec le client et la plaque (ses attributs ne changent plus ensuite).
    if (isActiveMissionStatus(M.status) && M.status !== 'assigned') {
      if (!laStartedRef.current) {
        laStartedRef.current = true
        startForMission({
          missionId:     M.id,
          missionNumber: String((M as any).mission_number || (M as any).external_id || ''),
          vehicle:       [M.vehicle_brand, M.vehicle_model, M.vehicle_plate].filter(Boolean).join(' '),
          clientName:    M.client_name || '',
          clientPhone:   (M.client_phone || '').replace(/[^\d+]/g, ''),
          isRem:         rem,
        }, laState)
      } else {
        updateForMission(M.id, laState)
      }
    } else if (!isActiveMissionStatus(M.status)) {
      // Mission terminée ou annulée : on ferme la carte même si elle a été démarrée à distance (le serveur
      // ne sait pas toujours la fermer) — plus de carte fantôme sur l'écran verrouillé (15/10/2026).
      laStartedRef.current = false
      endForMission(M.id, laState)
    }
  }, [M.status, M.on_site_at, M.loaded_at]) // eslint-disable-line

  useEffect(() => {
    const n = etapeJosiane(M as any)
    if (n) josianeVue(n)
  }, [M.status, (M as any).accepted_at, (M as any).on_way_at, M.on_site_at, M.loaded_at]) // eslint-disable-line

  // Repli iOS 16 : un bouton de la Live Activity ouvre l'app avec ?la=<action> →
  // on exécute l'action automatiquement puis on nettoie l'URL.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const la = new URLSearchParams(window.location.search).get('la')
    if (!la || !['accept', 'on_site', 'load_vehicle'].includes(la)) return
    const url = new URL(window.location.href); url.searchParams.delete('la')
    window.history.replaceState({}, '', url.toString())
    api(la)
  }, []) // eslint-disable-line

  // Olivier 2026-06-02 PM : choix du scenario SNC depuis la fiche chauffeur.
  // Quand le dispatch reclassifie une mission en Siabis non couvert / couvert
  // (source = police_snc / sia_couvert), le chauffeur doit choisir DSP / REM
  // client / REM depot. Adapte aussi mission_type automatiquement :
  // dsp = depannage, rem_client/rem_depot = remorquage.
  //
  // Apres choix, on appelle /api/snc-preview-tarif pour calculer le tarif
  // SNC et PATCH amount_to_collect (sauf REM depot : pas d encaissement
  // immediat, le client passera au bureau).
  //
  // Pour REM client : la destination doit etre saisie AVANT (lat/lng), sinon
  // l API renvoie 400. On bloque le clic dans ce cas avec un message clair.
  // Détail du calcul, affiché sur l'écran d'encaissement : un chauffeur qui
  // annonce un montant doit pouvoir dire de quoi il est fait. « 237,60 € » sans
  // rien derrière, c'est indéfendable devant un client qui conteste.
  // Olivier 2026-08-21.
  const [tarifDetail, setTarifDetail] = useState<
    { lines: { name: string; qty: number; price_unit: number }[]; total_htva: number; total_tvac: number } | null>(null)
  const [sncSaving, setSncSaving]   = useState<string | null>(null)
  const [sncInfoMsg, setSncInfoMsg] = useState<string | null>(null)

  // Modal "adresse de destination" (DSP→REM, SNC/SC REM client & REM dépôt).
  const [destPrompt, setDestPrompt] = useState<null | { kind: 'rem' | 'rem_client' | 'rem_depot' | 'rem_direct' | 'arrival' | 'park' }>(null)
  // Arrivée à une destination qui est un de NOS dépôts : mise en parc ou destination finale ? Le chauffeur confirme
  // (Olivier 03/12/2026, 10241471 : Fred a touché « Arrivé à destination · Rue Lefin 18 », la voiture n'est pas entrée au parc).
  const [depotChoix, setDepotChoix] = useState(false)
  // Adresse de relivraison confirmée au moment de la mise en parc (dispatch REM).
  // null = « communiquée plus tard » → le serveur retombe sur la destination
  // pré-parc comme relivraison par défaut. Passée à doPark.
  const [parkRedelivery, setParkRedelivery] = useState<string | null>(null)
  const [destAddr,   setDestAddr]   = useState('')
  const [destLat,    setDestLat]    = useState<number | null>(null)
  const [destLng,    setDestLng]    = useState<number | null>(null)

  // ⚠️ Un montant affiché DOIT exister en base. Sur 10117922, l'écran montrait
  // 303,99 € que la fiche n'avait pas : à la réouverture de l'app, le chauffeur
  // retrouvait « Montant non calculé ». Quand le scénario est posé et que le
  // montant manque, on le fait recalculer côté serveur — c'est lui qui décide.
  // Olivier 2026-08-21.
  useEffect(() => {
    if (M.source !== 'police_snc' || !M.snc_scenario) return
    if (M.amount_to_collect != null || (M.snc_scenario === 'rem_depot' && !sncDepotEstFinal(M.vehicle_plate))) return
    if (M.incident_lat == null || M.incident_lng == null) return
    let vivant = true
    fetch(`/api/missions/${M.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snc_scenario: M.snc_scenario }),   // suffit à relancer le calcul serveur
    })
      .then(r => r.ok ? r.json() : null)
      .then(j => { if (vivant && j?.mission?.amount_to_collect != null) setM(prev => ({ ...prev, amount_to_collect: j.mission.amount_to_collect })) })
      .catch(() => { /* non bloquant : le bandeau « non calculé » reste visible */ })
    return () => { vivant = false }
  }, [M.id, M.source, M.snc_scenario, M.amount_to_collect, M.incident_lat, M.incident_lng])

  useEffect(() => {
    if (screen !== 'encaissement') return
    const snc = M.source === 'police_snc' || M.source === 'sia_couvert'
    if (!snc || !M.snc_scenario || M.incident_lat == null || M.incident_lng == null) { setTarifDetail(null); return }
    let vivant = true
    fetch('/api/snc-preview-tarif', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenario: M.snc_scenario,
        variant: M.source === 'sia_couvert' ? 'sc' : 'snc',
        requires_balisage: Boolean(M.snc_requires_balisage),
              remorque:          Boolean(M.snc_remorque),
        incident_lat: M.incident_lat, incident_lng: M.incident_lng,
        destination_lat: M.destination_lat, destination_lng: M.destination_lng,
        // ⚠️ La DATE D'INTERVENTION fait partie du calcul : c'est elle qui porte
        // les majorations de nuit et de week-end. Sans elle, l'API repart sur
        // « maintenant » et rend un total plus bas — 202,50 € au lieu de 303,99 €
        // sur la fiche d'Olivier, soit exactement la majoration de 50 % perdue.
        // Le détail accusait alors le montant d'avoir été « fixé à la main ».
        intervention_at: M.intervention_date || (M as any).received_at || new Date().toISOString(),
        billed_to_id: (M as any).billed_to_id ?? null,
        billed_to_name: (M as any).billed_to_name ?? null,
      }),
    })
      .then(r => r.json())
      .then(d => { if (vivant && d?.ok) setTarifDetail({ lines: d.lines || [], total_htva: d.total_htva, total_tvac: d.total_tvac }) })
      .catch(() => { /* le détail est un plus : son absence ne bloque pas l'encaissement */ })
    return () => { vivant = false }
  }, [screen, M.snc_scenario, M.source, M.snc_requires_balisage, M.incident_lat, M.incident_lng, M.destination_lat, M.destination_lng])

  const pickSncScenario = async (
    scenario: 'dsp' | 'rem_client' | 'rem_depot' | 'rem_direct',
    destOverride?: { lat: number | null; lng: number | null },
  ) => {
    setSncInfoMsg(null)
    // REM client + REM directe ont besoin de la destination (lat/lng)
    // pour estimer le tarif. REM depot n en a pas besoin (mise en parc).
    const dLat = destOverride?.lat ?? M.destination_lat
    const dLng = destOverride?.lng ?? M.destination_lng
    // Destination sans coordonnées (texte tapé ou repris de la fiche, sans choisir une suggestion) :
    // AVANT, on sortait ici SANS enregistrer le scénario, et le message ne s'affichait que sur l'ancien
    // écran → l'écran « Qu'est-ce qu'on fait ? » ne revenait plus et la fiche restait « Scénario à
    // choisir » (1BBT931, Franck, 14/10/2026). Le scénario est désormais TOUJOURS enregistré ; seul
    // le montant attend l'adresse (il se recalcule quand l'adresse est corrigée).
    const sansDest = (scenario === 'rem_client' || scenario === 'rem_direct') && (dLat == null || dLng == null)
    setSncSaving(scenario); setErr('')
    try {
      const newType = scenario === 'dsp' ? 'depannage' : 'remorquage'
      // 1) PATCH scenario + type
      const r = await fetch(`/api/missions/${M.id}`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ snc_scenario: scenario, mission_type: newType }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(prev => ({ ...prev, snc_scenario: scenario as any, mission_type: newType }))
      if (sansDest) {
        setSncInfoMsg('Scénario enregistré. Choisis l\'adresse de destination dans les suggestions (« Modifier » sur l\'itinéraire) pour calculer le montant.')
        return
      }

      // 2) Calcul tarif SNC (sauf REM depot d'un véhicule belge : pas d encaissement immediat ; plaque étrangère =
      //    le dépôt est le stop final, on encaisse — Olivier 17/10/2026)
      if (scenario !== 'rem_depot' || sncDepotEstFinal(M.vehicle_plate)) {
        const variant = M.source === 'sia_couvert' ? 'sc' : 'snc'
        // Coords incident manquantes (FRÉQUENT sur une mission convertie depuis
        // Touring : le sinistre n'a pas toujours été géocodé) → on ne peut pas
        // calculer le tarif. AVANT : on sautait le calcul EN SILENCE → montant
        // null → aucun encaissement demandé → clôture impayée invisible (cas
        // 10062195). Désormais on PRÉVIENT le chauffeur. Olivier 2026-07-13.
        if (M.incident_lat == null || M.incident_lng == null) {
          if (variant === 'snc') {
            setSncInfoMsg("⚠️ Montant à encaisser NON calculé : la position de l'incident manque. Préviens le dispatch pour fixer le montant AVANT de clôturer.")
          }
        } else {
          const pr = await fetch('/api/snc-preview-tarif', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({
              scenario,
              variant,
              requires_balisage: Boolean(M.snc_requires_balisage),
              remorque:          Boolean(M.snc_remorque),
              incident_lat:      M.incident_lat,
              incident_lng:      M.incident_lng,
              destination_lat:   dLat,
              destination_lng:   dLng,
              intervention_at:   M.intervention_date || (M as any).received_at || new Date().toISOString(),
            }),
          })
          const pj = await pr.json().catch(() => null)
          if (pr.ok && pj?.ok && typeof pj.total_tvac === 'number') {
            // Pour SC (Siabis couvert) : facturation a l assistance, PAS
            // d encaissement client (amount_to_collect reste null).
            const amount = variant === 'sc' ? null : pj.total_tvac
            await fetch(`/api/missions/${M.id}`, {
              method:  'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body:    JSON.stringify({ amount_to_collect: amount }),
            })
            setM(prev => ({ ...prev, amount_to_collect: amount as any }))
            // Refonte flux sur place : dès que le tarif est calculé (non-couvert),
            // on présente l'écran d'encaissement (montant + détail + bouton), au
            // lieu de retomber sur la fiche. 2026-08-20.
            if (onsiteV2 && amount != null && amount > 0) setScreen('encaissement')
          } else if (variant === 'snc') {
            // Tarif non calculable (API KO) → on prévient au lieu de rester muet.
            setSncInfoMsg("⚠️ Le tarif n'a pas pu être calculé. Préviens le dispatch pour fixer le montant à encaisser avant clôture.")
          }
        }
      } else if (scenario === 'rem_depot') {
        // REM depot : pas d encaissement immediat
        await fetch(`/api/missions/${M.id}`, {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ amount_to_collect: null }),
        })
        setM(prev => ({ ...prev, amount_to_collect: null as any }))
      }
    } catch (e: any) {
      setErr(e.message || 'Impossible de définir le scénario')
    } finally {
      setSncSaving(null)
    }
  }

  // Remorque (Olivier 17/10/2026) : +50 % sur prise en charge + km dépanneuse. Le serveur recalcule le montant
  // à encaisser au PATCH (champ tarifaire) ; on reprend la fiche renvoyée.
  const setSncRemorque = async (val: boolean) => {
    if (Boolean(M.snc_remorque) === val) return
    try {
      const r = await fetch(`/api/missions/${M.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body:   JSON.stringify({ snc_remorque: val }),
      })
      const j = await r.json().catch(() => null)
      if (!r.ok) throw new Error(j?.error || 'Erreur')
      setM(prev => ({ ...prev, snc_remorque: val, ...(j?.mission && 'amount_to_collect' in j.mission ? { amount_to_collect: j.mission.amount_to_collect } : {}) }))
    } catch (e: any) { setErr(e.message || 'Erreur') }
  }

  // Toggle balisage SNC : re-PATCH + recalcule le tarif si scenario deja choisi
  const toggleSncBalisage = async () => {
    const next = !M.snc_requires_balisage
    try {
      await fetch(`/api/missions/${M.id}`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ snc_requires_balisage: next }),
      })
      setM(prev => ({ ...prev, snc_requires_balisage: next }))
      // Si scenario deja choisi et pas REM depot → recalcul du tarif
      if (M.snc_scenario && (M.snc_scenario !== 'rem_depot' || sncDepotEstFinal(M.vehicle_plate)) && M.incident_lat != null && M.incident_lng != null) {
        const variant = M.source === 'sia_couvert' ? 'sc' : 'snc'
        const pr = await fetch('/api/snc-preview-tarif', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            scenario: M.snc_scenario, variant,
            requires_balisage: next,
            remorque: Boolean(M.snc_remorque),
            incident_lat:    M.incident_lat,    incident_lng: M.incident_lng,
            destination_lat: M.destination_lat, destination_lng: M.destination_lng,
            intervention_at: M.intervention_date || (M as any).received_at || new Date().toISOString(),
          }),
        })
        const pj = await pr.json().catch(() => null)
        if (pr.ok && pj?.ok && typeof pj.total_tvac === 'number' && variant !== 'sc') {
          await fetch(`/api/missions/${M.id}`, {
            method:  'PATCH', headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ amount_to_collect: pj.total_tvac }),
          })
          setM(prev => ({ ...prev, amount_to_collect: pj.total_tvac as any }))
        }
      }
    } catch (e: any) { setErr(e.message || 'Erreur') }
  }

  // ── Changer type DSP↔REM ──────────────────────────────────────────────────
  const changeType = async (newType: 'DSP' | 'REM') => {
    setShowGrid(false); setLoading(true); setErr('')
    try {
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, action: 'change_type', new_type: newType }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setCloseType(newType === 'REM' ? 'rem' : 'dsp')
      // Olivier 2026-06-03 : preserve les searchParams existants (notamment
      // ?legacy=1 utilise par SNC/SC) pour eviter le re-bascule sur SncMissionFiche
      // apres chaque action (boucle infinie Vehicule charge ↔ Arrivee destination).
      {
        const __url = new URL(window.location.href)
        __url.searchParams.set('t', String(Date.now()))
        recharger(__url.toString())
      }
    } catch (e: any) { setErr(e.message || 'Erreur') }
    finally { setLoading(false) }
  }

  // ── Modal adresse de destination (DSP→REM, SNC/SC REM client & REM dépôt) ──
  // Destination sans position acceptée telle quelle, sur choix explicite du chauffeur (aucune suggestion ne va).
  const [destKeepRaw, setDestKeepRaw] = useState(false)
  const destNeedsPos = !!destPrompt && ['rem', 'rem_client', 'rem_direct', 'arrival'].includes(destPrompt.kind)
  const openDestPrompt = (kind: 'rem' | 'rem_client' | 'rem_depot' | 'rem_direct' | 'arrival' | 'park') => {
    setDestKeepRaw(false)
    setShowGrid(false)
    setErr('')
    // Préremplit avec la destination de la mission (relivraison par défaut = destination).
    // Robuste : combine nom + adresse (le garage est parfois dans destination_name).
    const dName = (M.destination_name || '').trim()
    const dAddr = (M.destination_address || '').trim()
    const destDisplay = dName && dAddr && !dAddr.toLowerCase().includes(dName.toLowerCase())
      ? `${dName}, ${dAddr}`
      : (dAddr || dName || '')
    // Mise en parc : la destination est proposée comme adresse de relivraison, sauf si c'est notre dépôt.
    const depotDest = kind === 'park' && matchDepot(destDisplay, vrLocs.map(v => v.address))
    setDestAddr(depotDest ? '' : destDisplay)
    setDestLat(depotDest ? null : (M.destination_lat ?? null))
    setDestLng(depotDest ? null : (M.destination_lng ?? null))
    setDestPrompt({ kind })
  }

  // later=true : "Adresse communiquée plus tard" (uniquement REM dépôt).
  const confirmDestPrompt = async (later = false) => {
    if (!destPrompt) return
    const kind = destPrompt.kind
    // Mise en parc (dispatch REM) : l'adresse saisie = adresse de RELIVRAISON.
    // On NE modifie PAS la destination ici (le serveur la remplacera par le dépôt
    // au moment du parc). On capture la relivraison puis on enchaîne sur l'écran
    // parc (dépôt / clé / photos).
    if (kind === 'park') {
      setParkRedelivery(later ? null : (destAddr.trim() || null))
      setDestPrompt(null)
      setCloseType('park')
      setScreen('close')
      return
    }
    if (!later) {
      const a = destAddr.trim()
      if (!a) { setErr('Adresse de destination requise'); return }
      setLoading(true)
      try {
        const body: any = { destination_address: a }
        if (destLat != null) body.destination_lat = destLat
        if (destLng != null) body.destination_lng = destLng
        const r = await fetch(`/api/missions/${M.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        })
        if (!r.ok) { const j = await r.json().catch(() => ({})); setErr(j.error || 'Échec enregistrement adresse'); setLoading(false); return }
        setM(prev => ({ ...prev, destination_address: a, destination_lat: destLat as any, destination_lng: destLng as any }))
      } catch { setErr('Erreur réseau'); setLoading(false); return }
      finally { setLoading(false) }
    }
    setDestPrompt(null)
    if (kind === 'rem') {
      await changeType('REM')   // recharge la fiche
    } else if (kind === 'arrival') {
      // Arrivée à destination d'un REM sans adresse : adresse enregistrée →
      // on enchaîne sur l'écran de clôture. Avec la clôture unifiée, c'est celle de
      // l'assistance d'abord, comme pour un remorquage dont l'adresse était connue :
      // sinon la mission se terminait chez nous sans rien envoyer à l'assistance
      // (1CTN270, 27/11/2026 : restée « sur place » chez Touring).
      if (!later && rem && !rel && matchDepot(destAddr, vrLocs.map(v => v.address))) { setDepotChoix(true); return }
      if (flux2 && !rel) { setF2Outcome('delivered'); setF2Screen('close'); return }
      setCloseType('rem')
      setScreen('close')
    } else {
      await pickSncScenario(kind, later ? undefined : { lat: destLat, lng: destLng })
    }
  }

  // ── Reclasser en Siabis couvert / non couvert ───────────────────────────────
  // Olivier 2026-06-21 : Momo oublie parfois de typer la mission en Siabis au
  // dispatch → pas de balisage ni de scénario côté chauffeur. Le chauffeur peut
  // reclasser ici. Recharge ensuite pour basculer sur la vue Siabis.
  const setSiabisSource = async (newSource: 'police_snc' | 'sia_couvert') => {
    setShowGrid(false); setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: newSource }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      const __url = new URL(window.location.href)
      __url.searchParams.set('t', String(Date.now()))
      recharger(__url.toString())
    } catch (e: any) { setErr(e.message || 'Échec de la reclassification Siabis') }
    finally { setLoading(false) }
  }

  // ── Demander le passage en Siabis couvert (Olivier 20/09/2026) ─────────────
  // Jamais de bascule directe non couvert → couvert par le chauffeur : le dispatch
  // confirme via popup obligatoire (facture refusée par l'assistance sinon).
  const scPending = !!M.siabis_couvert_requested_at && (!M.siabis_couvert_decided_at || M.siabis_couvert_decided_at < M.siabis_couvert_requested_at)
  const scRefused = !scPending && M.siabis_couvert_decision === 'refused'
  const requestSiabisCouvert = async () => {
    setShowGrid(false); setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}/siabis-couvert-request`, { method: 'POST' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(prev => ({ ...prev, siabis_couvert_requested_at: j.requested_at || new Date().toISOString(), siabis_couvert_decided_at: null, siabis_couvert_decision: null }))
    } catch (e: any) { setErr(e.message || 'Demande impossible') }
    finally { setLoading(false) }
  }

  // ── SNC : client parti = déplacement pour rien (Olivier 26/10/2026) ─────────
  // Pas de paiement, clôture sans facturation — mais jamais par le chauffeur seul : le dispatch valide dans un popup
  // obligatoire, signé par son code personnel. Toutes les portes DPR d'une mission SNC mènent ici.
  const sncDprAvailable = M.source === 'police_snc' && !loaded && (!!M.on_way_at || onSite) && !['cancelled', 'completed', 'to_invoice'].includes(String(M.status))
  const sncDprPending = !!M.snc_dpr_requested_at && (!M.snc_dpr_decided_at || M.snc_dpr_decided_at < M.snc_dpr_requested_at)
  const sncDprRefused = !sncDprPending && M.snc_dpr_decision === 'refused'
  const openSncDpr = () => {
    setShowGrid(false); setF2Screen('none'); setErr('')
    if (sncDprPending) { setErr(t('mission_detail.snc_dpr_pending')); return }
    if (!sncDprAvailable) { setErr(loaded ? 'Véhicule chargé : ce n’est plus un déplacement pour rien.' : 'Passe d’abord « En route ».'); return }
    setSncDprNote(''); setShowSncDpr(true)
  }
  const requestSncDpr = async () => {
    setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}/snc-dpr-request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remarque: sncDprNote.trim() || null }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(prev => ({ ...prev, snc_dpr_requested_at: j.requested_at || new Date().toISOString(), snc_dpr_decided_at: null, snc_dpr_decision: null }))
      setShowSncDpr(false)
    } catch (e: any) { setErr(e.message || 'Demande impossible') }
    finally { setLoading(false) }
  }

  // ── « Ceci n'est pas un Siabis » ────────────────────────────────────────────
  // Cas typique : véhicule HORS AUTOROUTE → le tarif Siabis ne s'applique pas.
  // On repasse sur la SOURCE d'assistance d'origine (ex. touring) + son client à
  // facturer (snapshot persisté à l'import dans origin_*), facturé à l'assistance,
  // sans encaissement client. Le stash dispatch étant en mémoire (éphémère), on
  // s'appuie sur les colonnes origin_*. Refonte flux sur place 2026-08-20.
  const revertToOrigin = async () => {
    const originSrc = (M as any).origin_source
    if (!originSrc) { setErr('Source d\'assistance d\'origine inconnue pour cette fiche.'); return }
    setShowGrid(false); setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source:         originSrc,
          billed_to_id:   (M as any).origin_billed_to_id ?? null,
          billed_to_name: (M as any).origin_billed_to_name ?? null,
          snc_scenario:   null,
          amount_to_collect: null,   // facturé à l'assistance → jamais d'encaissement client
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      const __url = new URL(window.location.href)
      __url.searchParams.set('t', String(Date.now()))
      recharger(__url.toString())
    } catch (e: any) { setErr(e.message || 'Échec du repassage sur l\'assistance d\'origine') }
    finally { setLoading(false) }
  }

  // ── Handlers de l'écran bloquant onsiteV2 ───────────────────────────────────
  // Changement de type SANS reload (on reste sur l'écran ; les tuiles scénario
  // se recalculent selon la source). Refonte flux sur place 2026-08-20.
  const chooserSetType = async (newSource: 'police_snc' | 'sia_couvert') => {
    if (M.source === newSource) return
    setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: newSource }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(prev => ({ ...prev, source: newSource, snc_scenario: null as any, amount_to_collect: null as any }))
    } catch (e: any) { setErr(e.message || 'Échec du changement de type') }
    finally { setLoading(false) }
  }
  // Choix du scénario depuis l'écran bloquant → puis retour à la fiche (où vivent
  // la saisie de destination et la suite du flux).
  // Balisage en Oui/Non (réutilise toggleSncBalisage qui PATCH + recalcule si besoin).
  const setSncBalisage = async (val: boolean) => {
    if (Boolean(M.snc_requires_balisage) === val) return
    await toggleSncBalisage()
  }
  const chooserPickScenario = async (kind: 'dsp' | 'rem_client' | 'rem_depot' | 'rem_direct') => {
    chooserPickedRef.current = true   // évite que l'effet rouvre l'écran bloquant
    // On quitte l'écran bloquant AVANT le calcul : pickSncScenario bascule ensuite
    // vers l'écran d'encaissement si un montant est dû (sinon on reste sur la fiche).
    if (kind === 'dsp') { setScreen('main'); await pickSncScenario('dsp'); return }
    setScreen('main'); openDestPrompt(kind)
  }

  // ── Upload photos ─────────────────────────────────────────────────────────
  const compressPhoto = (file: File): Promise<Blob> => new Promise(resolve => {
    const img = new window.Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const MAX = 1200
      let { naturalWidth: w, naturalHeight: h } = img
      if (w > MAX || h > MAX) { if (w > h) { h = Math.round(h * MAX / w); w = MAX } else { w = Math.round(w * MAX / h); h = MAX } }
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h
      canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
      canvas.toBlob(b => resolve(b || file), 'image/jpeg', 0.82)
    }
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file) }
    img.src = url
  })

  const uploadPhotos = async (files: File[]) => {
    if (!files.length) return []
    const formData = new FormData()
    formData.append('mission_id', M.id)
    for (const f of files) {
      const compressed = await compressPhoto(f)
      formData.append('files', compressed, f.name.replace(/\.[^.]+$/, '.jpg'))
    }
    // Réseau faible (Fred Bovy, 08/12/2026) : sans délai, une réponse perdue laissait l'envoi tourner sans fin.
    // 60 s puis erreur ; pas de renvoi automatique ici (doublons), l'envoi de fond reprend au retour du réseau.
    const ctrl = new AbortController()
    const minuteur = setTimeout(() => ctrl.abort(), 60_000)
    const r = await fetch('/api/missions/photos-upload', { method: 'POST', body: formData, signal: ctrl.signal })
      .catch((e: any) => { throw new Error(e?.name === 'AbortError' ? t('common.slow_network') : (e?.message || t('common.slow_network'))) })
      .finally(() => clearTimeout(minuteur))
    if (!r.ok) {
      const text = await r.text()
      throw new Error(text.startsWith('{') ? JSON.parse(text).error : `Erreur ${r.status}`)
    }
    const j = await r.json()
    return j.urls as string[]
  }

  // ── Auto-upload « offline-first » ──────────────────────────────────────────
  // Envoie en tâche de fond les photos capturées (dès la prise + retries auto au
  // retour du réseau), pour ne plus dépendre d'un « Enregistrer » manuel qui peut
  // échouer/être perdu si l'app est tuée pendant le trajet. Best-effort, silencieux.
  const bgFlush = useCallback(async () => {
    if (bgBusyRef.current) return
    const batch = photosRef.current
    if (!batch.length) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    bgBusyRef.current = true
    try {
      const baseUrls = photoUrlsRef.current
      const newUrls = await uploadPhotos(batch)
      if (newUrls.length) {
        const allUrls = [...baseUrls, ...newUrls]
        const r = await fetch('/api/missions/driver-action', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mission_id: M.id, action: 'save_photos', photo_urls: allUrls }),
        })
        if (r.ok) {
          setPhotoUrls(allUrls)
          // Retire uniquement le lot envoyé ; garde ce qui a été capturé pendant l'upload.
          setPhotos(prev => prev.slice(batch.length))
          setPreviews(prev => [...allUrls, ...prev.slice(baseUrls.length + batch.length)])
          saveDraft({ photoUrls: allUrls })
        }
      }
    } catch { /* réseau KO → on garde, retry auto */ }
    finally { bgBusyRef.current = false }
  }, [M.id]) // eslint-disable-line

  // Déclencheurs : après chaque capture (debounce), au retour du réseau, et un
  // filet toutes les 20 s tant qu'il reste des photos non envoyées.
  useEffect(() => {
    if (photos.length === 0) return
    const t = setTimeout(bgFlush, 1200)
    return () => clearTimeout(t)
  }, [photos, bgFlush])
  useEffect(() => {
    const onOnline = () => bgFlush()
    window.addEventListener('online', onOnline)
    const iv = setInterval(() => { if (photosRef.current.length) bgFlush() }, 20000)
    return () => { window.removeEventListener('online', onOnline); clearInterval(iv) }
  }, [bgFlush])

  const addPhotos = async (files: FileList | null) => {
    if (!files) return
    const newFiles = Array.from(files)
    // Ajouter aux previews locaux seulement — l'upload se fait à la clôture
    setPhotos(p => [...p, ...newFiles])
    newFiles.forEach(f => { const r = new FileReader(); r.onload = e => setPreviews(p => [...p, e.target?.result as string]); r.readAsDataURL(f) })
  }

  // ── Capacitor Camera : prise de photos continue + galerie multi ───────────
  // Sur iOS natif, l input <type=file> ouvre un picker systeme limite (1 action a
  // la fois). Capacitor permet : (1) prendre N photos d affilee sans repasser
  // par le menu, (2) selection multi dans la galerie en un coup.
  // Detect Capacitor, fallback au input file si web.
  const [isCapacitor, setIsCapacitor] = useState(false)
  useEffect(() => {
    ;(async () => {
      try {
        const { Capacitor } = await import('@capacitor/core')
        setIsCapacitor(Capacitor.isNativePlatform())
      } catch {}
    })()
  }, [])
  const dataUrlToFile = (dataUrl: string, name: string): File => {
    const [meta, b64] = dataUrl.split(',')
    const mime = meta.match(/data:(.*?);base64/)?.[1] || 'image/jpeg'
    const bin = atob(b64)
    const arr = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
    return new File([arr], name, { type: mime })
  }
  // Detecte si une exception Capacitor Camera correspond a un click "Annuler"
  // (vs une vraie erreur permission/hardware). Patterns connus iOS/Android.
  const isUserCancellation = (e: any): boolean => {
    const msg = String(e?.message || e || '').toLowerCase()
    return msg.includes('cancel')        // "User cancelled photos app", "cancelled"
        || msg.includes('cancell')       // "cancelled"
        || msg.includes('dismiss')       // certains plugins disent "User dismissed"
        || msg.includes('no image')      // "No image picked"
  }
  const capCameraLoop = async () => {
    try {
      const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera')
      // Boucle "prendre photo, valider, prendre encore" :
      // Camera.getPhoto bloque jusqu a ce que l user valide / annule. On reboucle.
      while (true) {
        try {
          const photo = await Camera.getPhoto({
            source:        CameraSource.Camera,
            resultType:    CameraResultType.DataUrl,
            quality:       80,
            saveToGallery: false,
            allowEditing:  false,
          })
          if (!photo.dataUrl) break
          const file = dataUrlToFile(photo.dataUrl, `cam-${Date.now()}.jpg`)
          setPhotos(p => [...p, file])
          setPreviews(p => [...p, photo.dataUrl!])
        } catch {
          // Annule = sortie de la boucle
          break
        }
      }
    } catch (e: any) {
      // L user a annule la prise de photo → silent (pas une erreur)
      if (isUserCancellation(e)) return
      setErr(`Camera : ${e.message || 'erreur'}`)
    }
  }
  const capPickGallery = async () => {
    // On utilise getPhoto en LOOP avec source PHOTOS (pas pickImages) parce que
    // pickImages renvoie le webPath natif (souvent HEIC sur iPhone) que WebKit
    // ne sait pas decoder via <img> → "Load failed". Avec getPhoto +
    // resultType DataUrl, Capacitor convertit nativement HEIC → JPEG cote
    // iOS avant de renvoyer la dataUrl → 100% fiable.
    try {
      const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera')
      while (true) {
        try {
          const photo = await Camera.getPhoto({
            source:        CameraSource.Photos,
            resultType:    CameraResultType.DataUrl,
            quality:       80,
            saveToGallery: false,
            allowEditing:  false,
          })
          if (!photo.dataUrl) break
          const file = dataUrlToFile(photo.dataUrl, `pick-${Date.now()}.jpg`)
          setPhotos(p => [...p, file])
          setPreviews(p => [...p, photo.dataUrl!])
        } catch (e: any) {
          // Annulation user (tape "Annuler" dans le picker) = sortie de boucle
          if (isUserCancellation(e)) break
          throw e  // vraie erreur → catch externe
        }
      }
    } catch (e: any) {
      if (isUserCancellation(e)) return
      setErr(`Galerie : ${e.message || 'erreur'}`)
    }
  }

  // ── Modifier adresse ──────────────────────────────────────────────────────
  const saveAddr = async () => {
    if (!modField || !modVal) return
    setLoading(true)
    try {
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, action: 'update_address', field: modField, value: modVal, lat: modLat, lng: modLng }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(j.mission); setScreen('main')
    } catch (e: any) { setErr(e.message || 'Erreur') }
    finally { setLoading(false) }
  }

  // ── Ajouter / modifier stop ───────────────────────────────────────────────
  const saveStop = async () => {
    if (!newStopAddr) return
    let nextStops: Stop[]
    if (editStopId) {
      // Mode edition : remplace l'entree existante en gardant id/sort/arrived
      nextStops = stops.map(s => s.id === editStopId
        ? { ...s, label: newStopLabel || newStopAddr, address: newStopAddr, lat: newStopLat, lng: newStopLng }
        : s
      )
    } else {
      const newStop: Stop = {
        id: crypto.randomUUID(), type: 'custom', label: newStopLabel || newStopAddr,
        address: newStopAddr, lat: newStopLat, lng: newStopLng, arrived_at: null, sort_order: stops.length,
      }
      nextStops = [...stops, newStop]
    }
    setLoading(true)
    try {
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, action: 'update_stops', stops: nextStops }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(j.mission); setScreen('main')
      setNewStopAddr(''); setNewStopLabel(''); setNewStopLat(null); setNewStopLng(null); setEditStopId(null)
    } catch (e: any) { setErr(e.message || 'Erreur') }
    finally { setLoading(false) }
  }

  // Suppression d'un stop (depuis l'écran d'édition). Retire le stop d'extra_addresses
  // et re-numérote sort_order. Olivier 2026-07-08.
  const deleteStop = async () => {
    if (!editStopId) return
    if (!confirm(t('mission_detail.stop_delete_confirm'))) return
    const nextStops = stops.filter(s => s.id !== editStopId).map((s, i) => ({ ...s, sort_order: i }))
    setLoading(true)
    try {
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: M.id, action: 'update_stops', stops: nextStops }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      setM(j.mission); setScreen('main')
      setNewStopAddr(''); setNewStopLabel(''); setNewStopLat(null); setNewStopLng(null); setEditStopId(null)
    } catch (e: any) { setErr(e.message || 'Erreur') }
    finally { setLoading(false) }
  }

  // Zone suggeree selon le scenario :
  //   - Police Accident : Y+Y -> 'A', sinon 'Transit' (Olivier 2026-05-24)
  //   - Police Saisie   : 'J' par defaut, le chauffeur peut basculer en
  //                       'Transit' s il n y a plus de place en J
  //   - autres          : null (le personnel parc choisit a l inventaire)
  const isPoliceAccident = M.source === 'police_accident'
  const isPoliceSaisie   = M.source === 'police_saisie'
  // REM dispatch (assistance/Touring/Kaze/VAB/privé…), hors police & SIABIS :
  // la mise en parc demande d'abord de confirmer l'adresse de relivraison.
  const isDispatchRem = rem && !isPoliceAccident && !isPoliceSaisie
    && M.source !== 'police_snc' && M.source !== 'sia_couvert'
  // Appel Prive : si le client n a pas regle, mise en parc obligatoire en
  // Transit (pas de livraison sans paiement). Le forfait/tarif sera facture
  // depuis le bureau via le module Facturation.
  const isAppelPrive     = M.source === 'prive'

  // Olivier 2026-06-22 « catalog strict » : la zone de mise en parc vient du
  // parc par défaut de la source (Administration → Sources de mission), résolu
  // côté serveur et passé en prop. Le serveur (driver-action) reste autoritaire.
  const suggestedZoneKey: string | null = defaultParcZone ?? null

  // ── Mise en parc ──────────────────────────────────────────────────────────
  const isJudicial = M.source === 'police_saisie' && M.saisie_motif_code === 'SAISIE_JUDICIAIRE'
  type ParkOpts = { verifie?: boolean; fixeVr?: boolean; geo?: { lat: number; lng: number } | null; ecart?: { proche: string; choisi: string; retenu: string; distance_m: number } }
  const doPark = async (vr: VrLoc, zoneChoice?: string, opts: ParkOpts = {}) => {
    const vrArg = vr
    // Roulant / non roulant OBLIGATOIRE (demande Axel 2026-07-05).
    if (isRollable === null) { setErr(t('mission_detail.rollable_required')); return }
    // Où va le véhicule ? Dépôt Pepinster / Dépôt Verviers / Zone Labo / Rachid (cyclos, zone S) — pour toute mise
    // en dépôt, sauf REM + relivraison (zone Relivraison comme d'habitude). Olivier 18/10/2026 (remplace le choix
    // J / LABO des saisies judiciaires du 15/09).
    const avecRelivraison = !!(parkRedelivery ?? M.destination_address)
    // Accident : toujours en zone Transit, pas de choix (Olivier 18/10/2026).
    const accident = M.source === 'police_accident' || M.source === 'accident'
    if (!zoneChoice && !avecRelivraison && !accident) { setJudicialPrompt(vr); return }
    if (accident && !zoneChoice) zoneChoice = 'Transit'
    const depotChoice = zoneChoice && ['PEP', 'VERVIERS', 'LABO', 'S'].includes(zoneChoice) ? zoneChoice : undefined
    if (opts.fixeVr) { /* dépôt confirmé par le chauffeur après l'alerte de position */ }
    else if (depotChoice === 'VERVIERS') vr = vrLocs.find(v => /verviers/i.test(v.name)) || vr
    else if (depotChoice) vr = vrLocs.find(v => /pepinster/i.test(v.name)) || vr

    // ── Bon dépôt ? (Olivier 11/12/2026) ─────────────────────────────────────
    // Le téléphone est à moins de 500 m d'un AUTRE de nos dépôts que celui choisi : on demande lequel. Pas de
    // position, position loin de tout dépôt : rien, la mise en parc n'est jamais bloquée.
    let geoPark: { lat: number; lng: number } | null = opts.geo ?? null
    if (!opts.verifie) {
      setLoading(true)
      geoPark = await captureGeo()
      setLoading(false)
      if (geoPark) {
        const RAYON = 500
        const proche = vrLocs.filter(v => v.lat != null && v.lng != null)
          .map(v => ({ v, d: distanceMeters(geoPark!, { lat: v.lat!, lng: v.lng! }) }))
          .sort((a, b) => a.d - b.d)[0]
        const dChoisi = vr.lat != null && vr.lng != null ? distanceMeters(geoPark, { lat: vr.lat, lng: vr.lng }) : Infinity
        if (proche && proche.d <= RAYON && proche.v.id !== vr.id && dChoisi > RAYON) {
          setDepotEcart({ proche: proche.v, choisi: vr, vrArg, zone: zoneChoice, geo: geoPark, distance: Math.round(proche.d) })
          return
        }
      }
    }
    const zoneKey = depotChoice === 'PEP' ? (isJudicial ? 'J' : undefined) : depotChoice === 'VERVIERS' ? 'Verviers' : depotChoice || zoneChoice
    setLoading(true); setErr('')
    try {
      // Best-effort : si le réseau est KO pile à la mise en parc, on ne bloque
      // pas — les photos restantes sont conservées (brouillon) et repartent seules.
      let newUrls: string[] = []
      try { newUrls = await uploadPhotos(photos) } catch { newUrls = [] }
      const allUrls = [...photoUrls, ...newUrls]
      // Position du pointage : cette clôture ne passe pas par api(), donc elle
      // n'héritait pas de la capture GPS — le pointage le plus important, celui
      // qui dit OÙ le véhicule a été laissé, était le seul sans position.
      // Olivier 2026-08-14.
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: M.id, action: 'park', ...(geoPark || {}),
          closing_data: {
            final_mission_type: mType,
            photo_urls: allUrls.length ? allUrls : undefined,
            signature: sig || undefined,
            // Message pour le chauffeur de la relivraison : affiché en grand sur sa fiche (29/10/2026 ; il n'était
            // jamais envoyé depuis l'écran de parc).
            closing_notes: closeNote.trim() || undefined,
            discharge_data: disch.length > 0 ? disch : undefined,
            // Refus à destination (véhicule chargé → retour parc) : on conserve
            // le motif de refus. mission_type reste 'remorquage' (le chargé/tow a
            // bien eu lieu) ; le dpr_motif signale la livraison refusée.
            ...(dprToPark && dprMotif ? {
              dpr_motif:              dprMotif,
              dpr_motif_label:        dprMotif === 'autre'
                ? dprMotifAutre.trim()
                : DPR_MOTIFS.find(m => m.id === dprMotif)?.label,
              dpr_converted_from_rem: true,
              // Garage fermé : date de réouverture (rappel dispatch le jour J).
              ...(dprMotif === 'garage_ferme' && garageReopenDate ? { garage_reopen_date: garageReopenDate } : {}),
            } : {}),
          },
          park_data: {
            stage_name:         vr.name,
            zone_key:           zoneKey || parkZoneOverride || suggestedZoneKey || undefined,
            depot_choice:       depotChoice,
            // Roulant/non roulant : désormais pour TOUTES les mises en parc.
            is_rollable:        isRollable != null ? isRollable : undefined,
            is_right_direction: isPoliceAccident ? !!isRightDirection : undefined,
            key_location:       keyLocation || undefined,
            depot_ecart:        opts.ecart || undefined,
          },
          park_address: vr.address, park_lat: vr.lat, park_lng: vr.lng,
          // Relivraison confirmée dans le modal (dispatch REM) ; sinon repli sur
          // la destination pré-parc (le serveur fait ce repli aussi).
          redelivery_address: parkRedelivery ?? (M.destination_address || undefined),
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      if (!photosRef.current.length) clearDraft()   // garde le brouillon si des photos restent à envoyer
      // Mission terminée pour le chauffeur (le dispatcher reprend la main pour la REL).
      // On redirige vers la liste des missions plutôt que de recharger la fiche.
      window.location.href = '/mission'
    } catch (e: any) { setErr(e.message || 'Erreur') }
    finally { setLoading(false); setShowPark(false) }
  }

  // ── Clôture ───────────────────────────────────────────────────────────────
  const doClose = async () => {
    setLoading(true); setErr('')
    try {
      // SNC / Siabis couvert : le SCÉNARIO doit être choisi avant toute clôture.
      // Au dispatch, « Laisser le chauffeur choisir » laisse snc_scenario = null →
      // on OBLIGE le chauffeur à sélectionner un scénario (DSP/REM…) avant de
      // valider. Exception : DPR (trajet à vide, aucune intervention) — pas de
      // scénario. Olivier 2026-08-09.
      if ((M.source === 'police_snc' || M.source === 'sia_couvert')
          && closeType !== 'dpr' && !M.snc_scenario) {
        setErr('Choisis d\'abord le scénario (DSP / REM…) avant de clôturer.')
        setLoading(false)
        // Ouvre directement le choix au lieu de laisser le chauffeur chercher le bouton.
        if (onsiteV2) { chooserPickedRef.current = false; setScreen('onsite-chooser') }
        return
      }
      // Best-effort : ne bloque pas la clôture si le réseau échoue pile maintenant.
      // Les photos non envoyées restent dans le brouillon et repartent seules.
      let newUrls: string[] = []
      let envoiRate = false
      try { newUrls = await uploadPhotos(photos) } catch { newUrls = []; envoiRate = true }
      const allUrls = [...photoUrls, ...newUrls]
      // Rapport client : les 4 photos doivent être ARRIVÉES, pas seulement prises. Une photo restée sur le téléphone
      // (réseau) faisait répondre « 3 reçues » alors que l'écran en montrait 4 (Matthieu, 1DWI509, 04/12/2026).
      if (reportNeeded && envoiRate && photos.length > 0 && allUrls.length < 4) {
        setErr(t('close.photos_unsent', { n: photos.length }))
        setLoading(false); bgFlush(); return
      }
      // Garde-fou : au moins UNE photo prise (envoyée ou encore en file d'envoi).
      const capturedCount = photoUrls.length + photos.length
      if (closeType !== 'dpr' && capturedCount < 1) { setErr('Ajoutez au moins une photo'); setLoading(false); return }
      // DPR exige toujours un motif (modal ouverte avant le passage en closeType='dpr').
      // Le motif peut venir du flux 2 (écran « Déplacement pour rien ») : on ne
      // le redemande pas. Olivier 2026-08-17, chauffeur bloqué sur BIZH888.
      if (closeType === 'dpr' && !dprMotif && !f2DprMotif) {
        setErr('Motif DPR requis'); setLoading(false); return
      }
      // Olivier 2026-06-05 : envoyer le format BDD canonical (depannage /
       // remorquage / trajet_vide / relivraison) au lieu de DSP/REM/DPR/REL
       // brut. Sinon mission_type='DPR' en BDD -> ne matche aucun helper
       // (isDSP, missionKind), label cote facturation/missions-terminees
       // tombe sur "AUTRE" et l estimation tarif foire.
       const FINAL_TYPE_MAP: Record<string, string> = {
         dsp: 'depannage',
         rem: 'remorquage',
         dpr: 'trajet_vide',
         rel: 'relivraison',
       }
      // Même chose pour « Terminer » : sans ça, on ne saurait jamais où le
      // chauffeur se trouvait quand il a déclaré la mission terminée — et c'est
      // précisément ce qu'on cherche à vérifier. Olivier 2026-08-14.
      const geoDone = await captureGeo()
      const sigLoc = reportNeeded ? (sigGeo || (geoDone ? await locateSignature(geoDone as any) : null)) : null
      const r = await fetch('/api/missions/driver-action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: M.id, action: 'completed', ...(geoDone || {}),
          closing_data: {
            final_mission_type:    FINAL_TYPE_MAP[closeType] || closeType,
            photo_urls:            allUrls.length ? allUrls : undefined,
            closing_notes:         closeNote || undefined,
            signature:             sig || undefined,
            recipient_signature:   destSig || undefined,            // REM : signature destinataire
            signer_last_name:      reportClient && closeType !== 'dpr' ? signerLast.trim() || undefined : undefined,
            signer_first_name:     reportClient && closeType !== 'dpr' ? signerFirst.trim() || undefined : undefined,
            signer_lat:            sigLoc?.lat ?? undefined,
            signer_lng:            sigLoc?.lng ?? undefined,
            signer_place:          sigLoc?.place ?? undefined,
            signature_name:        reportClient && closeType !== 'dpr' && (signerLast.trim() || signerFirst.trim()) ? `${signerFirst.trim()} ${signerLast.trim()}`.trim() : undefined,
            discharge_data:        disch.length > 0 ? disch : undefined,
            dpr_motif:             closeType === 'dpr' ? (dprMotif || undefined) : undefined,
            dpr_motif_label:       closeType === 'dpr' ? (
              dprMotif === 'autre'
                ? dprMotifAutre.trim()
                : DPR_MOTIFS.find(m => m.id === dprMotif)?.label
            ) : undefined,
            dpr_converted_from_rem: dprFromRem || undefined,
          },
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Erreur')
      if (!photosRef.current.length) clearDraft()   // garde le brouillon si des photos restent à envoyer
      reloadMission()
    } catch (e: any) { setErr(e.message || 'Erreur') }
    finally { setLoading(false) }
  }

  // Recharge la fiche (cache-bust) — extrait pour être réutilisé après le popup Touring.
  const reloadMission = () => {
    const __url = new URL(window.location.href)
    __url.searchParams.set('t', String(Date.now()))
    recharger(__url.toString())
  }


  // Suite du flux « mise en parc » : dépôt par défaut si aucun n'est choisi, puis
  // l'écran de parc VD Soft (ou la demande d'adresse pour un REM dispatché).
  // Appelée par le flux 2 après un résultat « parked ».
  // Mise en parc d'un remorquage dont la panne est déjà connue : le véhicule
  // n'arrive pas au garage, donc pas d'écran « livraison » (réceptionnaire, clé,
  // signature). On prévient l'assistance en arrière-plan avec la panne déjà
  // choisie, puis directement l'écran de mise en parc (Olivier 29/09/2026).
  // Panne inconnue ou assistance qui refuse → l'écran de clôture reste en secours.
  const quickPark = async (): Promise<boolean> => {
    const motif = String((M as any).panne_motif || '').trim()
    // Pas de diagnostic sur la fiche (remorquage direct Touring) : le serveur prend la panne déjà donnée par Touring
    // (autoMotif) ; s'il ne la trouve pas, l'écran de clôture reste en secours (Franck 29/10/2026).
    if (!motif && (M as any).source_format !== 'comex') return false
    setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/missions/${M.id}/cloture`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcome: 'park', motifKey: motif || null, autoMotif: !motif, dprCode: null, common: { signature: null, signaturePng: null, keyRecovered: null, keyLocation: null, vehicleLocation: null, vin: '', km: '', remark: '' } }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) return false
      if (j.queued) setErr("Enregistré ✅ — l'assistance est injoignable pour l'instant, on s'en occupe automatiquement dès qu'elle revient.")
      await apiSilent('park', { closing_data: { final_mission_type: mType, photo_urls: photoUrls.length ? photoUrls : undefined } })
      setF2Screen('none'); setF2Outcome(null)
      continuePark()
      return true
    } catch { return false } finally { setLoading(false) }
  }

  const continuePark = () => {
    if (!parkDepot) { const def = vrLocs.find(v => (v as any).is_default) || vrLocs[0]; if (def) setParkDepot(def) }
    if (isDispatchRem) { openDestPrompt('park') }
    else { setCloseType('park'); setScreen('close') }
  }

  // Choix à l'arrivée au dépôt : les deux gestes sont exactement ceux des boutons « Mise en parc » et
  // « Arrivé à destination » de l'écran principal.
  const destEstDepot = !!M.destination_address && matchDepot(M.destination_address, vrLocs.map(v => v.address))
  const choixDepotParc = () => {
    setDepotChoix(false)
    if (!parkDepot) { const def = vrLocs.find(v => (v as any).is_default) || vrLocs[0]; if (def) setParkDepot(def) }
    if (flux2) { quickPark().then(ok => { if (!ok) { setF2Outcome('park'); setF2Screen('close') } }); return }
    if (isDispatchRem) { openDestPrompt('park') } else { setCloseType('park'); setScreen('close') }
  }
  const choixDepotFinal = () => {
    setDepotChoix(false)
    if (flux2 && !rel) { setF2Outcome('delivered'); setF2Screen('close'); return }
    setCloseType(rel ? 'rel' : 'rem'); setScreen('close')
  }

  // L'ancien parcours de clôture Touring côté chauffeur (écrans fin technique
  // dépôt 05, DSP fin 00, DSP→REM 02/03, clôture d'action de suivi) a été RETIRÉ
  // le 22/09/2026. Le flux 2 est actif pour tous les chauffeurs sur Touring
  // depuis le 13/08 et c'est le serveur qui écrit chez Touring à la clôture :
  // ces écrans n'avaient plus servi une seule fois en 40 jours (545 clôtures
  // Touring en septembre, toutes par le flux unifié). Le bureau garde le même
  // écran sur la fiche dispatch pour rattraper une clôture manquée.

  // Mission verrouillée tant qu'elle n'est pas acceptée (Olivier 14/10/2026) : le chauffeur voit le
  // type, l'assistance et la commune ; le client, l'adresse, la plaque et la navigation s'ouvrent
  // à « Accepter ». S'il ne peut pas la faire, il la rend au dispatch avec un motif.
  const verrouille = M.status === 'assigned' && !isReadOnly && !!currentUserId && (M as any).assigned_to === currentUserId
  // Espace chauffeur revu (Olivier 29/11/2026, chantier « Vice ») : préversion `chauffeur_v2` (Franck, Olivier, Mobi).
  const { nouveautes } = useEspaceChauffeur()
  const sourceVerrou = useSourceLabel(M.source) || M.source || ''
  const [verrouNow, setVerrouNow] = useState(() => Date.now())
  const [refusEcran, setRefusEcran] = useState<null | 'motif' | 'envoi' | 'fait'>(null)
  const [refusErreur, setRefusErreur] = useState<string | null>(null)
  useEffect(() => {
    if (!verrouille) return
    const t = setInterval(() => setVerrouNow(Date.now()), 15_000)
    return () => clearInterval(t)
  }, [verrouille])

  // Éviter l'hydratation mismatch (localStorage vs SSR)
  if (!mounted) return null

  // Clôture labels (doit être avant les early returns)
  const closeLabels: Record<string, [string, string]> = {
    dsp:  ['bg-green-600',  t('close.label_dsp')],
    rem:  ['bg-blue-600',   t('close.label_rem')],
    rel:  ['bg-purple-600', t('close.label_rel')],
    dpr:  ['bg-ink-faint',  t('close.label_dpr')],
    park: ['bg-amber-500',  t('close.label_park')],
  }
  const [closeBg, closeLabel] = closeLabels[closeType] || ['bg-ink-faint', closeType.toUpperCase()]

  // Message du client à lire avant d'accepter : affiché sur l'écran verrouillé comme sur la vue principale.
  const msgClientModal = msgClient && (M as any).driver_message ? (
            <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4">
              <div className="w-full max-w-md rounded-3xl bg-surface p-6 shadow-2xl">
                <p className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300"><T k="mission_detail.client_msg_title" /></p>
                <p className="mt-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-lg font-bold text-gray-900 whitespace-pre-wrap">{(M as any).driver_message}</p>
                <p className="mt-3 text-sm text-ink-secondary"><T k="mission_detail.client_msg_hint" /></p>
                <button disabled={loading} className="mt-5 w-full min-h-[52px] rounded-2xl bg-blue-600 font-bold text-white disabled:opacity-50"
                  onClick={async () => {
                    const mode = msgClient
                    await fetch(`/api/missions/${M.id}/message-chauffeur`, { method: 'POST' }).catch(() => {})
                    setM(prev => ({ ...prev, driver_message_ack_at: new Date().toISOString() } as any))
                    setMsgClient(null)
                    if (mode === 'accept') api('accept')
                  }}>
                  {msgClient === 'accept' ? <T k="mission_detail.client_msg_accept" /> : <T k="mission_detail.client_msg_ok" />}
                </button>
              </div>
            </div>
  ) : null

  const accepterMission = () => ((M as any).driver_message && !(M as any).driver_message_ack_at) ? setMsgClient('accept') : api('accept')
  const rendreMission = async (motif: string) => {
    setRefusEcran('envoi'); setRefusErreur(null)
    try {
      const r = await fetch(`/api/missions/${M.id}/refus-chauffeur`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ motif }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setRefusErreur(j.error || t('mission_detail.cannot_error')); setRefusEcran('motif'); return }
      setRefusEcran('fait')
    } catch { setRefusErreur(t('mission_detail.cannot_error')); setRefusEcran('motif') }
  }

  if (verrouille || refusEcran === 'fait') {
    const depuis = (M as any).assigned_at ? Math.max(0, Math.floor((verrouNow - new Date((M as any).assigned_at).getTime()) / 60_000)) : null
    const typeKey = rel ? 'mission_detail.lock_type_rel' : rem ? 'mission_detail.lock_type_rem' : ['DSP', 'depannage', 'reparation_place'].includes(mType) ? 'mission_detail.lock_type_dsp' : 'mission_detail.lock_type_other'
    return (
      <div className="min-h-screen bg-surface px-4 pt-12 pb-[calc(2rem+var(--talkie-space,0px))] flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <button onClick={() => router.push('/mission')} className="w-11 h-11 flex items-center justify-center bg-surface-hover rounded-xl text-ink">←</button>
          <span className="text-ink-muted text-sm font-mono">#{(M as any).mission_number || ''}</span>
        </div>

        {refusEcran === 'fait' ? (
          <>
            <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-5">
              <p className="text-emerald-900 text-xl font-black"><T k="mission_detail.cannot_done_title" /></p>
              <p className="text-emerald-800 mt-1"><T k="mission_detail.cannot_done_body" /></p>
            </div>
            <div className="flex-1" />
            <button onClick={() => router.push('/mission')} className="w-full min-h-[56px] rounded-2xl bg-blue-600 text-white font-bold text-lg"><T k="mission_detail.cannot_back_list" /></button>
          </>
        ) : refusEcran ? (
          <>
            <p className="text-ink text-2xl font-black mt-2"><T k="mission_detail.cannot_title" /></p>
            {refusErreur && <p className="rounded-xl bg-red-50 border border-red-300 text-red-800 px-3 py-2 text-sm font-semibold">{refusErreur}</p>}
            {(['autre_mission', 'camion', 'indisponible'] as const).map(k => (
              <button key={k} disabled={refusEcran === 'envoi'} onClick={() => rendreMission(k)}
                className="w-full min-h-[56px] rounded-2xl border-2 border-ink-faint/40 bg-surface text-ink font-bold text-base disabled:opacity-50">
                <T k={`mission_detail.cannot_${k}`} />
              </button>
            ))}
            <div className="flex-1" />
            <button disabled={refusEcran === 'envoi'} onClick={() => { setRefusEcran(null); setRefusErreur(null) }}
              className="w-full min-h-[52px] rounded-2xl bg-surface-hover text-ink font-bold disabled:opacity-50"><T k="mission_detail.cannot_cancel" /></button>
          </>
        ) : (
          <>
            {depuis != null && (
              <span className={`self-start px-3 py-1 rounded-full text-sm font-bold ${depuis >= 10 ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}>
                <T k="mission_detail.lock_since" params={{ n: depuis }} />
              </span>
            )}
            <div className="rounded-2xl border bg-surface p-4">
              <p className="text-ink-muted text-[11px] font-bold uppercase tracking-wide"><T k="mission_detail.lock_mission" /></p>
              <p className="text-ink text-2xl font-black mt-0.5"><T k={typeKey} /></p>
              {sourceVerrou && <p className="text-ink-secondary font-semibold">{sourceVerrou}</p>}
            </div>
            <div className="rounded-2xl border bg-surface p-4">
              <p className="text-ink-muted text-[11px] font-bold uppercase tracking-wide"><T k="mission_detail.lock_where" /></p>
              <p className="text-ink text-2xl font-black mt-0.5">{(M as any).incident_city || '—'}</p>
              <p className="text-ink-muted text-sm"><T k="mission_detail.lock_city_only" /></p>
            </div>
            <div className="rounded-2xl border bg-surface p-4">
              <p className="text-ink-muted text-[11px] font-bold uppercase tracking-wide"><T k="mission_detail.lock_hidden_title" /></p>
              <div className="mt-2 grid gap-2" aria-hidden>
                <div className="h-3 w-2/3 rounded bg-ink-faint/30" /><div className="h-3 w-11/12 rounded bg-ink-faint/30" /><div className="h-3 w-1/2 rounded bg-ink-faint/30" />
              </div>
              <p className="text-ink-secondary text-sm font-semibold mt-3"><T k="mission_detail.lock_hidden_msg" /></p>
            </div>
            <div className="flex-1" />
            <button onClick={accepterMission} disabled={loading}
              className="w-full min-h-[60px] rounded-2xl bg-blue-600 disabled:opacity-50 text-white font-black text-xl">
              {loading ? <T k="mission_detail.loading" /> : <T k="mission_detail.btn_accept" />}
            </button>
            <button onClick={() => setRefusEcran('motif')} disabled={loading}
              className="w-full min-h-[48px] rounded-2xl border-2 border-red-500 text-red-600 font-bold disabled:opacity-50">
              <T k="mission_detail.btn_cannot" />
            </button>
          </>
        )}
        {msgClientModal}
      </div>
    )
  }

  // ── FLUX 2 : page « Action » puis clôture universelle ──────────────────────
  // Gaté : sans `flux2`, rien de ce bloc ne peut s'afficher (f2Screen ne change
  // jamais). Le reste du fichier — l'intégralité du flux actuel — est intact.
  // Règle : 3 photos minimum (véhicule, châssis, compteur). Les catégories sont un
  // GUIDE, pas un péage : un chauffeur qui a déjà 3 photos ou plus n'est pas renvoyé
  // les refaire — sinon on bloque quelqu'un qui a fait le travail. Olivier 2026-08-11.
  const f2Photos3 = (() => {
    const cov: string[] = Array.isArray(M.photo_categories_covered) ? M.photo_categories_covered : []
    if (['km', 'vehicule', 'vin'].every(c => cov.includes(c))) return true
    return totPh >= 3
  })()

  if (flux2 && f2Screen === 'action') {
    return (
      <ActionScreen
        missionId={M.id}
        plate={M.vehicle_plate}
        vehicle={[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ')}
        prise={f2Prise}
        onPrise={async p => {
          // Marqueur de TARIF, pas une issue : on reclasse la source et on relit la
          // fiche (le montant Siabis est recalculé côté serveur). Surtout PAS
          // setSiabisSource ici : il recharge la page et ferait perdre cet écran.
          const prev = f2Prise
          setF2Prise(p)
          const newSource = p === 'standard' ? (init.source || 'touring') : p
          if (M.source === newSource) return
          try {
            const r = await fetch(`/api/missions/${M.id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ source: newSource }),
            })
            if (!r.ok) throw new Error('patch')
            const fresh = await fetch(`/api/missions/${M.id}`, { cache: 'no-store' }).then(x => x.json()).catch(() => null)
            if (fresh?.mission) setM(fresh.mission)
            else setM(prevM => ({ ...prevM, source: newSource }))
            // Retour au tarif normal : le serveur remet le balisage à false —
            // l'écran doit suivre, sinon il affiche « Oui » sur une mission qui
            // n'a plus de balisage facturé.
            setF2Balisage(!!(fresh?.mission as any)?.snc_requires_balisage)
          } catch { setF2Prise(prev); setErr('Impossible de changer la prise en charge') }
        }}
        balisage={f2Balisage}
        onBalisage={async v => {
          const prev = f2Balisage
          setF2Balisage(v)
          try {
            // Le PATCH recalcule amount_to_collect côté serveur (le balisage est
            // un champ de tarification). On relit la fiche pour que le garde-fou
            // d'encaissement voie tout de suite le bon montant.
            const r = await fetch(`/api/missions/${M.id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ snc_requires_balisage: v }),
            })
            if (!r.ok) throw new Error('patch')
            const fresh = await fetch(`/api/missions/${M.id}`, { cache: 'no-store' }).then(x => x.json()).catch(() => null)
            if (fresh?.mission) setM(fresh.mission)
            else setM(prevM => ({ ...prevM, snc_requires_balisage: v } as any))
          } catch { setF2Balisage(prev); setErr('Impossible d’enregistrer le balisage') }
        }}
        canLoad={rem && !rel && !loaded && M.status === 'in_progress'}
        onLoad={() => { setF2Screen('none'); api('load_vehicle') }}
        onDprCodes={setF2Dpr}
        onPick={async o => {
          if (o === 'dpr' && M.source === 'police_snc') { openSncDpr(); return }
          if (o === 'park' && await quickPark()) return
          setF2Outcome(o); setF2Screen('close')
        }}
        onBack={() => setF2Screen('none')}
        // Type Siabis + balisage masqués seulement s'ils ont été décidés sur l'écran
        // « Sur place » (scénario posé). Sinon on les montre ici : 2CEE863 (Franck,
        // 29/09/2026) arrivait sans scénario, et sans moyen de déclarer le balisage.
        onsiteV2={onsiteV2 && !!M.snc_scenario}
      />
    )
  }

  if (flux2 && f2Screen === 'close' && f2Outcome) {
    return (
      <CloseScreen
        missionId={M.id}
        outcome={f2Outcome}
        plate={M.vehicle_plate}
        vehicle={[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ')}
        fallbackVin={(M as any).vehicle_vin || (M as any).vehicle_vin_partial || ''}
        fallbackKm={(M as any).vehicle_mileage ?? ''}
        photosDone={f2Photos3}
        dprCodes={f2Dpr}
        onNeedPhotos={() => { setF2Screen('none'); goPhotos('main') }}
        onBack={() => setF2Screen('action')}
        onDone={async r => {
          // La transformation assistance est faite. On enchaîne sur la clôture
          // VD Soft habituelle, préremplie — rien n'est perdu (photos, décharge,
          // encaissement, parc) et le chauffeur n'a plus qu'à valider.
          setF2Screen('none'); setF2Outcome(null)
          // Plateforme de l'assistance injoignable : c'est enregistré et rattrapé
          // automatiquement. On le dit simplement, sans bloquer quoi que ce soit.
          if (r.queued) setErr("Enregistré ✅ — l'assistance est injoignable pour l'instant, on s'en occupe automatiquement dès qu'elle revient.")
          if (r.common.remark) setCloseNote(r.common.remark)
          if (r.common.signaturePng) setSig(r.common.signaturePng)
          if (r.outcome === 'dpr') {
            if (r.dprCode) setF2DprMotif({ code: r.dprCode, label: r.dprLabel || r.dprCode })
            setCloseType('dpr'); setScreen('close'); return
          }
          if (r.outcome === 'delivered' && sncAmountUnresolved) { setErr(t('mission_detail.snc_amount_unresolved')); setScreen('main'); return }
          if (r.outcome === 'delivered') { setCloseType('rem');  setScreen('close'); return }
          if (r.outcome === 'park') {
            // Olivier 10/09/2026 (2EMF957) : la mise en parc VD Soft est
            // enregistrée TOUT DE SUITE (dépôt et zone par défaut de la source,
            // photos, signature, clé déjà saisis ici) — si le chauffeur quitte
            // l'écran suivant, la voiture est quand même au parc chez nous comme
            // chez l'assistance. L'écran parc qui suit ne fait que compléter
            // (dépôt/zone, roulant, clé) : le serveur le traite en complément.
            await apiSilent('park', {
              park_data:    { key_location: r.common.keyLocation || undefined },
              closing_data: {
                final_mission_type: mType,
                photo_urls: photoUrls.length ? photoUrls : undefined,
                signature:  r.common.signaturePng || undefined,
                closing_notes: r.common.remark || undefined,
              },
            })
            continuePark(); return
          }
          if (r.outcome === 'rem' || r.outcome === 'rem_vr') {
            // ── LE CHARGEMENT DÉCOULE DE LA DÉCISION (Olivier 2026-08-21) ────
            // « La validation de l'adresse et de la demande de REM active
            //   automatiquement le véhicule chargé. »
            // Il vient de dire qu'il l'emmène et où : lui redemander de
            // confirmer qu'il a chargé est un clic pour rien. La fiche revient
            // donc déjà chargée, avec ses deux vraies issues — arrivé à
            // destination, ou mise en parc.
            //
            // ⚠️ SANS RECHARGER LA PAGE. `api()` termine par un
            // `window.location.href` : au bout d'un couloir, sur un téléphone,
            // cette navigation complète fait disparaître la fiche des yeux du
            // chauffeur le temps du rechargement — et s'il retape sur « Chargé
            // sur camion » pendant ce temps, il tombait sur une erreur. Ici on
            // met simplement la fiche à jour sur place. Cas 1BIL216, Fred, le
            // 28/08 à 22h35 (Olivier 2026-08-31).
            apiSilent('load_vehicle')
            return
          }
          setCloseType('dsp'); setScreen('close')
        }}
      />
    )
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ÉCRANS FULLSCREEN
  // ══════════════════════════════════════════════════════════════════════════

  // ── Écran PLEIN & BLOQUANT « Qu'est-ce qu'on fait ? » (onsiteV2) ───────────
  // Après « Sur place » sur une fiche Siabis : choix du TYPE de mission + du
  // scénario. Pas de bouton retour → le chauffeur DOIT choisir. 2026-08-20.
  if (onsiteV2 && screen === 'onsite-chooser') {
    const isSC = M.source === 'sia_couvert'
    const typeBtn = (src: 'police_snc' | 'sia_couvert', emoji: string, label: string, sub: string) => (
      <button type="button" disabled={loading} onClick={() => chooserSetType(src)}
        className={`w-full p-3 rounded-xl border text-left text-sm disabled:opacity-50 ${M.source === src ? 'bg-blue-100 border-blue-600 font-semibold text-ink' : 'bg-surface-2 border text-ink-secondary'}`}>
        {emoji} {label}<span className="text-ink-muted text-xs block font-normal">{sub}</span>
      </button>
    )
    const scenarioTiles: { key: 'dsp' | 'rem_client' | 'rem_depot' | 'rem_direct'; label: string; desc: string }[] = [
      // Véhicule déjà sur le camion : ce n'est plus un dépannage sur place.
      ...(M.loaded_at ? [] : [{ key: 'dsp' as const, label: '🔧 DSP — Dépannage sur place', desc: isSC ? "Réparation sur place, facturée à l'assistance (pas d'encaissement)." : 'Réparation sur place, le client paie en direct.' }]),
      ...(M.source === 'police_snc' ? [{ key: 'rem_client' as const, label: '🚛 REM avec paiement immédiat', desc: 'Remorquage vers la destination du client, paiement immédiat.' }] : []),
      ...(isSC ? [{ key: 'rem_direct' as const, label: '🚛 REM directe', desc: 'Remorquage direct sans passage dépôt (forfait SC + km).' }] : []),
      { key: 'rem_depot', label: '🏢 REM vers dépôt', desc: isSC ? 'Zone Transit, relivraison ultérieure au tarif assistance.' : sncDepotEstFinal(M.vehicle_plate) ? 'Véhicule étranger : notre dépôt est l\'arrivée, le client paie maintenant.' : 'Zone Transit, le client passera au bureau ensuite.' },
    ]
    return (
      <div className="fixed inset-0 bg-page z-40 flex flex-col">
        <div className="bg-surface border-b border px-4 pt-12 pb-4 flex-shrink-0">
          <p className="text-ink font-bold text-lg">Qu&apos;est-ce qu&apos;on fait&nbsp;?</p>
          <p className="text-ink-muted text-xs truncate">{[M.client_name, plate(M.vehicle_plate), M.incident_address].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Type de mission */}
          <div className="bg-surface border border rounded-2xl p-3 space-y-2">
            <p className="text-ink-secondary text-xs font-bold uppercase tracking-wide">Type de mission</p>
            {typeBtn('police_snc', '🔴', 'Siabis — Non couvert', 'Le client paie sur place')}
            {typeBtn('sia_couvert', '🔵', 'Siabis — Couvert', 'Facturé à l’assistance, rien à encaisser')}
            {(M as any).origin_source && (
              <button type="button" disabled={loading} onClick={revertToOrigin}
                className="w-full p-3 rounded-xl border border-dashed border-blue-300 text-left text-sm bg-surface-2 text-ink-secondary disabled:opacity-50">
                ↩️ Ceci n&apos;est pas un Siabis<span className="text-ink-muted text-xs block font-normal">Hors autoroute → repasse sur l&apos;assistance d&apos;origine (facturé à l&apos;assistance)</span>
              </button>
            )}
          </div>
          {/* Balisage — 2ᵉ question, AVANT le scénario (il entre dans le tarif). */}
          <div className="bg-surface border rounded-2xl p-3 space-y-2">
            <p className="text-ink-secondary text-xs font-bold uppercase tracking-wide">Balisage&nbsp;? <span className="text-ink-muted font-normal normal-case">véhicule de sécurité (autoroute / voie rapide) — supplément SIABAL</span></p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={loading} onClick={() => setSncBalisage(true)}
                className={`py-3 rounded-xl border text-sm font-semibold disabled:opacity-50 ${M.snc_requires_balisage ? 'bg-amber-100 border-amber-500 text-amber-800' : 'bg-surface-2 border text-ink-secondary'}`}>Oui</button>
              <button type="button" disabled={loading} onClick={() => setSncBalisage(false)}
                className={`py-3 rounded-xl border text-sm font-semibold disabled:opacity-50 ${!M.snc_requires_balisage ? 'bg-blue-100 border-blue-600 text-ink' : 'bg-surface-2 border text-ink-secondary'}`}>Non</button>
            </div>
            {/* Remorque — même cadre que le balisage : les majorations ensemble (Olivier 17/10/2026). */}
            <p className="text-ink-secondary text-xs font-bold uppercase tracking-wide pt-1">Remorque&nbsp;? <span className="text-ink-muted font-normal normal-case">le véhicule tire une remorque — +50 % sur la prise en charge et les km</span></p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={loading} onClick={() => setSncRemorque(true)}
                className={`py-3 rounded-xl border text-sm font-semibold disabled:opacity-50 ${M.snc_remorque ? 'bg-amber-100 border-amber-500 text-amber-800' : 'bg-surface-2 border text-ink-secondary'}`}>Oui</button>
              <button type="button" disabled={loading} onClick={() => setSncRemorque(false)}
                className={`py-3 rounded-xl border text-sm font-semibold disabled:opacity-50 ${!M.snc_remorque ? 'bg-blue-100 border-blue-600 text-ink' : 'bg-surface-2 border text-ink-secondary'}`}>Non</button>
            </div>
          </div>

          {/* Scénario */}
          <div className="space-y-2">
            <p className="text-ink-secondary text-xs font-bold uppercase tracking-wide px-1">Que fait-on du véhicule&nbsp;?</p>
            {scenarioTiles.map(opt => (
              <button key={opt.key} type="button" disabled={sncSaving !== null || loading}
                onClick={() => chooserPickScenario(opt.key)}
                className="w-full p-4 rounded-2xl border bg-surface text-left active:scale-[0.99] active:border-blue-500 transition disabled:opacity-50">
                <div className="text-ink font-semibold">{opt.label}</div>
                <div className="text-ink-muted text-xs mt-0.5">{opt.desc}</div>
                {sncSaving === opt.key && <div className="text-blue-700 text-xs mt-1">⏳ Application en cours…</div>}
              </button>
            ))}
            {/* Déplacement pour rien : absent de cet écran bloquant, le chauffeur restait coincé (Sebastien, 2JSG820,
                30/10/2026 — pas la première fois). Même chemin que partout ailleurs : Siabis non couvert → demande
                validée par le dispatch ; couvert → écran DPR de l'assistance. */}
            {!M.loaded_at && (
              <button type="button" disabled={sncSaving !== null || loading}
                onClick={() => {
                  chooserPickedRef.current = true
                  setScreen('main')
                  if (M.source === 'police_snc') { openSncDpr(); return }
                  if (flux2) { setF2Outcome('dpr'); setF2Screen('close') } else { setCloseType('dpr'); setScreen('close') }
                }}
                className="w-full p-4 rounded-2xl border border-dashed bg-surface text-left active:scale-[0.99] transition disabled:opacity-50">
                <div className="text-ink font-semibold">{t('mission_detail.chooser_dpr')}</div>
                <div className="text-ink-muted text-xs mt-0.5">{t('mission_detail.chooser_dpr_desc')}</div>
              </button>
            )}
          </div>
          {err && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-xl px-3 py-2">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
        </div>
      </div>
    )
  }

  // ── Photos (wizard guidé par catégorie) ───────────────────────────────────
  if (screen === 'photos') {
    // Catégories suggérées au chauffeur. Le compteur n'est pas tagué côté DB
    // (pas de migration nécessaire) — c'est un guide visuel pour qu'il pense à
    // toutes les vues importantes. Le seuil "couverte" = au moins 1 photo prise
    // après ouverture de la catégorie (via le state local catPhotos).
    // 3 categories photo simplifiees (Olivier 2026-05-23) : plusieurs
    // photos possibles par categorie. Triees alpha pour coherence UX.
    // Le scan OCR plaque/VIN reste dans VehSheet via le bouton scan dedie.
    const PHOTO_CATS: Array<{ id: string; icon: string; label: string; hint: string; required?: boolean }> = [
      { id: 'km',       icon: '🔢', label: 'Kilométrage', hint: 'Compteur lisible',                                          required: true },
      { id: 'vehicule', icon: '🚗', label: 'Véhicule',    hint: 'Avant, arrière, côtés, intérieur, défauts (multi-photos)', required: true },
      { id: 'vin',      icon: '🆔', label: 'VIN',         hint: 'Numéro de châssis visible',                                  required: true },
    ]
    // Catégories couvertes : persistées en BDD via photo_categories_covered
    // pour partage cross-device (PC ↔ iPhone ↔ wrapper). Fallback localStorage
    // pour edge cases avant que la mission soit refresh.
    const lsKey = `photo-cats-${M.id}`
    const coveredFromDb: string[] = Array.isArray(M.photo_categories_covered)
      ? M.photo_categories_covered : []
    const coveredFromLs: string[] = (() => {
      try { return JSON.parse(localStorage.getItem(lsKey) || '[]') } catch { return [] }
    })()
    const coveredCats: string[] = Array.from(new Set([...coveredFromDb, ...coveredFromLs]))

    const markCovered = (catId: string) => {
      // Update local immediat (visuel) puis sync BDD en arriere-plan.
      const next = Array.from(new Set([...coveredCats, catId]))
      localStorage.setItem(lsKey, JSON.stringify(next))
      setM(prev => ({ ...prev, photo_categories_covered: next }))
      // Persistance BDD multi-device (best effort, ne bloque pas l UX).
      fetch('/api/missions/driver-action', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ mission_id: M.id, action: 'mark_photo_category', category: catId }),
      }).catch(e => console.error('[mark_photo_category]', e))
    }
    const requiredCats = PHOTO_CATS.filter(c => c.required).map(c => c.id)
    const allRequiredDone = requiredCats.every(id => coveredCats.includes(id))

    return (
      <ScreenWrap title="Photos" sub={`${totPh} photo${totPh !== 1 ? 's' : ''} · ${coveredCats.length}/${PHOTO_CATS.length} catégories couvertes`} back={() => setScreen(photosFrom)}>
        <input ref={photoRef} type="file" accept="image/*" multiple className="hidden"
          onChange={e => {
            // La catégorie cliquée a été stockée dans data-cat sur le button
            const cat = (photoRef.current as any)?.dataset?.cat
            if (cat) markCovered(cat)
            addPhotos(e.target.files)
          }} />

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
          {/* Relivraison : les photos de l'enlèvement sont déjà au dossier, en
              lecture seule — on n'ajoute ici que celles de la relivraison. */}
          {parentPhotos.length > 0 && <ParentPhotosStrip urls={parentPhotos} className="mb-1" />}
          {/* Aperçu des photos déjà prises */}
          {photos.length > 0 && (
            <p className="text-sm font-medium text-amber-500">{t('close.photos_sent_of', { sent: photoUrls.length, total: photoUrls.length + photos.length })}</p>
          )}
          {previews.length > 0 && (
            <div className="grid grid-cols-3 gap-2 mb-3">
              {photoUrls.map((url, i) => (
                <div key={`u${i}`} className="relative aspect-square rounded-xl overflow-hidden">
                  <img src={url} className="w-full h-full object-cover" />
                  <div className="absolute bottom-0 left-0 right-0 bg-green-600/70 text-ink text-xs text-center">✓</div>
                  <button onClick={async () => {
                    const newUrls = photoUrls.filter((_, j) => j !== i)
                    setPhotoUrls(newUrls); setPreviews(p => p.filter((_, j) => j !== i))
                    saveDraft({ photoUrls: newUrls })
                    await fetch('/api/missions/driver-action', {
                      method: 'POST', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ mission_id: M.id, action: 'save_photos', photo_urls: newUrls }),
                    }).catch(() => {})
                  }} className="absolute top-1 right-1 w-6 h-6 bg-black/70 rounded-full text-ink text-xs flex items-center justify-center">✕</button>
                </div>
              ))}
              {previews.slice(photoUrls.length).map((src, i) => (
                <div key={`f${i}`} className="relative aspect-square rounded-xl overflow-hidden">
                  <img src={src} className="w-full h-full object-cover" />
                  <div className="absolute bottom-0 left-0 right-0 bg-amber-500/70 text-ink text-xs text-center">⏳ envoi…</div>
                  <button onClick={() => { setPhotos(p => p.filter((_, j) => j !== i)); setPreviews(p => p.filter((_, j) => j !== i + photoUrls.length)) }}
                    className="absolute top-1 right-1 w-5 h-5 bg-black/70 rounded-full text-ink text-xs flex items-center justify-center">✕</button>
                </div>
              ))}
            </div>
          )}

          {/* Wizard : carte par catégorie */}
          <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">Que photographier ?</p>
          <div className="grid grid-cols-2 gap-2">
            {PHOTO_CATS.map(cat => {
              const done = coveredCats.includes(cat.id)
              return (
                <button key={cat.id}
                  onClick={() => {
                    if (isCapacitor) {
                      markCovered(cat.id)
                      capCameraLoop()
                    } else {
                      if (photoRef.current) (photoRef.current as any).dataset.cat = cat.id
                      photoRef.current?.click()
                    }
                  }}
                  className={`relative p-3 rounded-2xl border text-left transition active:scale-95 ${
                    done ? 'bg-green-500/10 border-green-500/40' :
                    cat.required ? 'bg-red-500/5 border-red-500/30 hover:border-red-500/60'
                                 : 'bg-surface border hover:border-zinc-600'
                  }`}>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xl">{cat.icon}</span>
                    {done && <span className="text-green-400 text-xs">✓</span>}
                    {!done && cat.required && <span className="text-red-400 text-[10px] font-bold">REQUIS</span>}
                  </div>
                  <p className={`font-semibold text-sm ${done ? 'text-green-300' : 'text-ink'}`}>{cat.label}</p>
                  <p className="text-ink-muted text-[11px] mt-0.5 leading-tight">{cat.hint}</p>
                </button>
              )
            })}
          </div>

          {/* Catégorie libre / photo générique */}
          {isCapacitor ? (
            // App native : 2 boutons distincts pour exploiter Camera (loop) et
            // pickImages (galerie multi) — UX bien plus rapide que <input type=file>
            <div className="grid grid-cols-2 gap-2 mt-3">
              <button
                onClick={() => { markCovered('autre'); capCameraLoop() }}
                className="py-3 border-2 border-dashed border hover:border-zinc-500 rounded-2xl text-ink-secondary text-sm flex items-center justify-center gap-1.5">
                📷 Caméra
              </button>
              <button
                onClick={() => { markCovered('autre'); capPickGallery() }}
                className="py-3 border-2 border-dashed border hover:border-zinc-500 rounded-2xl text-ink-secondary text-sm flex items-center justify-center gap-1.5">
                🖼️ Galerie
              </button>
            </div>
          ) : (
            <button onClick={() => {
                if (photoRef.current) (photoRef.current as any).dataset.cat = 'autre'
                photoRef.current?.click()
              }}
              className="w-full mt-3 py-3 border-2 border-dashed border hover:border-zinc-500 rounded-2xl text-ink-secondary text-sm">
              + Autre photo (libre)
            </button>
          )}

          {!allRequiredDone && (
            <p className="text-amber-400 text-xs bg-amber-500/10 rounded-xl px-3 py-2 mt-2">
              ⚠ {requiredCats.filter(id => !coveredCats.includes(id)).length} angle(s) requis manquant(s)
            </p>
          )}
          {err && <p className="text-red-400 text-sm mt-3">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
        </div>
        <div className="px-4 py-4 border-t border space-y-2">
          {/* Plus de bouton « Enregistrer » : les photos partent automatiquement
              après chaque prise (autosave + retries). On informe juste si un envoi
              est encore en cours, sans bloquer. Olivier 2026-07-25. */}
          {photos.length > 0 && (
            <p className={`text-center text-sm font-medium ${photosNonGardees ? 'text-red-700' : 'text-amber-700'}`}>{photosNonGardees ? t('mission_detail.photos_non_gardees', { n: String(photos.length) }) : t('mission_detail.photos_en_attente', { n: String(photos.length) })}</p>
          )}
          {photos.length === 0 && previews.length > 0 && (
            <p className="text-center text-emerald-500 text-sm font-medium">✓ Toutes les photos sont enregistrées</p>
          )}
          <button onClick={() => setScreen(photosFrom)} className="w-full py-3.5 bg-surface-hover text-ink-secondary font-semibold rounded-2xl">← Retour</button>
        </div>
      </ScreenWrap>
    )
  }

  // ── Décharge ──────────────────────────────────────────────────────────────
  if (screen === 'decharge') {
    const selectedType = dTypeKey ? getDischarge(dTypeKey) : null

    // Plein ecran : pad de dessin schema de degats
    if (showSchemaPad) {
      return (
        <DamageSchemaPad
          initial={dSchemas}
          onSave={(urls) => { setDSchemas(urls); setShowSchemaPad(false) }}
          onCancel={() => setShowSchemaPad(false)}
        />
      )
    }

    // Etape 1 : selection du type (pas encore de type choisi)
    if (!selectedType) {
      return (
        <ScreenWrap title="Choisir une décharge" back={() => { resetDischargeForm(); setScreen(dischFrom) }}>
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2">
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-1">Type de décharge</p>
            {dTypes.map(t => (
              <button key={t.key} onClick={() => setDTypeKey(t.key)}
                className={`w-full text-left p-3 rounded-2xl border transition active:scale-[0.99] ${
                  t.color === 'green'
                    ? 'bg-green-500/5 border-green-500/30 hover:border-green-500/60'
                    : 'bg-surface border hover:border-zinc-500'
                }`}>
                <p className={`font-semibold text-sm ${t.color === 'green' ? 'text-green-300' : 'text-ink'}`}>{t.label}</p>
                <p className="text-ink-muted text-xs mt-0.5 line-clamp-2">{t.body.split('\n')[0]}</p>
              </button>
            ))}
          </div>
        </ScreenWrap>
      )
    }

    // Etape 2 : saisie + signature pour le type selectionne
    return (
      <ScreenWrap title={selectedType.label} sub="Décharge à faire signer" back={() => setDTypeKey('')}>
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {/* Titre formel + texte juridique en lecture seule */}
          <div className={`rounded-2xl p-4 border ${selectedType.color === 'green' ? 'bg-green-500/5 border-green-500/30' : 'bg-red-500/5 border-red-500/30'}`}>
            <p className={`font-bold text-sm uppercase tracking-wide mb-2 ${selectedType.color === 'green' ? 'text-green-300' : 'text-red-400'}`}>
              {selectedType.title}
            </p>
            <p className="text-ink text-sm whitespace-pre-wrap leading-relaxed">{selectedType.body}</p>
            {selectedType.footnote && (
              <p className="text-ink-muted text-xs italic mt-3">⚠ {selectedType.footnote}</p>
            )}
          </div>

          {/* Commentaire si requis */}
          {selectedType.needsComment && (
            <div>
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">
                {selectedType.commentLabel || 'Commentaire'} *
              </p>
              <textarea rows={3} value={dMotif} onChange={e => setDMotif(e.target.value)}
                placeholder={selectedType.commentLabel || 'Détails…'}
                className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none resize-none" />
            </div>
          )}

          {/* Schéma de dégâts si requis */}
          {selectedType.needsSchema && (
            <div>
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">Schéma de dégâts</p>
              {Object.values(dSchemas).filter(Boolean).length > 0 ? (
                <div className="grid grid-cols-5 gap-1.5 mb-2">
                  {(['top','front','back','left','right'] as const).map(v => (
                    <div key={v} className="aspect-[5/3] bg-white border rounded-lg overflow-hidden flex items-center justify-center">
                      {dSchemas[v]
                        ? <img src={dSchemas[v]} className="w-full h-full object-contain" alt={v} />
                        : <span className="text-ink-faint text-[10px]">—</span>}
                    </div>
                  ))}
                </div>
              ) : null}
              <button onClick={() => setShowSchemaPad(true)}
                className="w-full py-3 border-2 border-dashed border rounded-2xl text-ink-secondary text-sm">
                {Object.values(dSchemas).filter(Boolean).length > 0 ? '✏️ Modifier le schéma' : '📐 Dessiner le schéma'}
              </button>
            </div>
          )}

          {/* Photos si requises */}
          {selectedType.needsPhotos && (
            <div>
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">
                Photos {selectedType.photosHint && <span className="text-ink-faint normal-case">— {selectedType.photosHint}</span>}
              </p>
              {dPhotos.length > 0 && (
                <div className="grid grid-cols-3 gap-2 mb-2">
                  {dPhotos.map((p, i) => (
                    <div key={i} className="relative aspect-square rounded-xl overflow-hidden">
                      <img src={p} className="w-full h-full object-cover" />
                      <button onClick={() => setDPhotos(arr => arr.filter((_, j) => j !== i))}
                        className="absolute top-1 right-1 w-6 h-6 bg-black/70 rounded-full text-ink text-xs flex items-center justify-center">✕</button>
                    </div>
                  ))}
                </div>
              )}
              <button onClick={async () => {
                if (isCapacitor) {
                  try {
                    const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera')
                    while (true) {
                      try {
                        const photo = await Camera.getPhoto({
                          source: CameraSource.Camera, resultType: CameraResultType.DataUrl,
                          quality: 80, saveToGallery: false, allowEditing: false,
                        })
                        if (!photo.dataUrl) break
                        setDPhotos(prev => [...prev, photo.dataUrl!])
                      } catch { break }
                    }
                  } catch (e: any) {
                    if (isUserCancellation(e)) return
                    setErr(`Camera : ${e.message || 'erreur'}`)
                  }
                } else {
                  // Web fallback : input file
                  const input = document.createElement('input')
                  input.type = 'file'; input.accept = 'image/*'; input.multiple = true
                  input.onchange = () => {
                    if (!input.files) return
                    Array.from(input.files).forEach(f => {
                      const r = new FileReader()
                      r.onload = e => setDPhotos(prev => [...prev, e.target?.result as string])
                      r.readAsDataURL(f)
                    })
                  }
                  input.click()
                }
              }} className="w-full py-3 border-2 border-dashed border rounded-2xl text-ink-secondary text-sm">
                📷 Ajouter des photos
              </button>
            </div>
          )}

          {/* Nom du signataire */}
          <div>
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">
              {selectedType.nameFieldLabel || 'Nom du signataire'}
            </p>
            <input value={dName} onChange={e => setDName(e.target.value)} placeholder="Prénom Nom"
              className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none" />
          </div>

          {/* Signature */}
          <div>
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">Signature *</p>
            {!dSig ? (showDSig
              ? <SigPad onSave={d => { setDSig(d); setShowDSig(false) }} />
              : <button onClick={() => setShowDSig(true)} className="w-full py-3 border border-dashed border rounded-xl text-ink-secondary text-sm">✍️ Faire signer</button>)
              : <div><div className="border border-green-500/30 rounded-xl overflow-hidden bg-surface mb-2"><img src={dSig} className="w-full max-h-20 object-contain" /></div>
                  <button onClick={() => setDSig('')} className="text-ink-muted text-xs">Refaire</button></div>}
          </div>
        </div>

        <div className="px-4 py-4 border-t border flex gap-3">
          <button onClick={() => { resetDischargeForm(); setScreen(dischFrom) }}
            className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">Annuler</button>
          <button
            onClick={() => {
              if (!dSig) { setErr('Signature requise'); return }
              if (selectedType.needsComment && !dMotif.trim()) { setErr('Commentaire requis'); return }
              const entry: DischargeEntry = {
                type_key:    selectedType.key,
                motif:       dMotif.trim() || undefined,
                name:        dName.trim() || undefined,
                sig:         dSig,
                photo_urls:  dPhotos.length > 0 ? dPhotos : undefined,
                schema_urls: Object.values(dSchemas).filter(Boolean).length > 0 ? dSchemas : undefined,
                created_at:  new Date().toISOString(),
              }
              const updated = [...disch, entry]
              setDisch(updated); saveDraft({ disch: updated })
              resetDischargeForm(); setErr('')
              setScreen(dischFrom)
            }}
            disabled={!dSig || (selectedType.needsComment && !dMotif.trim())}
            className={`flex-1 py-3 disabled:opacity-40 text-ink font-semibold rounded-2xl text-sm ${selectedType.color === 'green' ? 'bg-green-600' : 'bg-amber-600'}`}>
            Enregistrer
          </button>
        </div>
        {err && <p className="text-red-400 text-xs px-4 pb-2">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
      </ScreenWrap>
    )
  }

  // ── Signature ─────────────────────────────────────────────────────────────
  if (screen === 'sig') return (
    <ScreenWrap title="Signature client" back={() => setScreen('close')}>
      <div className="flex-1 px-4 py-4">
        {sig ? (
          <div>
            <div className="border border-green-500/30 rounded-xl overflow-hidden bg-surface mb-3"><img src={sig} className="w-full max-h-36 object-contain" /></div>
            <p className="text-green-400 text-sm text-center mb-4">✅ Signature enregistrée</p>
            <button onClick={() => setSig('')} className="w-full py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm">Refaire</button>
          </div>
        ) : <SigPad onSave={d => { setSig(d); saveDraft({ sig: d }); if (reportClient) locateSignature() }} />}
      </div>
      {sig && <div className="px-4 py-4 border-t border">
        <button onClick={() => setScreen('close')} className="w-full py-3.5 bg-brand text-white font-semibold rounded-2xl">← Retour</button>
      </div>}
    </ScreenWrap>
  )

  // ── Encaissement ──────────────────────────────────────────────────────────
  // Modal « montant communiqué » — rendu à la fois sur la fiche et sur l'écran de
  // paiement (celui-ci sort par un return anticipé, il n'héritait de rien).
  const setAmtModal = setAmtModalOpen ? (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-3" onClick={e => e.stopPropagation()}>
            <div>
              <p className="text-ink font-semibold">💶 Montant à encaisser</p>
              <p className="text-ink-muted text-xs mt-0.5">Ajoute ou modifie le montant à percevoir auprès du client.</p>
            </div>
            {expectedTvac > 0 && (
              <p className="text-ink-muted text-xs">Montant prévu : <strong className="text-ink">{expectedTvac.toFixed(2)} € TVAC</strong></p>
            )}
            <div>
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-1.5">Montant (€)</p>
              <input
                type="number" step="0.01" min={0}
                value={setAmtValue}
                onChange={e => { setSetAmtValue(e.target.value); setSetAmtPinMode(false); setSetAmtPin(''); setSetAmtNoPin(false); setErr('') }}
                placeholder="0.00"
                autoFocus
                className="w-full bg-surface-hover border border rounded-xl px-3 py-3 text-ink text-2xl font-bold text-center outline-none focus:border-brand"
                disabled={setAmtSubmitting}
              />
            </div>

            {(() => {
              const n = parseFloat(setAmtValue)
              const below = expectedTvac > 0 && !Number.isNaN(n) && n < expectedTvac - 0.01
              if (!below) return null
              const manque = (expectedTvac - n).toFixed(2)
              // Aucun code défini → on renvoie vers le profil.
              if (setAmtNoPin) return (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-amber-900 text-xs space-y-2">
                  <p className="font-semibold">Tu n'as pas encore de code de validation.</p>
                  <p>Impossible d'encaisser moins que le prévu sans code. Encaisse le montant prévu, ou définis ton code depuis la notification de rappel (elle t'y emmène directement).</p>
                  <button onClick={collectFullExpected} disabled={setAmtSubmitting}
                    className="w-full py-2.5 bg-emerald-600 text-white rounded-xl text-sm font-semibold">
                    Encaisser le montant prévu ({expectedTvac.toFixed(2)} €)
                  </button>
                </div>
              )
              return (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 space-y-2.5">
                  <p className="text-amber-900 text-xs font-semibold">⚠️ Montant inférieur au prévu (manque {manque} €).</p>
                  <button onClick={collectFullExpected} disabled={setAmtSubmitting}
                    className="w-full py-2.5 bg-emerald-600 text-white rounded-xl text-sm font-semibold">
                    Encaisser le montant prévu ({expectedTvac.toFixed(2)} €)
                  </button>
                  <p className="text-amber-800 text-[11px] text-center">— ou —</p>
                  {!setAmtPinMode ? (
                    <button onClick={() => { setSetAmtPinMode(true); setErr('') }} disabled={setAmtSubmitting}
                      className="w-full py-2.5 bg-amber-600 text-white rounded-xl text-sm font-semibold">
                      Confirmer ce montant avec mon code
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-amber-900 text-[11px]">Saisis ton code à 4 chiffres pour confirmer cet encaissement inférieur au montant de la mission.</p>
                      <PinInput value={setAmtPin} onChange={setSetAmtPin} disabled={setAmtSubmitting}
                        className="w-full bg-white border border-amber-300 rounded-xl px-3 py-2.5 text-ink text-xl" />
                    </div>
                  )}
                </div>
              )
            })()}

            {err && <p className="text-red-400 text-xs">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
            <div className="flex gap-3">
              <button onClick={() => { setSetAmtModalOpen(false); setSetAmtPinMode(false); setSetAmtPin(''); setSetAmtNoPin(false); setErr('') }} disabled={setAmtSubmitting}
                className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">Annuler</button>
              <button onClick={submitSetAmount} disabled={setAmtSubmitting || !setAmtValue || (setAmtPinMode && setAmtPin.length !== 4)}
                className="flex-1 py-3 bg-brand disabled:opacity-40 text-white font-semibold rounded-2xl text-sm">
                {setAmtSubmitting ? '⏳…' : setAmtPinMode ? 'Confirmer avec le code' : 'Valider'}
              </button>
            </div>
          </div>
        </div>
  ) : null

  // Client VD Assistance avec l'app : pas d'assistant d'encaissement, le paiement se demande dans son app
  // (Olivier 10/10/2026). « Encaisser autrement » rouvre l'écran habituel (terminal) si le client n'y arrive pas.
  if (screen === 'encaissement' && paiementApp && !encaisserAutrement) return (
    <ScreenWrap title={t('mission_detail.pay_app_title')} back={() => setScreen('main')}>
      <PaiementApp missionId={M.id} montant={Math.max(0, Number(M.amount_to_collect || 0) - Number(M.payment_amount || 0))}
        onPaye={async () => {
          const r = await fetch(`/api/missions/${M.id}`, { cache: 'no-store' }).then(x => x.json()).catch(() => null)
          if (r && !r.error) setM(prev => ({ ...prev, ...r }))
          setScreen('main')
        }}
        onAutrement={() => setEncaisserAutrement(true)} />
    </ScreenWrap>
  )

  if (screen === 'encaissement') return (
    <ScreenWrap title={t('cloture.pay_title')} back={() => setScreen('main')}>
      <div className="flex-1 px-4 py-4 space-y-4">
        <div className="bg-brand rounded-2xl p-6 text-center">
          <p className="text-ink/70 text-sm mb-1"><T k="cloture.pay_amount" /></p>
          <p className="text-ink text-4xl font-semibold">{formatEur(M.amount_to_collect || 0)}</p>
        </div>

        {tarifDetail && tarifDetail.lines.length > 0 && (
          <div className="bg-surface border border rounded-2xl p-4 space-y-2">
            <p className="text-ink-secondary text-[11px] font-bold uppercase tracking-wide"><T k="cloture.pay_detail" /></p>
            {tarifDetail.lines.map((l, i) => (
              <div key={i} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-ink-secondary min-w-0">
                  {String(l.name).replace(/\s*[—-]\s*PREVIEW\s*$/i, '')}
                  {l.qty !== 1 && <span className="text-ink-muted"> · {l.qty} × {formatEur(l.price_unit)}</span>}
                </span>
                <span className="text-ink font-semibold tabular-nums flex-shrink-0">{formatEur(l.qty * l.price_unit)}</span>
              </div>
            ))}
            <div className="pt-2 border-t border space-y-1">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-ink-muted"><T k="cloture.pay_htva" /></span>
                <span className="text-ink-secondary tabular-nums">{formatEur(tarifDetail.total_htva)}</span>
              </div>
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-ink-muted"><T k="cloture.pay_tva" /></span>
                <span className="text-ink-secondary tabular-nums">{formatEur(tarifDetail.total_tvac - tarifDetail.total_htva)}</span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-ink font-bold"><T k="cloture.pay_tvac" /></span>
                <span className="text-ink font-bold tabular-nums">{formatEur(tarifDetail.total_tvac)}</span>
              </div>
            </div>
            {Math.abs((M.amount_to_collect ?? 0) - tarifDetail.total_tvac) > 0.5 && (
              <p className="text-amber-600 dark:text-amber-400 text-xs font-semibold pt-1">
                <T k="cloture.pay_diff" />
              </p>
            )}
          </div>
        )}
        {requiredAmount <= 0 && (M as any).amount_to_collect_manual === true
          ? (
            /* Montant volontairement mis à zéro : il n'y a rien à encaisser, et
               proposer « Ouvrir l'encaissement » pour 0,00 € n'a pas de sens.
               Olivier 2026-08-21. */
            <div className="bg-surface border border rounded-2xl p-4 text-center space-y-1">
              <p className="text-ink font-semibold"><T k="cloture.pay_nothing" /></p>
              <p className="text-ink-muted text-sm"><T k="cloture.pay_nothing_hint" /></p>
            </div>
          )
          : paidEffective
          ? (isToInvoice
              ? <div className="bg-amber-600/20 border border-amber-500/30 rounded-2xl p-4 text-center"><p className="text-amber-400 font-semibold">📄 Facture à envoyer</p></div>
              : <div className="bg-green-600/20 border border-green-500/30 rounded-2xl p-4 text-center"><p className="text-green-400 font-semibold">✅ Payée</p></div>)
          : <>
              <a href={buildEncaissementUrl(M as any, { amount: Math.max(0, requiredAmount - (M.payment_amount ?? 0)), returnTo: `/mission/${M.id}` })} onClick={() => setTimeout(() => setPaid(true), 3000)} className="w-full flex items-center justify-center py-4 bg-brand text-white font-semibold rounded-2xl"><T k="cloture.pay_open" /></a>
              {/* « Montant communiqué » : le prix annoncé au client n'est pas celui
                  calculé (accord bureau, tarif donné au téléphone…). Le chauffeur le
                  force ICI, et il devient le montant de la fiche. Sous le prévu, le
                  serveur exige son code personnel : c'est lui qui prend la
                  responsabilité. C'était jusqu'ici un geste caché à 5 taps — personne
                  ne pouvait le deviner. Olivier 2026-08-13. */}
              <button
                onClick={() => { setSetAmtValue(String(M.amount_to_collect || '')); setSetAmtPinMode(false); setSetAmtPin(''); setSetAmtNoPin(false); setErr(''); setSetAmtModalOpen(true) }}
                className="w-full py-3 bg-surface border border text-ink-secondary rounded-2xl text-sm font-semibold">
                ✏️ Montant communiqué — corriger le montant
              </button>
            </>}
        {partiallyPaid && (
          <div className="bg-amber-500/15 border border-amber-500/40 rounded-2xl px-4 py-3 text-center">
            <p className="text-amber-700 dark:text-amber-300 text-sm font-bold">
              Reste à payer {formatEur(Math.max(0, requiredAmount - (M.payment_amount ?? 0)))}
            </p>
            <p className="text-ink-muted text-xs">
              Déjà encaissé {formatEur(M.payment_amount ?? 0)} — le client peut régler le solde autrement.
            </p>
          </div>
        )}
      </div>
      <div className="px-4 py-4 border-t border">
        <button onClick={() => setScreen('main')} className="w-full py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">← Retour</button>
      </div>
      {setAmtModal}
    </ScreenWrap>
  )

  // ── Ajouter / modifier stop ───────────────────────────────────────────────
  if (screen === 'add-stop') return (
    <ScreenWrap title={editStopId ? 'Modifier le stop' : 'Ajouter un stop'} back={() => { setScreen('main'); setEditStopId(null); setNewStopAddr(''); setNewStopLabel(''); setNewStopLat(null); setNewStopLng(null) }}>
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        <div>
          <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">Label <span className="text-ink-faint normal-case">(optionnel)</span></p>
          <input value={newStopLabel} onChange={e => setNewStopLabel(e.target.value)} placeholder="Garage, domicile client…"
            className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none" />
        </div>
        <div>
          <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">Adresse *</p>
          <AddrInput value={newStopAddr} onChange={setNewStopAddr} onPick={(a, lat, lng) => { setNewStopAddr(a); setNewStopLat(lat); setNewStopLng(lng) }} />
        </div>
        {err && <p className="text-red-400 text-sm">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
      </div>
      <div className="px-4 py-4 border-t border space-y-3">
        {editStopId && (
          <button onClick={deleteStop} disabled={loading}
            className="w-full py-3 bg-red-500/10 text-red-600 border border-red-500/30 disabled:opacity-40 rounded-2xl text-sm font-medium">
            🗑️ {t('mission_detail.stop_delete')}
          </button>
        )}
        <div className="flex gap-3">
          <button onClick={() => { setScreen('main'); setEditStopId(null); setNewStopAddr(''); setNewStopLabel(''); setNewStopLat(null); setNewStopLng(null) }} className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">Annuler</button>
          <button onClick={saveStop} disabled={!newStopAddr || loading} className="flex-1 py-3 bg-brand disabled:opacity-40 text-ink font-semibold rounded-2xl text-sm">
            {loading ? '⏳…' : (editStopId ? '✓ Enregistrer' : '+ Ajouter')}
          </button>
        </div>
      </div>
    </ScreenWrap>
  )

  // ── Modifier adresse ──────────────────────────────────────────────────────
  if (screen === 'modify-addr') return (
    <ScreenWrap title="Modifier l'adresse" back={() => setScreen('main')}>
      <div className="flex-1 px-4 py-4 space-y-4">
        <AddrInput
          value={modVal}
          onChange={v => { setModVal(v); setModLat(null); setModLng(null) }}
          onPick={(a, lat, lng) => { setModVal(a); setModLat(lat); setModLng(lng) }} />
        {err && <p className="text-red-400 text-sm">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
      </div>
      <div className="px-4 py-4 border-t border flex gap-3">
        <button onClick={() => setScreen('main')} className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">Annuler</button>
        <button onClick={saveAddr} disabled={!modVal || loading} className="flex-1 py-3 bg-brand disabled:opacity-40 text-ink font-semibold rounded-2xl text-sm">
          {loading ? '⏳…' : 'Enregistrer'}
        </button>
      </div>
    </ScreenWrap>
  )

  // ── Clôture ───────────────────────────────────────────────────────────────
  if (screen === 'close') return (
      <ScreenWrap title={closeType === 'park' ? t('close.title_park') : t('close.title_close')} sub={`${M.client_name || ''} · ${plate(M.vehicle_plate)}`} back={() => setScreen('main')}>
        {/* Pop-up OCR : plaque/VIN lus sur les photos → confirmer/corriger */}
        {ocrModal && (
          <div className="fixed inset-0 bg-black/80 z-[80] flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-surface w-full max-w-sm rounded-3xl p-5 space-y-4 my-4">
              <div className="text-center space-y-1">
                <div className="text-3xl">🔎</div>
                <h2 className="text-ink font-bold text-base"><T k="mission_detail.ocr_title" /></h2>
                <p className="text-ink-faint text-xs"><T k="mission_detail.ocr_hint" /></p>
              </div>
              {ocrModal.vin && (
                <div className="space-y-1.5">
                  <img src={ocrModal.vin.img} alt="VIN" className="w-full h-32 object-cover rounded-xl border border" />
                  <label className="text-ink-muted text-xs font-medium">VIN</label>
                  <input value={ocrVinVal} onChange={e => setOcrVinVal(e.target.value.toUpperCase())}
                    className="w-full bg-surface-2 border rounded-lg px-3 py-2 text-ink text-sm font-mono uppercase tracking-wide outline-none focus:border-brand" />
                </div>
              )}
              {ocrModal.plate && (
                <div className="space-y-1.5">
                  <img src={ocrModal.plate.img} alt="Plaque" className="w-full h-32 object-cover rounded-xl border border" />
                  <label className="text-ink-muted text-xs font-medium flex items-center gap-1.5 flex-wrap">
                    <T k="mission_detail.ocr_plate" />
                    {ocrModal.plateFromVin && <span className="text-amber-500"><T k="mission_detail.ocr_ref_chassis" /></span>}
                  </label>
                  <input value={ocrPlateVal} onChange={e => setOcrPlateVal(e.target.value.toUpperCase())}
                    className="w-full bg-surface-2 border rounded-lg px-3 py-2 text-ink text-sm font-mono uppercase tracking-wide outline-none focus:border-brand" />
                </div>
              )}
              <div className="flex gap-2 pt-1">
                <button onClick={() => setOcrModal(null)} disabled={ocrSaving}
                  className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">
                  <T k="mission_detail.ocr_ignore" />
                </button>
                <button onClick={saveOcrVehicle} disabled={ocrSaving}
                  className="flex-1 py-3 bg-blue-600 disabled:opacity-50 text-white font-bold rounded-2xl text-sm">
                  {ocrSaving ? '⏳…' : <T k="mission_detail.ocr_confirm" />}
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">

          {/* Type de clôture — informatif, non modifiable ici */}
          <div className={`${closeBg} rounded-2xl px-4 py-3 flex items-center gap-3`}>
            <span className="text-ink font-bold text-sm">{closeLabel}</span>
          </div>

          {/* Sélection dépôt — uniquement pour Mise en parc */}
          {closeType === 'park' && (
            <div className="bg-surface border border-amber-500/30 rounded-2xl p-4">
              <p className="text-amber-400 text-xs uppercase tracking-widest font-semibold mb-2"><T k="close.depot_label" /></p>
              <div className="space-y-2">
                {vrLocs.length === 0
                  ? <p className="text-ink-faint text-sm"><T k="close.no_depot" /></p>
                  : vrLocs.map(vr => {
                      const selected = parkDepot?.id === vr.id
                      return (
                        <button key={vr.id} onClick={() => setParkDepot(vr)}
                          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition active:scale-95 ${
                            selected ? 'bg-amber-500/15 border border-amber-500/60' : 'bg-surface border border hover:border-zinc-600'
                          }`}>
                          <span className="text-lg">{selected ? '🅿️' : '◯'}</span>
                          <div className="flex-1 min-w-0">
                            <p className="text-ink text-sm font-medium">{vr.name}{(vr as any).is_default ? ` ${t('close.default_paren')}` : ''}</p>
                            <p className="text-ink-muted text-xs truncate">{vr.address}</p>
                          </div>
                        </button>
                      )
                    })}
              </div>
              {M.destination_address && (
                <p className="text-blue-400/80 text-xs mt-3">{t('close.redelivery_to_save')} : {M.destination_address}</p>
              )}
            </div>
          )}

          {/* Emplacement de la clé — obligatoire à la mise en parc. Olivier 2026-06-18. */}
          {closeType === 'park' && (
            <div className="bg-surface border border-amber-500/30 rounded-2xl p-4">
              <p className="text-amber-400 text-xs uppercase tracking-widest font-semibold mb-2"><T k="close.key_where" /></p>
              <div className="grid grid-cols-2 gap-2">
                {KEY_LOCATIONS.map(k => {
                  const selected = keyLocation === k.value
                  return (
                    <button key={k.value} onClick={() => setKeyLocation(k.value)}
                      className={`flex items-center gap-2 px-3 py-2.5 rounded-xl text-left transition active:scale-95 ${
                        selected ? 'bg-amber-500/15 border border-amber-500/60' : 'bg-surface border border hover:border-zinc-600'
                      }`}>
                      <span className="text-lg flex-shrink-0">{k.icon}</span>
                      <span className="text-ink text-xs font-medium leading-tight">{t(`key_loc.${k.value}`)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Véhicule roulant / non roulant — OBLIGATOIRE (demande Axel 2026-07-05). */}
          {closeType === 'park' && (
            <div className="bg-surface border border-amber-500/30 rounded-2xl p-4">
              <p className="text-amber-400 text-xs uppercase tracking-widest font-semibold mb-2"><T k="mission_detail.vehicle_state" /></p>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setIsRollable(true)}
                  className={`flex items-center justify-center gap-2 px-3 py-3 rounded-xl font-medium text-sm transition active:scale-95 ${isRollable === true ? 'bg-green-500/20 border border-green-500/60 text-green-300' : 'bg-surface border border hover:border-zinc-600 text-ink'}`}>
                  <T k="mission_detail.rollable_yes" />
                </button>
                <button onClick={() => setIsRollable(false)}
                  className={`flex items-center justify-center gap-2 px-3 py-3 rounded-xl font-medium text-sm transition active:scale-95 ${isRollable === false ? 'bg-red-500/20 border border-red-500/60 text-red-300' : 'bg-surface border border hover:border-zinc-600 text-ink'}`}>
                  <T k="mission_detail.rollable_no" />
                </button>
              </div>
            </div>
          )}

          {/* Récap éditable — chaque ligne cliquable mène à l'écran correspondant */}
          <div className="bg-surface border border rounded-2xl divide-y divide-[#2a2a2a]">
            <div className="px-4 py-3">
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium"><T k="close.recap_title" /></p>
            </div>

            {/* Véhicule — éditable */}
            <button onClick={() => setShowVeh(true)}
              className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition text-left">
              <div className="flex-1 min-w-0">
                <p className="text-ink-muted text-xs"><T k="close.vehicle" /></p>
                <p className="text-ink text-sm font-medium truncate">
                  {[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ') || '—'} · {plate(M.vehicle_plate)}
                </p>
              </div>
              <span className="text-blue-400 text-xs flex-shrink-0">✏️</span>
            </button>

            {/* Itinéraire complet : prise en charge → stops → destination (dernière) */}
            <div className="px-4 py-3 space-y-1.5">
              <p className="text-ink-muted text-xs"><T k="close.route" /></p>
              <p className="text-ink text-sm flex items-start gap-1.5">
                <span className="text-amber-400 flex-shrink-0">⏺</span>
                <span>{M.incident_address || '—'}{M.incident_city ? `, ${M.incident_city}` : ''}</span>
              </p>
              {(rem || rel) && allPoints.map((p, idx) => {
                const isLast = idx === allPoints.length - 1
                return (
                  <p key={p.id} className="text-ink text-sm flex items-start gap-1.5">
                    <span className={`flex-shrink-0 ${isLast ? 'text-blue-400' : 'text-ink-muted'}`}>{isLast ? '🏁' : '▸'}</span>
                    <span>
                      {p.label && p.label !== p.address ? <span className="text-ink-secondary">{p.label} — </span> : null}
                      {p.address}
                      {isLast && <span className="text-blue-400 text-xs ml-1">{t('close.destination_paren')}</span>}
                    </span>
                  </p>
                )
              })}
            </div>

            {/* Photos */}
            <button onClick={() => goPhotos('close')}
              className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition text-left">
              <span className="text-ink-secondary text-sm"><T k="close.photos" /></span>
              <span className="flex items-center gap-2">
                <span className={`text-sm font-medium ${totPh >= minPh ? 'text-green-400' : closeType === 'dpr' ? 'text-ink-muted' : 'text-red-400'}`}>
                  {totPh} {totPh >= minPh ? '✓' : closeType === 'dpr' ? t('close.photos_opt') : reportNeeded ? t('close.report_photos_min') : t('close.photos_min')}
                </span>
                {photos.length > 0 && <span className="text-xs font-medium text-amber-500">{t('close.photos_pending', { n: photos.length })}</span>}
                <span className="text-blue-400 text-xs">→</span>
              </span>
            </button>

            {/* Décharge */}
            <button onClick={() => { resetDischargeForm(); setDischFrom('close'); setScreen('decharge') }}
              className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition text-left">
              <span className="text-ink-secondary text-sm">{disch.length > 1 ? t('close.discharge_plural') : t('close.discharge')}</span>
              <span className="flex items-center gap-2">
                <span className={`text-sm font-medium ${disch.length > 0 ? 'text-amber-400' : 'text-ink-muted'}`}>
                  {disch.length > 0 ? `✓ ${disch.length}` : t('close.add_short')}
                </span>
                <span className="text-blue-400 text-xs">→</span>
              </span>
            </button>

            {/* Rapport client joint à la facture (EBAC, Centracar…) : le chauffeur ne peut pas y déroger. */}
            {reportNeeded && (
              <div className="px-4 py-3 bg-amber-50 border-y border-amber-300 space-y-2">
                <p className="text-amber-900 text-xs font-bold uppercase tracking-wide">{t('close.report_title', { client: reportClient || '' })}</p>
                <p className="text-amber-900 text-xs">{closeType === 'dsp' ? t('close.report_signer_dsp') : t('close.report_signer_rem')}</p>
                <div className="grid grid-cols-2 gap-2">
                  <input value={signerLast} onChange={e => setSignerLast(e.target.value)} placeholder={t('close.report_last')} aria-label={t('close.report_last')} autoComplete="off"
                    className="w-full min-h-[44px] rounded-xl border border-amber-400 bg-white px-3 text-gray-900 text-sm" />
                  <input value={signerFirst} onChange={e => setSignerFirst(e.target.value)} placeholder={t('close.report_first')} aria-label={t('close.report_first')} autoComplete="off"
                    className="w-full min-h-[44px] rounded-xl border border-amber-400 bg-white px-3 text-gray-900 text-sm" />
                </div>
                {(closeType === 'rem' || closeType === 'rel') && (
                  <p className={`text-xs ${M.destination_address ? 'text-amber-900' : 'text-red-700 font-semibold'}`}>
                    {M.destination_address ? t('close.report_delivery', { address: M.destination_address }) : t('close.report_delivery_missing')}
                  </p>
                )}
              </div>
            )}

            {/* Signature client — obligatoire pour les missions Kaze (IMA) */}
            <button
              onClick={() => setScreen('sig')}
              className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition text-left"
            >
              <span className="text-ink-secondary text-sm">
                {reportNeeded ? (closeType === 'dsp' ? t('close.report_sig_dsp') : t('close.report_sig_rem')) : <T k="close.sig_client" />}
                {(M.source === 'kaze' || reportNeeded) && (
                  <span className="text-red-400 ml-1">*</span>
                )}
              </span>
              <span className="flex items-center gap-2">
                <span className={`text-sm font-medium ${
                  sig ? 'text-green-400' : (M.source === 'kaze' || reportNeeded ? 'text-red-400' : 'text-ink-muted')
                }`}>
                  {sig ? t('close.signed') : (M.source === 'kaze' || reportNeeded ? t('close.sig_required_tag') : '—')}
                </span>
                <span className="text-blue-400 text-xs">→</span>
              </span>
            </button>

            {/* Signature destinataire — REM uniquement, optionnelle */}
            {closeType === 'rem' && !reportNeeded && (
              <div className="px-4 py-3">
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary text-sm"><T k="close.sig_dest" /> <span className="text-ink-faint text-xs">{t('close.photos_opt')}</span></span>
                  <span className={`text-sm font-medium ${destSig ? 'text-green-400' : 'text-ink-muted'}`}>
                    {destSig ? t('close.signed') : '—'}
                  </span>
                </div>
                {destSig ? (
                  <div className="mt-2 flex items-center gap-2">
                    <div className="flex-1 border border-green-500/30 rounded-xl overflow-hidden bg-surface">
                      <img src={destSig} className="w-full max-h-20 object-contain" />
                    </div>
                    <button onClick={() => setDestSig('')} className="text-ink-muted text-xs"><T k="close.redo" /></button>
                  </div>
                ) : showDestSigPad ? (
                  <div className="mt-2">
                    <SigPad onSave={d => { setDestSig(d); setShowDestSigPad(false) }} />
                  </div>
                ) : (
                  <button onClick={() => setShowDestSigPad(true)}
                    className="w-full mt-2 py-2.5 border border-dashed border rounded-xl text-ink-secondary text-sm">
                    <T k="close.sig_dest_make" />
                  </button>
                )}
              </div>
            )}

            {/* Encaissement */}
            {M.amount_to_collect != null && M.amount_to_collect > 0 && (
              <button onClick={() => setScreen('encaissement')}
                className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface-2 transition text-left">
                <span className="text-ink-secondary text-sm"><T k="close.encaissement" /></span>
                <span className="flex items-center gap-2">
                  <span className={`text-sm font-medium ${paidEffective ? (isToInvoice ? 'text-amber-400' : 'text-green-400') : 'text-red-400'}`}>
                    {paidEffective
                      ? (isToInvoice ? t('close.invoice_to_send') : t('close.paid'))
                      : `${formatEur(M.amount_to_collect, { suffix: false })} ${M.amount_currency || 'EUR'}`}
                  </span>
                  <span className="text-blue-400 text-xs">→</span>
                </span>
              </button>
            )}
          </div>

          {/* Décharge rapide "Fin d'intervention sans dégâts" → pré-sélectionne le type */}
          <button onClick={() => {
              resetDischargeForm()
              setDTypeKey('fin_intervention_sans_degats')
              setDischFrom('close'); setScreen('decharge')
            }} className="w-full flex items-center gap-3 px-4 py-3.5 bg-surface border border-dashed border hover:border-zinc-600 rounded-2xl text-left transition">
            <span className="text-xl">🛡️</span>
            <div className="flex-1">
              <p className="text-ink-secondary text-sm font-medium"><T k="close.add_discharge" /></p>
              <p className="text-ink-faint text-xs"><T k="close.add_discharge_sub" /></p>
            </div>
          </button>
          {disch.map((d, i) => (
            <div key={i} className="flex items-center gap-3 bg-amber-600/10 border border-amber-600/30 rounded-2xl px-4 py-3">
              <span className="text-xl">{d.type_key && getDischarge(d.type_key)?.color === 'green' ? '✅' : '🛡️'}</span>
              <div className="flex-1 min-w-0">
                <p className="text-amber-400 text-sm font-medium">
                  {d.type_key ? (getDischarge(d.type_key)?.label || t('close.discharge_word')) : `${t('close.discharge_word')} ${i + 1}`}
                </p>
                {(d.motif || d.name) && (
                  <p className="text-ink-muted text-xs truncate">
                    {d.name ? d.name : ''}{d.name && d.motif ? ' · ' : ''}{d.motif ? d.motif.slice(0, 60) : ''}{(d.motif || '').length > 60 ? '…' : ''}
                  </p>
                )}
              </div>
              <button onClick={() => { const u = disch.filter((_, j) => j !== i); setDisch(u); saveDraft({ disch: u }) }} className="text-ink-faint text-xs flex-shrink-0">✕</button>
            </div>
          ))}

          {/* Remarques — à la mise en parc : message pour le chauffeur de la relivraison (29/10/2026) */}
          <div>
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-2">{closeType === 'park' ? t('close.rel_msg') : <T k="close.remarks" />} <span className="text-ink-faint normal-case tracking-normal">{t('close.optional_paren')}</span></p>
            {closeType === 'park' && <p className="text-ink-secondary text-xs mb-2">{t('close.rel_msg_hint')}</p>}
            <textarea rows={3} value={closeNote} onChange={e => setCloseNote(e.target.value)}
              placeholder={closeType === 'park' ? t('close.rel_msg_ph') : t('close.remarks_ph')}
              className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none resize-none" />
          </div>

          {closeType !== 'dpr' && totPh < 3 && (
            <button onClick={() => goPhotos('close')}
              className="w-full flex items-center justify-between bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 rounded-xl px-3 py-3 transition active:scale-95">
              <span className="text-amber-400 text-sm font-medium">{t('close.photos_missing', { n: 3 - totPh })}</span>
              <span className="text-amber-300 text-xs"><T k="close.photos_add" /></span>
            </button>
          )}
          {err && <p className="text-red-400 text-sm bg-red-500/10 rounded-xl px-3 py-2">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
        </div>

        <div className="px-4 py-4 border-t border">
          {/* Ce qui grise le bouton, en une liste ; chaque ligne mène à l'endroit à corriger (Olivier 28/10/2026). */}
          {!loading && (() => {
            const manques: { txt: string; go?: () => void }[] = closeType === 'park' ? [
              !parkDepot && { txt: t('manque.depot') },
              totPh < 3 && { txt: t('manque.photos', { n: totPh, min: 3 }), go: () => goPhotos('close') },
              !keyLocation && { txt: t('close.key_before_confirm') },
              isRollable === null && { txt: `🚗 ${t('mission_detail.rollable_required')}` },
            ].filter(Boolean) as any : [
              closeType !== 'dpr' && totPh < minPh && { txt: t('manque.photos', { n: totPh, min: minPh }), go: () => goPhotos('close') },
              closeType !== 'dpr' && !paymentComplete && { txt: t('close.pay_incomplete', { paid: formatEur(M.payment_amount ?? 0, { suffix: false }), total: formatEur(requiredAmount, { suffix: false }), cur: M.amount_currency || 'EUR' }), go: () => setScreen('encaissement') },
              M.source === 'kaze' && !sig && { txt: t('close.sig_kaze_required'), go: () => setScreen('sig') },
              ...(reportNeeded ? reportMissing.filter(x => x !== t('close.report_m_sig') && !/photo/i.test(x)).map(x => ({ txt: `📝 ${x}` })) : []),
            ].filter(Boolean) as any
            if (!manques.length) return null
            return (
              <div className="mb-3 space-y-1.5" role="status">
                <p className="text-sm font-bold text-ink"><T k="manque.titre" /></p>
                {manques.map((x, i) => x.go ? (
                  <button key={i} type="button" onClick={x.go}
                    className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-left text-sm font-semibold text-red-800">
                    <span>{x.txt}</span><span aria-hidden>›</span>
                  </button>
                ) : (
                  <p key={i} className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{x.txt}</p>
                ))}
              </div>
            )
          })()}
          {closeType === 'park' ? (
            <>
              <button onClick={() => parkDepot && doPark(parkDepot)}
                disabled={loading || !parkDepot || totPh < 3 || !keyLocation || isRollable === null}
                className="w-full py-4 bg-amber-500 disabled:opacity-40 text-ink font-semibold rounded-2xl">
                {loading ? t('close.sending') : (parkDepot ? t('close.confirm_park_at', { name: parkDepot.name }) : t('close.confirm_park'))}
              </button>
            </>
          ) : (
            <>
              <button onClick={doClose} disabled={loading
                || (closeType !== 'dpr' && (totPh < minPh || !paymentComplete))
                || (M.source === 'kaze' && !sig)
                || (reportNeeded && reportMissing.length > 0)}
                className="w-full py-4 bg-green-600 disabled:opacity-40 text-ink font-semibold rounded-2xl">
                {loading ? t('close.sending') : t('close.confirm_close')}
              </button>
            </>
          )}
        </div>
      </ScreenWrap>
  )

  // ── Mission terminee (to_invoice = cloturee, en attente facturation cote bureau) ──
  if ((M.status === 'completed' || M.status === 'to_invoice') && nouveautes && !isReadOnly) return (
    <MissionReussie missionId={M.id} client={M.client_name} plaque={plate(M.vehicle_plate)}>
      {photosApresPaiementOuvert(M as any) && (
        <PhotosApresPaiement missionId={M.id} completedAt={(M as any).completed_at}
          amount={Number(M.payment_amount || 0)} mode={(M as any).payment_mode || null}
          photos={Array.isArray((M as any).driver_photos) ? (M as any).driver_photos : []} />
      )}
      {isRemorquage(mType) && !!M.destination_address && !adresseComplete(M.destination_address)
        && (!M.completed_at || Date.now() - Date.parse(M.completed_at) < 14 * 864e5) && (
        <CompleterAdresseTerminee missionId={M.id} current={M.destination_address || null} />
      )}
      <button onClick={() => router.push('/mission')} className="w-full min-h-[52px] py-3 bg-brand hover:bg-brand-hover text-white rounded-2xl font-vice text-lg tracking-wide shadow-brand">{t('finished_missions.back')}</button>
      <MamieJosiane step={josianeStep} missionId={M.id} onClose={() => setJosianeStep(null)} />
    </MissionReussie>
  )
  if (M.status === 'completed' || M.status === 'to_invoice') return (
    <div className="min-h-screen bg-surface flex flex-col items-center justify-center gap-4 px-4 py-12">
      <div className="w-16 h-16 bg-green-600/20 border border-green-500/30 rounded-full flex items-center justify-center text-3xl">✅</div>
      <h1 className="text-ink font-semibold text-xl">{t('finished_missions.mission_done')}</h1>
      <p className="text-ink-muted text-sm">{M.client_name} · {plate(M.vehicle_plate)}</p>
      {/* Fiche fermée par le paiement : on montre ce qui est enregistré et on laisse
          ajouter des photos 30 minutes (2KEG242, Olivier 12/11/2026). */}
      {!isReadOnly && photosApresPaiementOuvert(M as any) && (
        <PhotosApresPaiement missionId={M.id} completedAt={(M as any).completed_at}
          amount={Number(M.payment_amount || 0)} mode={(M as any).payment_mode || null}
          photos={Array.isArray((M as any).driver_photos) ? (M as any).driver_photos : []} />
      )}
      {/* Remorquage livré à une adresse sans rue : l'assistance ne peut pas clôturer, le chauffeur la complète
          (notification « Adresse de livraison à compléter », Olivier 09/11/2026). Missions des 14 derniers jours. */}
      {isRemorquage(mType) && !!M.destination_address && !adresseComplete(M.destination_address)
        && (!M.completed_at || Date.now() - Date.parse(M.completed_at) < 14 * 864e5) && (
        <CompleterAdresseTerminee missionId={M.id} current={M.destination_address || null} />
      )}
      <button onClick={() => router.push('/mission')} className="w-full max-w-xs min-h-[44px] py-3 bg-surface border border text-ink-secondary rounded-2xl text-sm">{t('finished_missions.back')}</button>
      <MamieJosiane step={josianeStep} missionId={M.id} onClose={() => setJosianeStep(null)} />
    </div>
  )

  // ══════════════════════════════════════════════════════════════════════════
  // VUE PRINCIPALE
  // ══════════════════════════════════════════════════════════════════════════
  return (
    <div className="min-h-screen bg-surface pb-[calc(12rem+var(--talkie-space,0px))] relative">
      <AmbientBackground variant="light">

      {/* Remarque du 1er chauffeur (clôture du REM parent) → alerte OBLIGATOIRE à la
          relivraison, ex « Ne pas démarrer le véhicule ». Olivier 2026-08-10. */}
      {parentClosingNote && (
        <div className="mx-4 mt-14 mb-1 bg-amber-100 border-2 border-amber-500 rounded-2xl px-4 py-3 flex items-start gap-3 shadow-md">
          <span className="text-3xl flex-shrink-0">⚠️</span>
          <div className="min-w-0">
            <p className="text-amber-900 text-[11px] font-bold uppercase tracking-wide">{t('close.rel_msg_title')}</p>
            <p className="text-amber-900 text-lg font-black whitespace-pre-wrap leading-snug mt-0.5">{parentClosingNote}</p>
          </div>
        </div>
      )}

      {/* La PANNE relevée à l'enlèvement — pour que le chauffeur sache ce qu'il
          va charger avant d'arriver. Elle ne se redemande jamais sur une
          relivraison : le véhicule ne se répare pas tout seul au parc. */}
      {parentPanne && (
        <div className={`mx-4 ${parentClosingNote ? 'mt-1' : 'mt-14'} mb-1 bg-surface border rounded-2xl px-4 py-3 flex items-center gap-3`}>
          <span className="text-2xl flex-shrink-0">🔧</span>
          <div className="min-w-0">
            <p className="text-ink-muted text-[11px] font-bold uppercase tracking-wide">Panne relevée à l'enlèvement</p>
            <p className="text-ink text-base font-bold leading-snug mt-0.5">{parentPanne}</p>
          </div>
        </div>
      )}

      {/* Où est la clé — la première chose à savoir en arrivant au parc pour
          une relivraison. La fiche du parc fait foi. Olivier 28/09/2026. */}
      {rel && relKey && (
        <div className={`mx-4 ${parentClosingNote || parentPanne ? 'mt-1' : 'mt-14'} mb-1 bg-surface border rounded-2xl px-4 py-3 flex items-center gap-3`}>
          <span className="text-2xl flex-shrink-0">🔑</span>
          <div className="min-w-0 flex-1">
            <p className="text-ink-muted text-[11px] font-bold uppercase tracking-wide"><T k="rel_key.title" /></p>
            <p className="text-ink text-base font-bold leading-snug mt-0.5">
              {relKey.location ? (KEY_LOCATIONS.find(k => k.value === relKey.location)?.label || relKey.location) : '—'}
              {relKey.hook ? <> · <T k="rel_key.hook" params={{ n: relKey.hook }} /></> : null}
            </p>
          </div>
          <KeyTag keyLocation={relKey.location} hook={relKey.hook} />
        </div>
      )}

      {/* Les photos de l'enlèvement, en lecture seule : le chauffeur de la
          relivraison voit l'état du véhicule au chargement. Olivier 28/09/2026. */}
      {parentPhotos.length > 0 && (
        <ParentPhotosStrip urls={parentPhotos} className={`mx-4 ${parentClosingNote || parentPanne || (rel && relKey) ? 'mt-1' : 'mt-14'} mb-1`} />
      )}

      {/* Header avec backdrop-blur pour fondre avec l'ambient */}
      <div className={`bg-surface/85 backdrop-blur-md border-b px-4 ${parentClosingNote || parentPanne || parentPhotos.length || (rel && relKey) ? 'pt-3' : 'pt-12'} pb-4 sticky top-0 z-20`}>
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <button onClick={() => router.push('/mission')} className="w-9 h-9 flex items-center justify-center bg-surface-hover rounded-xl text-ink">←</button>
            {/* Bouton « Aide » (Sam / Sonic) déposé ici : en haut, il ne cache aucun bouton (Olivier 03/10/2026). */}
            <div id="sam-aide-slot" />
          </div>
          <div className="flex items-center gap-2 min-w-0 justify-end flex-wrap">
            <span className={`px-2.5 py-1 rounded-md text-xs font-bold text-ink ${tbg}`}>{tbl}</span>
            <span className={`px-2.5 py-1 rounded-md text-xs font-medium text-ink ${statusBg}`}>
              {statusI18nKey ? <T k={statusI18nKey} /> : statusStr}
            </span>
          </div>
        </div>
        <h1 className="text-ink font-semibold text-lg truncate mt-1">{M.client_name || 'Client inconnu'}</h1>
        {/* Le QR client ne vit que dans l'encaissement : c'est là seulement que le
            chauffeur crée le client (Olivier 29/09/2026). */}
        {M.client_phone && (
          <a href={`tel:${M.client_phone}`} className="inline-flex items-center gap-1.5 mt-1 bg-red-500/10 border border-red-500/20 rounded-lg px-2.5 py-1 text-red-400 text-sm font-medium">
            📞 {M.client_phone}
          </a>
        )}
        {/* Aucun numéro : Sam le cherche chez l'assistance (Olivier 28/10/2026). */}
        {!M.client_phone && !(M as any).assisted_phone && !isReadOnly && isActiveMissionStatus(M.status) && (
          <NumeroClientSam missionId={M.id} nomClient={M.client_name} onTrouve={tel => setM(m => ({ ...m, client_phone: tel } as any))} />
        )}
        {/* Stepper visuel : étapes du workflow chauffeur */}
        {nouveautes
          ? <BarreEtapes status={M.status} onSite={onSite} loaded={loaded} isRem={rem} isRel={rel} />
          : <Stepper status={M.status} onSite={onSite} loaded={loaded} isRem={rem} isRel={rel} />}
      </div>

      {/* Pointages faits sans réseau, envoyés au retour du réseau (28/10/2026) */}
      {!isReadOnly && <PointagesAttente missionId={M.id} onEnvoye={reloadMission} />}

      {/* Pour toi (Olivier 29/11/2026) : instructions du dispatch et remarques de l'assistance, visibles toute la mission. */}
      {nouveautes && <PourToi missionId={M.id} remarqueAssistance={M.remarks_general} className="mx-4 mt-3" />}

      {/* Geofence : suggestion « Sur place ? » quand arrivé + à l'arrêt > 4 min */}
      {geoSuggest && geoSuggest.kind === geoKind && (
        <div className="fixed inset-0 z-[320] flex items-end justify-center bg-black/60 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="arrivee-titre">
          <div className="w-full max-w-md space-y-3 rounded-t-3xl bg-white p-4 text-gray-900 sm:rounded-3xl dark:bg-slate-800 dark:text-slate-100"
            style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
            <div className="flex gap-3">
              <div className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-amber-100 text-2xl">📍</div>
              <div className="rounded-2xl rounded-tl-sm bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:bg-blue-950 dark:text-blue-100">
                <b id="arrivee-titre"><T k={geoSuggest.kind === 'sur_place' ? 'arrivee.sur_place_titre' : 'arrivee.dest_titre'} /></b><br />
                <T k="arrivee.distance" params={{ m: geoSuggest.m }} />
              </div>
            </div>
            <button type="button" disabled={loading}
              onClick={() => {
                const k = geoSuggest.kind; setGeoSuggest(null)
                if (k === 'sur_place') api('on_site')
                else document.getElementById('btn-arrivee-dest')?.click()   // même chemin que le bouton de la fiche
              }}
              className="min-h-[60px] w-full rounded-2xl bg-green-700 text-lg font-bold text-white disabled:opacity-50">
              <T k={geoSuggest.kind === 'sur_place' ? 'arrivee.confirme_sur_place' : 'arrivee.confirme_dest'} />
            </button>
            <button type="button" onClick={() => setGeoSuggest(null)}
              className="min-h-[50px] w-full rounded-2xl border border-gray-300 bg-white font-semibold text-gray-800 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100">
              <T k="arrivee.pas_encore" />
            </button>
            <p className="text-xs text-gray-700 dark:text-slate-300"><T k="arrivee.note" /></p>
          </div>
        </div>
      )}

      {/* UN SEUL point d'entrée : un bouton rouge « Paiement » en haut de l'écran
          (Olivier 2026-08-13). Il n'apparaît que lorsque le CYCLE COMPLET est
          connu — dépannage confirmé, ou remorquage avec sa destination — car
          c'est seulement là que le montant veut dire quelque chose. Toute la
          suite (détail, transactions, solde) se passe sur sa page dédiée.
          5 taps cachés = demande de dérogation au dispatch. */}
      {M.amount_to_collect != null && M.amount_to_collect > 0 && !paidEffective && (
        <div
          onClick={handleDerogTap}
          className={`relative bg-red-600 border-b-2 border-red-700 px-4 py-3 select-none ${derogTapCount >= 3 ? 'animate-pulse' : ''}`}
        >
          <button onClick={e => { e.stopPropagation(); setScreen('encaissement') }}
            className="w-full flex items-center justify-center gap-2 text-white font-bold text-lg py-1">
            {/* PAS de montant sur le bouton (Olivier 2026-08-13) : tant qu'on n'est
                pas certain qu'il se rafraîchit à CHAQUE modification d'adresse ou
                de stop, un chiffre affiché ici induirait le chauffeur en erreur
                devant le client. Le montant est calculé et affiché sur la page
                dédiée, au moment où on l'ouvre. */}
            <span className="text-2xl">💶</span>
            Paiement à recevoir
            <span className="text-white/80 text-xl">›</span>
          </button>
          {partiallyPaid && (
            <p className="text-white/85 text-xs text-center -mt-0.5">
              déjà encaissé {formatEur(M.payment_amount ?? 0)} — il reste un solde
            </p>
          )}
          {/* Compteur discret à partir du 3e tap */}
          {derogTapCount >= 3 && derogTapCount < 5 && (
            <span className="absolute bottom-1 right-2 text-[10px] text-ink/70 font-mono">{derogTapCount}/5</span>
          )}
        </div>
      )}

      {/* Montant impossible à calculer : on le dit MAINTENANT, pas à la clôture.
          Chaque point bloquant est nommé et porte son bouton de correction —
          l'écran d'adresse utilise la recherche Google, donc la position revient
          avec, et le montant se recalcule tout seul à l'enregistrement. */}
      {sncBlockers.length > 0 && !['completed', 'to_invoice'].includes(M.status) && (
        <div className="bg-red-600 border-b-2 border-red-700 px-4 py-3 space-y-2">
          <div className="flex items-start gap-2">
            <span className="text-2xl leading-none">⚠️</span>
            <div className="min-w-0">
              <p className="text-white font-bold text-sm uppercase tracking-wide">Montant impossible à calculer</p>
              <p className="text-white/90 text-sm leading-snug">
                {sncBlockers.length > 1 ? 'Deux choses bloquent : ' : 'Ce qui bloque : '}
                {sncBlockers.map(b => b.text).join(' · ')}.
              </p>
              <p className="text-white/80 text-xs mt-1">
                Corrige-le avant la fin de l'intervention — après, le client sera parti.
              </p>
            </div>
          </div>
          {sncBlockers.filter(b => b.action).map((b, i) => (
            <button key={i} onClick={b.action}
              className="w-full py-2.5 bg-white text-red-700 rounded-xl text-sm font-bold">
              {b.cta}
            </button>
          ))}
        </div>
      )}

      {/* Paiement soldé : le bandeau rouge disparaissait sans rien dire. Le chauffeur
          doit VOIR que c'est réglé avant de clôturer. Olivier 2026-08-13. */}
      {M.amount_to_collect != null && M.amount_to_collect > 0 && paidEffective && (
        <div className={`px-4 py-3 flex items-center gap-3 border-b-2 ${
          isToInvoice ? 'bg-amber-500 border-amber-600' : 'bg-green-600 border-green-700'
        }`}>
          <span className="text-2xl">{isToInvoice ? '📄' : '✅'}</span>
          <div className="flex-1 min-w-0">
            <p className="text-white font-bold text-sm uppercase tracking-wide">
              {isToInvoice ? 'À facturer' : 'Paiement OK'}
            </p>
            <p className="text-white/90 text-sm font-semibold">
              {formatEur(isToInvoice ? requiredAmount : (M.payment_amount ?? requiredAmount))}
              {!isToInvoice && M.payment_mode ? ` · ${M.payment_mode}` : ''}
            </p>
          </div>
        </div>
      )}

      {/* Adresse de livraison modifiée par l'assistance, en attente du dispatch (Olivier 05/10/2026) */}
      {M.address_change?.new_address && !M.address_change.decided_at && (
        <div className="px-4 py-3 flex items-start gap-3 border-b-2 bg-red-600 border-red-700">
          <span className="text-2xl">📍</span>
          <div className="flex-1 min-w-0">
            <p className="text-white font-bold text-sm uppercase tracking-wide"><T k="mission_detail.addr_change_title" /></p>
            <p className="text-white text-sm font-semibold"><T k="mission_detail.addr_change_body" /></p>
            <p className="text-white/90 text-xs mt-1"><T k="mission_detail.addr_change_new" /> : {M.address_change.new_name ? `${M.address_change.new_name}, ` : ''}{M.address_change.new_address}</p>
          </div>
        </div>
      )}

      {/* Bandeau dérogation en attente — double tap = check manuel (fallback realtime) */}
      {derogPending && (
        <div
          onClick={async () => {
            const now = Date.now()
            const last = (window as any).__derogTapTs || 0
            if (now - last < 500) {
              (window as any).__derogTapTs = 0
              // Re-fetch et detecte une eventuelle decision deja prise
              try {
                const r = await fetch(`/api/missions/${M.id}/payment-derogation?latest=1`)
                const j = await r.json()
                if (j.derogation == null) {
                  // Plus rien en pending → soit decision rendue, soit cancelled
                  // Force reload pour re-render proprement (la modal peut ne pas
                  // avoir le contexte si decision rendue avant subscription)
                  recharger()
                }
              } catch {
                recharger()
              }
            } else {
              (window as any).__derogTapTs = now
            }
          }}
          className="bg-warning-soft border-b-2 border-warning px-4 py-3 flex items-center gap-3 select-none cursor-pointer"
        >
          <span className="text-2xl">⏳</span>
          <div className="flex-1 min-w-0">
            <p className="text-warning text-sm font-bold uppercase tracking-wide">Dérogation en attente</p>
            <p className="text-ink text-sm truncate">Motif : <span className="font-medium">{derogPending.motive}</span></p>
            <p className="text-ink-secondary text-xs mt-0.5">↻ Double-tap pour rafraîchir</p>
          </div>
        </div>
      )}

      {/* Modal "Mission retirée" : assigned_to a change, le chauffeur doit revenir a sa liste */}
      {unassignedModal && (
        <div className="fixed inset-0 bg-black/80 z-[60] flex items-center justify-center px-6 text-center">
          <div className="bg-surface rounded-3xl p-6 space-y-4 max-w-sm w-full">
            <div className="text-5xl" aria-hidden="true">🛑</div>
            <p className="text-ink font-semibold text-lg">Mission retirée</p>
            <p className="text-ink-secondary text-sm">
              Cette mission ne t'est plus attribuée. Le dispatch l'a réaffectée ou désassignée.
            </p>
            <button
              onClick={() => { window.location.href = '/mission' }}
              className="w-full py-3.5 bg-brand text-white font-semibold rounded-2xl text-sm"
            >
              OK, retour à mes missions
            </button>
          </div>
        </div>
      )}

      {/* Modal "Gestion d'une demande existante" : declenche si 5-taps alors qu une demande est pending */}
      {derogManageOpen && derogPending && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-3" onClick={e => e.stopPropagation()}>
            <div>
              <p className="text-ink font-semibold">⏳ Demande déjà en attente</p>
              <p className="text-ink-muted text-xs mt-0.5">Une demande de dérogation est déjà en attente de validation par le dispatcher pour cette mission.</p>
            </div>
            <div className="bg-warning-soft border border-warning rounded-xl p-3">
              <p className="text-ink-muted text-xs uppercase tracking-wide mb-1">Motif actuel</p>
              <p className="text-ink text-sm whitespace-pre-wrap">{derogPending.motive}</p>
            </div>
            {err && <p className="text-red-400 text-xs">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
            <button
              onClick={() => { setDerogManageOpen(false); setDerogMotive(derogPending.motive); setDerogModalOpen(true) }}
              disabled={derogSubmitting}
              className="w-full py-3 bg-brand text-white font-semibold rounded-2xl text-sm">
              ✏️ Modifier le motif
            </button>
            <button
              onClick={cancelDerogation}
              disabled={derogSubmitting}
              className="w-full py-3 bg-critical text-white font-medium rounded-2xl text-sm disabled:opacity-50">
              {derogSubmitting ? '⏳…' : '🗑️ Annuler la demande'}
            </button>
            <button
              onClick={async () => {
                await cancelDerogation()
                setDerogMotive('')
                setDerogModalOpen(true)
              }}
              disabled={derogSubmitting}
              className="w-full py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm disabled:opacity-50">
              🗑️➕ Annuler + nouvelle demande
            </button>
            <button
              onClick={() => setDerogManageOpen(false)}
              disabled={derogSubmitting}
              className="w-full py-2 text-ink-muted text-xs">
              Fermer
            </button>
          </div>
        </div>
      )}

      {/* Modal "Définir un montant à encaisser" (geste 5-taps sur Dossier) */}
      {/* La tête à Matthieu — chat mécano */}
      {matOpen && (
        <div className="fixed inset-0 bg-black/70 z-50 flex flex-col">
          <div className="bg-surface flex items-center gap-2 px-4 py-3 border-b border">
            <span className="text-2xl">🔧</span>
            <div className="flex-1 min-w-0">
              <p className="text-ink font-bold text-sm leading-tight">La tête à Matthieu</p>
              <p className="text-ink-muted text-[11px] truncate">{[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ') || 'véhicule'}</p>
            </div>
            <button onClick={() => setMatOpen(false)} className="p-2 text-ink-muted hover:text-ink text-xl">✕</button>
          </div>
          <div className="bg-surface border-b border px-3 py-2">
            <div className="grid grid-cols-2 gap-2">
              <input value={matYear} onChange={e => setMatYear(e.target.value)} placeholder={MAT.yearPh} disabled={matBusy}
                className="bg-surface-2 border rounded-lg px-3 py-1.5 text-sm text-ink outline-none focus:border-brand" />
              <input value={matVin} onChange={e => setMatVin(cleanVin(e.target.value))} placeholder={MAT.vinPh} disabled={matBusy}
                className={`bg-surface-2 border rounded-lg px-3 py-1.5 text-sm text-ink font-mono outline-none focus:border-brand ${matVin && !isPlausibleVin(matVin) ? 'border-amber-500/60' : matVin ? 'border-emerald-500/60' : ''}`} />
            </div>
            <p className="text-ink-faint text-[10px] mt-1">
              {matVin && !isPlausibleVin(matVin) ? '⚠ VIN incomplet (17 caractères attendus) — laissé de côté si non valide.' : MAT.vinHint}
            </p>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 bg-surface-2">
            {matMsgs.length === 0 && (
              <div className="space-y-3">
                <p className="text-ink-muted text-sm text-center">{MAT.hello}</p>
                <div className="flex flex-col gap-2">
                  {MAT.q.map(q => (
                    <button key={q} onClick={() => askMatthieu(q)} disabled={matBusy}
                      className="text-left text-sm px-3.5 py-2.5 rounded-xl bg-surface border border-indigo-500/30 text-ink hover:border-indigo-500/60 disabled:opacity-50">💬 {q}</button>
                  ))}
                </div>
              </div>
            )}
            {matMsgs.map((m, i) => (
              <div key={i} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm whitespace-pre-wrap ${m.role === 'user' ? 'bg-brand text-white' : 'bg-surface border border text-ink'}`}>{m.content}</div>
                {m.attachments?.map((a, j) => (
                  <a key={j} href={a.url} target="_blank" rel="noreferrer" className="mt-1.5 max-w-[85%] flex items-center gap-2 bg-surface border border-indigo-500/40 rounded-xl px-3 py-2 hover:border-indigo-500">
                    <span className="text-xl">📄</span>
                    <span className="text-ink text-xs font-medium flex-1 leading-tight">{a.title}</span>
                    <span className="text-indigo-600 dark:text-indigo-300 text-sm">ouvrir</span>
                  </a>
                ))}
              </div>
            ))}
            {matBusy && <div className="flex justify-start"><div className="bg-surface border border rounded-2xl px-3.5 py-2.5 text-sm text-ink-muted">{MAT.thinking}</div></div>}
          </div>
          {matImg && (
            <div className="bg-surface border-t border px-3 pt-2 flex items-center gap-2">
              <img src={`data:${matImg.media_type};base64,${matImg.data}`} className="w-12 h-12 object-cover rounded-lg border" />
              <span className="text-ink-muted text-xs flex-1">{MAT.photoReady}</span>
              <button onClick={() => setMatImg(null)} className="text-ink-muted text-lg px-1">✕</button>
            </div>
          )}
          <div className="bg-surface border-t border px-3 py-2.5 flex items-center gap-2">
            <input ref={matFileRef} type="file" accept="image/*" capture="environment" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) attachMatPhoto(f); e.target.value = '' }} />
            <button onClick={() => matFileRef.current?.click()} disabled={matBusy}
              className="w-10 h-10 rounded-full bg-surface-2 border border flex items-center justify-center flex-shrink-0 disabled:opacity-40" title="Envoyer une photo">📷</button>
            <input value={matInput} onChange={e => setMatInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') askMatthieu(matInput) }}
              placeholder={MAT.ph} disabled={matBusy}
              className="flex-1 bg-surface-2 border border rounded-full px-4 py-2.5 text-ink text-sm outline-none focus:border-brand" />
            <button onClick={() => askMatthieu(matInput)} disabled={matBusy || (!matInput.trim() && !matImg)}
              className="w-10 h-10 rounded-full bg-brand text-white flex items-center justify-center disabled:opacity-40 flex-shrink-0">➤</button>
          </div>
        </div>
      )}

      {setAmtModal}

      {/* Le mot pour la route. Lisibilité d'abord : gros texte, fort contraste,
          clair comme sombre, et ça se ferme au premier contact n'importe où. */}
      {boutade && (
        <div onClick={() => setBoutade(null)}
          className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-5">
          <div onClick={e => e.stopPropagation()}
            className="w-full max-w-sm bg-surface border border rounded-3xl px-6 py-7 shadow-2xl">
            <p className="text-center text-4xl mb-3">🛠️</p>
            <p className="text-ink text-center text-[20px] font-bold leading-[1.35]">
              {boutade}
            </p>
            <button onClick={() => setBoutade(null)}
              className="mt-6 w-full py-4 bg-brand text-white rounded-2xl text-base font-bold">
              Allez, au boulot
            </button>
          </div>
        </div>
      )}

      {/* Modal "Réponse à votre dérogation" : OK = reload */}
      {derogResult && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-4">
            <div className="text-center">
              <div className="text-5xl mb-2" aria-hidden="true">
                {derogResult.decision === 'refused' ? '❌' : '✅'}
              </div>
              <p className="text-ink font-semibold text-lg">
                {derogResult.decision === 'cancelled_amount' && 'Dérogation acceptée'}
                {derogResult.decision === 'adjusted'         && 'Montant ajusté'}
                {derogResult.decision === 'refused'          && 'Dérogation refusée'}
              </p>
              <p className="text-ink-secondary text-sm mt-1">
                {derogResult.decision === 'cancelled_amount' && 'Le montant à encaisser a été annulé. Tu peux clôturer la mission.'}
                {derogResult.decision === 'adjusted' && `Nouveau montant à encaisser : ${derogResult.new_amount} €.`}
                {derogResult.decision === 'refused'  && 'Tu dois encaisser le montant total prévu.'}
              </p>
            </div>
            {derogResult.note && (
              <div className="bg-surface-hover rounded-xl p-3">
                <p className="text-ink-muted text-xs uppercase tracking-wide mb-1">Note du dispatch</p>
                <p className="text-ink text-sm whitespace-pre-wrap">{derogResult.note}</p>
              </div>
            )}
            <button
              onClick={() => { setDerogResult(null); recharger() }}
              className="w-full py-3.5 bg-brand text-white font-semibold rounded-2xl text-sm"
            >
              OK
            </button>
          </div>
        </div>
      )}

      {/* Modal saisie motif dérogation */}
      {derogModalOpen && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-3" onClick={e => e.stopPropagation()}>
            <div>
              <p className="text-ink font-semibold">{derogPending ? '✏️ Modifier la demande de dérogation' : '🆘 Demande de dérogation paiement'}</p>
              <p className="text-ink-muted text-xs mt-0.5">{derogPending ? 'Le motif sera mis à jour. Le dispatcheur verra la nouvelle version.' : 'Le dispatcheur de garde sera notifié. Indique pourquoi le client ne peut/veut pas payer.'}</p>
            </div>
            <textarea
              value={derogMotive}
              onChange={e => setDerogMotive(e.target.value)}
              placeholder="Ex : voiture non démarrée, client refuse paiement, prestation contestée…"
              rows={4}
              className="w-full bg-surface-hover border border rounded-xl p-3 text-ink text-sm outline-none focus:border-brand"
              disabled={derogSubmitting}
            />
            {err && <p className="text-red-400 text-xs">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
            <div className="flex gap-3">
              <button onClick={() => setDerogModalOpen(false)} disabled={derogSubmitting}
                className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">Annuler</button>
              <button onClick={submitDerogation} disabled={derogSubmitting || derogMotive.trim().length < 5}
                className="flex-1 py-3 bg-brand disabled:opacity-40 text-white font-semibold rounded-2xl text-sm">
                {derogSubmitting ? '⏳…' : (derogPending ? 'Enregistrer' : 'Envoyer la demande')}
              </button>
            </div>
          </div>
        </div>
      )}
      {paidEffective && M.amount_to_collect != null && M.amount_to_collect > 0 && (
        isToInvoice
          ? <div className="bg-amber-600/15 border-b border-amber-600/30 px-4 py-2 flex items-center gap-2">
              <span className="text-lg">📄</span>
              <p className="text-amber-400 text-sm font-medium">Facture à envoyer : {formatEur(paidAmount || 0, { suffix: false })} {M.amount_currency || 'EUR'}</p>
            </div>
          : <div className="bg-green-600/15 border-b border-green-600/30 px-4 py-2 flex items-center gap-2">
              <span className="text-lg">✅</span>
              <p className="text-green-400 text-sm font-medium">Payée : {formatEur(paidAmount || 0, { suffix: false })} {M.amount_currency || 'EUR'}</p>
            </div>
      )}

      <div className="px-4 py-4 space-y-3">

        {/* 🔊 Briefing audio : lit type + adresse + vehicule + montant + alertes.
            Visible pour tous (utile en conduite/avec gants/non-lecteur). */}
        {/* Siabis : dit clairement au chauffeur quel type de mission il fait, même
            quand la fiche vient d'une assistance (VAB, Touring) et garde sa clôture
            chez elle. Olivier 29/09/2026 (2CEE863 : « aucune info qui parle de Siabis »). */}
        {(M.source === 'police_snc' || M.source === 'sia_couvert') && (
          <div className={`rounded-2xl border-2 p-4 flex items-center gap-3 ${M.source === 'sia_couvert' ? 'bg-blue-50 border-blue-600' : 'bg-red-50 border-red-600'}`}>
            <span className="text-3xl" aria-hidden>{M.source === 'sia_couvert' ? '🔵' : '🔴'}</span>
            <div className="flex-1 min-w-0">
              <p className={`font-bold text-base ${M.source === 'sia_couvert' ? 'text-blue-900' : 'text-red-800'}`}>{t(M.source === 'sia_couvert' ? 'cloture.prise_sc' : 'cloture.prise_snc')}</p>
              <p className={`text-xs ${M.source === 'sia_couvert' ? 'text-blue-800' : 'text-red-700'}`}>{t(M.source === 'sia_couvert' ? 'cloture.siabis_sc_sub' : 'cloture.siabis_snc_sub')}</p>
              <p className="text-sm font-semibold text-gray-900 mt-1">
                {M.snc_scenario ? t(`cloture.scen_${M.snc_scenario}`) : t('cloture.siabis_scen_todo')}
                {M.snc_requires_balisage ? ` · ${t('cloture.siabis_balisage_yes')}` : ''}
                {M.snc_remorque ? ` · ${t('cloture.siabis_remorque_yes')}` : ''}
              </p>
              {onsiteV2 && sncInfoMsg && <p className="mt-2 rounded-lg bg-amber-100 border border-amber-400 px-2 py-1 text-xs font-semibold text-amber-900">⚠ {sncInfoMsg}</p>}
            </div>
            {/* Chargé SANS scénario (1BBT931, 14/10/2026) : le bouton restait caché et la clôture refusait
                faute de scénario — impasse. On le laisse tant que le scénario manque. */}
            {onsiteV2 && onSite && !isReadOnly && !['completed', 'to_invoice', 'parked'].includes(M.status) && (!M.loaded_at || !M.snc_scenario) && (
              <button type="button" onClick={() => { chooserPickedRef.current = false; setScreen('onsite-chooser') }}
                className={`min-h-[44px] px-3 rounded-xl text-sm font-bold text-white shrink-0 ${M.source === 'sia_couvert' ? 'bg-blue-600' : 'bg-red-600'}`}>
                {t(M.snc_scenario ? 'cloture.siabis_modify' : 'cloture.siabis_choose')}
              </button>
            )}
          </div>
        )}

        {/* Lieu d'intervention sans position (adresse du mail de l'assistance) : km et prix ne se calculent
            pas. Le chauffeur choisit la bonne adresse parmi les suggestions Google (Olivier 14/10/2026). */}
        {!isReadOnly && M.incident_lat == null && (M.incident_address || '').trim().length >= 4
          && ['accepted', 'in_progress', 'delivering'].includes(M.status) && (
          <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 space-y-2">
            <p className="text-amber-900 font-bold text-sm"><T k="mission_detail.addr_unknown_incident" /></p>
            <p className="text-gray-800 text-xs">{M.incident_address}{(M as any).incident_city ? `, ${(M as any).incident_city}` : ''}</p>
            <AddressSuggestions
              text={[M.incident_address, (M as any).incident_city].filter(Boolean).join(', ')}
              gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
              onPick={a => apiSilent('update_address', { field: 'incident', value: a.label, lat: a.lat, lng: a.lng })} />
          </div>
        )}

        {/* Mal garée sur place : enlèvement par défaut ; si le propriétaire revient
            avant le chargement, « Déplacement payé » (tarif trajet à vide de la
            grille, TVAC) → encaissement normal puis Terminer. Olivier 29/09/2026. */}
        {M.source === 'police_mg' && onSite && !loaded && !isReadOnly && ['accepted', 'in_progress'].includes(M.status) && !((M as any).payment_amount > 0) && (
          <div className="bg-surface border-2 border-amber-500 rounded-2xl p-4 space-y-2">
            <p className="text-ink font-bold text-sm uppercase tracking-wide">{t('mission_detail.mg_title')}</p>
            <div className="grid grid-cols-1 gap-2">
              {([['enlevement', '🚛', 'mission_detail.mg_enlevement', 'mission_detail.mg_enlevement_sub'], ['deplacement', '🚶', 'mission_detail.mg_deplacement', 'mission_detail.mg_deplacement_sub']] as const).map(([k, ico, lab, sub]) => {
                const on = k === 'deplacement' ? M.mission_type === 'trajet_vide' : M.mission_type !== 'trajet_vide'
                return <button key={k} type="button" disabled={loading || on} onClick={async () => {
                    setLoading(true); setErr('')
                    try {
                      const r = await fetch(`/api/missions/${M.id}/mg-scenario`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario: k }) })
                      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Erreur')
                      setM(j.mission)
                    } catch (e: any) { setErr(e.message || 'Erreur') } finally { setLoading(false) }
                  }}
                  className={`w-full min-h-[56px] p-3 rounded-xl border text-left text-sm ${on ? 'bg-amber-100 border-amber-600 font-semibold text-gray-900' : 'bg-surface-2 border text-ink-secondary'} disabled:cursor-default`}>
                  {ico} {t(lab)}{on ? ' ✓' : ''}
                  <span className={`block text-xs font-normal ${on ? 'text-gray-700' : 'text-ink-muted'}`}>{k === 'deplacement' && M.mission_type === 'trajet_vide' && M.amount_to_collect ? t('mission_detail.mg_deplacement_amount', { amount: Number(M.amount_to_collect).toFixed(2).replace('.', ',') }) : t(sub)}</span>
                </button>
              })}
            </div>
          </div>
        )}

        <BriefingTtsButton mission={M} />

        {/* ⚠ Particularites du dispatch — bandeau ROUGE bien lisible
            en theme clair iOS (text-red-700 + bg-red-50). */}
        {Array.isArray(M.warnings) && M.warnings.length > 0 && (
          <div className="bg-red-50 border-2 border-red-500 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xl">⚠️</span>
                <p className="text-red-700 text-sm font-bold uppercase tracking-wide">
                  Particularités à connaître
                </p>
              </div>
              <TtsButton text={`Particularités à connaître : ${(M.warnings || []).join(', ')}`} size="md" />
            </div>
            <div className="flex flex-wrap gap-2">
              {M.warnings.map((w, i) => (
                <span key={i} className="inline-flex items-center px-3 py-1.5 bg-white border border-red-400 rounded-lg text-red-800 text-sm font-semibold shadow-sm">
                  {w}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Banderole REL — visible uniquement pour les missions de relivraison */}
        {rel && (
          <div className="bg-purple-600/10 border border-purple-500/40 rounded-2xl p-4">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xl">🚛</span>
              <p className="text-purple-300 text-sm font-bold uppercase tracking-wide">Mission de relivraison</p>
            </div>
            <p className="text-ink-secondary text-xs mb-3">
              Le véhicule est déjà en parc chez nous (zone TRANSIT). Tu pars du parc avec le véhicule chargé et tu le livres à l'adresse client originale.
            </p>
            {/* Emplacement de la clé (hérité de la mise en parc) — pour aller
                chercher la clé avant de charger. Olivier 2026-06-19. */}
            {(relKey?.location || M.key_location) && (
              <div className="flex items-center gap-2 mb-3 bg-amber-50 border border-amber-300 rounded-xl px-3 py-2">
                <span className="text-amber-800 text-sm font-semibold">
                  🔑 Clé : {KEY_LOCATIONS.find(k => k.value === (relKey?.location || M.key_location))?.label || relKey?.location || M.key_location}
                </span>
                <KeyTag keyLocation={relKey?.location || M.key_location} hook={relKey?.hook ?? M.saisie_key_hook} />
              </div>
            )}
            {M.parent_mission_id && (
              <a href={`/mission/${M.parent_mission_id}`}
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/30 rounded-lg text-purple-300 font-medium">
                📋 Voir la mission parente (remorquage initial) →
              </a>
            )}
          </div>
        )}

        {/* Appel Privé : workflow paiement -> livraison/parc.
            3 etats : paid OK / encaisser / paiement impossible (toggle). */}
        {isAppelPrive && (
          <div className={`rounded-2xl p-4 border-2 ${paidEffective
            ? 'bg-green-50 border-green-500'
            : paymentImpossible
              ? 'bg-amber-50 border-amber-500'
              : 'bg-blue-50 border-blue-500'}`}>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xl">📞</span>
              <p className={`text-sm font-bold uppercase tracking-wide ${
                paidEffective ? 'text-green-700'
                : paymentImpossible ? 'text-amber-700'
                : 'text-blue-700'
              }`}>
                Appel Privé — {
                  paidEffective ? 'Paiement OK'
                  : paymentImpossible ? 'Mise en parc obligatoire'
                  : 'Encaisser le paiement'
                }
              </p>
            </div>

            {paidEffective ? (
              <p className="text-green-900 text-xs">
                ✅ Le client a réglé. Tu peux livrer le véhicule à l&apos;adresse client (REM).
              </p>
            ) : paymentImpossible ? (
              <>
                <p className="text-amber-900 text-sm mb-2">
                  Le client n&apos;a pas pu payer. Mets le véhicule en parc <strong>zone TRANSIT</strong> (facturation ultérieure depuis le bureau).
                </p>
                <p className="text-amber-800 text-xs font-semibold mb-3">
                  ⚠ Pas de livraison sans paiement.
                </p>
                <button
                  type="button"
                  onClick={() => setPaymentImpossible(false)}
                  className="text-xs px-3 py-1.5 bg-white border border-amber-500 rounded-lg text-amber-800 font-semibold hover:bg-amber-100"
                >
                  ↩ Annuler — réessayer le paiement
                </button>
              </>
            ) : (
              <>
                <p className="text-blue-900 text-sm mb-3">
                  {requiredAmount > 0 ? (
                    <>Le client doit régler <strong>{formatEur(requiredAmount)}</strong>. Ouvre l&apos;encaissement pour saisir le paiement.</>
                  ) : estimatedAmount ? (
                    (M as any).special_tarif_htva != null && Number((M as any).special_tarif_htva) > 0 ? (
                      <>Tarif négocié par le bureau : <strong>{estimatedAmount.tvac.toFixed(2)} € TVAC</strong> <span className="text-blue-700">({estimatedAmount.htva.toFixed(2)} € HTVA)</span>. Ouvre l&apos;encaissement pour encaisser ce montant au client.</>
                    ) : (
                      <>Montant à encaisser : <strong>{estimatedAmount.tvac.toFixed(2)} € TVAC</strong> <span className="text-blue-700">({estimatedAmount.htva.toFixed(2)} € HTVA)</span> — tarif calculé automatiquement. Ouvre l&apos;encaissement pour saisir le paiement.</>
                    )
                  ) : (
                    'Aucun montant pré-saisi par le bureau. Ouvre l\'encaissement pour saisir le montant à encaisser au client.'
                  )}
                </p>
                <div className="flex flex-col gap-2">
                  <a
                    href={buildEncaissementUrl(M as any, { amount: Math.max(0, requiredAmount - (M.payment_amount ?? 0)), returnTo: `/mission/${M.id}` })}
                    onClick={() => setTimeout(() => setPaid(true), 3000)}
                    className="w-full flex items-center justify-center py-3 bg-brand text-white font-semibold rounded-xl text-sm"
                  >
                    💳 Encaisser le paiement
                  </a>
                  <button
                    type="button"
                    onClick={() => setPaymentImpossible(true)}
                    className="w-full text-xs px-3 py-2 bg-white border border-amber-500 rounded-lg text-amber-800 font-semibold hover:bg-amber-100"
                  >
                    🅿️ Paiement impossible par le client → mise en parc Transit
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Facturé à + Dossier */}
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-surface border border rounded-2xl p-3">
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-1">Facturé à</p>
            <p className="text-ink text-sm font-medium truncate">{M.billed_to_name || M.source || '—'}</p>
          </div>
          <div
            onClick={handleSetAmtTap}
            className={`relative bg-surface border border rounded-2xl p-3 select-none ${setAmtTapCount >= 3 ? 'animate-pulse' : ''}`}
          >
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-1">Dossier</p>
            <p className="text-ink text-xs font-mono truncate">{M.dossier_number || M.external_id || '—'}</p>
            {setAmtTapCount >= 3 && setAmtTapCount < 5 && (
              <span className="absolute bottom-1 right-2 text-[10px] text-ink-muted font-mono">{setAmtTapCount}/5</span>
            )}
          </div>
        </div>

        {/* Tuile « VR OUI / VR NON » RETIRÉE le 05/08/2026 : elle annonçait « VR OUI »
            sur 34 des 38 missions Touring, y compris sur des dossiers marqués
            « VEHICULE PAS COUVERT » par Touring. Un chauffeur pouvait promettre un
            véhicule de remplacement à un client qui n'y avait pas droit. Détail de
            la démonstration dans src/lib/touring/vr.ts. Remplacée par la tuile
            ci-dessous, qui lit le CONTRAT (Prestex FDDS) et non un drapeau COMEX. */}

        {/* La tuile « VR oui / non / à vérifier » est RETIRÉE (Olivier 2026-08-19).
            Annoncer un droit au véhicule de remplacement engageait la maison
            devant le client, sur une lecture de contrat qui n'est pas toujours
            juste. Il reste le bouton ci-dessous : il ne s'affiche que lorsque
            COMEX ouvre réellement la possibilité, et il ne promet rien tant que
            Touring n'a pas répondu. */}

        {/* « Demander un VR » — appel DIRECT à Touring depuis le 14/08.
            Ce n'est plus une clôture déguisée : la demande ne touche pas au statut
            de la mission chez eux, donc le chauffeur peut la lancer sur place et
            poursuivre son intervention normalement. */}
        {/* Contrat du véhicule de remplacement VAB (Olivier 23/10/2026) : le lien VAB fait foi, pas la source. */}
        {/* Étape « prendre le véhicule de remplacement » (Olivier 10/11/2026) : visible dans le trajet du chauffeur. */}
        {!!(M as any).vab_vr && !(M as any).vab_vr.standalone && !isReadOnly && !['completed', 'to_invoice', 'invoiced', 'cancelled', 'ignored'].includes(String(M.status)) && (
          <EtapeVrVab missionId={M.id} vr={(M as any).vab_vr} mode="chauffeur" navApp={navApp} onChange={() => router.refresh()} />
        )}
        {!!(M as any).vab_vr && <VrContratCard missionId={M.id} vr={(M as any).vab_vr} />}

        {canTouringVr && (
          <button
            disabled={vrEnvoi || !!(M as any).touring_vr_requested_at}
            onClick={async () => {
              if ((M as any).touring_vr_requested_at) return
              if (!confirm('Demander un véhicule de remplacement à Touring ?\n\nUn seul VR par dossier — la demande ne peut pas être annulée.')) return
              setVrEnvoi(true)
              try {
                const r = await fetch(`/api/missions/${M.id}/touring-vr`, { method: 'POST' })
                const d = await r.json().catch(() => ({}))
                if (r.ok && d.ok) {
                  alert(d.déjàDemandé
                    ? 'Le VR a déjà été demandé pour ce dossier.'
                    : 'Demande envoyée à Touring.\n\nTu recevras une notification dès qu\'ils auront réservé le véhicule, avec le lieu où le retirer.')
                  router.refresh()
                } else {
                  alert(`La demande n'est pas passée.\n\n${d.error || 'Touring n\'a pas répondu.'}\n\nPréviens le dispatch.`)
                }
              } finally { setVrEnvoi(false) }
            }}
            className="w-full py-3.5 bg-[#1f5fd6] hover:bg-[#1b54bd] disabled:opacity-50 text-white rounded-2xl font-bold text-sm shadow-lg shadow-[#1f5fd6]/20 transition"
          >
            {(M as any).touring_vr_requested_at ? '🚗 VR demandé — en attente de Touring'
              : vrEnvoi ? 'Envoi…' : '🚗 Demander un VR (Touring)'}
          </button>
        )}

        {/* La tête à Matthieu — assistant mécano (accès restreint Matthieu + superadmin en test) */}
        {canMatthieu && (
          <button onClick={openMatthieu}
            className="w-full rounded-2xl p-3 border-2 border-indigo-500/40 bg-indigo-500/10 flex items-center gap-3 text-left active:scale-[0.99] transition">
            <span className="text-3xl flex-shrink-0">🔧</span>
            <div className="min-w-0 flex-1">
              <p className="text-indigo-700 dark:text-indigo-300 text-xs uppercase tracking-widest font-bold">La tête à Matthieu</p>
              <p className="text-ink text-sm font-semibold leading-tight">{MAT.tileTitle}</p>
            </div>
            <span className="text-indigo-600 dark:text-indigo-300 text-lg flex-shrink-0">›</span>
          </button>
        )}

        {/* Bandeau Bloqué par la police (AVP : auto, autres : si saisi) */}
        {M.police_blocked && (
          <div className="bg-amber-50 border-2 border-amber-500 rounded-2xl p-3 flex items-start gap-2">
            <span className="text-xl">🚓</span>
            <div>
              <p className="text-amber-700 text-sm font-bold uppercase tracking-wide">Bloquée par la police</p>
              <p className="text-amber-900 text-xs">Le propriétaire doit être passé au commissariat avant restitution.</p>
            </div>
          </div>
        )}

        {/* Olivier 2026-06-02 PM : choix du scenario SNC quand le dispatch
            a reclassifie une mission en Siabis non couvert / couvert. Les
            3 tuiles restent toujours visibles et le chauffeur peut basculer
            entre elles a tout moment (comme dans PoliceClient.tsx a la
            creation). La tuile active est mise en evidence (bg + ring). */}
        {/* onsiteV2 : le TYPE + le SCÉNARIO vivent sur l'écran plein bloquant
            « Qu'est-ce qu'on fait ? » (après « Sur place ») → ce bloc inline
            n'existe QUE pour le flux legacy (flag off). 2026-08-20. */}
        {(M.source === 'police_snc' || M.source === 'sia_couvert') && !isReadOnly && !onsiteV2 && (
          <div className="bg-blue-50 border-2 border-blue-500 rounded-2xl p-4 space-y-3">
            <div className="flex items-start gap-2">
              <span className="text-2xl">🚔</span>
              <div>
                <p className="text-blue-900 text-sm font-bold uppercase tracking-wide">
                  Mission {M.source === 'police_snc' ? 'Siabis non couvert' : 'Siabis couvert'}
                </p>
                <p className="text-blue-900 text-xs mt-0.5">
                  Choisis le scénario d&apos;intervention. Tu peux changer tant que la mission n&apos;est pas clôturée.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2">
              {([
                { key: 'dsp' as const,        label: '🔧 DSP — Dépannage sur place',     desc: M.source === 'sia_couvert' ? 'Réparation sur place, facturée à l\'assistance (pas d\'encaissement).' : 'Réparation sur place, client paie en direct au chauffeur.' },
                // SNC : REM avec paiement immediat par le client (pas couvert)
                ...(M.source === 'police_snc' ? [{ key: 'rem_client' as const, label: '🚛 REM avec paiement immédiat', desc: 'Remorquage vers destination du client, paiement immédiat.' }] : []),
                // SC : REM directe (forfait SC + km livraison assistance, pas
                // de passage depot). Coherent avec le choix dispatcher.
                ...(M.source === 'sia_couvert' ? [{ key: 'rem_direct' as const, label: '🚛 REM directe', desc: 'Remorquage direct sans passage dépôt (forfait SC + km livraison assistance).' }] : []),
                { key: 'rem_depot' as const,  label: '🏢 REM vers dépôt Pepinster',       desc: M.source === 'sia_couvert' ? 'Mise en zone Transit, relivraison ultérieure au tarif assistance.' : sncDepotEstFinal(M.vehicle_plate) ? 'Véhicule étranger : notre dépôt est l\'arrivée, le client paie maintenant.' : 'Mise en zone Transit, le client passera au bureau ensuite.' },
              ]).map(opt => {
                const isActive = M.snc_scenario === opt.key
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => opt.key === 'dsp' ? pickSncScenario('dsp') : openDestPrompt(opt.key)}
                    disabled={sncSaving !== null}
                    className={`p-3 rounded-xl border-2 text-left transition disabled:opacity-50 ${
                      isActive
                        ? 'bg-blue-100 border-blue-600 ring-2 ring-blue-300'
                        : 'bg-surface border-blue-300 hover:border-blue-500'
                    }`}
                  >
                    <div className="text-ink font-semibold text-sm flex items-center justify-between">
                      <span>{opt.label}</span>
                      {isActive && <span className="text-blue-700 text-xs">✓ Actif</span>}
                    </div>
                    <div className="text-ink-muted text-xs mt-0.5">{opt.desc}</div>
                    {sncSaving === opt.key && <div className="text-blue-700 text-xs mt-1">⏳ Application en cours…</div>}
                  </button>
                )
              })}
            </div>

            {/* Toggle balisage (impacte le tarif si scenario != rem_depot) */}
            <label className="flex items-start gap-3 cursor-pointer p-3 bg-surface border border-blue-300 rounded-xl">
              <input
                type="checkbox"
                checked={Boolean(M.snc_requires_balisage)}
                onChange={toggleSncBalisage}
                className="mt-1 w-5 h-5"
              />
              <div className="flex-1">
                <div className="text-ink text-sm font-medium">Intervention avec balisage</div>
                <div className="text-ink-muted text-xs mt-0.5">
                  Coche si un véhicule de sécurité a dû être placé (autoroute / voie rapide). Génère un supplément SIABAL.
                </div>
              </div>
            </label>

            {/* Remorque (Olivier 17/10/2026) */}
            <label className="flex items-start gap-3 cursor-pointer p-3 bg-surface border border-blue-300 rounded-xl">
              <input
                type="checkbox"
                checked={Boolean(M.snc_remorque)}
                onChange={e => setSncRemorque(e.target.checked)}
                className="mt-1 w-5 h-5"
              />
              <div className="flex-1">
                <div className="text-ink text-sm font-medium">Véhicule avec remorque</div>
                <div className="text-ink-muted text-xs mt-0.5">
                  Coche si le véhicule tire une remorque. Ajoute 50 % sur la prise en charge et les km de la dépanneuse.
                </div>
              </div>
            </label>

            {sncInfoMsg && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-2 text-amber-900 text-xs">
                ⚠ {sncInfoMsg}
              </div>
            )}
          </div>
        )}

        {/* Bandeau infos mission : véhicule classe, distance, SNC scenario,
            balisage, remarques facturation. Affichage conditionnel. */}
        {(M.vehicle_class === 'moto' || M.distance_km || M.snc_scenario || M.snc_requires_balisage || M.remarks_billing || isTransport(M.mission_type)) && (
          <div className="bg-surface border rounded-2xl p-3 space-y-2">
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium">Infos mission</p>
            {M.vehicle_class === 'moto' && (
              <div className="flex items-center gap-2 text-sm">
                <span>🏍️</span>
                <span className="text-ink font-medium">Véhicule : Moto / 2 roues</span>
              </div>
            )}
            {/* Transport / rapatriement (Olivier 21/09/2026) : le gabarit est choisi par le bureau, le chauffeur le voit. */}
            {isTransport(M.mission_type) && (
              <div className="flex items-center gap-2 text-sm">
                <span>🚐</span>
                <span className="text-ink"><T k="mission_detail.transport_title" /> · <T k="mission_detail.transport_gabarit" /> : <strong>{M.transport_vehicle_category ? transportGabaritLabel(M.transport_vehicle_category) : t('mission_detail.transport_gabarit_missing')}</strong></span>
              </div>
            )}
            {(M.distance_km != null && M.distance_km > 0) && (
              <div className="flex items-center gap-2 text-sm">
                <span>🛣️</span>
                <span className="text-ink"><strong>{M.distance_km} km</strong>{M.duration_min ? ` · ~${M.duration_min} min` : ''}</span>
              </div>
            )}
            {(M.source === 'police_snc' || M.source === 'sia_couvert') && M.snc_scenario && (
              <div className="flex items-center gap-2 text-sm">
                <span>🛣️</span>
                <span className="text-ink flex-1">Scénario : <strong>{
                  M.snc_scenario === 'dsp'        ? 'DSP — dépannage sur place'
                : M.snc_scenario === 'rem_client' ? 'REM avec paiement immédiat'
                : M.snc_scenario === 'rem_direct' ? 'REM directe'
                : M.snc_scenario === 'rem_depot'  ? 'REM vers dépôt Pepinster'
                : M.snc_scenario
                }</strong></span>
                {/* onsiteV2 : erreur de choix (ex. a mis REM au lieu de DSP) →
                    rouvre l'écran « Qu'est-ce qu'on fait ? ». 2026-08-20. */}
                {onsiteV2 && !isReadOnly && !['completed', 'to_invoice'].includes(M.status) && (
                  <button type="button"
                    onClick={() => { chooserPickedRef.current = false; setScreen('onsite-chooser') }}
                    className="text-brand text-xs font-semibold shrink-0">✏️ Modifier</button>
                )}
              </div>
            )}
            {M.snc_requires_balisage && (
              <div className="flex items-center gap-2 text-sm">
                <span>🚧</span>
                <span className="text-amber-700 font-semibold">Balisage requis (autoroute / voie rapide)</span>
              </div>
            )}
            {M.remarks_billing && (
              <div className="text-sm pt-1 border-t border">
                <div className="flex items-center justify-between mb-0.5">
                  <p className="text-ink-muted text-xs">📝 Remarques facturation</p>
                  <TtsButton text={M.remarks_billing} size="sm" />
                </div>
                <p className="text-ink">{M.remarks_billing}</p>
              </div>
            )}
          </div>
        )}

        {/* Description */}
        {M.incident_description && (
          <div className="bg-surface border border rounded-2xl p-4">
            <div className="flex items-center justify-between mb-2 gap-2">
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium">Description</p>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button onClick={translateDesc} disabled={descTranslating}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-600/10 text-blue-500 border border-blue-600/30 text-xs font-medium disabled:opacity-50">
                  {descTranslating ? '⏳' : '🌐'} {descShowTrans && descTranslated ? <T k="mission_detail.tr_original" /> : <T k="mission_detail.tr_translate" />}
                </button>
                <TtsButton text={descShowTrans && descTranslated ? descTranslated : M.incident_description} size="sm" />
              </div>
            </div>
            <p className="text-ink text-sm whitespace-pre-line">
              {descShowTrans && descTranslated ? descTranslated : M.incident_description}
            </p>
            {descShowTrans && descTranslated && (
              <p className="text-ink-faint text-xs mt-1 italic">🌐 <T k="mission_detail.tr_auto" /></p>
            )}
          </div>
        )}

        {/* Contrat de l'assistance : son nom et Couvert / Non couvert (Olivier 15/11/2026) */}
        <ContratAssistance contrat={(M as any).assistance_contrat} vue="chauffeur" />

        {/* Véhicule */}
        <button onClick={() => setShowVeh(true)} className="w-full bg-surface border border rounded-2xl p-4 text-left hover:border-zinc-600 transition">
          <div className="flex justify-between mb-1">
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium">Véhicule</p>
            <span className="text-red-400 text-xs">✏️ Modifier</span>
          </div>
          <p className="text-ink font-semibold">{[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ') || '—'}</p>
          {plate(M.vehicle_plate)
            ? <p className="text-ink-secondary text-xs font-mono uppercase tracking-widest mt-1">{plate(M.vehicle_plate)}</p>
            : <p className="mt-1 inline-flex items-center gap-1.5 text-amber-700 bg-amber-100 border border-amber-300 rounded-lg px-2 py-1 text-xs font-semibold">
                ⚠️ Plaque manquante — tape ici pour l'ajouter
              </p>
          }
        </button>

        {/* DSP : adresse unique (ni REM ni REL) */}
        {!rem && !rel && (
          <button onClick={() => setAddrModal({ title: "Lieu d'intervention", address: `${M.incident_address || '—'}${M.incident_city ? `, ${M.incident_city}` : ''}`, lat: M.incident_lat, lng: M.incident_lng, field: 'incident' })}
            className="w-full bg-surface border border rounded-2xl p-4 text-left hover:border-zinc-600 transition">
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-1">Lieu d'intervention</p>
            <p className="text-ink text-sm">{M.incident_address || '—'}{M.incident_city ? `, ${M.incident_city}` : ''}</p>
            <HighwayInfo bk={M.incident_borne_km} sens={M.incident_sens} />
            <p className="text-blue-400 text-xs mt-1">🗺️ Tap → Naviguer ou Modifier</p>
          </button>
        )}

        {/* REM ou REL : itinéraire complet (prise en charge → stops → destination) */}
        {(rem || rel) && (
          <div className="bg-surface border border rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border">
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium">Itinéraire</p>
              {!isReadOnly && (M.status === 'in_progress' || M.status === 'delivering') && (
                <button onClick={() => setScreen('add-stop')} className="text-xs px-3 py-1.5 bg-brand text-white rounded-lg font-medium">+ Stop</button>
              )}
            </div>

            {/* Prise en charge */}
            <button onClick={() => setAddrModal({ title: 'Prise en charge', address: `${M.incident_address || '—'}${M.incident_city ? `, ${M.incident_city}` : ''}`, lat: M.incident_lat, lng: M.incident_lng, field: 'incident' })}
              className="w-full flex items-center gap-3 px-4 py-3 border-b border hover:bg-surface-2 text-left">
              <div className="w-3 h-3 rounded-full bg-amber-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-ink-muted text-xs">Prise en charge</p>
                <p className="text-ink text-sm truncate">{M.incident_address || '—'}{M.incident_city ? `, ${M.incident_city}` : ''}</p>
                <HighwayInfo bk={M.incident_borne_km} sens={M.incident_sens} />
                {(M as any).incident_info && (
                  <p className="text-amber-700 text-xs font-medium mt-0.5 whitespace-pre-wrap">ℹ️ {(M as any).incident_info}</p>
                )}
              </div>
              <span className="text-blue-400 text-xs flex-shrink-0">→</span>
            </button>

            {/* Stops scrollables */}
            <div className="overflow-y-auto max-h-52">
            {/* Tous les stops + destination — réordonnement ▲▼ */}
            {(() => {
              const canReorder = !isReadOnly && (M.status === 'in_progress' || M.status === 'delivering')
              return allPoints.map((point, idx) => (
                <div key={point.id} className="flex items-center gap-2 px-3 py-3 border-b border last:border-none">
                  {/* Poignée drag + flèches */}
                  {canReorder && !point.arrived_at && (
                    <div className="flex flex-col items-center gap-1 flex-shrink-0 pr-1">
                      <button disabled={idx === 0} onClick={() => movePoint(idx, idx - 1)}
                        className="w-6 h-6 flex items-center justify-center rounded-lg bg-surface-hover text-ink-secondary disabled:opacity-20 active:scale-95 text-xs">▲</button>
                      <div className="text-ink-faint text-xs leading-none select-none">⠿</div>
                      <button disabled={idx === allPoints.length - 1} onClick={() => movePoint(idx, idx + 1)}
                        className="w-6 h-6 flex items-center justify-center rounded-lg bg-surface-hover text-ink-secondary disabled:opacity-20 active:scale-95 text-xs">▼</button>
                    </div>
                  )}
                  <div className="w-3 h-3 rounded-full flex-shrink-0"
                    style={{ backgroundColor: point.id === '__dest__' ? '#2563eb' : (STOP_COLORS[point.type] || STOP_COLORS.custom) }} />
                  <button className="flex-1 min-w-0 text-left py-1" onClick={() => {
                    if (point.id === '__dest__') {
                      // Olivier 2026-06-05 : ajoute lat/lng (comme pour les stops)
                      // sinon Maps/Waze ouvre sans coords ni adresse.
                      setAddrModal({ title: point.label, address: point.address, lat: point.lat ?? undefined, lng: point.lng ?? undefined, field: 'destination' })
                    } else {
                      // field='stop:<id>' → la modal sait deroute vers l'edition stop
                      setAddrModal({ title: point.label, address: point.address, lat: point.lat ?? undefined, lng: point.lng ?? undefined, field: `stop:${point.id}` })
                    }
                  }}>
                    <p className="text-ink-muted text-xs">{point.label}</p>
                    <p className="text-ink text-sm truncate">{point.address}</p>
                    {point.id === '__dest__' && (
                      <>
                        <HighwayInfo bk={M.destination_borne_km} sens={M.destination_sens} />
                        {(M as any).destination_info && (
                          <p className="text-amber-700 text-xs font-medium mt-0.5 whitespace-pre-wrap">ℹ️ {(M as any).destination_info}</p>
                        )}
                        {(M as any).redelivery_info && (
                          <p className="text-amber-700 text-xs font-medium mt-0.5 whitespace-pre-wrap">ℹ️ Relivraison : {(M as any).redelivery_info}</p>
                        )}
                      </>
                    )}
                    <p className="text-blue-400 text-xs mt-0.5">Tap → Naviguer ou Modifier</p>
                  </button>
                  {canReorder && !point.arrived_at && point.id !== '__dest__' && (
                    <button onClick={() => api('arrive_stop', { stop_id: point.id })} disabled={loading}
                      className="text-xs px-3 py-1.5 bg-blue-600 text-ink rounded-lg flex-shrink-0 disabled:opacity-50">
                      → {idx + 1}
                    </button>
                  )}
                  {point.arrived_at && (
                    <span className="text-xs px-2 py-1 bg-green-600/20 text-green-400 rounded-lg flex-shrink-0">✓</span>
                  )}
                </div>
              ))
            })()}
            </div>{/* end scrollable stops */}
          </div>
        )}

        {/* Alerte garage fermé temporaire (redirection repreneur). */}
        {(() => {
          const notice = garageNotice(M.destination_address) || garageNotice(M.redelivery_address)
          return notice ? (
            <div className="vd-blink w-full px-3 py-2.5 bg-red-500/20 border border-red-500/60 rounded-2xl text-red-700 dark:text-red-300 text-xs font-semibold flex items-start gap-2">
              <span className="text-base leading-none">🔒</span><span>{notice}</span>
            </div>
          ) : null
        })()}

        {/* Étape « Véhicule de remplacement » — insérée entre le pointage courant
            et la destination. Renseignée par le cron touring-vr-scan dès que
            Touring a réservé le VR (touring_vr_location). Tap → navigation.
            Olivier 2026-08-07. */}
        {(() => {
          const vr = (M as any).touring_vr_location as { nom?: string; rue?: string; num?: string; cp?: string; loc?: string; comm?: string } | null
          if (!vr || !vr.nom) return null
          const vrAddr = [
            [vr.rue, vr.num].filter(Boolean).join(' '),
            [vr.cp, vr.loc].filter(Boolean).join(' '),
          ].filter(Boolean).join(', ')
          return (
            <button
              onClick={() => openNavigation(navApp, null, null, vrAddr || vr.nom || '')}
              className="w-full bg-emerald-50 dark:bg-emerald-500/10 border-2 border-emerald-500 rounded-2xl p-4 text-left hover:border-emerald-400 transition active:scale-95">
              <div className="flex justify-between mb-1">
                <p className="text-emerald-700 dark:text-emerald-300 text-xs uppercase tracking-widest font-bold">🚗 Véhicule de remplacement</p>
                <span className="text-emerald-700 dark:text-emerald-300 text-xs">🗺️ Naviguer</span>
              </div>
              <p className="text-ink text-sm font-medium">{vr.nom}</p>
              {vrAddr && <p className="text-ink-secondary text-sm">{vrAddr}</p>}
              {vr.comm && <p className="text-ink-muted text-xs mt-1">{vr.comm}</p>}
            </button>
          )
        })()}

        {/* Destination — accès direct Naviguer / Modifier dès que le chauffeur
            est au minimum sur place (Olivier 2026-07-09). Avant : la destination
            n'était modifiable qu'enfouie dans l'itinéraire (ressemblait à un stop)
            → le chauffeur ajoutait des stops. Carte dédiée + visible ; « Définir »
            si aucune destination encore renseignée. */}
        {/* Mission en pause reprise depuis « Missions en pause » (29/10/2026). */}
        <ParamToast param="reprise" k="pause_transfer.taken" />

        {/* Diagnostic OBD sur place (Olivier 05/11/2026) : préversion, seulement les pilotes du drapeau obd_diagnostic. */}
        {obdDiag && onSite && !isReadOnly && (diagOpen
          ? <div className="w-full"><DiagnosticPanel missionId={M.id} plate={M.vehicle_plate || null} vehicle={[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ') || null} /></div>
          : <button type="button" onClick={() => setDiagOpen(true)} className="w-full min-h-[52px] rounded-2xl border-2 border-blue-700/60 bg-blue-50 dark:bg-blue-500/10 text-blue-800 dark:text-blue-200 font-bold text-base">🔧 {t('obd.titre')}</button>)}
        {/* Siabis non couvert : prix à annoncer au client avec le calcul ligne par ligne, affiché d'office ; le client
            décide (Olivier 10/11/2026). Pas pour un montant tapé par le dispatch. */}
        {M.source === 'police_snc' && requiredAmount > 0 && !paymentComplete && !isReadOnly
          && (M as any).amount_to_collect_manual !== true && (
          <PrixClientSiabis missionId={M.id} montantTvac={requiredAmount}
            recalc={[requiredAmount, M.snc_scenario, M.destination_lat, M.destination_lng, (M as any).snc_remorque].join('|')} />
        )}
        {/* Destination Touring « réseau agréé » (centrale de pneus…) : garage à choisir dans la liste Touring,
            pas la société du même nom sur la carte (Olivier 29/10/2026, maquette validée). */}
        {(onSite || loaded) && garageAgree === 'a_choisir' && !isReadOnly && (
          <div className="w-full bg-amber-50 dark:bg-amber-500/10 border-2 border-amber-500 rounded-2xl p-4">
            <p className="text-amber-800 dark:text-amber-300 text-xs uppercase tracking-widest font-bold mb-1">🏁 {t('garage_agree.bloc_titre')}</p>
            <p className="text-ink text-sm font-semibold">{t('garage_agree.bloc_dest')}{M.destination_address ? ` · ${M.destination_address}` : ''}</p>
            <p className="text-amber-900 dark:text-amber-200 text-sm mt-2">⚠️ {t('garage_agree.bloc_texte')}</p>
            <button type="button" onClick={() => setGaragePicker(true)} className="w-full min-h-[52px] mt-3 rounded-2xl bg-red-600 text-white font-bold text-base active:scale-[0.99]">{t('garage_agree.bouton')}</button>
          </div>
        )}
        {garageAgree === 'choisi' && (onSite || loaded) && !isReadOnly && (
          <div className="w-full flex items-center gap-2 px-3 py-2 rounded-2xl border border-green-600/50 bg-green-50 dark:bg-green-500/10">
            <span className="text-green-800 dark:text-green-300 text-sm font-semibold flex-1">{t('garage_agree.choisi')}</span>
            <button type="button" onClick={() => setGaragePicker(true)} className="min-h-[44px] px-4 rounded-xl border text-ink text-sm font-semibold">{t('garage_agree.changer')}</button>
          </div>
        )}
        {garagePicker && (
          <GarageAgreePicker missionId={M.id} onClose={() => setGaragePicker(false)}
            onChosen={g => {
              setGaragePicker(false); setGarageAgree('choisi')
              setM(prev => ({ ...prev, destination_address: g.label, destination_lat: g.lat as any, destination_lng: g.lng as any, destination_name: g.nom }))
            }} />
        )}

        {(onSite || loaded || rel) && (rem || rel || !!M.destination_address) && !(garageAgree === 'a_choisir' && !isReadOnly && (onSite || loaded)) && (
          <button
            onClick={() => {
              if (M.destination_address) {
                setAddrModal({
                  title:   `Destination${M.destination_name ? ` · ${M.destination_name}` : ''}`,
                  address: M.destination_address,
                  lat:     M.destination_lat ?? undefined,
                  lng:     M.destination_lng ?? undefined,
                  field:   'destination',
                })
              } else {
                // Pas encore de destination → édition directe (pas besoin d'un stop).
                setModField('destination'); setModVal(''); setModLat(null); setModLng(null)
                setScreen('modify-addr')
              }
            }}
            className="w-full bg-surface border border rounded-2xl p-4 text-left hover:border-zinc-600 transition">
            <div className="flex justify-between mb-1">
              <p className="text-ink-muted text-xs uppercase tracking-widest font-medium">🏁 Destination</p>
              <span className="text-blue-400 text-xs">{M.destination_address ? '🗺️ Naviguer / ✏️ Modifier' : '✏️ Définir'}</span>
            </div>
            {M.destination_address
              ? <p className="text-ink text-sm">{M.destination_address}</p>
              : <p className="text-amber-500 text-sm">➕ Définir l'adresse de destination</p>}
            {M.destination_address && <HighwayInfo bk={M.destination_borne_km} sens={M.destination_sens} />}
          </button>
        )}

        {/* Remarques */}
        {M.remarks_general && !nouveautes && (
          <div className="bg-surface border border rounded-2xl p-4">
            <p className="text-ink-muted text-xs uppercase tracking-widest font-medium mb-1">Remarques</p>
            <p className="text-ink text-sm">{M.remarks_general}</p>
          </div>
        )}

        {/* Source de la mission (email/API tel que parsé) — lecture + impression PDF.
            Visible dès qu'on a conservé une source (pas les missions créées à la main). */}
        {(M as any).raw_content && (
          <a href={`/api/missions/${M.id}/source`} target="_blank" rel="noopener noreferrer"
             className="flex items-center justify-between bg-surface border border rounded-2xl p-4 hover:border-zinc-600 transition active:scale-95">
            <span className="text-ink-secondary text-sm font-medium"><T k="mission_detail.view_source" /></span>
            <span className="text-blue-400 text-xs">↗</span>
          </a>
        )}

        {/* Avance de fonds : deplacee dans la grille "Autres actions" sur place
            (cf <button "Avance de fonds"> dans showGrid) — Olivier 2026-06-01.
            Avant : bouton visible sur la fiche, encombrait la vue meme avant arrivee.
            Maintenant : accessible uniquement quand on a deja un statut actif
            (sur place / charge / delivering / parked) via le bouton "Autres actions". */}



        {photos.length > 0 && (
          <p className={`text-sm rounded-xl px-3 py-2 border ${photosNonGardees ? 'bg-red-50 border-red-300 text-red-800' : 'bg-amber-50 border-amber-300 text-amber-900'}`}>
            {photosNonGardees ? t('mission_detail.photos_non_gardees', { n: String(photos.length) }) : t('mission_detail.photos_en_attente', { n: String(photos.length) })}
          </p>
        )}
        {err && <p className="text-red-400 text-sm bg-red-500/10 rounded-xl px-3 py-2">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
      </div>

      {/* Olivier 2026-06-01 — Workflow encaisser-avant-creer.
          Si la mission est en awaiting_payment, on remplace tous les boutons
          d action normaux par :
            - "Encaisser le solde (XX €)" tant qu il reste a payer
            - "Finaliser la mission" / "Charger et livrer" quand solde = 0
              (POST /api/missions/[id]/finalize puis bascule sur le flow normal)
          Olivier 2026-06-03 : label dynamique selon mission_type — pour REM
          (remorquage), apres encaissement le chauffeur doit encore charger
          et livrer → bouton "Charger le véhicule" et message clair pour ne
          plus confondre avec une cloture totale. */}
      {!isReadOnly && M.awaiting_payment && (() => {
        const required = Number(M.amount_to_collect || 0)
        const paid     = Number(M.payment_amount    || 0)
        const remaining = Math.max(0, required - paid)
        const isFullyPaid = required > 0 && paid + 0.01 >= required
        const encUrl = buildEncaissementUrl(M as any, { amount: remaining, returnTo: `/mission/${M.id}` })
        const isRemorquage = (M.mission_type || '').toLowerCase() === 'remorquage'
        const continueLabel  = isRemorquage ? '🚛 Charger le véhicule et livrer →' : '✅ Finaliser la mission'
        const continueExplain = isRemorquage
          ? 'Paiement complet. Tu peux charger le véhicule et le livrer.'
          : 'Paiement complet. Tu peux maintenant finaliser la mission.'

        return (
          <div data-bottom-bar className="fixed bottom-0 left-0 right-0 bg-surface backdrop-blur border-t border px-4 pt-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] space-y-2 z-30">
            <div className="text-center px-2">
              <p className="text-amber-400 text-xs font-semibold uppercase tracking-wide">
                ⏸ Mission en attente de paiement
              </p>
              <p className="text-ink-secondary text-xs mt-1">
                {isFullyPaid
                  ? continueExplain
                  : `Encaissé ${formatEur(paid, { suffix: false })} / ${formatEur(required, { suffix: false })} — reste ${formatEur(remaining, { suffix: false })} à encaisser.`}
              </p>
            </div>
            {!isFullyPaid && (
              <button
                type="button"
                onClick={() => router.push(encUrl)}
                className="w-full block text-center py-4 bg-amber-500 hover:bg-amber-600 text-ink font-bold rounded-2xl text-base">
                💳 Encaisser le solde ({formatEur(remaining, { suffix: false })} €)
              </button>
            )}
            {isFullyPaid && (
              <button
                onClick={async () => {
                  setLoading(true); setErr('')
                  try {
                    const res = await fetch(`/api/missions/${M.id}/finalize`, { method: 'POST' })
                    const data = await res.json()
                    if (!res.ok) throw new Error(data.error || 'Erreur finalisation')
                    // Recharge la mission pour passer en mode normal (sans awaiting_payment)
                    router.refresh()
                  } catch (e: any) {
                    setErr(e.message || 'Erreur finalisation')
                  } finally { setLoading(false) }
                }}
                disabled={loading}
                className="w-full py-4 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-bold rounded-2xl text-base">
                {loading ? '⏳ Finalisation...' : continueLabel}
              </button>
            )}
            {err && <p className="text-red-400 text-sm bg-red-500/10 rounded-xl px-3 py-2 text-center">⚠️ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
          </div>
        )
      })()}

      {/* Boutons de pointage normaux (uniquement si pas en attente paiement) */}
      {!isReadOnly && !M.awaiting_payment && (
        <div data-bottom-bar className="fixed bottom-0 left-0 right-0 bg-surface backdrop-blur border-t border px-4 pt-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] space-y-2 z-30">

          {/* Siabis non couvert direct : rappel encaissement obligatoire avant
              clôture directe (la mise en parc reste possible sans payer). */}
          {sncPaymentDue && (
            <div className="w-full py-2 px-3 bg-amber-500/15 border border-amber-500/40 rounded-xl text-center text-amber-700 dark:text-amber-300 text-xs font-semibold">
              <T k="mission_detail.snc_payment_required" />
            </div>
          )}

          {/* Le message générique « montant non calculé » a été remplacé par le
              bandeau détaillé en haut de la fiche, qui nomme ce qui bloque et
              donne le bouton pour le corriger. Olivier 2026-08-13. */}
          {privePasDeMontant && (
            <button type="button" onClick={openSetAmount}
              className="w-full py-2 px-3 bg-amber-500/15 border border-amber-500/40 rounded-xl text-center text-amber-700 dark:text-amber-300 text-xs font-semibold">
              <T k="mission_detail.prive_no_amount" />
            </button>
          )}

          {sncAmountUnresolved && sncBlockers.length === 0 && (
            <div className="w-full py-2 px-3 bg-red-500/15 border border-red-500/50 rounded-xl text-center text-red-700 dark:text-red-300 text-xs font-semibold">
              Montant non calculé — préviens le dispatch avant de clôturer.
            </div>
          )}

          {(() => {
            const horsCreneau = !!consigneSource?.horaires && !isReadOnly
              && (isRemorquage(M.mission_type) || isRemRel(M.mission_type))
              && !['new', 'dispatching', 'parked', 'completed', 'to_invoice', 'invoiced', 'cancelled', 'ignored'].includes(String(M.status))
              && !(M as any).depot_derogation
              && depotFerme(consigneSource!.horaires, new Date(horloge))
            if (!horsCreneau) return null
            // Dérogation (Olivier 14/10/2026, Centracar 1ENM790) : un employé du garage accepte quand même
            // le véhicule → le chauffeur donne son nom, gardé sur la fiche pour expliquer le dépôt tardif.
            const formDerog = (
              <div className="mt-3 space-y-2">
                <p className="text-sm font-semibold text-gray-900"><T k="mission_detail.depot_derog_q" /></p>
                <input value={derogNom} onChange={e => setDerogNom(e.target.value)} maxLength={80}
                  placeholder={t('mission_detail.depot_derog_ph')}
                  className="w-full min-h-[48px] rounded-xl border-2 border-gray-300 bg-white px-3 text-gray-900" />
                <button disabled={derogNom.trim().length < 2 || derogEnvoi} className="w-full min-h-[52px] rounded-2xl bg-green-700 font-bold text-white disabled:opacity-40"
                  onClick={async () => {
                    setDerogEnvoi(true)
                    const r = await fetch(`/api/missions/${M.id}/consigne-lue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employe: derogNom.trim() }) }).catch(() => null)
                    setDerogEnvoi(false)
                    if (r?.ok) { setM(prev => ({ ...prev, source_notice_ack_at: (prev as any).source_notice_ack_at || new Date().toISOString(), depot_derogation: { employe: derogNom.trim(), at: new Date().toISOString() } } as any)); setDerogOuvert(false) }
                    else setErr(t('mission_detail.depot_derog_err'))
                  }}>
                  <T k="mission_detail.depot_derog_ok" />
                </button>
                <button className="w-full min-h-[44px] text-sm text-gray-700 underline" onClick={() => setDerogOuvert(false)}><T k="close.cancel" /></button>
              </div>
            )
            if ((M as any).source_notice_ack_at) {
              // Consigne déjà lue : rappel discret sur la fiche, avec la dérogation possible.
              return (
                <div className="w-full rounded-2xl border-2 border-amber-400 bg-amber-50 p-3">
                  <p className="text-sm font-bold text-amber-900">🕘 <T k="mission_detail.depot_closed_short" /></p>
                  {derogOuvert ? formDerog : (
                    <button className="mt-2 w-full min-h-[48px] rounded-xl border-2 border-green-700 font-bold text-green-800" onClick={() => setDerogOuvert(true)}>
                      <T k="mission_detail.depot_derog_btn" />
                    </button>
                  )}
                </div>
              )
            }
            if (msgClient) return null
            return (
              <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4">
                <div className="w-full max-w-md rounded-3xl bg-surface p-6 shadow-2xl">
                  <p className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">🕘 <T k="mission_detail.source_notice_title" /></p>
                  <p className="mt-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-lg font-bold text-gray-900 whitespace-pre-wrap">{matSq && consigneSource!.sq ? consigneSource!.sq : consigneSource!.fr}</p>
                  {derogOuvert ? formDerog : (
                    <>
                      <button className="mt-5 w-full min-h-[52px] rounded-2xl bg-blue-600 font-bold text-white"
                        onClick={async () => {
                          setM(prev => ({ ...prev, source_notice_ack_at: new Date().toISOString() } as any))
                          await fetch(`/api/missions/${M.id}/consigne-lue`, { method: 'POST' }).catch(() => {})
                        }}>
                        <T k="mission_detail.source_notice_ok" />
                      </button>
                      <button className="mt-2 w-full min-h-[48px] rounded-2xl border-2 border-green-700 font-bold text-green-800" onClick={() => setDerogOuvert(true)}>
                        <T k="mission_detail.depot_derog_btn" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })()}

          {msgClientModal}
          <MamieJosiane step={josianeStep} missionId={M.id} onClose={() => setJosianeStep(null)} />

          {M.status === 'assigned' && (
            <>
              <p className="text-ink-secondary text-xs text-center px-2">
                <T k="mission_detail.btn_accept_hint" />
              </p>
              <button onClick={() => ((M as any).driver_message && !(M as any).driver_message_ack_at) ? setMsgClient('accept') : api('accept')} disabled={loading}
                className="w-full py-4 bg-blue-600 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
                {loading ? <T k="mission_detail.loading" /> : <T k="mission_detail.btn_accept" />}
              </button>
            </>
          )}
          {M.status === 'accepted' && (
            <button onClick={() => (!rel && M.incident_address) ? setCopilote('on_way') : (initNav ? api('on_way') : setShowNav(true))} disabled={loading}
              className="w-full py-4 bg-amber-500 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
              {loading ? <T k="mission_detail.loading" /> : (rel ? <T k="mission_detail.btn_on_way_park" /> : <T k="mission_detail.btn_on_way" />)}
            </button>
          )}
          {/* "Sur place" : skip pour les REL (on demarre du parc, pas d arrivee a marquer) */}
          {M.status === 'in_progress' && !onSite && !rel && (
            <button onClick={() => api('on_site')} disabled={loading}
              className="w-full py-4 bg-orange-500 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
              {loading ? <T k="mission_detail.loading" /> : <T k="mission_detail.btn_on_site" />}
            </button>
          )}

          {/* REM : Sur place + véhicule pas encore chargé → bouton "Véhicule chargé" + bouton "Refus"
              ⚠️ FLUX 2 : une fois sur place, le pied ne porte QUE « Action » (Olivier
              2026-08-12). Ces deux gestes restent accessibles dans « Autres » — on les
              range, on ne les supprime pas. */}
          {!flux2 && rem && !rel && M.status === 'in_progress' && onSite && !loaded && (
            <>
              <button onClick={() => api('load_vehicle')} disabled={loading}
                className="w-full py-4 bg-blue-600 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
                {loading ? <T k="mission_detail.loading" /> : <T k="mission_detail.btn_loaded_truck" />}
              </button>
              <button
                onClick={() => { setDprFromRem(true); setDprToPark(false); setDprMotif(''); setDprMotifAutre(''); setShowDprMotif(true) }}
                disabled={loading}
                className="w-full py-3 bg-surface border border hover:border-red-500/60 text-ink-secondary hover:text-red-400 font-medium rounded-2xl text-sm">
                <T k="mission_detail.btn_refuse_dpr" />
              </button>
            </>
          )}

          {/* ⚠️ Chargement NON pointé alors que la mission est déjà « en livraison ».
              Ça arrive : `start_delivery` (mise en livraison d'une relivraison)
              pose le statut sans poser `loaded_at`. On ne peut pas arriver à
              destination sans avoir chargé (Olivier 2026-08-14) — donc on propose
              le pointage manquant ici, plutôt que l'arrivée. */}
          {(rem || rel) && M.status === 'delivering' && !M.loaded_at && (
            <button onClick={() => api('load_vehicle')} disabled={loading}
              className="w-full py-4 bg-blue-600 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
              {loading ? <T k="mission_detail.loading" /> : <T k={rel ? 'mission_detail.btn_loaded_park' : 'mission_detail.btn_loaded_truck'} />}
            </button>
          )}

          {/* REL : in_progress (peu importe onSite) + non chargé → bouton "Véhicule chargé au parc" */}
          {rel && M.status === 'in_progress' && !loaded && (
            <button onClick={() => api('load_vehicle')} disabled={loading}
              className="w-full py-4 bg-blue-600 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
              {loading ? <T k="mission_detail.loading" /> : <T k="mission_detail.btn_loaded_park" />}
            </button>
          )}

          {/* REM/REL : véhicule chargé → arrivée à destination (+ mise en parc pour REM uniquement) */}
          {(rem || rel) && !!M.loaded_at && ['delivering', 'in_progress'].includes(M.status) && (
            <>
              <button id="btn-arrivee-dest" onClick={async () => {
                  josianeVue(5)
                  // Siabis NON couvert, destination gardée sans position (Google ne la trouvait pas) :
                  // le montant à encaisser ne se calcule pas. Le chauffeur est à destination → on prend
                  // la position du téléphone (GPS de l'appareil, gratuit) et le serveur recalcule le
                  // montant (Olivier 14/10/2026 : « il faut débloquer le chauffeur »). Le Siabis couvert,
                  // lui, se vérifie à la facturation.
                  if (M.source === 'police_snc' && ['rem_client', 'rem_direct'].includes(M.snc_scenario || '')
                      && (M.destination_lat == null || M.destination_lng == null)) {
                    setLoading(true)
                    const pos = await captureGeo()
                    if (pos) {
                      await apiSilent('update_address', { field: 'destination', value: M.destination_address || 'Position du chauffeur à l’arrivée', lat: pos.lat, lng: pos.lng })
                      setSncInfoMsg(t('mission_detail.snc_dest_from_gps'))
                    } else setErr(t('mission_detail.snc_dest_no_gps'))
                    setLoading(false)
                    return
                  }
                  // Siabis non couvert direct : encaissement obligatoire avant
                  // de livrer au client. On renvoie vers l'encaissement.
                  if (sncAmountUnresolved) { setErr(t('mission_detail.snc_amount_unresolved')); return }  // montant non calculé = jamais livrer impayé (Olivier 20/10/2026, 2BXH134)
                  if (sncPaymentDue) { setScreen('encaissement'); return }
                  // Olivier 2026-06-24 : REM sans adresse de destination → on
                  // demande de l'encoder à l'arrivée avant de clôturer.
                  if (rem && !rel && !M.destination_address) { openDestPrompt('arrival'); return }
                  // Destination = un de nos dépôts : mise en parc ou destination finale ? (Olivier 03/12/2026)
                  if (rem && !rel && destEstDepot) { setDepotChoix(true); return }
                  // FLUX 2 : la jambe livraison se clôture aussi dans le flux unifié —
                  // on migre des SCÉNARIOS ENTIERS, pas des bouts (Olivier 2026-08-11).
                  if (flux2 && !rel) { setF2Outcome('delivered'); setF2Screen('close'); return }
                  setCloseType(rel ? 'rel' : 'rem'); setScreen('close')
                }} disabled={loading}
                className={`w-full py-4 disabled:opacity-50 text-ink font-bold rounded-2xl text-base flex items-center justify-center gap-2 ${sncPaymentDue ? 'bg-amber-500' : 'bg-green-600'}`}>
                {/* Paiement dû (Siabis non couvert / privé) → le bouton EST le bouton
                    d'encaissement (même action : écran encaissement). Olivier 2026-08-16. */}
                {sncPaymentDue ? (
                  paiementApp ? <>📲 <T k="mission_detail.action_request_payment" />{requiredAmount ? ` ${requiredAmount.toFixed(2)} €` : ''}</> : <>💳 Encaisser{requiredAmount ? ` ${requiredAmount.toFixed(2)} €` : ''}</>
                ) : (
                  <>
                    <T k="mission_detail.btn_arrived_dest" />
                    {M.destination_address && (
                      <span className="text-xs opacity-75 font-normal truncate max-w-[140px]">{M.destination_address}</span>
                    )}
                  </>
                )}
              </button>
              {/* "Mise en parc" : pour REM seulement (une REL ramène DEPUIS le parc, pas vers).
                  Olivier 2026-07-03 : séparateur non-cliquable ("ou") + marge entre les
                  deux boutons → évite le fat-finger « Arrivé » ⇄ « Mise en parc ». */}
              {!flux2 && !rel && (
                <>
                  <div aria-hidden="true"
                    className="flex items-center gap-3 py-3 my-1 select-none pointer-events-none">
                    <div className="flex-1 h-px bg-surface-hover" />
                    <span className="text-ink-faint text-xs font-medium">ou</span>
                    <div className="flex-1 h-px bg-surface-hover" />
                  </div>
                  <button onClick={() => {
                      if (!parkDepot) {
                        const def = vrLocs.find(v => (v as any).is_default) || vrLocs[0]
                        if (def) setParkDepot(def)
                      }
                      // Dispatch REM : on confirme d'abord l'adresse de relivraison.
                      // Police / SIABIS : parc direct (fourrière, pas de relivraison).
                      if (isDispatchRem) { openDestPrompt('park') }
                      else { setCloseType('park'); setScreen('close') }
                    }} disabled={loading}
                    className="w-full py-4 bg-amber-500 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
                    <T k="mission_detail.btn_park" />
                  </button>
                </>
              )}
            </>
          )}

          {/* FLUX 2 — un seul bouton une fois sur place : « Action » ouvre la page
              d'issues. Photos garde son raccourci (sans photo du châssis, pas de
              lecture automatique du VIN) et « Autres » garde décharge, encaissement
              et avance de fonds. Olivier 2026-08-11. */}
          {/* ⚠️ « sur place » NE DOIT PAS être la seule porte. Une mission passée
              en livraison sans ce pointage n'avait plus AUCUN accès aux issues :
              le bouton vert « Arrivé à destination » s'affichait (il ne regarde
              que le statut), mais ni Action ni Mise en parc. C'est le blocage
              vécu par Franck le 14/08. Olivier. */}
          {flux2 && (onSite || M.status === 'delivering') && !['completed', 'to_invoice', 'parked'].includes(M.status) && (
            <>
              {/* Véhicule CHARGÉ : il ne reste que deux issues, et « Arrivé à
                  destination » est déjà au-dessus. Ouvrir la page Action pour y
                  retrouver « livré » et « mise en parc » faisait doublon — donc
                  ici, le parc directement. Olivier 2026-08-14. */}
              {rem && !!M.loaded_at ? (
                <button onClick={() => {
                    if (!parkDepot) {
                      const def = vrLocs.find(v => (v as any).is_default) || vrLocs[0]
                      if (def) setParkDepot(def)
                    }
                    quickPark().then(ok => { if (!ok) { setF2Outcome('park'); setF2Screen('close') } })
                  }}
                  className="w-full py-4 bg-amber-500 text-ink font-bold rounded-2xl text-base">
                  🅿️ <T k="mission_detail.btn_park" />
                </button>
              ) : rem && !!(M as any).panne_motif ? (
                /* ── LE DIAGNOSTIC EST DÉJÀ FAIT ─────────────────────────────
                   Après une transformation en remorquage, la fiche revient avec
                   son itinéraire et le motif enregistré : lui reproposer
                   « Diagnostic terminé » n'a plus de sens, il l'a déjà déclaré.
                   Le geste attendu ici, c'est de charger. Olivier 2026-08-21. */
                <button onClick={() => api('load_vehicle')} disabled={loading}
                  className="w-full py-4 bg-blue-600 disabled:opacity-50 text-white font-bold rounded-2xl text-base">
                  {/* 1re jambe (sur place) : le véhicule se charge sur le CAMION — « au parc »
                      ne vaut que pour une relivraison. Franck, 2GKR944, 01/10/2026. */}
                  {loading ? <T k="mission_detail.loading" /> : <T k="mission_detail.btn_loaded_truck" />}
                </button>
              ) : totPh === 0 ? (
                /* ── LES PHOTOS D'ABORD (Olivier 2026-08-21) ─────────────────
                   « Il ne faut pas oublier que les photos doivent être là avant
                   le qu'est-ce qu'on fait. » Elles ne servent pas qu'à la preuve :
                   c'est d'elles qu'on lit le châssis et le kilométrage. Prises
                   avant, la clôture les a déjà — VAB ne bloque pas, et Touring ne
                   reçoit pas un châssis en dix-sept X. */
                <button onClick={() => goPhotos('main')}
                  className="w-full py-4 bg-blue-600 text-white font-bold rounded-2xl text-base">
                  <T k="cloture.btn_photos_first" />
                </button>
              ) : (
                /* Un bouton qui décrit SON geste à lui, pas une question posée
                   trop tôt : il appuie quand il a fini de regarder. L'écran qui
                   s'ouvre, lui, demande « Qu'est-ce qu'on fait ? ». */
                <button onClick={() => {
                    // Siabis sans scénario : d'abord l'écran Siabis (type, balisage,
                    // scénario), la clôture chez l'assistance suit ensuite. 29/09/2026.
                    if (onsiteV2 && (M.source === 'police_snc' || M.source === 'sia_couvert') && !M.snc_scenario) {
                      chooserPickedRef.current = false; setScreen('onsite-chooser'); return
                    }
                    setF2Screen('action')
                  }}
                  className="w-full py-4 bg-green-600 text-white font-bold rounded-2xl text-base">
                  <T k="cloture.btn_diagnostic_done" />
                </button>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => goPhotos('main')}
                  className={`py-3 rounded-2xl text-sm font-semibold border ${
                    f2Photos3 ? 'bg-surface border text-ink-secondary' : 'bg-surface border-orange-500/60 text-orange-500'
                  }`}>
                  📷 Photos {f2Photos3 ? '✓' : ''}
                </button>
                <button onClick={() => setShowGrid(true)}
                  className="py-3 bg-surface border border text-ink-secondary rounded-2xl text-sm font-semibold">
                  ☰ Autres
                </button>
              </div>
            </>
          )}

          {/* DSP : sur place → photos / terminer (pas de chargement).
              Olivier 2026-06-02 : pour mission_type='trajet_vide' (DPR ou
              Mal Garee deplacement_paye), on ne charge pas et on ne depanne
              pas → pas de photos requises, bouton Terminer direct. */}
          {!flux2 && !rem && onSite && M.status !== 'completed' && (
            <>
              {M.mission_type !== 'trajet_vide' && totPh < 3 && (
                <button onClick={() => goPhotos('main')}
                  className="w-full py-4 bg-orange-500 text-ink font-bold rounded-2xl text-base flex items-center justify-center gap-2">
                  <T k="mission_detail.btn_photos" /> <span className="text-sm font-normal opacity-75">({totPh}/3)</span>
                </button>
              )}
              {(M.mission_type === 'trajet_vide' || totPh >= 3) && (
                <button onClick={() => {
                    // Siabis non couvert direct : encaissement obligatoire avant clôture.
                    if (sncAmountUnresolved) { setErr(t('mission_detail.snc_amount_unresolved')); return }  // montant non calculé = jamais livrer impayé (Olivier 20/10/2026, 2BXH134)
                    if (sncPaymentDue) { setScreen('encaissement'); return }
                    setCloseType(M.mission_type === 'trajet_vide' ? 'dpr' : 'dsp'); setScreen('close')
                  }}
                  className="w-full py-4 bg-green-600 text-ink font-bold rounded-2xl text-base">
                  <T k="mission_detail.btn_finish" />
                </button>
              )}
            </>
          )}

          {/* En parc : la mission est finie pour le chauffeur, plus rien à faire.
              Le dispatcher prendra le relais pour créer la REL si besoin. */}
          {M.status === 'parked' && (
            <div className="w-full py-3 px-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl text-center">
              <p className="text-amber-400 text-sm font-semibold"><T k="mission_detail.parked_card_title" /></p>
              <p className="text-amber-300/80 text-xs mt-1"><T k="mission_detail.parked_card_subtitle" /></p>
            </div>
          )}

          {/* Pause « Je reviens plus tard » et transfert à un autre chauffeur (Olivier 18/10/2026). */}
          {/* SNC client parti : état de la demande au dispatch (26/10/2026) */}
          {M.source === 'police_snc' && sncDprPending && (
            <div className="w-full py-3 px-4 bg-amber-500/10 border border-amber-500/40 rounded-2xl text-center text-amber-700 dark:text-amber-300 text-sm font-semibold">⏳ {t('mission_detail.snc_dpr_pending')}</div>
          )}
          {M.source === 'police_snc' && sncDprRefused && M.status !== 'completed' && (
            <div className="w-full py-3 px-4 bg-red-500/10 border border-red-500/40 rounded-2xl text-center text-red-700 dark:text-red-300 text-sm font-semibold">⛔ {t('mission_detail.snc_dpr_refused')}</div>
          )}
          {M.source === 'police_snc' && M.snc_dpr_decision === 'approved' && M.status === 'completed' && (
            <div className="w-full py-3 px-4 bg-green-500/10 border border-green-500/40 rounded-2xl text-center text-green-700 dark:text-green-300 text-sm font-semibold">✅ {t('mission_detail.snc_dpr_approved')}</div>
          )}
          {!isReadOnly && <MissionPauseTransfer mission={M as any} onChanged={reloadMission} />}

          {/* Bouton secondaire — Actions (DPR, photos, etc.) toujours accessible quand on est sur place ou plus avancé */}
          {!flux2 && (onSite || M.status === 'parked' || M.status === 'delivering' || loaded) && (
            <button onClick={() => setShowGrid(true)}
              className="w-full py-3 bg-surface border border hover:border-zinc-600 text-ink-secondary hover:text-ink font-medium rounded-2xl text-sm flex items-center justify-center gap-2">
              <T k="mission_detail.btn_other_actions" />
            </button>
          )}

          {/* Mission TERMINÉE : plus d'accès aux photos (Olivier 09/09/2026 — la
              clôture est définitive, photos comprises ; le minimum de 3 photos est
              déjà bloquant à la clôture). Une photo à ajouter après coup passe par
              le dispatch, depuis la fiche. (Du 14/07 au 09/09 : bouton 📷 ici.) */}
        </div>
      )}

      {/* ── Modal Actions ☰ ─────────────────────────────────────────────── */}
      {showGrid && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl pb-8" onClick={e => e.stopPropagation()}>
            <div className="flex justify-center pt-3 pb-2"><div className="w-10 h-1 bg-surface-hover rounded-full" /></div>
            <div className="px-5 pb-3 border-b border flex items-center justify-between">
              <div>
                <p className="text-ink font-semibold">{M.client_name}</p>
                <p className="text-ink-muted text-xs">{[M.vehicle_brand, M.vehicle_model].filter(Boolean).join(' ')} · {plate(M.vehicle_plate)}</p>
              </div>
              <button onClick={() => setShowGrid(false)} className="text-ink-muted text-2xl">×</button>
            </div>
            {/* FLUX 2 — gestes retirés du pied de la fiche (qui ne porte plus que
                « Action ») mais qui doivent rester à portée : charger le véhicule et
                le refus/impossibilité. Olivier 2026-08-12. */}
            {flux2 && !rel && M.status === 'in_progress' && onSite && !loaded && (
              <div className="px-4 pt-4 space-y-2">
                {rem && (
                  <button onClick={() => { setShowGrid(false); api('load_vehicle') }} disabled={loading}
                    className="w-full py-4 bg-blue-600 disabled:opacity-50 text-ink font-bold rounded-2xl text-base">
                    <T k="mission_detail.btn_loaded_truck" />
                  </button>
                )}
                {/* ── DPR : DEUXIÈME PORTE, SANS PÉAGE PHOTO ──────────────────
                    « Le DPR étant dans le menu Qu'est-ce qu'on fait, il oblige à
                    prendre les 3 photos pour y accéder » (Olivier 2026-08-21).
                    Un déplacement pour rien, c'est justement un véhicule qu'on
                    n'a pas trouvé : exiger ses photos pour déclarer qu'il n'y en
                    a pas est un cul-de-sac. On garde les deux emplacements — la
                    page Action ET ce menu — et celui-ci n'impose rien.
                    L'écran de clôture, lui, exempte déjà le DPR de photos. */}
                <button
                  onClick={() => { if (M.source === 'police_snc') { openSncDpr(); return } setShowGrid(false); setF2Outcome('dpr'); setF2Screen('close') }}
                  disabled={loading}
                  className="w-full py-3 bg-surface border border text-ink-secondary font-medium rounded-2xl text-sm">
                  <T k="mission_detail.btn_refuse_dpr" />
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 p-4">
              {/* Photos — masque pour les missions sans chargement/depannage
                  (DPR, Mal Garee deplacement_paye : mission_type='trajet_vide'). */}
              {M.mission_type !== 'trajet_vide' && (
                <button onClick={() => { setShowGrid(false); goPhotos('main') }}
                  className={`relative rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border transition active:scale-95 ${totPh > 0 ? 'bg-green-600/20 border-green-600/40' : 'bg-surface border'}`}>
                  <span className="text-2xl">📷</span>
                  <span className={`text-sm font-medium ${totPh > 0 ? 'text-green-400' : 'text-ink-secondary'}`}><T k="mission_detail.action_photos" /></span>
                  {totPh > 0 && <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-full text-xs font-bold bg-green-500 text-ink">{totPh}</span>}
                </button>
              )}
              {/* Décharge */}
              <button onClick={() => { setShowGrid(false); resetDischargeForm(); setDischFrom('main'); setScreen('decharge') }}
                className={`relative rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border transition active:scale-95 ${disch.length > 0 ? 'bg-amber-600/20 border-amber-600/40' : 'bg-surface border'}`}>
                <span className="text-2xl">📋</span>
                <span className={`text-sm font-medium ${disch.length > 0 ? 'text-amber-400' : 'text-ink-secondary'}`}><T k="mission_detail.action_discharge" /></span>
                {disch.length > 0 && <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-full text-xs font-bold bg-amber-500 text-ink">{disch.length}</span>}
              </button>
              {/* Encaisser */}
              {M.amount_to_collect != null && M.amount_to_collect > 0 && (
                <button onClick={() => { setShowGrid(false); setScreen('encaissement') }}
                  className={`relative rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border transition active:scale-95 ${
                    paidEffective
                      ? (isToInvoice ? 'bg-amber-600/20 border-amber-600/40' : 'bg-green-600/20 border-green-600/40')
                      : 'bg-surface border'
                  }`}>
                  <span className="text-2xl">{isToInvoice ? '📄' : '💳'}</span>
                  <span className={`text-sm font-medium ${
                    paidEffective ? (isToInvoice ? 'text-amber-400' : 'text-green-400') : 'text-ink-secondary'
                  }`}>
                    {paidEffective ? (isToInvoice ? <T k="mission_detail.action_to_invoice" /> : <T k="mission_detail.action_paid" />) : paiementApp ? <T k="mission_detail.action_request_payment" /> : <T k="mission_detail.action_collect" />}
                  </span>
                  {paidEffective && <span className={`absolute top-2 right-2 px-1.5 py-0.5 rounded-full text-xs font-bold text-ink ${isToInvoice ? 'bg-amber-500' : 'bg-green-500'}`}>✓</span>}
                </button>
              )}
              {/* Avance de fonds — Olivier 2026-06-01 : deplace depuis la fiche
                  principale vers cette grille (visible quand on est sur place,
                  pas avant). */}
              {['accepted', 'in_progress', 'parked', 'delivering'].includes(M.status) && (
                <a
                  href={`/avance-fonds?mission_id=${M.id}&plate=${encodeURIComponent(M.vehicle_plate || '')}&brand=${encodeURIComponent(M.vehicle_brand || '')}&model=${encodeURIComponent(M.vehicle_model || '')}&mission_ref=${encodeURIComponent(M.dossier_number || M.external_id || '')}`}
                  onClick={() => setShowGrid(false)}
                  className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-indigo-600/10 border-indigo-600/30 transition active:scale-95">
                  <span className="text-2xl">💰</span>
                  <span className="text-sm font-medium text-indigo-400"><T k="mission_detail.action_advance" /></span>
                </a>
              )}
              {!flux2 && <button onClick={() => {
                  if (rem) { changeType('DSP'); return }
                  openDestPrompt('rem')
                }} disabled={loading}
                className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-blue-600/10 border-blue-600/30 transition active:scale-95 disabled:opacity-50">
                <span className="text-2xl">🔄</span>
                <span className="text-sm font-medium text-blue-400">
                  {rem ? <T k="mission_detail.action_swap_to_dsp" /> : <T k="mission_detail.action_swap_to_rem" />}
                </span>
              </button>}
              {/* Reclasser en Siabis (Olivier 2026-06-21) — si le dispatch a oublié
                  de typer la mission. Affiche le bouton de l'AUTRE variante. */}
              {!flux2 && M.source !== 'police_snc' && (
                <button onClick={() => setSiabisSource('police_snc')} disabled={loading}
                  className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-orange-600/10 border-orange-600/30 transition active:scale-95 disabled:opacity-50">
                  <span className="text-2xl">🚨</span>
                  <span className="text-sm font-medium text-orange-400 text-center leading-tight">Siabis NON couvert</span>
                </button>
              )}
              {!flux2 && M.source !== 'sia_couvert' && M.source !== 'police_snc' && (
                <button onClick={() => setSiabisSource('sia_couvert')} disabled={loading}
                  className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-teal-600/10 border-teal-600/30 transition active:scale-95 disabled:opacity-50">
                  <span className="text-2xl">🚨</span>
                  <span className="text-sm font-medium text-teal-400 text-center leading-tight">Siabis couvert</span>
                </button>
              )}
              {/* Non couvert → couvert : DEMANDE au dispatch, jamais direct (Olivier 20/09/2026) */}
              {!flux2 && M.source === 'police_snc' && (
                <button onClick={requestSiabisCouvert} disabled={loading || scPending}
                  className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-teal-600/10 border-teal-600/30 transition active:scale-95 disabled:opacity-60">
                  <span className="text-2xl">{scPending ? '⏳' : '🛡️'}</span>
                  <span className="text-sm font-medium text-teal-400 text-center leading-tight">
                    {scPending ? t('mission_detail.siabis_request_pending') : scRefused ? t('mission_detail.siabis_request_refused') : t('mission_detail.siabis_request_btn')}
                  </span>
                </button>
              )}
              {/* Mise en parc (REM uniquement) */}
              {!flux2 && rem && (
                <button onClick={() => { setShowGrid(false); if (isDispatchRem) { openDestPrompt('park') } else { setShowPark(true) } }}
                  className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-amber-600/10 border-amber-600/30 transition active:scale-95">
                  <span className="text-2xl">🅿️</span>
                  <span className="text-sm font-medium text-amber-400"><T k="mission_detail.action_park" /></span>
                </button>
              )}
              {/* Garage refusé / fermé → retour parc (véhicule chargé). Déplacé
                  depuis l'écran principal vers cette grille. Olivier 2026-07-10. */}
              {/* Relivraison partie du parc aussi (Olivier 28/10/2026, 2CSA107) : le véhicule revient au parc. */}
              {(rem || rel) && loaded && (
                <button onClick={() => { setShowGrid(false); setDprFromRem(false); setDprToPark(true); setDprMotif(''); setDprMotifAutre(''); setShowDprMotif(true) }}
                  className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-red-600/10 border-red-600/30 transition active:scale-95">
                  <span className="text-2xl">🔒</span>
                  <span className="text-sm font-medium text-red-400 text-center leading-tight"><T k="mission_detail.action_dest_refused" /></span>
                </button>
              )}
              {/* DPR — ouvre la modal motif avant de basculer */}
              {!flux2 && <button onClick={() => { if (M.source === 'police_snc') { openSncDpr(); return } setShowGrid(false); setDprFromRem(false); setDprToPark(false); setDprMotif(''); setDprMotifAutre(''); setShowDprMotif(true) }}
                className="rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-surface border transition active:scale-95">
                <span className="text-2xl">❌</span>
                <span className="text-sm font-medium text-ink-secondary"><T k="mission_detail.action_dpr" /></span>
              </button>}
              {/* Terminer */}
              {!flux2 && <button onClick={() => { setShowGrid(false); setCloseType(rem ? 'rem' : 'dsp'); setScreen('close') }}
                className="col-span-2 rounded-2xl py-5 flex flex-col items-center justify-center gap-2 border bg-brand border-brand transition active:scale-95">
                <span className="text-2xl">🏁</span>
                <span className="text-sm font-bold text-ink"><T k="mission_detail.action_finish" /></span>
              </button>}
            </div>
          </div>
        </div>
      )}

      {/* ── SNC : client parti → confirmation avant la demande au dispatch (26/10/2026) ── */}
      {showSncDpr && (
        <div className="fixed inset-0 bg-black/80 z-[70] flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h2 className="text-ink font-semibold text-lg">❌ {t('mission_detail.snc_dpr_confirm_title')}</h2>
              <button onClick={() => setShowSncDpr(false)} className="w-11 h-11 flex items-center justify-center text-ink-muted text-2xl">×</button>
            </div>
            <p className="text-ink-secondary text-sm">{t('mission_detail.snc_dpr_confirm_body')}</p>
            <label className="block">
              <span className="text-ink-muted text-xs font-semibold">{t('mission_detail.snc_dpr_note_label')}</span>
              <textarea value={sncDprNote} onChange={e => setSncDprNote(e.target.value)} rows={2} maxLength={300}
                placeholder={t('mission_detail.snc_dpr_note_ph')}
                className="mt-1 w-full rounded-xl bg-surface-2 border border px-3 py-2 text-ink text-sm" />
            </label>
            {err && <div className="bg-red-500/10 text-red-600 rounded-xl px-3 py-2 text-sm">⚠ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></div>}
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setShowSncDpr(false)} disabled={loading}
                className="py-4 rounded-2xl bg-surface border border text-ink-secondary font-semibold disabled:opacity-50">{t('common.cancel')}</button>
              <button onClick={requestSncDpr} disabled={loading}
                className="py-4 rounded-2xl bg-red-600 text-white font-bold disabled:opacity-50">{loading ? '⏳' : t('mission_detail.snc_dpr_send')}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Adresse de destination (DSP→REM, SNC/SC REM) ───────────── */}
      {depotEcart && (() => {
        const e = depotEcart
        const nom = (v: VrLoc) => v.name.replace(/^d[ée]p[oô]t\s+/i, '')
        const ecart = (retenu: VrLoc) => ({ proche: e.proche.name, choisi: e.choisi.name, retenu: retenu.name, distance_m: e.distance })
        const garderProche = () => {
          setDepotEcart(null)
          const p = e.proche
          const z = /verviers/i.test(p.name) ? 'VERVIERS' : /pepinster/i.test(p.name) ? (e.zone === 'VERVIERS' ? 'PEP' : e.zone) : e.zone
          doPark(p, z, { verifie: true, fixeVr: true, geo: e.geo, ecart: ecart(p) })
        }
        const garderChoisi = () => {
          setDepotEcart(null)
          doPark(e.vrArg, e.zone, { verifie: true, geo: e.geo, ecart: ecart(e.choisi) })
        }
        return (
          <div className="fixed inset-0 bg-black/80 z-[70] flex items-end" role="dialog" aria-modal="true" aria-label={t('close.depot_ecart_title')}>
            <div className="bg-surface w-full rounded-t-3xl p-6 space-y-4">
              <div className="flex justify-between items-start gap-3">
                <h2 className="text-ink font-semibold text-lg"><T k="close.depot_ecart_title" /></h2>
                <button onClick={() => setDepotEcart(null)} aria-label={t('close.cancel')} className="min-h-[44px] min-w-[44px] text-ink-muted text-2xl">×</button>
              </div>
              <p className="text-ink text-base">{t('close.depot_ecart_text', { proche: nom(e.proche), choisi: nom(e.choisi) })}</p>
              <button onClick={garderProche} disabled={loading}
                className="w-full min-h-[56px] py-4 rounded-2xl text-base font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50">
                📍 {t('close.depot_ecart_btn', { nom: nom(e.proche) })}
              </button>
              <button onClick={garderChoisi} disabled={loading}
                className="w-full min-h-[56px] py-4 rounded-2xl text-base font-bold bg-surface-2 border-2 border-strong text-ink disabled:opacity-50">
                {t('close.depot_ecart_btn', { nom: nom(e.choisi) })}
              </button>
            </div>
          </div>
        )
      })()}
      {judicialPrompt && (
        <div className="fixed inset-0 bg-black/80 z-[70] flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h2 className="text-ink font-semibold text-lg"><T k="close.depot_choice_title" /></h2>
              <button onClick={() => setJudicialPrompt(null)} className="text-ink-muted text-2xl">×</button>
            </div>
            <p className="text-ink-muted text-sm"><T k="close.depot_choice_desc" /></p>
            {([
              ['PEP', 'close.depot_pepinster', 'bg-blue-600 hover:bg-blue-700 text-white'],
              ['VERVIERS', 'close.depot_verviers', 'bg-violet-600 hover:bg-violet-700 text-white'],
              ['LABO', 'close.depot_labo', 'bg-amber-500 hover:bg-amber-600 text-black'],
              ['S', 'close.depot_cyclo', 'bg-emerald-600 hover:bg-emerald-700 text-white'],
            ] as const).map(([k, label, cls]) => (
              <button key={k} disabled={loading}
                onClick={() => { const vr = judicialPrompt; setJudicialPrompt(null); if (vr) doPark(vr, k) }}
                className={`w-full min-h-[56px] py-4 rounded-2xl text-base font-bold transition disabled:opacity-50 ${cls}`}>
                <T k={label} />
              </button>
            ))}
          </div>
        </div>
      )}
      {destPrompt && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-4 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h2 className="text-ink font-semibold text-lg">
                {destPrompt.kind === 'park' ? t('close.park_confirm_title') : t('close.dest_title')}
              </h2>
              <button onClick={() => setDestPrompt(null)} className="text-ink-muted text-2xl">×</button>
            </div>
            <p className="text-ink-muted text-sm">
              {destPrompt.kind === 'park'
                ? (M.destination_address ? t('close.park_desc_edit') : t('close.park_desc_new'))
                : (M.destination_address ? t('close.dest_desc_edit') : t('close.dest_desc_new'))}
            </p>
            <AddressField
              value={destAddr}
              onChange={v => { setDestAddr(v); setDestLat(null); setDestLng(null) }}
              onSelect={(a, la, ln) => { setDestAddr(a); setDestLat(la); setDestLng(ln) }}
              gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
              placeholder={destPrompt.kind === 'park' ? t('close.ph_redelivery') : t('close.ph_destination')}
            />
            {/* Adresse sans position (souvent celle du mail de l'assistance) : suggestions Google en
                boutons, et « Valider » attend qu'une adresse reconnue soit choisie (Olivier 14/10/2026). */}
            {destLat == null && destAddr.trim().length >= 4 && (
              <div className="space-y-2">
                <p className="rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 text-sm font-bold text-amber-900"><T k="mission_detail.addr_unknown_dest" /></p>
                <AddressSuggestions text={destAddr} gmKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
                  onPick={a => { setDestAddr(a.label); setDestLat(a.lat); setDestLng(a.lng); setDestKeepRaw(false) }} />
              </div>
            )}
            {err && <p className="text-red-400 text-sm">⚠ {err}<SignalerErreur message={err} where="action" missionId={M.id} /></p>}
            <button onClick={() => confirmDestPrompt(false)} disabled={loading || !destAddr.trim() || (destNeedsPos && destLat == null && !destKeepRaw)}
              className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-sm font-bold transition disabled:opacity-50">
              {loading ? t('mission_detail.loading') : (destPrompt.kind === 'park' ? t('close.confirm_deposit') : t('close.validate'))}
            </button>
            {destNeedsPos && destLat == null && destAddr.trim() && !destKeepRaw && (
              <button type="button" onClick={() => setDestKeepRaw(true)} disabled={loading}
                className="w-full min-h-[44px] text-ink-muted text-sm underline"><T k="mission_detail.addr_keep_raw" /></button>
            )}
            {(destPrompt.kind === 'rem_depot' || destPrompt.kind === 'park') && (
              <button onClick={() => confirmDestPrompt(true)} disabled={loading}
                className="w-full py-3 bg-surface-2 border text-ink rounded-2xl text-sm font-semibold transition disabled:opacity-50">
                <T k="close.addr_later" />
              </button>
            )}
            <button onClick={() => { setDestPrompt(null); chooserPickedRef.current = false }} disabled={loading}
              className="w-full py-2 text-ink-muted text-sm disabled:opacity-50"><T k="close.cancel" /></button>
          </div>
        </div>
      )}

      {/* ── Arrivée à notre dépôt : mise en parc ou destination finale ? ─────── */}
      {depotChoix && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end" role="dialog" aria-modal="true" aria-label={t('mission_detail.depot_choice_title')}>
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-start gap-3">
              <h2 className="text-ink font-semibold text-lg">{t('mission_detail.depot_choice_title')}</h2>
              <button onClick={() => setDepotChoix(false)} aria-label={t('close.cancel')} className="min-h-[44px] min-w-[44px] text-ink-muted text-2xl">×</button>
            </div>
            <p className="text-ink-muted text-sm">{t('mission_detail.depot_choice_text')}</p>
            <button onClick={choixDepotParc} disabled={loading}
              className="w-full py-4 px-4 bg-amber-500 disabled:opacity-50 text-ink font-bold rounded-2xl text-base text-left">
              <T k="mission_detail.btn_park" />
              <span className="block text-xs font-normal opacity-80 mt-0.5"><T k="mission_detail.depot_choice_park_sub" /></span>
            </button>
            <button onClick={choixDepotFinal} disabled={loading}
              className="w-full py-4 px-4 bg-green-600 disabled:opacity-50 text-white font-bold rounded-2xl text-base text-left">
              🏁 <T k="mission_detail.depot_choice_final" />
              <span className="block text-xs font-normal opacity-90 mt-0.5"><T k="mission_detail.depot_choice_final_sub" /></span>
            </button>
          </div>
        </div>
      )}

      {/* ── Modal Mise en parc ───────────────────────────────────────────── */}
      {showPark && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl p-6 space-y-3 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h2 className="text-ink font-semibold text-lg"><T k="close.choose_depot" /></h2>
              <button onClick={() => setShowPark(false)} className="text-ink-muted text-2xl">×</button>
            </div>

            {/* « Catalog strict » : la zone vient du parc par défaut de la
                source (Administration → Sources de mission). Olivier 2026-06-22. */}
            {suggestedZoneKey && (
              <div className="bg-blue-900/15 border border-blue-700/30 rounded-2xl p-3">
                <p className="text-blue-300 text-xs font-medium"><T k="close.park_zone" /></p>
                <p className="text-ink-muted text-xs mt-1">
                  {t('close.park_zone_desc', { zone: suggestedZoneKey })}
                </p>
              </div>
            )}

            {M.destination_address && (
              <div className="bg-blue-900/20 border border-blue-700/30 rounded-xl px-3 py-2.5">
                <p className="text-blue-300 text-xs font-medium"><T k="close.redelivery_to_save" /></p>
                <p className="text-ink text-sm">{M.destination_address}</p>
                <HighwayInfo bk={M.destination_borne_km} sens={M.destination_sens} />
              </div>
            )}

            {/* Véhicule roulant / non roulant — OBLIGATOIRE avant de choisir le dépôt. */}
            <div className="bg-surface border border-amber-500/30 rounded-2xl p-3">
              <p className="text-amber-400 text-xs uppercase tracking-widest font-semibold mb-2"><T k="mission_detail.vehicle_state" /></p>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setIsRollable(true)}
                  className={`px-3 py-2.5 rounded-xl font-medium text-sm transition active:scale-95 ${isRollable === true ? 'bg-green-500/20 border border-green-500/60 text-green-300' : 'bg-surface border border hover:border-zinc-600 text-ink'}`}><T k="mission_detail.rollable_yes" /></button>
                <button onClick={() => setIsRollable(false)}
                  className={`px-3 py-2.5 rounded-xl font-medium text-sm transition active:scale-95 ${isRollable === false ? 'bg-red-500/20 border border-red-500/60 text-red-300' : 'bg-surface border border hover:border-zinc-600 text-ink'}`}><T k="mission_detail.rollable_no" /></button>
              </div>
              {isRollable === null && <p className="text-amber-400/90 text-xs mt-2"><T k="mission_detail.rollable_then_depot" /></p>}
            </div>

            {vrLocs.length === 0
              ? <p className="text-ink-faint text-sm text-center py-4"><T k="close.no_depot" /></p>
              : vrLocs.map(vr => {
                return (
                  <button key={vr.id} onClick={() => doPark(vr)} disabled={loading || isRollable === null}
                    className={`w-full flex items-center gap-3 px-4 py-3.5 bg-surface border rounded-2xl text-left hover:border-zinc-600 transition disabled:opacity-50 active:scale-95 ${
                      vr.is_default ? 'border-amber-500/40' : 'border'
                    }`}>
                    <span className="text-xl">🅿️</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-ink font-medium text-sm flex items-center gap-2">
                        {vr.name}
                        {vr.is_default && <span className="text-amber-400 text-xs font-normal"><T k="close.default_tag" /></span>}
                      </p>
                      <p className="text-ink-muted text-xs truncate">{vr.address}</p>
                    </div>
                  </button>
                )
              })}
          </div>
        </div>
      )}

      {/* ── Pop-up Instructions chauffeur (à l'acceptation) ─────────────
          Affiche les instructions du dispatch une à une ; OK = accusé daté +
          suivant. Bloquant (pas de fermeture au clic extérieur). Olivier 2026-07-10. */}
      {instrQueue.length > 0 && instrIdx < instrQueue.length && (
        <div className="fixed inset-0 bg-black/80 z-[80] flex items-center justify-center p-5">
          <div className="bg-surface w-full max-w-sm rounded-3xl p-6 space-y-5 shadow-2xl border border">
            <div className="text-center space-y-2">
              <div className="text-4xl">📋</div>
              <h2 className="text-ink font-bold text-lg"><T k="mission_detail.instr_title" /></h2>
              {instrQueue.length > 1 && (
                <p className="text-ink-faint text-xs">{instrIdx + 1} / {instrQueue.length}</p>
              )}
            </div>
            <p className="text-ink text-base text-center whitespace-pre-line leading-relaxed bg-surface-2 rounded-2xl p-4">
              {instrQueue[instrIdx].text}
            </p>
            <button onClick={ackInstruction} disabled={instrAcking}
              className="w-full py-4 bg-blue-600 disabled:opacity-50 text-white font-bold rounded-2xl text-base">
              {instrAcking ? <T k="mission_detail.loading" /> : <T k="mission_detail.instr_ok" />}
            </button>
          </div>
        </div>
      )}

      {/* ── Modal DPR motif (Deplacement Pour Rien typé) ───────────────── */}
      {showDprMotif && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end">
          <div className="bg-surface w-full rounded-t-3xl pb-8 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex justify-center pt-3 pb-2"><div className="w-10 h-1 bg-surface-hover rounded-full" /></div>
            <div className="px-5 pb-3 border-b border flex items-center justify-between">
              <div>
                <h2 className="text-ink font-semibold text-lg">
                  {dprToPark ? '❌ Refus à destination — retour parc'
                    : dprFromRem ? '❌ Refus de prise en charge'
                    : '❌ DPR — Déplacement pour rien'}
                </h2>
                <p className="text-ink-muted text-xs">Sélectionne le motif</p>
              </div>
              <button onClick={() => setShowDprMotif(false)} className="text-ink-muted text-2xl">×</button>
            </div>
            <div className="px-4 py-3 space-y-2">
              {/* Refus à destination : motifs garage refuse/fermé/autre.
                  Sinon : la liste DPR standard (sans les motifs de destination). */}
              {DPR_MOTIFS.filter(m => dprToPark
                  ? DEST_REFUSAL_MOTIF_IDS.includes(m.id)
                  : !['garage_refuse', 'garage_ferme'].includes(m.id)
                ).map(m => {
                const selected = dprMotif === m.id
                return (
                  <button key={m.id} onClick={() => setDprMotif(m.id)}
                    className={`w-full flex items-center gap-3 px-3 py-3 rounded-2xl border text-left transition active:scale-95 ${
                      selected ? 'bg-brand/15 border-brand' : 'bg-surface border hover:border-zinc-600'
                    }`}>
                    <span className="text-xl">{m.icon}</span>
                    <span className={`flex-1 text-sm ${selected ? 'text-ink font-semibold' : 'text-ink-secondary'}`}>{m.label}</span>
                    <span className={`w-5 h-5 rounded-full border-2 ${selected ? 'bg-brand border-brand' : 'border-zinc-600'}`}>
                      {selected && <span className="block w-full h-full rounded-full bg-brand" />}
                    </span>
                  </button>
                )
              })}
              {dprMotif === 'autre' && (
                <textarea rows={3} value={dprMotifAutre} onChange={e => setDprMotifAutre(e.target.value.slice(0, 500))}
                  placeholder="Précise le motif…" autoFocus
                  className="w-full bg-surface border border focus:border-brand rounded-xl px-3 py-3 text-ink text-sm outline-none resize-none mt-2" />
              )}
              {/* Garage fermé : date de réouverture (facultatif) → rappel dispatch le jour J. */}
              {dprMotif === 'garage_ferme' && (
                <div className="mt-2 bg-surface border rounded-xl px-3 py-3">
                  <label className="block text-ink-secondary text-xs font-medium mb-1.5">📅 Date de réouverture du garage (si indiquée)</label>
                  <input type="date" value={garageReopenDate} onChange={e => setGarageReopenDate(e.target.value)}
                    className="w-full bg-surface-2 border focus:border-brand rounded-lg px-3 py-2 text-ink text-sm outline-none" />
                  <p className="text-ink-faint text-xs mt-1">Facultatif — le dispatch sera rappelé ce jour-là pour relivrer.</p>
                </div>
              )}
            </div>
            <div className="px-4 pt-2 pb-4 flex gap-3">
              <button onClick={() => setShowDprMotif(false)} className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-2xl text-sm">
                Annuler
              </button>
              <button
                onClick={() => {
                  // Validation : motif requis ; "Autre" requiert un texte
                  if (!dprMotif) return
                  if (dprMotif === 'autre' && !dprMotifAutre.trim()) return
                  setShowDprMotif(false)
                  // Relivraison partie du parc refusée : le dossier est toujours au parc → on clôture la
                  // relivraison avec le motif (pas de seconde mise en parc). Olivier 28/10/2026.
                  if (dprToPark && rel) {
                    (async () => {
                      setLoading(true); setErr('')
                      try {
                        const r = await fetch('/api/missions/driver-action', {
                          method: 'POST', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ mission_id: M.id, action: 'rel_refused', closing_data: {
                            dpr_motif: dprMotif,
                            dpr_motif_label: dprMotif === 'autre' ? dprMotifAutre.trim() : DPR_MOTIFS.find(m => m.id === dprMotif)?.label,
                            ...(dprMotif === 'garage_ferme' && garageReopenDate ? { garage_reopen_date: garageReopenDate } : {}),
                          } }),
                        })
                        const j = await r.json().catch(() => ({}))
                        if (!r.ok) throw new Error(j.error || 'Erreur')
                        window.location.href = '/mission'
                      } catch (e: any) { setErr(e.message || 'Erreur') } finally { setLoading(false) }
                    })()
                    return
                  }
                  // Refus à destination (véhicule chargé) → mise en parc avec
                  // motif conservé. Sinon → clôture DPR classique.
                  if (dprToPark) {
                    if (!parkDepot) {
                      const def = vrLocs.find(v => (v as any).is_default) || vrLocs[0]
                      if (def) setParkDepot(def)
                    }
                    setCloseType('park')
                  } else {
                    setCloseType('dpr')
                  }
                  setScreen('close')
                }}
                disabled={!dprMotif || (dprMotif === 'autre' && !dprMotifAutre.trim())}
                className="flex-1 py-3 bg-brand disabled:opacity-40 text-white font-semibold rounded-2xl text-sm">
                Continuer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal adresse (naviguer / modifier) ─────────────────────────── */}
      {addrModal && (
        <AddrActionModal
          title={addrModal.title} address={addrModal.address}
          onNavigate={() => { navTo(navApp, addrModal.lat, addrModal.lng, addrModal.address, addrModal.field); setAddrModal(null) }}
          onModify={addrModal.field ? () => {
            const f = addrModal.field!
            if (f.startsWith('stop:')) {
              // Edition d'un stop : pre-remplir l'ecran add-stop en mode edit
              const stopId = f.slice(5)
              const target = stops.find(s => s.id === stopId)
              setEditStopId(stopId)
              setNewStopAddr(addrModal.address)
              setNewStopLabel(target?.label || '')
              setNewStopLat(addrModal.lat ?? null)
              setNewStopLng(addrModal.lng ?? null)
              setAddrModal(null); setScreen('add-stop')
            } else {
              setModField(f); setModVal(addrModal.address); setModLat(addrModal.lat ?? null); setModLng(addrModal.lng ?? null); setAddrModal(null); setScreen('modify-addr')
            }
          } : undefined}
          onClose={() => setAddrModal(null)}
        />
      )}

      {/* Pas de mission avec chauffeur sans camion (Olivier 26/10/2026) : la fiche lui demande avec quel camion il roule. */}
      {!isReadOnly && !!currentUserId && (M as any).assigned_to === currentUserId && !(M as any).truck_id && !truckSkip
        && isActiveMissionStatus(M.status) && M.status !== 'assigned' && (
        <MissionTruckModal missionId={M.id} onDone={id => setM(m => ({ ...m, truck_id: id } as any))} onSkip={() => setTruckSkip(true)} />
      )}

      {/* Copilote au départ : GPS ou à vue (Olivier 19/10/2026). Le clic sur une adresse reste inchangé. */}
      {copilote === 'on_way' && (
        <CopiloteNavSheet mode="on_way" navApp={navApp} busy={loading}
          address={`${M.incident_address || ''}${M.incident_city && !String(M.incident_address || '').includes(M.incident_city) ? `, ${M.incident_city}` : ''}`}
          onClose={() => setCopilote(null)}
          onEye={() => { setCopilote(null); api('on_way') }}
          onGo={app => {
            setCopilote(null)
            if (app !== navApp || !initNav) { setNavApp(app); fetch('/api/users/nav-preference', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nav_app: app }) }).catch(() => {}) }
            navTo(app, M.incident_lat, M.incident_lng, M.incident_address, 'incident')
            api('on_way')
          }} />
      )}
      {copilote === 'dest' && (() => {
        const next: any = allPoints.find((p: any) => !p.arrived_at)
        if (!next?.address) return null
        return (
          <CopiloteNavSheet mode="dest" navApp={navApp} address={next.address}
            onClose={() => setCopilote(null)}
            onEye={() => setCopilote(null)}
            onGo={app => {
              setCopilote(null)
              if (app !== navApp) { setNavApp(app); fetch('/api/users/nav-preference', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nav_app: app }) }).catch(() => {}) }
              navTo(app, next.lat, next.lng, next.address, next.id === '__dest__' ? 'destination' : undefined)
            }} />
        )
      })()}

      {/* Nav app modal */}
      {showNav && <NavModal onPick={async app => {
        setNavApp(app); setShowNav(false)
        await fetch('/api/users/nav-preference', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nav_app: app }) })
        navTo(app, M.incident_lat, M.incident_lng, M.incident_address, 'incident')
        api('on_way')
      }} />}

      {/* Vehicle sheet */}
      {showVeh && <VehSheet m={M} isNative={isCapacitor} onClose={() => setShowVeh(false)} onSave={async (p, b, mo, v, odooId, createNew, hint) => {
        setShowVeh(false)
        try {
          let vehicleId: number | null = odooId
          // Aucun véhicule Odoo correspondant → on en crée un (marque/modèle requis).
          // « Autre » : pas de création par le chauffeur, le bureau créera le véhicule (Olivier 08/09/2026).
          if (createNew && vehicleId == null && !isOther(b) && !isOther(mo)) {
            if (!b.trim() || !mo.trim()) throw new Error('Marque et modèle requis pour créer le véhicule')
            const cr = await fetch('/api/odoo/create-vehicle', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ plate: p, brand: b, model: mo, vin: v || undefined }),
            })
            const cj = await cr.json()
            if (!cr.ok || !cj.ok) throw new Error(cj.error || 'Création du véhicule échouée')
            vehicleId = cj.vehicle_id
          }
          const r = await fetch('/api/missions/update-vehicle', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mission_id: M.id, vehicle_plate: p, vehicle_brand: b, vehicle_model: mo, vehicle_vin: v, driver_hint: hint, ...(vehicleId != null ? { odoo_vehicle_id: vehicleId } : {}) }),
          })
          const j = await r.json()
          if (!r.ok) throw new Error(j.error || 'Erreur')
          setM(m => ({ ...m, vehicle_plate: j.mission?.vehicle_plate ?? p, vehicle_brand: j.mission?.vehicle_brand ?? b, vehicle_model: j.mission?.vehicle_model ?? mo, vehicle_vin: j.mission?.vehicle_vin ?? v } as any))
        } catch (e: any) {
          setErr(e.message || 'Échec de la mise à jour du véhicule')
        }
      }} />}
      {/* Le bouton flottant « Clôturer VAB » a été RETIRÉ le 12/08/2026 (Olivier) :
          la clôture VAB doit être automatique et invisible pour le chauffeur. Elle
          part désormais en tâche de fond depuis la clôture flux 2
          (src/lib/cloture/transform/vab.ts) ; le cron vab-close-retry et la vigie
          de 5h rattrapent les échecs. La modale chauffeur et sa route ont été
          supprimées le 07/09/2026 (inventaire code débranché). */}
      </AmbientBackground>
    </div>
  )
}

// Demande de paiement dans l'app VD Assistance du client (Olivier 10/10/2026) : un bouton, puis on attend SumUp ;
// le paiement est enregistré par le serveur dès qu'il est confirmé.
function PaiementApp({ missionId, montant, onPaye, onAutrement }: { missionId: string; montant: number; onPaye: () => void; onAutrement: () => void }) {
  const { t } = useT()
  const [etat, setEtat] = useState<'aucun' | 'attente' | 'paye' | 'echec' | '?'>('?')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [info, setInfo] = useState('')
  const verifier = useCallback(async () => {
    const r = await fetch(`/api/missions/${missionId}/paiement-client`, { cache: 'no-store' }).then(x => x.json()).catch(() => null)
    if (!r || r.error) return
    setEtat(r.etat); setInfo(r.alerte || '')
    if (r.etat === 'paye') setTimeout(onPaye, 1800)
  }, [missionId, onPaye])
  useEffect(() => { verifier() }, [verifier])
  useEffect(() => {
    if (etat !== 'attente') return
    const tm = setInterval(verifier, 4000)
    return () => clearInterval(tm)
  }, [etat, verifier])
  const demander = async () => {
    setBusy(true); setErr('')
    const r = await fetch(`/api/missions/${missionId}/paiement-client`, { method: 'POST' }).catch(() => null)
    const j = await r?.json().catch(() => ({}))
    setBusy(false)
    if (!r?.ok) { setErr(j?.error || 'Erreur'); return }
    setEtat('attente')
  }
  return (
    <div className="flex-1 px-4 py-4 space-y-4">
      <div className="bg-brand rounded-2xl p-6 text-center">
        <p className="text-ink/70 text-sm mb-1"><T k="cloture.pay_amount" /></p>
        <p className="text-ink text-4xl font-semibold">{formatEur(montant)}</p>
      </div>
      {etat === 'paye' ? (
        <div className="rounded-2xl border border-green-600/40 bg-green-600/15 p-5 text-center">
          <p className="text-3xl">✅</p>
          <p className="mt-2 text-lg font-bold text-green-700 dark:text-green-300"><T k="mission_detail.pay_app_done" /></p>
        </div>
      ) : etat === 'attente' ? (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5 text-center space-y-2">
          <p className="text-3xl animate-pulse">📲</p>
          <p className="text-lg font-bold text-ink"><T k="mission_detail.pay_app_waiting" /></p>
          <p className="text-sm text-ink-secondary"><T k="mission_detail.pay_app_waiting_hint" /></p>
          {info && <p className="text-sm font-semibold text-amber-700 dark:text-amber-300">{info}</p>}
          <button type="button" disabled={busy} onClick={demander} className="mt-2 min-h-[44px] rounded-xl border px-4 text-sm font-semibold text-ink"><T k="mission_detail.pay_app_resend" /></button>
        </div>
      ) : etat !== '?' && (
        <>
          {etat === 'echec' && <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300"><T k="mission_detail.pay_app_failed" /></p>}
          <p className="text-sm text-ink-secondary"><T k="mission_detail.pay_app_hint" /></p>
          <button type="button" disabled={busy || montant <= 0} onClick={demander}
            className="w-full min-h-[56px] rounded-2xl bg-blue-600 text-base font-bold text-white disabled:opacity-50">
            {busy ? '…' : `📲 ${t('mission_detail.action_request_payment')} — ${formatEur(montant)}`}
          </button>
        </>
      )}
      {err && <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300">⚠️ {err}<SignalerErreur message={err} where="action" missionId={missionId} /></p>}
      {etat !== 'paye' && (
        <button type="button" onClick={onAutrement} className="w-full min-h-[44px] text-sm font-semibold text-ink-muted underline"><T k="mission_detail.pay_app_other" /></button>
      )}
    </div>
  )
}
