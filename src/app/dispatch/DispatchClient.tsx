'use client'
// src/app/dispatch/DispatchClient.tsx
// P6 — toggle liste/carte + panel statut chauffeurs + cartes colorées par urgence

import { libelleHorsRayon } from '@/lib/dispatch/rayon-tachygraphe'
import { AppelPoliceBouton, AppelsPoliceEnCours } from '@/components/dispatch/AppelPolice'
import RaisonForcage from '@/components/missions/RaisonForcage'
import { pollWhenVisible } from '@/lib/client/poll'
import { useState, useEffect, useCallback, useRef, Fragment } from 'react'
import Link        from 'next/link'
import dynamic     from 'next/dynamic'
import { useRouter }   from 'next/navigation'
import { createClient } from '@supabase/supabase-js'
import DriverPickerModal from '@/components/DriverPickerModal'
import AppShell from '@/components/layout/AppShell'
import AmbientBackground from '@/components/AmbientBackground'
import MissionStamp from '@/components/missions/MissionStamp'
import VabImportButton from '@/components/dispatch/VabImportButton'
import TouringImportButton from '@/components/dispatch/TouringImportButton'
import AxaImportButton from '@/components/dispatch/AxaImportButton'
import DispatcherOnDutyBadge from '@/components/dispatch/DispatcherOnDutyBadge'
import { getSourceLabel, getSourceColor, type SourceDisplay as CatalogSource } from '@/lib/missions/source-display'
import PauseBadge from '@/components/missions/PauseBadge'
import RelAttentePaiement from '@/components/dispatch/RelAttentePaiement'
import { HighwaySiabisModal, shouldOfferSiabis } from './HighwaySiabisModal'
import NotifyDriverButton from './NotifyDriverButton'
import { parseHighwayAddress } from '@/lib/highways/parse'
import { isJudicialSaisie } from '@/lib/missions/judicial'
import { isVhuSource } from '@/lib/missions/vhu'
import { onMissionChanged } from '@/lib/missions/changed-event'
import { verifyAddressViaPlaces } from '@/components/AddressField'
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext, useSortable, horizontalListSortingStrategy, arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

// ── Types ─────────────────────────────────────────────────────────────────────

interface Mission {
  /** Le véhicule est-il DÉJÀ dans notre parc ? Calculé par /api/missions/list :
   *  une nouvelle mission sur une plaque déjà garée chez nous est presque
   *  toujours soit sa relivraison, soit un doublon. Olivier 2026-09-02. */
  vehicule_deja_en_parc?: {
    mission_id: string; mission_number: number | null
    zone: string | null; depuis: string | null; source: string
    piste: 'relivraison' | 'doublon'
  } | null
  /** Pause chauffeur « Je reviens plus tard » (Olivier 18/10/2026). */
  paused_at?: string | null
  pause_until?: string | null
  pause_reason?: string | null
  transfer_to?: string | null
  id: string
  mission_number: number | null
  external_id: string
  dossier_number: string | null
  source: string
  source_format?: string | null
  is_rollable?: boolean | null
  transport_priorite?: number | null   // transport TGR commandé par l'espace client (1, 2 ou 3)
  mission_type: string | null
  incident_type: string | null
  client_name: string | null
  client_phone: string | null
  assisted_name: string | null
  assisted_phone: string | null
  vehicle_plate: string | null
  vehicle_brand: string | null
  vehicle_model: string | null
  incident_address: string | null
  needs_siabis_decision?: boolean | null
  incident_city: string | null
  incident_lat: number | null
  incident_lng: number | null
  destination_name: string | null
  destination_address: string | null
  redelivery_address: string | null
  redelivery_lat: number | null
  redelivery_lng: number | null
  received_at: string
  intervention_date: string | null
  incident_at: string | null
  rdv_at: string | null
  status: string
  assigned_to: string | null
  parse_confidence: number | null
  assigned_user: { id: string; name: string } | null
  warnings?: string[] | null
  invoice_method?: 'manual' | 'auto' | null
  auto_dispatch_status?: string | null
  auto_dispatch_attempt_status?: 'pending' | 'push_sent' | 'call_1_sent' | 'call_2_sent' | null
  auto_dispatch_driver_name?: string | null
  has_pending_derogation?: boolean
  invoice_number?: string | null
  requested_by_garage_id?: string | null   // commande passée via l'espace client garage
  kaze_cancelled_after_accept?: boolean     // Kaze a annulé après acceptation → trajet à vide
  saisie_motif_code?: string | null          // motif saisie police (SAISIE_JUDICIAIRE → carte rouge)
  saisie_motif_label?: string | null
}

interface Driver {
  id: string
  name: string
  avatar_url: string | null
}

interface DriverStatus {
  id: string
  name: string
  status: 'en_service' | 'en_mission' | 'hors_service'
  mission_id?: string
  client_name?: string
  mission_type?: string
  schedule_day?: boolean
  schedule_night?: boolean
  on_schedule?: boolean
  on_conge?: boolean
  manual_offline?: boolean
  fresh_ping?: boolean
  lat?: number | null
  lng?: number | null
}

interface Counters {
  new: number
  dispatching: number
  assigned: number
  in_progress: number
  parked: number
  completed: number
  rdv: number
  errors: number
  vhu: number
  huissier: number
}

// Modes « Cartes » et « Carte » retirés le 07/09/2026 (Olivier : jamais utilisés, seule la liste l'est).
type ViewMode = 'list'

// Fiche dispatch embarquée dans la ligne dépliée de la nouvelle liste. Chargée
// à la demande (composant lourd), jamais côté serveur.
const DossierGroupsEmbed = dynamic(() => import('@/app/dispatch/dossier/[id]/DossierGroups'), { ssr: false, loading: () => <p className="p-4 text-ink-muted text-sm">⏳ Chargement du dossier…</p> })

// Ligne dépliée : fil du dossier (A, B, C…) + la fiche réelle, modifiable,
// + « Vue complète » vers le dossier entier. Olivier 07/09/2026 : « le clic sur
// une ligne développe les infos, le clic à nouveau replie ».
// ── Ligne mobile (nouvelle liste sur téléphone) ───────────────────────────────
// Un toucher déplie la vue 2 (ExpandedRow), un second replie. « Dossier
// complet » remplace le double clic. « Forcer un statut » = les 3 actions
// dispatcher principales, avec confirmation ; « forcer en parc » demande le
// dépôt + la zone → fiche complète.
function MobileRow({ m, activeTab, drivers, driverStatuses, sources, onRefresh, onModalChange, userRole, userModules, dossierView, expanded, onToggle }: {
  m: Mission; activeTab: string; drivers: Driver[]; driverStatuses: DriverStatus[]; sources: CatalogSource[]
  onRefresh: () => void; onModalChange?: (open: boolean) => void; userRole: string; userModules: string[]; dossierView: boolean
  expanded: boolean; onToggle: () => void
}) {
  const [forceOpen, setForceOpen] = useState(false)
  const [forcing,   setForcing]   = useState(false)
  const [siabisOpen, setSiabisOpen] = useState(false)
  const judicial = isJudicialSaisie(m)
  const delai   = getDelai(m.intervention_date, m.status)
  const srcInfo = { label: getSourceLabel(m.source, sources), color: getSourceColor(m.source, sources) }
  const typeLbl = getTypeLabel(m)
  const { kind, cls: kindCls } = getMissionKind(m)
  const href    = dossierView ? `/dispatch/dossier/${m.id}` : `/dispatch/${m.id}`
  const isParked = activeTab === 'parked'
  const showDelai = delai.urgency !== 'muted' && !isParked
  const isGarage = !!m.requested_by_garage_id
  const ref = m.dossier_number || (m.mission_number != null ? m.external_id : null)

  // Audit dispatch B1 (08/09/2026) : « Clôturer sans pointage » = à facturer, comme
  // sur la fiche — jamais « terminé » (la fiche sortirait de la file de facturation).
  const [raisonOpen, setRaisonOpen] = useState(false)
  const force = async (status: 'dispatching' | 'to_invoice', question: string, raison?: string) => {
    // R6 (11/11/2026) : « à facturer » demande la raison dans la page (pas de confirmation du navigateur).
    if (!raison && !confirm(question)) return
    setForcing(true)
    try {
      const r = await fetch(`/api/missions/${m.id}/force-status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, ...(raison ? { raison } : {}) }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) {
        // Siabis sans scénario : la fiche propose le choix dans « Forcer la clôture » (01/11/2026).
        if (j.touring_cloture_required) { if (confirm(`${j.error}\n\nOuvrir la fiche pour le faire ?`)) window.location.href = `/dispatch/${m.id}`; return }
        if (j.scenario_required) { if (confirm(`${j.error}\n\nOuvrir la fiche pour choisir le scénario et forcer la clôture ?`)) window.location.href = `/dispatch/${m.id}`; return }
        alert(j.error || `Erreur ${r.status}`); return
      }
      setForceOpen(false); setRaisonOpen(false); onRefresh()
    } finally { setForcing(false) }
  }

  return (
    <div className={`bg-surface border rounded-2xl overflow-hidden max-w-full min-w-0 ${expanded ? 'ring-1 ring-brand/40' : ''} ${m.paused_at ? 'border-2 border-orange-500' : isGarage ? 'border-amber-500/40' : delai.urgency === 'critical' ? 'border-red-500/40' : ''}`}>
      <div onClick={onToggle} className={`px-3 py-2.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 ${expanded ? 'bg-brand/5' : ''}`}>
        {/* Audit dispatch B14 (08/09/2026) : les alertes des anciennes cartes téléphone. */}
        {judicial && (
          <div className="col-span-2 flex items-center gap-2 rounded-lg bg-red-600 text-white px-3 py-1.5 text-xs font-black uppercase tracking-wide animate-pulse"><span className="text-base leading-none">⚠️</span> Attention — Saisie Judiciaire</div>
        )}
        <PauseBadge m={m} className="col-span-2" />
        {m.needs_siabis_decision && (
          <button onClick={e => { e.stopPropagation(); setSiabisOpen(true) }} className="col-span-2 px-3 py-2 rounded-lg bg-red-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 animate-pulse">🛣️ AUTOROUTE — tarification à trancher →</button>
        )}
        {siabisOpen && (
          <div className="col-span-2" onClick={e => e.stopPropagation()}>
            <HighwaySiabisModal missionId={m.id} highwayRef={parseHighwayAddress(m.incident_address || '').highwayRef} onClose={() => { setSiabisOpen(false); onRefresh() }} />
          </div>
        )}
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="text-ink font-bold font-mono text-sm">{m.mission_number != null ? `#${m.mission_number}` : (m.dossier_number || m.external_id)}</span>
          <span className={`px-1.5 py-0.5 rounded-md text-[10.5px] font-extrabold text-white tracking-wide ${kindCls}`} title={typeLbl}>{kind}</span>{(m as any).hors_rayon_km ? <span title={libelleHorsRayon((m as any).hors_rayon_km)} aria-label={libelleHorsRayon((m as any).hors_rayon_km)} className="ml-1 text-[12px] leading-none opacity-60 cursor-help">🪪</span> : null}
          <span className={`px-1.5 py-0.5 rounded text-[10.5px] font-bold text-white ${srcInfo.color}`}>{srcInfo.label}</span>
          {m.transport_priorite != null && <span className={`px-1.5 py-0.5 rounded text-[10.5px] font-extrabold tracking-wide ${m.transport_priorite === 1 ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-900'}`}>TGR Priorité {m.transport_priorite}</span>}
          {m.source === 'touring' && (m.source_format === 'comex'
            ? <span className="px-1.5 py-0.5 rounded text-[10.5px] font-bold bg-sky-100 text-sky-800" title="Importée depuis COMEX">🚗 COMEX</span>
            : <span className="px-1.5 py-0.5 rounded text-[10.5px] font-bold bg-amber-100 text-amber-800" title="Parsée depuis un email Touring">📧 Mail</span>)}
          {m.kaze_cancelled_after_accept && <span className="px-1.5 py-0.5 rounded text-[10.5px] font-bold bg-red-100 text-red-800">⚠ Annulé Kaze — trajet à vide</span>}
        </div>
        <div className="justify-self-end self-start">
          {isParked
            ? <span className="w-9 h-9 rounded-lg bg-amber-500 text-white font-bold font-mono text-base flex items-center justify-center" title="Zone de parc">{(m as any).parc_zone_key || '?'}</span>
            : showDelai ? <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium ${delai.bgColor} ${delai.color} ${delai.pulse ? 'animate-pulse' : ''}`}>{delai.label}</span> : null}
        </div>
        <div className="col-span-2 flex items-center gap-2 min-w-0 flex-wrap">
          <span className="text-ink font-bold font-mono text-[13px]">{m.vehicle_plate || '—'}</span>
          <span className="text-ink-secondary text-[12.5px] truncate">{[m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ')}</span>
          {/* Lot P2 (11/09/2026) : roulant, ETA et « déjà en parc » comme sur les anciennes cartes. */}
          {m.is_rollable != null && <RollableMini v={m.is_rollable} />}
          {m.vehicule_deja_en_parc && (
            <Link href={`/dispatch/${m.vehicule_deja_en_parc.mission_id}`} onClick={e => e.stopPropagation()}
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${m.vehicule_deja_en_parc.piste === 'relivraison' ? 'bg-blue-100 border-blue-400 text-blue-800' : 'bg-amber-100 border-amber-400 text-amber-900'}`}>
              {m.vehicule_deja_en_parc.piste === 'relivraison' ? '🔄 déjà en parc — relivraison ?' : '⚠ déjà en parc — doublon ?'} #{m.vehicule_deja_en_parc.mission_number}
            </Link>
          )}
        </div>
        {ref && <p className="col-span-2 text-ink-muted font-mono text-[11px] truncate">{ref}</p>}
        <div className="col-span-2 text-[12.5px] leading-snug">
          <p className="text-ink font-medium break-words">{m.incident_address || '—'}{m.incident_city ? <span className="text-ink-muted"> · {m.incident_city}</span> : null}</p>
          <p className="text-ink-secondary break-words">
            {isParked ? (m.redelivery_address ? `↪ relivraison : ${m.redelivery_address}` : '↪ relivraison : adresse à définir')
              : (m.destination_name || m.destination_address) ? `→ ${[m.destination_name, m.destination_address].filter(Boolean).join(' · ')}`
              : kind === 'DSP' ? 'sur place' : kind === 'REM' || kind === 'TRP' ? '→ destination à définir' : ''}
          </p>
          {m.warnings && m.warnings.length > 0 && <p className="text-red-600 text-[11px] font-semibold">⚠ {m.warnings[0]}{m.warnings.length > 1 ? ` (+${m.warnings.length - 1})` : ''}</p>}
        </div>
        <div className="col-span-2 flex items-center justify-between gap-2 text-[12px]">
          <span className="text-ink-muted truncate">{m.client_name || (m.assisted_name ? <>{m.assisted_name} <span className="text-[10.5px]">(sur place)</span></> : '—')}</span>
          {(m.client_phone || m.assisted_phone) && <a href={`tel:${m.client_phone || m.assisted_phone}`} onClick={e => e.stopPropagation()} className="text-brand font-medium shrink-0">{m.client_phone || m.assisted_phone}</a>}
        </div>
        <div className="col-span-2" onClick={e => e.stopPropagation()}>
          {!isParked
            ? <div className="flex flex-wrap items-center gap-1.5"><AssignAction mission={m} drivers={drivers} driverStatuses={driverStatuses} onRefresh={onRefresh} onModalChange={onModalChange} userRole={userRole} userModules={userModules} /></div>
            : <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-ink-muted text-[11px]">{(m as any).parked_at ? `Au parc depuis le ${new Date((m as any).parked_at).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit' })}` : ''}</p>{m.status === 'parked' && <RelivrerRowButton mission={m} onRefresh={onRefresh} />}</div>}
          {m.auto_dispatch_status && <p className="mt-1 text-brand text-[11px]"><span className="animate-pulse">⚡</span> {m.auto_dispatch_status}</p>}
          {m.has_pending_derogation && <p className="mt-1 text-amber-400 text-[11px]"><span className="animate-pulse">🆘</span> Dérogation à valider</p>}
        </div>
      </div>
      {expanded && (
        <>
          <ExpandedRow missionId={m.id} drivers={drivers} sources={sources} mobile />
          <div className="border-t px-3 py-2.5 space-y-2" onClick={e => e.stopPropagation()}>
            <div className="flex gap-2">
              <Link href={href} className="flex-1 text-center px-3 py-2.5 rounded-xl bg-brand text-white text-sm font-semibold">Dossier complet</Link>
              <Link href={`/dispatch/${m.id}?fiche=1`} className="px-3 py-2.5 rounded-xl border bg-surface text-ink text-sm font-semibold" title="La fiche seule, sans le dossier">Fiche</Link>
              {['admin', 'superadmin', 'dispatcher'].includes(userRole) && (
                <button onClick={() => setForceOpen(v => !v)} className={`flex-1 px-3 py-2.5 rounded-xl border text-sm font-semibold ${forceOpen ? 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300' : 'bg-surface text-ink'}`}>Forcer un statut</button>
              )}
            </div>
            <NotifyDriverButton missionId={m.id} status={m.status} className="w-full" />
            {forceOpen && (
              <div className="grid grid-cols-1 gap-1.5">
                {m.status !== 'dispatching' && m.status !== 'new' && (
                  <button disabled={forcing} onClick={() => force('dispatching', 'Réinitialiser cette fiche en « En attente » et désassigner le chauffeur ?')}
                    className="px-3 py-2 rounded-lg border bg-surface text-ink text-sm text-left disabled:opacity-50">↩ Réinitialiser en attente <span className="text-ink-muted text-xs">(désassigne le chauffeur)</span></button>
                )}
                {!['completed', 'to_invoice', 'parked'].includes(m.status) && (
                  raisonOpen ? <RaisonForcage busy={forcing} onAnnuler={() => setRaisonOpen(false)} onChoix={r => force('to_invoice', '', r)} /> :
                  <button disabled={forcing} onClick={() => setRaisonOpen(true)}
                    className="px-3 py-2 rounded-lg border bg-surface text-ink text-sm text-left disabled:opacity-50">✓ Clôturer sans pointage <span className="text-ink-muted text-xs">(→ à facturer)</span></button>
                )}
                {!isParked && (
                  <Link href={`/dispatch/${m.id}?fiche=1&park=1`} className="px-3 py-2 rounded-lg border bg-surface text-ink text-sm text-left">🅿 Forcer en parc… <span className="text-ink-muted text-xs">(dépôt + zone)</span></Link>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function ExpandedRow({ missionId, drivers, sources, mobile = false }: { missionId: string; drivers: Driver[]; sources: CatalogSource[]; mobile?: boolean }) {
  const [data, setData] = useState<any>(null)
  const [err, setErr] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(() => {
    let cancelled = false
    if (reloadKey === 0) { setData(null); setErr(null) }   // rechargement silencieux ensuite (audit B8)
    fetch(`/api/missions/${missionId}/fiche?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.json())
      .then(j => { if (cancelled) return; if (j?.ok) setData(j); else setErr(j?.error || 'Chargement impossible') })
      .catch(e => { if (!cancelled) setErr(String(e?.message || e)) })
    return () => { cancelled = true }
  }, [missionId, reloadKey])
  // Audit dispatch B8 (08/09/2026) : une action dans la fiche embarquée (mise en
  // parc, transfert, assignation…) → la ligne dépliée se recharge.
  useEffect(() => onMissionChanged(id => {
    const ids: string[] = [missionId, ...((data?.dossier?.legs || []).map((l: any) => l.mission_id))]
    if (ids.includes(id)) setReloadKey(k => k + 1)
  }), [missionId, data])
  if (err) return <div className="px-4 py-3 text-sm text-red-600">⚠ {err}</div>
  if (!data) return <div className="px-4 py-3 text-sm text-ink-muted">⏳ Chargement du dossier…</div>
  if (!data.dossier) return <div className="px-4 py-3 text-sm text-red-600">⚠ Dossier introuvable</div>
  // La vue du dossier (en-tête, fil A/B/C, groupes résumés, fiche complète
  // repliable dans le groupe courant), en mode compact.
  return (
    <div className="border-t bg-page" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <DossierGroupsEmbed
        initial={data.dossier}
        fiches={{ [missionId]: data.fiche }}
        shared={{ drivers, sources, userName: data.user.name, userEmail: data.user.email || undefined, userId: data.user.id || undefined, userRole: data.user.role, userModules: data.user.modules || [], userHasOdooAccess: data.userHasOdooAccess, googleMapsKey: data.googleMapsKey }}
        isSuperadmin={false}
        openMissionId={missionId}
        compact
        mobile={mobile}
      />
    </div>
  )
}

// ── Helpers & Constantes ──────────────────────────────────────────────────────

// SOURCE_LABELS / SOURCES retires : tout vient maintenant de
// mission_source_catalog (charge en prop server-side via la page parent).
// Cf src/lib/missions/source-display.ts pour les helpers getSourceLabel /
// getSourceColor (importes en haut du fichier).

const TYPE_LABELS: Record<string, string> = {
  remorquage:       '🚛 REM',
  relivraison:      '🚛 REL',
  depannage:        '🔧 DSP',
  transport:        '🚐 Transport',
  trajet_vide:      '📍 TVD',
  reparation_place: '🔩 RPL',
  DSP:              '🔧 DSP',
  REM:              '🚛 REM',
  REL:              '🚛 REL',
  Transport:        '🚐 Transport',
  DPR:              '📍 DPR',
  VR:               '🚗 VR',
  autre:            '📋 Autre',
}

/**
 * Label du type de mission. Prend en compte `incident_type=relivraison`
 * pour distinguer REL d un REM standard (cas IMA Benelux : la mission
 * principale et sa relivraison sont toutes les deux mission_type=remorquage,
 * et c est incident_type qui les distingue).
 */
function getTypeLabel(m: { mission_type?: string | null; incident_type?: string | null }): string {
  if (m.incident_type === 'relivraison') return '🚛 REL'
  if (m.incident_type === 'dpr')          return '📍 DPR'
  if (!m.mission_type) return '—'
  return TYPE_LABELS[m.mission_type] || m.mission_type
}

/**
 * Pastille de type (liste téléphone + grille compacte), déduite des champs
 * bruts de la mission — même logique que getTypeLabel / TYPE_LABELS — et non
 * du libellé déjà abrégé (« 🚛 REL », « 🔧 DSP »… tombaient sur REM).
 */
type MissionKind = 'REL' | 'DSP' | 'DPR' | 'VHU' | 'TRP' | 'REM'
const KIND_CLS: Record<MissionKind, string> = {
  REL: 'bg-emerald-600', DSP: 'bg-green-700', DPR: 'bg-red-600',
  VHU: 'bg-violet-600',  TRP: 'bg-sky-600',   REM: 'bg-blue-600',
}
function getMissionKind(m: { mission_type?: string | null; incident_type?: string | null; source?: string | null }): { kind: MissionKind; cls: string } {
  const t = (m.mission_type || '').toLowerCase()
  let kind: MissionKind = 'REM'
  if (isVhuSource(m.source)) kind = 'VHU'
  else if (m.incident_type === 'relivraison' || t === 'relivraison' || t === 'rel') kind = 'REL'
  else if (m.incident_type === 'dpr' || t === 'dpr' || t === 'trajet_vide') kind = 'DPR'
  else if (t === 'depannage' || t === 'dsp' || t === 'reparation_place') kind = 'DSP'
  else if (t === 'transport') kind = 'TRP'
  return { kind, cls: KIND_CLS[kind] }
}

// Picto compact roulant / non roulant / non défini pour la liste À Relivrer.
function RollableMini({ v }: { v: boolean | null | undefined }) {
  if (v == null) return <span title="Non défini" className="text-lg opacity-40 grayscale">🚗</span>
  if (v) return <span title="Roulant" className="text-lg">🚗</span>
  return (
    <span title="Non roulant" className="relative inline-flex items-center justify-center text-lg opacity-80">
      🚗
      <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <span className="block w-6 h-[2px] bg-red-600 rotate-45 rounded" />
      </span>
    </span>
  )
}

const TABS = [
  { key: 'new',         label: 'En commande', countKey: 'new'         as const },
  { key: 'dispatching', label: 'En attente',  countKey: 'dispatching' as const },
  { key: 'vhu',         label: '♻️ VHU',      countKey: 'vhu'         as const },
  { key: 'huissier',    label: '⚖️ Huissier Namur', countKey: 'huissier' as const },
  { key: 'rdv',         label: '📅 RDV',      countKey: 'rdv'         as const },
  { key: 'assigned',    label: 'Assignées',   countKey: 'assigned'    as const },
  { key: 'in_progress', label: 'En cours',    countKey: 'in_progress' as const },
  { key: 'parked',      label: 'À Relivrer',  countKey: 'parked'      as const },
  { key: 'all',         label: 'Toutes',      countKey: null },
]
// Note : l'onglet "Terminées" est retire — voir page dediee /missions-terminees
// qui offre une vue plus riche (chips de filtre, tampons, toggle archives).

// La liste des sources vient maintenant en prop depuis le catalog BDD.


type SortMode = 'intervention_date' | 'received_at'

type DelaiUrgency = 'muted' | 'future' | 'ok' | 'warn' | 'alert' | 'critical'
type DelaiResult = {
  label:   string
  color:   string  // text-* token
  bgColor: string  // bg-*-soft token
  urgency: DelaiUrgency
  pulse:   boolean
}

const FR_DAYS_LOWER = ['dimanche','lundi','mardi','mercredi','jeudi','vendredi','samedi']

function formatPlannedTime(d: Date, now: Date): string {
  const time = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`
  const startOfToday    = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startOfTarget   = new Date(d.getFullYear(),   d.getMonth(),   d.getDate())
  const diffDays = Math.round((startOfTarget.getTime() - startOfToday.getTime()) / (24*60*60*1000))
  if (diffDays === 0) return `à ${time}`
  if (diffDays === 1) return `demain à ${time}`
  if (diffDays > 1 && diffDays < 7) return `${FR_DAYS_LOWER[d.getDay()]} à ${time}`
  return `le ${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')} à ${time}`
}

function formatLateLabel(lateMs: number): string {
  const oneMin  = 60 * 1000
  const oneHour = 60 * oneMin
  const oneDay  = 24 * oneHour
  const lateMin = Math.floor(lateMs / oneMin)
  if (lateMin < 60) return `il y a ${lateMin}min`
  if (lateMs < oneDay) {
    const hours = Math.floor(lateMs / oneHour)
    const remMin = Math.floor((lateMs % oneHour) / oneMin)
    return remMin === 0 ? `il y a ${hours}h` : `il y a ${hours}h${String(remMin).padStart(2,'0')}`
  }
  const days = Math.floor(lateMs / oneDay)
  if (days === 1) return 'hier'
  return `il y a ${days} jours`
}

// Les statuts ou le suivi du delai d'intervention reste pertinent : la mission
// n'a pas encore ete prise en charge par un chauffeur. Une fois assignee/en
// cours/terminee, le delai cesse de clignoter (et passe en neutre) pour ne pas
// polluer l'attention du dispatcher.
const DELAI_ACTIVE_STATUSES = new Set(['new', 'dispatching'])

function getDelai(dateStr: string | null, status?: string): DelaiResult {
  if (!dateStr) {
    return { label: '—', color: 'text-ink-muted', bgColor: 'bg-surface-2', urgency: 'muted', pulse: false }
  }
  // Mission deja prise en main : on affiche le delai en neutre, plus de pulse
  // ni de couleur d'urgence (le dispatcher n'a plus rien a surveiller dessus).
  if (status && !DELAI_ACTIVE_STATUSES.has(status)) {
    return { label: '—', color: 'text-ink-muted', bgColor: 'bg-surface-2', urgency: 'muted', pulse: false }
  }

  const d   = new Date(dateStr)
  const now = new Date()
  const deltaMs = d.getTime() - now.getTime()  // > 0 = futur, < 0 = retard

  if (deltaMs > 0) {
    return {
      label:   `Prévue ${formatPlannedTime(d, now)}`,
      color:   'text-info',
      bgColor: 'bg-info-soft',
      urgency: 'future',
      pulse:   false,
    }
  }

  const lateMs  = -deltaMs
  const lateMin = Math.floor(lateMs / 60000)
  const label   = formatLateLabel(lateMs)

  if (lateMin < 15) return { label, color: 'text-success',  bgColor: 'bg-success-soft',  urgency: 'ok',       pulse: false }
  if (lateMin < 30) return { label, color: 'text-warning',  bgColor: 'bg-warning-soft',  urgency: 'warn',     pulse: false }
  if (lateMin < 45) return { label, color: 'text-alert',    bgColor: 'bg-alert-soft',    urgency: 'alert',    pulse: true  }
  return              { label, color: 'text-critical', bgColor: 'bg-critical-soft', urgency: 'critical', pulse: true  }
}

const URGENCY_BORDER: Record<DelaiUrgency, string> = {
  muted:    'border',
  future:   'border-info',
  ok:       'border-success',
  warn:     'border-warning',
  alert:    'border-alert',
  critical: 'border-critical animate-pulse',
}

// ── Panel statut chauffeurs ───────────────────────────────────────────────────

const styleByStatus = {
  en_mission:   'bg-alert-soft border-alert text-alert',
  en_service:   'bg-success-soft border-success text-success',
  hors_service: 'bg-surface border text-ink-muted',
} as const
const dotByStatus = {
  en_mission:   'bg-alert-fill',
  en_service:   'bg-success-fill',
  hors_service: 'bg-ink-faint',
} as const

function SortableDriverBadge({ d, onClick, canDrag }: {
  d:       DriverStatus
  onClick: () => void
  canDrag: boolean
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: d.id, disabled: !canDrag })
  const isHorsService = d.status === 'hors_service'
  const isOnSchedule  = !!(d as any).on_schedule
  const isOnConge     = !!d.on_conge
  // Hors ligne MANUEL uniquement (pas congé, pas simple hors-garde) → bulle ROUGE.
  const isManualOffline = !!d.manual_offline && !isOnConge

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : (isHorsService ? 0.55 : 1),
  }

  return (
    <button
      ref={setNodeRef}
      style={style}
      type="button"
      onClick={onClick}
      {...attributes}
      {...listeners}
      title={isManualOffline
        ? 'Hors ligne (mise hors ligne manuelle)'
        : isOnConge
          ? 'En congé'
          : d.status === 'en_mission'
            ? `${d.client_name || '?'} · ${d.mission_type || ''}`
            : isHorsService
              ? 'Cliquer pour activer la garde · glisser pour réordonner'
              : 'Cliquer pour modifier la garde · glisser pour réordonner'}
      className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium transition ${
        isManualOffline ? 'bg-red-500/10 border-red-500/60 text-red-600 vd-blink' : styleByStatus[d.status]
      } ${canDrag ? 'cursor-grab active:cursor-grabbing' : ''} ${
        isHorsService ? 'hover:opacity-100' : 'hover:opacity-80'
      }`}
    >
      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${isManualOffline ? 'bg-red-500' : dotByStatus[d.status]}`} />
      {d.name}
      {isManualOffline
        ? <span title="Hors ligne manuel">⛔</span>
        : isOnConge
          ? <span title="En congé">🌴</span>
          : d.status === 'en_service' && isOnSchedule && <span className="opacity-70">🛡️</span>}
    </button>
  )
}

function DriverStatusPanel({ statuses, onRefresh, userRole }: {
  statuses:  DriverStatus[]
  onRefresh: () => void
  userRole:  string
}) {
  const [editing, setEditing] = useState<DriverStatus | null>(null)

  // Olivier 2026-06-03 : recupere les plages de garde actives (depuis BDD)
  // au lieu de hardcoded "07h → 20h" / "17h → 09h" dans la modal toggle.
  type SchedulePeriod = { hour_start: number; hour_end: number; cross_midnight: boolean }
  const [schedulePeriods, setSchedulePeriods] = useState<{ day: SchedulePeriod[]; night: SchedulePeriod[] }>({ day: [], night: [] })
  useEffect(() => {
    fetch('/api/schedule/active')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setSchedulePeriods({ day: d.day || [], night: d.night || [] }) })
      .catch(() => {})
  }, [])
  const fmtPeriod = (p: SchedulePeriod) => {
    const fh = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}h${String(Math.round((h - Math.floor(h)) * 60)).padStart(2, '0')}`
    return `${fh(p.hour_start)} → ${fh(p.hour_end)}`
  }
  const dayLabel   = schedulePeriods.day.length   > 0 ? schedulePeriods.day.map(fmtPeriod).join(', ')   : '07h → 20h'
  const nightLabel = schedulePeriods.night.length > 0 ? schedulePeriods.night.map(fmtPeriod).join(', ') : '17h → 09h'
  // Etat local optimiste : on re-ordonne immediatement au drop, puis on persiste.
  // Si la prop `statuses` change (poll 20s), on re-sync (cf useEffect ci-dessous).
  const [order, setOrder] = useState<DriverStatus[]>(statuses)
  useEffect(() => { setOrder(statuses) }, [statuses])

  const canDrag = ['admin', 'superadmin', 'dispatcher'].includes(userRole)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),  // <6px = clic, >=6px = drag
  )

  if (order.length === 0) return null

  const toggleSchedule = async (driverId: string, field: 'schedule_day' | 'schedule_night', current: boolean) => {
    // Olivier 2026-06-03 (audit W3) : check res.ok + alert KO. Avant
    // onRefresh() etait appele meme si la PATCH avait foire -> user croyait
    // la garde togglee alors qu en BDD c etait inchange.
    try {
      const res = await fetch('/api/garde', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: driverId, [field]: !current }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        alert(`Échec de la modification de la garde : ${data?.error || `HTTP ${res.status}`}`)
        return
      }
      onRefresh()
    } catch (e: any) {
      console.error('[DispatchClient] toggleSchedule reseau:', e?.message)
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    }
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = order.findIndex(d => d.id === active.id)
    const newIndex = order.findIndex(d => d.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    const reordered = arrayMove(order, oldIndex, newIndex)
    setOrder(reordered)
    try {
      await fetch('/api/admin/driver-priority', {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ order: reordered.map(d => d.id) }),
      })
      onRefresh()
    } catch {
      // En cas d'echec, on laisse l'etat local en place — le prochain poll
      // resynchronisera avec la DB.
    }
  }

  return (
    <>
      <div className="px-3 lg:px-8 py-2 lg:py-3 bg-surface border-b border">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={order.map(d => d.id)} strategy={horizontalListSortingStrategy}>
            <div className="flex flex-wrap items-center gap-2">
              {order.map(d => (
                <SortableDriverBadge
                  key={d.id}
                  d={d}
                  canDrag={canDrag}
                  onClick={() => setEditing(d)}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      </div>

      {/* Modal d'édition rapide de la garde */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          {/* Fermeture par le bouton « Fermer » uniquement (jamais au clic sur le fond). */}
          <div className="bg-surface border border rounded-2xl max-w-sm w-full p-5">
            <h3 className="text-ink font-bold text-base mb-1">{editing.name}</h3>
            <p className="text-ink-muted text-xs mb-4">Activer/désactiver la garde — le statut sera forcé pendant les heures.</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button"
                onClick={() => { toggleSchedule(editing.id, 'schedule_day', !!editing.schedule_day); setEditing(null) }}
                className={`px-4 py-3 rounded-xl border text-left transition ${
                  editing.schedule_day
                    ? 'bg-green-500/10 border-green-500/40'
                    : 'bg-surface border hover:border-zinc-600'
                }`}>
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-ink text-sm font-semibold">☀️ Jour</span>
                  <span className={`w-2 h-2 rounded-full ${editing.schedule_day ? 'bg-green-400' : 'bg-ink-faint'}`} />
                </div>
                <p className="text-ink-muted text-xs">{dayLabel}</p>
              </button>
              <button type="button"
                onClick={() => { toggleSchedule(editing.id, 'schedule_night', !!editing.schedule_night); setEditing(null) }}
                className={`px-4 py-3 rounded-xl border text-left transition ${
                  editing.schedule_night
                    ? 'bg-indigo-500/10 border-indigo-500/40'
                    : 'bg-surface border hover:border-zinc-600'
                }`}>
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-ink text-sm font-semibold">🌙 Nuit</span>
                  <span className={`w-2 h-2 rounded-full ${editing.schedule_night ? 'bg-indigo-400' : 'bg-ink-faint'}`} />
                </div>
                <p className="text-ink-muted text-xs">{nightLabel}</p>
              </button>
            </div>
            <button type="button" onClick={() => setEditing(null)}
              className="w-full mt-4 min-h-[44px] py-2.5 text-ink-muted hover:text-ink text-sm transition">Fermer</button>
          </div>
        </div>
      )}
    </>
  )
}

// ── Assign Dropdown inline ────────────────────────────────────────────────────

function AssignDropdown({ mission, drivers, driverStatuses, onAssigned }: {
  mission:        Mission
  drivers:        Driver[]
  driverStatuses: DriverStatus[]
  onAssigned:     () => void
}) {
  const [loading, setLoading] = useState(false)
  const statusMap = new Map(driverStatuses.map(d => [d.id, d]))

  const assign = async (driverId: string) => {
    setLoading(true)
    try {
      // Olivier 2026-06-03 (audit W3) : check res.ok + try/catch + alert si KO.
      // Avant : si l API retournait 500, onAssigned() ne se faisait pas mais
      // l user n etait jamais averti.
      const res = await fetch('/api/missions/assign', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: mission.id, driver_id: driverId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(`Échec assignation : ${data?.error || `HTTP ${res.status}`}`)
        return
      }
      onAssigned()
    } catch (e: any) {
      console.error('[DispatchClient] assign reseau:', e?.message)
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    } finally { setLoading(false) }
  }

  return (
    <select
      defaultValue=""
      disabled={loading}
      onChange={e => e.target.value && assign(e.target.value)}
      onClick={e => e.stopPropagation()}
      className="bg-surface border border rounded-lg px-2 py-1.5 text-ink-secondary text-xs focus:outline-none focus:border-brand cursor-pointer disabled:opacity-50"
    >
      <option value="" disabled>
        {loading ? 'Assignation…' : (mission.assigned_user ? mission.assigned_user.name : '— Assigner —')}
      </option>
      {drivers.map(d => {
        const ds = statusMap.get(d.id)
        return (
          <option key={d.id} value={d.id}>
            {d.name}{ds?.manual_offline && !ds?.on_conge ? ' 🔴' : ds?.on_conge ? ' 🌴' : ds?.status === 'en_mission' ? ' 🟠' : ds?.status === 'hors_service' ? ' ⚫' : ' 🟢'}
          </option>
        )
      })}
    </select>
  )
}

// ── Action d'assignation contextuelle (selon état) ────────────────────────────
// Mission "dispatching" → bouton ⚡ Assigner qui ouvre le modal ETA temps réel.
// Autres états (assigned/in_progress/...) → dropdown classique pour réassigner.
// "new" / "completed" → rien (action contextuelle).
// ── Relivrer depuis la ligne « À Relivrer » (Olivier 08/09/2026 : « je ne
// trouve pas l'emplacement d'encodage de la REL ») : crée la fiche REL à
// partir du véhicule en parc, puis ouvre sa fiche avec le sélecteur de
// chauffeur (?assign=1), comme « Relivrer maintenant » du module Relivraison.
// Reprise par une assistance (privé / SNC / accident) : choix de la source.
function RelivrerRowButton({ mission, onRefresh }: { mission: Mission; onRefresh: () => void }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [override, setOverride] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [sourcesList, setSourcesList] = useState<{ key: string; label: string }[]>([])
  const src = String(mission.source || '').toLowerCase()
  const needsSource = ['prive', 'police_snc', 'police_accident'].includes(src)
  const hasAddress = !!(mission.redelivery_address || '').trim()
  const go = async () => {
    if (!hasAddress) { setErr('Renseigne d’abord l’adresse de relivraison (déplie la ligne → Relivraison).'); return }
    if (needsSource && !override) {
      if (!choosing) {
        setChoosing(true)
        fetch('/api/missions/sources').then(r => r.json()).then(d => {
          const excluded = new Set([src, 'police_mg', 'police_rodeo', 'police_avp', 'police_saisie'])
          setSourcesList((Array.isArray(d?.sources) ? d.sources : []).filter((x: any) => !excluded.has(String(x.key || '').toLowerCase())))
        }).catch(() => {})
      }
      return
    }
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${mission.id}/relivrer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source_override: override || null }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || `Erreur ${r.status}`); return }
      if (j.mission_id) { router.push(`/dispatch/${j.mission_id}?assign=1`); return }
      onRefresh()
    } catch (e: any) { setErr(e?.message || 'Erreur réseau') } finally { setBusy(false) }
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 min-w-0">
      {choosing && needsSource && !override && (
        <select value={override} onChange={e => setOverride(e.target.value)} className="border rounded-lg px-2 py-1 text-xs bg-surface text-ink max-w-[180px]">
          <option value="">Reprise par… (garder {mission.source})</option>
          <option value="__same__">Même source</option>
          {sourcesList.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}
        </select>
      )}
      <button type="button" disabled={busy} onClick={() => { if (override === '__same__') setOverride(''); go() }}
        title={hasAddress ? 'Créer la relivraison et choisir le chauffeur' : 'Adresse de relivraison manquante'}
        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition disabled:opacity-50 ${hasAddress ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700' : 'bg-surface border-amber-500/50 text-amber-700'}`}>
        {busy ? '⏳ Création…' : '🚚 Relivrer'}
      </button>
      {err && <span className="text-red-600 text-[11px]">{err}</span>}
    </span>
  )
}

function AssignAction({ mission, drivers, driverStatuses, onRefresh, onModalChange, userRole, userModules }: {
  mission:        Mission
  drivers:        Driver[]
  driverStatuses: DriverStatus[]
  onRefresh:      () => void
  onModalChange?: (open: boolean) => void
  userRole:       string
  userModules:    string[]
}) {
  const [showModal, setShowModal] = useState(false)
  const isAwaitingDispatch = mission.status === 'dispatching'

  const openModal  = () => { setShowModal(true);  onModalChange?.(true) }
  const closeModal = () => { setShowModal(false); onModalChange?.(false) }

  // Olivier 2026-06-17 : "Valider" confirme la mission (new → dispatching) sans
  // ouvrir la fiche, comme le bouton Confirmer de la fiche detail. Cree le
  // dossier Odoo cote serveur (best effort) et la fait passer en "En attente".
  const [confirmLoading, setConfirmLoading] = useState(false)
  // Modal « autoroute → Siabis » proposé après validation (Olivier 2026-07-09).
  const [siabisModal, setSiabisModal] = useState<{ highwayRef: string | null; next?: () => void } | null>(null)

  // Passage OBLIGÉ « autoroute → Siabis » AVANT d'envoyer le chauffeur : la décision
  // (couvert / non couvert / normal) doit être prise au dispatch — sinon le chauffeur
  // part sans savoir s'il doit encaisser le client, et à la facturation c'est trop tard.
  const withSiabisGate = (action: () => void) => {
    const { offer, highwayRef } = shouldOfferSiabis(mission.source, mission.incident_address)
    if (offer) { setSiabisModal({ highwayRef, next: action }); return }
    action()
  }

  const doConfirm = async () => {
    if (confirmLoading) return
    setConfirmLoading(true)
    try {
      const res = await fetch('/api/missions/confirm', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ mission_id: mission.id, action: 'confirm' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { alert(`Échec validation : ${data?.error || `HTTP ${res.status}`}`); return }
      onRefresh()
    } catch (e: any) {
      console.error('[DispatchClient] confirm reseau:', e?.message)
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    } finally {
      setConfirmLoading(false)
    }
  }
  const confirmMission = () => withSiabisGate(doConfirm)

  // Olivier 2026-06-17 : "Refuser" écarte la mission (new → ignored) sans ouvrir
  // la fiche. Confirmation + raison optionnelle pour éviter les refus accidentels.
  const [refuseLoading, setRefuseLoading] = useState(false)
  const refuseMission = async () => {
    if (refuseLoading) return
    const reason = window.prompt('Refuser cette mission ? Indique un motif (optionnel) :', '')
    if (reason === null) return  // annulé
    setRefuseLoading(true)
    try {
      const res = await fetch('/api/missions/confirm', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ mission_id: mission.id, action: 'refuse', reason: reason.trim() || undefined }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(`Échec refus : ${data?.error || `HTTP ${res.status}`}`)
        return
      }
      // Refus chez l'assistance : dire ce qui reste à faire à la main.
      if (data?.assistance && data.assistance.etat !== 'refuse') alert(data.assistance.message)
      onRefresh()
    } catch (e: any) {
      console.error('[DispatchClient] refuse reseau:', e?.message)
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    } finally {
      setRefuseLoading(false)
    }
  }

  const [assignLoading, setAssignLoading] = useState(false)
  const doAssign = async (driverId: string) => {
    if (assignLoading) return  // anti double-clic
    setAssignLoading(true)
    try {
      // Olivier 2026-06-03 (audit W3) : check res.ok + alert KO + loading
      // anti double-clic. Avant : double-clic possible + state UI desync si
      // l API foirait silencieusement.
      const res = await fetch('/api/missions/assign', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ mission_id: mission.id, driver_id: driverId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(`Échec assignation : ${data?.error || `HTTP ${res.status}`}`)
        return
      }
      closeModal()
      onRefresh()
    } catch (e: any) {
      console.error('[DispatchClient] assign reseau:', e?.message)
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    } finally {
      setAssignLoading(false)
    }
  }
  // La question Siabis passe AVANT l'assignation (le chauffeur doit partir avec la
  // bonne consigne d'encaissement).
  // Olivier 10/09/2026 : « le bouton Assigner ouvre la liste mais on ne sait
  // sélectionner personne » — sur une mission autoroute, la question Siabis
  // s'ouvrait DERRIÈRE le sélecteur de chauffeur (z-index), qui restait affiché :
  // rien ne semblait se passer. On ferme le sélecteur dès que la question
  // s'ouvre ; la décision prise, l'assignation au chauffeur choisi se poursuit.
  // 30/09/2026 (Momo) : sur une mission déjà validée (« En attente »), la question
  // n'était pas affichée (pas de fenêtre Siabis dans cette branche) → l'assignation
  // restait bloquée sans rien dire. La question appartient à la validation, comme
  // sur la fiche : on ne la pose qu'en assignant une mission encore « nouvelle ».
  const assign = (driverId: string) => {
    if (mission.status !== 'new') { doAssign(driverId); return }
    if (shouldOfferSiabis(mission.source, mission.incident_address).offer) closeModal()
    withSiabisGate(() => doAssign(driverId))
  }

  if (mission.status === 'completed') {
    return <span className="text-green-400 text-xs font-medium">{mission.assigned_user?.name || '—'}</span>
  }
  if (mission.status === 'new') {
    return (
      <div className="flex items-center gap-2">
        {siabisModal && (
          <HighwaySiabisModal
            missionId={mission.id}
            highwayRef={siabisModal.highwayRef}
            blocking={!!siabisModal.next}
            onClose={(decided) => { const n = siabisModal.next; setSiabisModal(null); if (decided && n) n(); else onRefresh() }}
          />
        )}
        <button type="button" onClick={confirmMission} disabled={confirmLoading || refuseLoading}
          title="Confirmer la mission et la passer en « En attente » sans ouvrir la fiche"
          className="px-3 py-1.5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition">
          {confirmLoading ? '⏳…' : '✓ Valider'}
        </button>
        <button type="button" onClick={openModal} disabled={confirmLoading || refuseLoading}
          title="Assigner directement un chauffeur (valide la mission au passage)"
          className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition">
          ⚡ Assigner
        </button>
        <button type="button" onClick={refuseMission} disabled={confirmLoading || refuseLoading}
          title="Refuser la mission (l'écarte du dispatch) sans ouvrir la fiche"
          className="px-3 py-1.5 bg-red-600/15 hover:bg-red-600/25 text-red-700 dark:text-red-400 border border-red-600/40 rounded-lg text-xs font-bold transition disabled:opacity-50">
          {refuseLoading ? '⏳…' : '✕ Refuser'}
        </button>
        {/* Ancien auto-dispatch arrêté (Olivier 18/11/2026) : remplacé par l'agent observateur, puis le palier 2. */}
        {showModal && (
          <DriverPickerModal
            missionId={mission.id}
            onPick={assign}
            onClose={closeModal}
          />
        )}
      </div>
    )
  }
  if (isAwaitingDispatch) {
    return (
      <div className="flex items-center gap-2">
        <button type="button" onClick={openModal}
          className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-xs font-bold transition">
          ⚡ Assigner
        </button>
        {/* Ancien auto-dispatch arrêté (Olivier 18/11/2026) : remplacé par l'agent observateur, puis le palier 2. */}
        {showModal && (
          <DriverPickerModal
            missionId={mission.id}
            onPick={assign}
            onClose={closeModal}
          />
        )}
      </div>
    )
  }
  return <AssignDropdown mission={mission} drivers={drivers} driverStatuses={driverStatuses} onAssigned={onRefresh} />
}

// ── Vue CARTE — MissionCard ───────────────────────────────────────────────────

// Tampon style "DOSSIER CLASSE" affiche en diagonale sur les cards Terminees.
// Distingue visuellement le sous-statut facturation : to_invoice (a faire),
// auto (auto-facturee), ou facturee avec numero.
// Note : l'ancien InvoiceStamp local a ete remplace par le composant partage
// <MissionStamp> de src/components/missions/MissionStamp.tsx qui gere en plus
// les cas "sans frais", "annulee" et "archivee" (utilise aussi dans
// /missions-terminees pour coherence visuelle).

function MissionCard({ mission, drivers, driverStatuses, sources, onRefresh, onModalChange, userRole, userModules, dossierView = false }: {
  mission:        Mission
  drivers:        Driver[]
  driverStatuses: DriverStatus[]
  sources:        CatalogSource[]
  onRefresh:      () => void
  onModalChange?: (open: boolean) => void
  userRole:       string
  userModules:    string[]
  dossierView?:   boolean
}) {
  const router  = useRouter()
  const [siabisCard, setSiabisCard] = useState(false)   // trancher Siabis depuis la carte
  const delai   = getDelai(mission.intervention_date, mission.status)
  const srcInfo = { label: getSourceLabel(mission.source, sources), color: getSourceColor(mission.source, sources) }
  const showDelai = delai.urgency !== 'muted'
  // Commande passée par un garage via son espace client → fond ambré + ring
  // pour attirer l'attention du dispatch. Olivier 2026-06-17.
  const isGarage = !!mission.requested_by_garage_id
  // Saisie JUDICIAIRE → carte rouge très visible (prioritaire sur le style garage).
  const judicial = isJudicialSaisie(mission)
  const cardBg   = judicial  ? 'bg-red-600/15 hover:bg-red-600/25'
                 : isGarage  ? 'bg-amber-500/10 hover:bg-amber-500/20'
                 : 'bg-surface hover:bg-surface-2'
  const cardBorder = judicial ? 'border-red-600' : mission.paused_at ? 'border-orange-500' : URGENCY_BORDER[delai.urgency]
  const cardRing   = judicial ? 'ring-2 ring-red-500' : mission.paused_at ? 'ring-2 ring-orange-400' : isGarage ? 'ring-2 ring-amber-400' : ''

  return (
    <div
      onClick={() => router.push(dossierView ? `/dispatch/dossier/${mission.id}` : `/dispatch/${mission.id}`)}
      className={`relative border-2 rounded-2xl p-4 cursor-pointer transition-all overflow-hidden min-w-0 ${cardBg} ${cardBorder} ${cardRing}`}
    >
      <MissionStamp mission={mission} />
      <PauseBadge m={mission} className="mb-3 -mt-1" />
      {judicial && (
        <div className="mb-3 -mt-1 flex items-center gap-2 rounded-lg bg-red-600 text-white px-3 py-1.5 text-xs font-black uppercase tracking-wide animate-pulse">
          <span className="text-base leading-none">⚠️</span>
          Attention — Saisie Judiciaire
        </div>
      )}
      {siabisCard && (
        <div onClick={e => e.stopPropagation()}>
          <HighwaySiabisModal missionId={mission.id} highwayRef={parseHighwayAddress(mission.incident_address || '').highwayRef}
            onClose={() => { setSiabisCard(false); onRefresh() }} />
        </div>
      )}
      {/* Bandeau bloquant : intervention autoroute, tarification Siabis à trancher */}
      {mission.needs_siabis_decision && (
        <button onClick={e => { e.stopPropagation(); setSiabisCard(true) }}
          className="w-full mb-3 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 animate-pulse"
          title="Intervention sur autoroute — trancher la tarification Siabis avant facturation">
          🛣️ AUTOROUTE — tarification à trancher →
        </button>
      )}
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`px-2 py-0.5 rounded text-xs font-bold text-white ${srcInfo.color}`}>{srcInfo.label}</span>
          {mission.source === 'touring' && (
            mission.source_format === 'comex' ? (
              <span className="px-2 py-0.5 rounded text-xs font-bold bg-sky-100 text-sky-800" title="Importée depuis la plateforme COMEX">🚗 COMEX</span>
            ) : (
              <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-800" title="Parsée depuis un email Touring">📧 Mail</span>
            )
          )}
          {mission.mission_type && (
            <span className="px-2 py-0.5 rounded text-xs font-medium bg-surface-hover text-ink-secondary">
              {getTypeLabel(mission)}
            </span>
          )}
          {mission.kaze_cancelled_after_accept && (
            <span className="px-2 py-0.5 rounded text-xs font-bold bg-red-100 text-red-800">
              ⚠ Annulé Kaze — trajet à vide
            </span>
          )}
          {mission.intervention_date && new Date(mission.intervention_date).getTime() > Date.now() + 30 * 60 * 1000 && (
            <span className="px-2 py-0.5 rounded text-xs font-bold bg-indigo-100 text-indigo-800">
              📅 RDV {new Date(mission.intervention_date).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {showDelai && (
            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${delai.bgColor} ${delai.color} ${delai.pulse ? 'animate-pulse' : ''}`}>
              {delai.label}
            </span>
          )}
        </div>
      </div>

      {/* Client : fallback assisté si pas de client (cas VAB pre-acceptation) */}
      <p className="text-ink font-semibold text-sm mb-1 leading-tight">
        {mission.client_name ? (
          mission.client_name
        ) : mission.assisted_name ? (
          <>
            {mission.assisted_name}
            <span className="text-ink-muted text-xs font-normal ml-1.5">(sur place)</span>
          </>
        ) : (
          <span className="text-ink-muted">Client inconnu</span>
        )}
      </p>
      {(mission.client_phone || mission.assisted_phone) && (
        <a href={`tel:${mission.client_phone || mission.assisted_phone}`} onClick={e => e.stopPropagation()}
          className="text-brand text-xs hover:underline block mb-2">
          📞 {mission.client_phone || mission.assisted_phone}
        </a>
      )}

      {/* Véhicule */}
      {(mission.vehicle_plate || mission.vehicle_brand) && (
        <div className="flex items-center gap-2 mb-2">
          <span className="text-ink-muted text-xs">🚘</span>
          {mission.vehicle_plate && <span className="text-ink font-bold font-mono text-xs">{mission.vehicle_plate}</span>}
          {mission.vehicule_deja_en_parc && (
            <a
              href={`/dispatch/${mission.vehicule_deja_en_parc.mission_id}`}
              onClick={e => e.stopPropagation()}
              title={`Ce véhicule est en parc (zone ${mission.vehicule_deja_en_parc.zone || '?'}) sur le dossier #${mission.vehicule_deja_en_parc.mission_number} — ${mission.vehicule_deja_en_parc.piste === 'relivraison' ? 'cette mission part de notre dépôt : c\'est probablement sa relivraison' : 'la voiture est déjà chez nous : vérifier s\'il ne s\'agit pas d\'un doublon'}`}
              className={`ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                mission.vehicule_deja_en_parc.piste === 'relivraison'
                  ? 'bg-blue-100 border-blue-400 text-blue-800'
                  : 'bg-amber-100 border-amber-400 text-amber-900'
              }`}
            >
              {mission.vehicule_deja_en_parc.piste === 'relivraison' ? '🔄 déjà en parc — relivraison ?' : '⚠ déjà en parc — doublon ?'}
              {' '}#{mission.vehicule_deja_en_parc.mission_number}
            </a>
          )}
          {(mission.vehicle_brand || mission.vehicle_model) && (
            <span className="text-ink-secondary text-xs">{[mission.vehicle_brand, mission.vehicle_model].filter(Boolean).join(' ')}</span>
          )}
        </div>
      )}

      {/* Lieu */}
      {(mission.incident_address || mission.incident_city) && (
        <p className="text-ink-secondary text-xs mb-1 truncate">
          📍 {mission.incident_address}{mission.incident_city ? `, ${mission.incident_city}` : ''}
        </p>
      )}

      {/* Destination — nom (garage) + adresse résolue */}
      {(mission.destination_address || mission.destination_name) && (
        <p className="text-ink-muted text-xs mb-2 truncate">
          🏁 {[mission.destination_name, mission.destination_address].filter(Boolean).join(' · ')}
        </p>
      )}

      {/* Warnings */}
      {mission.warnings && mission.warnings.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {mission.warnings.map((w, i) => (
            <span key={i} className="px-2 py-0.5 bg-orange-500/20 border border-orange-500/30 rounded text-orange-300 text-xs">
              ⚠️ {w}
            </span>
          ))}
        </div>
      )}

      {/* Auto-dispatch en cours */}
      {mission.auto_dispatch_status && (
        <div className="flex items-center gap-2 mb-2 px-2 py-1.5 bg-brand/10 border border-brand/30 rounded-lg">
          <span className="text-brand text-xs animate-pulse">⚡</span>
          <span className="text-brand text-xs font-medium truncate">{mission.auto_dispatch_status}</span>
        </div>
      )}

      {/* Dérogation paiement demandée */}
      {mission.has_pending_derogation && (
        <div className="flex items-center gap-2 mb-2 px-2 py-1.5 bg-amber-600/15 border border-amber-600/40 rounded-lg">
          <span className="text-amber-400 text-xs animate-pulse">🆘</span>
          <span className="text-amber-400 text-xs font-medium truncate">Dérogation paiement à valider</span>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 mt-3 pt-3 border-t border">
        <div onClick={e => e.stopPropagation()} className="flex items-center gap-2 flex-1 min-w-0">
          <AssignAction mission={mission} drivers={drivers} driverStatuses={driverStatuses} onRefresh={onRefresh} onModalChange={onModalChange} userRole={userRole} userModules={userModules} />
          {mission.assigned_user && mission.status !== 'completed' && (
            <span className="text-green-400 text-xs font-medium">✓ {mission.assigned_user.name}</span>
          )}
        </div>
        <Link href={dossierView ? `/dispatch/dossier/${mission.id}` : `/dispatch/${mission.id}`} onClick={e => e.stopPropagation()}
          className="px-3 py-1.5 bg-brand hover:bg-brand-dark text-ink rounded-lg text-xs font-medium transition flex-shrink-0">
          VOIR →
        </Link>
      </div>
    </div>
  )
}

// ── Composant principal ───────────────────────────────────────────────────────

export default function DispatchClient({
  drivers,
  sources,
  userName,
  userRole,
  userEmail,
  userId,
  userModules = [],
  dossierView = false,
}: {
  drivers:      Driver[]
  sources:      CatalogSource[]
  userName:     string
  userRole:     string
  userEmail?:   string
  userId?:      string
  userModules?: string[]
  dossierView?: boolean   // flag dossier_view : superadmin, pilotes nommés, ou tout le monde
}) {
  const router = useRouter()

  // Olivier 2026-07-03 : défaut sur « En attente » (dispatching) qui regroupe
  // aussi les commandes à valider (new) en tête → validation + assignation dans
  // le même écran.
  const [activeTab,      setActiveTab]      = useState('dispatching')
  // Onglet À Relivrer : sous-zone affichée (K = relivraison, K1 = en attente d'adresse).
  const [relZone,        setRelZone]        = useState<'K' | 'K1'>('K')
  const [relZoneCounts,  setRelZoneCounts]  = useState<{ K: number; K1: number }>({ K: 0, K1: 0 })
  const [sourceFilter,   setSourceFilter]   = useState('')
  const [missions,       setMissions]       = useState<Mission[]>([])
  // Tick toutes les 60s — force le re-render des cards pour que les delais
  // (vert/jaune/orange/rouge selon l'âge depuis received_at) soient à jour
  // sans attendre un poll/realtime data refresh.
  const [, setNowTick]  = useState(0)
  // Compte les modals ouvertes — quand > 0, on suspend les refreshs auto pour
  // éviter le clignotement du contenu pendant qu'un modal est en interaction.
  const [modalOpenCount, setModalOpenCount] = useState(0)
  const onModalChange = useCallback((open: boolean) => {
    setModalOpenCount(c => Math.max(0, c + (open ? 1 : -1)))
  }, [])
  const [counters,       setCounters]       = useState<Counters>({ new: 0, dispatching: 0, assigned: 0, in_progress: 0, parked: 0, completed: 0, rdv: 0, errors: 0, vhu: 0, huissier: 0 })
  const [loading,        setLoading]        = useState(true)
  // Indicateur subtil "mise a jour temps reel" affiche pendant les
  // refresh silencieux (realtime + polling). Olivier 2026-05-28.
  const [liveSyncing,    setLiveSyncing]    = useState(false)
  const [search,         setSearch]         = useState('')
  const [dispatchMode,   setDispatchMode]   = useState<'manual'|'auto'>('manual')

  // Missions en erreur de parsing (auto-réparées par cron, mais on offre une
  // relance manuelle + visibilité au dispatch). Olivier 2026-06-16.
  const [errorCount, setErrorCount] = useState(0)
  const [reparsing,  setReparsing]  = useState(false)
  const loadErrorCount = useCallback(() => {
    fetch('/api/missions/reprocess').then(r => r.json()).then(d => setErrorCount(d.count || 0)).catch(() => {})
  }, [])
  useEffect(() => {
    // Olivier 2026-06-18 : la bannière "missions non traitées" ne concerne que
    // le superadmin (diagnostic). On évite aussi le fetch + le polling 60s pour
    // tous les autres dispatchers (allège la charge et le temps de chargement).
    if (userRole !== 'superadmin') return
    loadErrorCount()
    const stopErr = pollWhenVisible(loadErrorCount, 60000, { immediate: false })
    return () => stopErr()
  }, [loadErrorCount, userRole])
  async function relaunchParsing() {
    setReparsing(true)
    try {
      for (let i = 0; i < 15; i++) {
        const res = await fetch('/api/missions/reprocess', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        const txt = await res.text()
        let j: any = {}; try { j = JSON.parse(txt) } catch { break }
        if (!res.ok || !j.more) break
      }
    } catch { /* ignore */ }
    finally { setReparsing(false); loadErrorCount(); load() }
  }
  const [modeLoading,    setModeLoading]    = useState(false)
  const [myOffline,      setMyOffline]      = useState<boolean | null>(null)
  const [presenceLoading, setPresenceLoading] = useState(false)
  const viewMode: ViewMode = 'list'
  // Nouvelle liste compacte (Olivier 07/09/2026) : mêmes données, filtres et
  // boutons que le tableau, présentation en lignes. Superadmin seulement pour
  // l'instant (test), on l'ouvrira aux autres si nécessaire.
  const [compactList, setCompactList] = useState<boolean>(false)
  // Olivier 07/09/2026 : la nouvelle liste est l'affichage PAR DÉFAUT pour ceux
  // qui ont la vue dossier ; le bouton sert à repasser à l'ancien tableau.
  useEffect(() => {
    if (!dossierView) return
    try { setCompactList(localStorage.getItem('vd_dispatch_compact') !== 'off') } catch { setCompactList(true) }
  }, [dossierView])
  const toggleCompact = () => { const v = !compactList; setCompactList(v); try { localStorage.setItem('vd_dispatch_compact', v ? 'on' : 'off') } catch {} }
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [driversOpen, setDriversOpen] = useState(false)
  // Simple clic = déplier / replier la ligne ; double clic = le dossier complet
  // dans un nouvel onglet (Olivier 07/09). Le simple clic attend 220 ms pour
  // laisser sa chance au double.
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onRowClick = (id: string) => {
    if (clickTimer.current) clearTimeout(clickTimer.current)
    clickTimer.current = setTimeout(() => { setExpandedId(prev => prev === id ? null : id); clickTimer.current = null }, 220)
  }
  const onRowDblClick = (href: string) => {
    if (clickTimer.current) { clearTimeout(clickTimer.current); clickTimer.current = null }
    try { window.open(href, '_blank', 'noopener') } catch { router.push(href) }
  }
  const [driverStatuses, setDriverStatuses] = useState<DriverStatus[]>([])
  const [sortMode,       setSortMode]       = useState<SortMode>('intervention_date')

  // Charge la préférence de vue + tri sauvegardées
  useEffect(() => {
    try {
      const sortSaved = localStorage.getItem('dispatch-sort-mode')
      if (sortSaved === 'received_at') setSortMode('received_at')
    } catch { /* SSR / private browsing */ }
  }, [])

  const handleSortChange = (mode: SortMode) => {
    setSortMode(mode)
    try { localStorage.setItem('dispatch-sort-mode', mode) } catch { /* ignore */ }
  }

  // ── Refs : permettent à la souscription realtime + au polling d'appeler
  // TOUJOURS la dernière version de load() et de lire l'onglet/filtre courant,
  // SANS se ré-abonner à chaque changement (source de la course de refresh
  // "nouveau → ancien → nouveau"). Olivier 2026-06-18.
  const activeTabRef      = useRef(activeTab)
  const relZoneRef        = useRef(relZone)
  const sourceFilterRef   = useRef(sourceFilter)
  const searchRef         = useRef(search)
  const modalOpenCountRef = useRef(modalOpenCount)
  useEffect(() => { activeTabRef.current = activeTab },            [activeTab])
  useEffect(() => { relZoneRef.current = relZone },               [relZone])
  useEffect(() => { sourceFilterRef.current = sourceFilter },      [sourceFilter])
  useEffect(() => { searchRef.current = search },                  [search])
  useEffect(() => { modalOpenCountRef.current = modalOpenCount },  [modalOpenCount])

  // ── Chargement missions + statuts chauffeurs ──────────────────────────────

  // Olivier 2026-05-28 : load() accepte un flag `silent` pour distinguer le
  // chargement initial (skeleton visible) du rafraichissement de fond
  // (realtime + polling : pas de flash, juste un indicateur "live" subtil).
  // Cela permet la propagation temps reel sur tous les ecrans connectes sans
  // le re-render perceptible (skeleton -> contenu) qui flashait l interface.
  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    const silent = opts.silent === true
    // Onglet/filtres demandés au moment de l'appel. Si l'utilisateur change
    // d'onglet pendant que la requête est en vol (ou qu'un refresh realtime/poll
    // déclenché par l'ANCIENNE souscription se termine après), on jette la
    // réponse périmée pour ne pas réafficher l'ancien contenu par-dessus le
    // nouveau. Olivier 2026-06-18 (fix "nouveau → ancien → nouveau").
    const reqTab     = activeTab
    const reqSource  = sourceFilter
    const reqSearch  = search
    const reqRelZone = relZone
    if (silent) setLiveSyncing(true)
    else setLoading(true)
    try {
      const params = new URLSearchParams({ status: reqTab, sort: sortMode })
      if (reqSource) params.set('source', reqSource)
      if (reqSearch) params.set('q', reqSearch)
      if (reqTab === 'parked') params.set('relZone', reqRelZone)

      const requests: Promise<Response>[] = [
        fetch(`/api/missions/list?${params}`),
        fetch('/api/users/driver-status'),
      ]

      const responses = await Promise.all(requests)
      const mData = await responses[0].json()
      const sData = await responses[1].json()

      // Garde anti-périmé : la requête ne correspond plus à l'état courant.
      const stale = reqTab     !== activeTabRef.current
                 || reqSource  !== sourceFilterRef.current
                 || reqSearch  !== searchRef.current
                 || reqRelZone !== relZoneRef.current
      if (stale) return

      setMissions(mData.missions  || [])
      setCounters(mData.counters  || { new: 0, dispatching: 0, assigned: 0, in_progress: 0, parked: 0, completed: 0, rdv: 0, errors: 0, vhu: 0, huissier: 0 })
      if (mData.relZoneCounts) setRelZoneCounts(mData.relZoneCounts)
      setDriverStatuses(sData.drivers || [])

    } catch (e) {
      console.error(e)
    } finally {
      if (silent) setLiveSyncing(false)
      else setLoading(false)
    }
  }, [activeTab, relZone, sourceFilter, search, viewMode, sortMode])

  useEffect(() => { load() }, [load])

  // Onglet À Relivrer : géocodage CÔTÉ NAVIGATEUR des adresses de relivraison
  // manquantes (l'API Geocoding serveur n'est pas activée — seule la clé Maps
  // navigateur fonctionne, via Places). On persiste redelivery_lat/lng en base
  // puis on recharge → le serveur renvoie la liste triée par tournée.
  const geocodingRef   = useRef(false)
  const geocodeTriedRef = useRef<Set<string>>(new Set()) // ids déjà tentés (évite les boucles sur adresses non géocodables)
  useEffect(() => {
    if (activeTab !== 'parked') return
    const gmKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''
    if (!gmKey) return
    const toGeo = missions.filter(m =>
      m.redelivery_address &&
      (m.redelivery_lat == null || m.redelivery_lng == null) &&
      !geocodeTriedRef.current.has(m.id))
    if (toGeo.length === 0 || geocodingRef.current) return
    geocodingRef.current = true
    ;(async () => {
      let any = false
      for (const m of toGeo) {
        geocodeTriedRef.current.add(m.id)
        try {
          const r = await verifyAddressViaPlaces(m.redelivery_address as string, gmKey)
          if (r) {
            await fetch(`/api/missions/${m.id}`, {
              method:  'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body:    JSON.stringify({ redelivery_lat: r.lat, redelivery_lng: r.lng }),
            })
            any = true
          }
        } catch { /* best effort */ }
      }
      geocodingRef.current = false
      if (any) loadRef.current?.({ silent: true }) // recharge → tri serveur sur coords fraîches
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missions, activeTab])

  // loadRef pointe toujours sur la dernière version de load() (avec le bon
  // onglet/filtre). Les effets realtime/polling l'appellent via ce ref pour ne
  // PAS se ré-abonner à chaque changement d'onglet.
  const loadRef = useRef(load)
  useEffect(() => { loadRef.current = load }, [load])

  // ── Realtime : nouvelle mission ou changement de statut ──────────────────
  // Chaque INSERT/UPDATE/DELETE sur incoming_missions déclenche un reload
  // SILENCIEUX. Olivier 2026-06-18 : on s'abonne UNE SEULE FOIS (deps []), et on
  // appelle loadRef.current pour toujours viser le bon onglet. Avant, l'effet se
  // ré-abonnait à chaque changement d'onglet/filtre → pendant la bascule, un
  // event reçu sur l'ancienne souscription rechargeait l'ANCIEN onglet et
  // l'écrasait par-dessus le nouveau (clignotement "nouveau → ancien → nouveau").
  // Petit debounce : coalescer les rafales d'events en un seul reload.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const channel = sb.channel('dispatch-missions')
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'incoming_missions' },
        () => {
          if (modalOpenCountRef.current !== 0) return
          if (timer) clearTimeout(timer)
          timer = setTimeout(() => loadRef.current({ silent: true }), 400)
        }
      )
      .subscribe()
    return () => { if (timer) clearTimeout(timer); sb.removeChannel(channel) }
  }, [])

  // ── Polling 20s : filet de securite si un event realtime est rate. ────────
  useEffect(() => {
    const stop = pollWhenVisible(() => {
      if (modalOpenCountRef.current === 0) loadRef.current({ silent: true })
    }, 20_000, { immediate: false })
    return () => stop()
  }, [])

  // ── Tick 60s : recalcule les delais des cards (couleur urgence + label) ──
  // Sans ça, une mission passe de vert à jaune seulement quand le polling
  // refresh — pas idéal car le label "5min" reste affiché jusqu'au prochain poll.
  useEffect(() => {
    const id = setInterval(() => setNowTick(t => t + 1), 60_000)
    return () => clearInterval(id)
  }, [])

  // Charge le dispatch mode
  useEffect(() => {
    fetch('/api/missions/dispatch-mode')
      .then(r => r.json())
      .then(d => { if (d.mode) setDispatchMode(d.mode) })
      .catch(() => {})
    fetch('/api/users/presence')
      .then(r => r.json())
      .then(d => setMyOffline(!!d.offline))
      .catch(() => {})
  }, [])

  // Statut de présence perso : En ligne ↔ Hors ligne. Hors ligne = plus de
  // notifs opérationnelles + pas « vert » au dispatch. Olivier 2026-08-09.
  const togglePresence = async () => {
    if (myOffline == null) return
    const next = !myOffline
    setPresenceLoading(true)
    try {
      const res = await fetch('/api/users/presence', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offline: next }),
      })
      if (!res.ok) { const d = await res.json().catch(() => ({})); alert(`Échec statut : ${d?.error || `HTTP ${res.status}`}`); return }
      setMyOffline(next)
    } catch (e: any) {
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    } finally { setPresenceLoading(false) }
  }

  const toggleMode = async () => {
    const newMode = dispatchMode === 'manual' ? 'auto' : 'manual'
    setModeLoading(true)
    try {
      // Olivier 2026-06-03 (audit W3) : check res.ok. Avant setDispatchMode
      // s executait MEME SI le POST avait foire -> state UI desync avec BDD,
      // user croyait avoir bascule en Auto alors qu on etait toujours Manuel.
      const res = await fetch('/api/missions/dispatch-mode', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: newMode }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        alert(`Échec du changement de mode de dispatch : ${data?.error || `HTTP ${res.status}`}`)
        return
      }
      setDispatchMode(newMode)
    } catch (e: any) {
      console.error('[DispatchClient] toggleMode reseau:', e?.message)
      alert(`Erreur réseau : ${e?.message || 'connexion impossible'}`)
    } finally { setModeLoading(false) }
  }

  // ── Filtrage client-side ──────────────────────────────────────────────────

  // Olivier 2026-06-03 : recherche elargie marque/modele + plaque normalisee.
  // Plaque comparee SANS tirets/espaces dans les 2 sens pour matcher "1ABC123"
  // qu on tape "1-ABC-123" ou inversement.
  const normPlate = (s: string) => s.replace(/[-.\s]/g, '').toLowerCase()
  // Téléphone : on ne garde que les chiffres et on retire l'indicatif/0 de tête
  // (+32 497…, 0497…, 497… deviennent tous "497…") pour matcher quelle que
  // soit la forme saisie. Olivier 2026-06-16.
  const normPhone = (s: string) => s.replace(/\D/g, '').replace(/^(0032|32|0)/, '')
  const filtered = missions.filter(m => {
    if (!search) return true
    const q      = search.toLowerCase()
    const qPlate = normPlate(search)
    const qPhone = normPhone(search)
    const plate  = m.vehicle_plate ? normPlate(m.vehicle_plate) : ''
    const phones = [m.client_phone, (m as any).assisted_phone]
      .filter(Boolean).map(p => normPhone(String(p)))
    return (
      m.client_name?.toLowerCase().includes(q)        ||
      m.external_id?.toLowerCase().includes(q)        ||
      m.mission_number?.toString().includes(q)        ||
      m.dossier_number?.toLowerCase().includes(q)     ||
      m.vehicle_brand?.toLowerCase().includes(q)      ||
      m.vehicle_model?.toLowerCase().includes(q)      ||
      m.incident_address?.toLowerCase().includes(q)   ||
      (plate && plate.includes(qPlate))               ||
      (qPhone.length >= 3 && phones.some(p => p.includes(qPhone)))
    )
  })

  // Onglet « En attente » : on sépare les commandes à valider (new) des missions
  // déjà validées en attente d'assignation (dispatching), avec un bandeau.
  const isDispatchTab = activeTab === 'dispatching'
  // Un RDV = intervention planifiée à +30 min (même règle que le badge 📅 RDV).
  // Dans « En attente », on les pousse TOUT EN BAS de la liste (tri stable).
  // Olivier 2026-08-09.
  const isRdv   = (m: Mission) => !!m.intervention_date && new Date(m.intervention_date).getTime() > Date.now() + 30 * 60 * 1000
  const rdvLast = (items: Mission[]) => [...items].sort((a, b) => Number(isRdv(a)) - Number(isRdv(b)))
  // Relivraisons en attente du paiement du client (08/12/2026) : encadré à part au-dessus de la liste, jamais à attribuer.
  const attentePaiement = isDispatchTab ? filtered.filter(m => !!(m as any).attente_paiement_at) : []
  const aTraiter        = isDispatchTab ? filtered.filter(m => !(m as any).attente_paiement_at) : filtered
  const newToValidate = isDispatchTab ? aTraiter.filter(m => m.status === 'new')  : []
  const restWaiting   = isDispatchTab ? rdvLast(aTraiter.filter(m => m.status !== 'new')) : aTraiter
  const missionGroups: { key: string; header: string | null; tone: 'validate' | 'wait' | null; items: Mission[] }[] =
    (isDispatchTab && newToValidate.length > 0)
      ? [
          { key: 'validate', header: '🆕 À valider',                 tone: 'validate', items: newToValidate },
          { key: 'wait',     header: "En attente d'assignation",     tone: 'wait',     items: restWaiting },
        ].filter(g => g.items.length > 0) as any
      : [{ key: 'all', header: null, tone: null, items: isDispatchTab ? rdvLast(aTraiter) : aTraiter }]

  const bandClass = (tone: 'validate' | 'wait' | null) =>
    tone === 'validate'
      ? 'bg-green-500/10 text-green-700 dark:text-green-300 border-green-500/30'
      : tone === 'wait'
        // « En attente d'assignation » mis en évidence (accent bleu = à assigner).
        ? 'bg-blue-500/15 text-blue-800 dark:text-blue-200 border-blue-500/40'
        : 'bg-surface-2 text-ink-secondary border'

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <AppShell
      title="Dispatch"
      userName={userName}
      userEmail={userEmail}
      userId={userId}
      userRole={userRole}
      userModules={userModules}
      headerExtra={
        // Olivier 2026-06-18 : indicateur Sync/Live déplacé dans le header,
        // près de la bouée d'aide (au lieu du bandeau de contrôle).
        <div className="flex justify-end">
          <div
            className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[10px] uppercase tracking-wider transition-opacity ${
              liveSyncing
                ? 'bg-emerald-50 border-emerald-300 text-emerald-700 opacity-100'
                : 'bg-surface border text-ink-faint opacity-70'
            }`}
            title={liveSyncing ? 'Mise à jour en cours…' : 'Synchronisation temps réel active'}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${liveSyncing ? 'bg-emerald-500 animate-pulse' : 'bg-emerald-400'}`}></span>
            <span className="hidden sm:inline">{liveSyncing ? 'Sync…' : 'Live'}</span>
          </div>
        </div>
      }
    >
      {/* ── Barre de contrôle ──────────────────────────────────────────────
          backdrop-blur pour fondre avec l'ambient background.
          Burger mobile et h1 "Dispatch" gérés par AppShell. */}
      <div className="bg-surface/85 backdrop-blur-md border-b px-3 lg:px-6 py-3 lg:py-4 sticky top-0 z-20">
        <div className="flex items-center gap-2 lg:gap-3 flex-wrap">

            <input
              type="text"
              placeholder="Recherche…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="flex-1 min-w-[120px] lg:min-w-[180px] max-w-xs bg-surface border border rounded-xl px-3 py-2 text-ink text-sm focus:outline-none focus:border-brand placeholder:text-ink-faint"
            />
            {/* Note : le badge "Derogation a valider" global vit dans AppShell
                (composant DispatchAlertBadge) → visible depuis n importe quelle
                page, pas seulement /dispatch. */}

            <select
              value={sourceFilter}
              onChange={e => setSourceFilter(e.target.value)}
              className="hidden sm:block bg-surface border border rounded-xl px-3 py-2 text-ink text-sm focus:outline-none focus:border-brand"
            >
              <option value="">Toutes sources</option>
              {sources.map(s => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </select>

            <button onClick={() => load()}
              className="hidden sm:block p-2 bg-surface border border rounded-xl text-ink-secondary hover:text-ink transition"
              title="Actualiser">
              ↻
            </button>

            {dossierView && (
              <button onClick={toggleCompact} title={compactList ? 'Repasser à l’ancien affichage' : 'Revenir au nouvel affichage'}
                className="px-3 py-2 bg-surface border rounded-xl text-ink-secondary hover:text-ink text-sm font-medium transition whitespace-nowrap">
                {compactList ? '▤ Ancien affichage' : '✨ Nouvel affichage'}
              </button>
            )}
            {/* Dispatcher de garde — badge cliquable pour cibler les escalades auto-dispatch */}
            <DispatcherOnDutyBadge userRole={userRole} />

            {/* Boutons d'import — masqués sur téléphone dans le nouvel affichage
                (Olivier 07/09/2026 : « on peut masquer les boutons d'import »). */}
            <div className={compactList ? 'hidden lg:contents' : 'contents'}>
            {/* Import VAB — bouton dedie (orange ambre pour signal action externe) */}
            <VabImportButton onImportDone={() => load()} />

            {/* Import Touring COMEX — superadmin only pendant la phase de validation
                (l'import lit COMEX + crée les fiches, ne mute rien côté Touring). */}
            {userRole === 'superadmin' && <TouringImportButton onImportDone={() => load()} />}

            {/* Import AXA go&assist — superadmin only pendant la validation
                (poll lecture seule → crée les fiches ; n'affecte rien côté AXA). */}
            {userRole === 'superadmin' && <AxaImportButton onImportDone={() => load()} />}
            </div>

            {/* Appel police (Olivier 18/11/2026) : adresse + chauffeur, le chauffeur complète sur place. */}
            <AppelPoliceBouton className="flex items-center justify-center min-h-[40px] px-3 lg:px-4 rounded-xl bg-red-700 text-white text-sm font-bold flex-shrink-0" />

            {/* Nouvelle mission — icône seule sur mobile, label sur desktop */}
            <Link href="/dispatch/new"
              title="Nouvelle mission"
              className="flex items-center justify-center gap-2 w-10 h-10 lg:w-auto lg:h-auto lg:px-4 lg:py-2 bg-brand hover:bg-brand-dark text-ink rounded-xl text-sm font-medium transition flex-shrink-0">
              <span className="text-lg lg:hidden">+</span>
              <span className="hidden lg:inline">+ Nouvelle mission</span>
            </Link>

            {/* Statut de présence perso : En ligne / Hors ligne. Hors ligne =
                plus de notifs opérationnelles (et pas « vert » au dispatch). */}
            <button
              onClick={togglePresence}
              disabled={presenceLoading || myOffline == null}
              title={myOffline
                ? 'Tu es HORS LIGNE : tu ne reçois plus les notifications opérationnelles. Clique pour repasser En ligne.'
                : 'Tu es EN LIGNE : tu reçois les notifications opérationnelles. Clique pour passer Hors ligne.'}
              className={`flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium border transition flex-shrink-0 disabled:opacity-50 ${
                myOffline
                  ? 'bg-ink/5 border-app text-ink-muted'
                  : 'bg-green-500/10 border-green-500/40 text-green-600'
              }`}>
              <span className={`w-2 h-2 rounded-full ${myOffline ? 'bg-ink-faint' : 'bg-green-500'}`} />
              <span className="hidden sm:inline">{myOffline == null ? '…' : myOffline ? 'Hors ligne' : 'En ligne'}</span>
            </button>

            {/* Switch Manuel / Auto — masqué sur mobile */}
            <div className="hidden md:flex items-center gap-2 bg-surface border border rounded-xl px-3 py-2"
              title={dispatchMode === 'auto'
                ? 'Mode Auto activé : le système réceptionne et assigne les missions automatiquement (utile la nuit, selon les chauffeurs en garde).'
                : 'Mode Manuel : toutes les nouvelles missions doivent être confirmées et assignées manuellement par un dispatcher.'}>
              <span className="text-ink-muted text-xs">Dispatch</span>
              <button
                onClick={toggleMode}
                disabled={modeLoading}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                  dispatchMode === 'auto' ? 'bg-brand' : 'bg-surface-hover'
                }`}>
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  dispatchMode === 'auto' ? 'translate-x-6' : 'translate-x-1'
                }`} />
              </button>
              <span className={`text-xs font-medium ${dispatchMode === 'auto' ? 'text-brand' : 'text-ink-secondary'}`}>
                {dispatchMode === 'auto' ? 'Auto' : 'Manuel'}
              </span>
              <span className="text-ink-faint text-xs cursor-help">ⓘ</span>
            </div>
          </div>
          {dispatchMode === 'auto' && (
            <div className="mt-3 px-4 py-2 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-300 text-xs flex items-center gap-2">
              ⚙️ <span><strong>Mode Auto activé</strong> — le système gère réception et assignation. Supervision uniquement.</span>
            </div>
          )}

          {/* Toggle de tri — segmented control discret (paramètre d'affichage,
              à différencier visuellement des KPI tabs statut qui sont des filtres).
              Sur l'onglet À Relivrer, le tri est forcé par proximité (tournée) :
              on remplace le toggle date par un badge explicatif. */}
          <div className="mt-4">
            {activeTab === 'parked' ? (
              <div className="space-y-2">
                {/* Toggle sous-parc de relivraison — encadré dédié bien visible :
                    K (relivraison) / K1 (en attente d'adresse), avec compteurs. */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-ink-muted text-xs font-semibold uppercase tracking-wide">Sous-parc :</span>
                  <div className="inline-flex rounded-xl border-2 border-strong overflow-hidden shadow-sm">
                    <button
                      type="button"
                      onClick={() => setRelZone('K')}
                      className={`px-4 py-2 text-sm font-bold transition inline-flex items-center gap-2 ${
                        relZone === 'K' ? 'bg-blue-600 text-white' : 'bg-surface text-ink-muted hover:bg-surface-hover'
                      }`}
                    >
                      🔁 Relivraison
                      <span className={`px-1.5 py-0.5 rounded-full text-xs ${relZone === 'K' ? 'bg-white/25' : 'bg-surface-2 text-ink-secondary'}`}>{relZoneCounts.K}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRelZone('K1')}
                      className={`px-4 py-2 text-sm font-bold transition inline-flex items-center gap-2 border-l-2 border-strong ${
                        relZone === 'K1' ? 'bg-amber-500 text-white' : 'bg-surface text-ink-muted hover:bg-surface-hover'
                      }`}
                    >
                      ⏳ En attente d&apos;adresse
                      <span className={`px-1.5 py-0.5 rounded-full text-xs ${relZone === 'K1' ? 'bg-white/25' : 'bg-amber-500/15 text-amber-600'}`}>{relZoneCounts.K1}</span>
                    </button>
                  </div>
                </div>
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-1.5 inline-flex items-center gap-2 text-emerald-300 text-sm font-medium">
                  🗺️ <span>Tri par tournée — adresses de relivraison proches regroupées</span>
                </div>
              </div>
            ) : (
              <div className="bg-surface-2 border rounded-lg p-1 inline-flex gap-1">
                <button
                  type="button"
                  onClick={() => handleSortChange('intervention_date')}
                  className={`px-3 py-1.5 text-sm font-medium rounded-md transition ${
                    sortMode === 'intervention_date'
                      ? 'bg-surface text-ink shadow-sm'
                      : 'text-ink-muted hover:text-ink hover:bg-surface-hover'
                  }`}
                >
                  Date intervention
                </button>
                <button
                  type="button"
                  onClick={() => handleSortChange('received_at')}
                  className={`px-3 py-1.5 text-sm font-medium rounded-md transition ${
                    sortMode === 'received_at'
                      ? 'bg-surface text-ink shadow-sm'
                      : 'text-ink-muted hover:text-ink hover:bg-surface-hover'
                  }`}
                >
                  Date réception
                </button>
              </div>
            )}
          </div>

          {/* Onglets — version mobile (select) + desktop (tabs flex).
              Sur mobile, on remplace les tabs scrollables par un select clair
              qui affiche tous les statuts + leurs compteurs d'un coup. */}
          <div className="mt-3 md:hidden">
            <select
              value={activeTab}
              onChange={e => setActiveTab(e.target.value)}
              className="w-full bg-surface-2 border rounded-xl px-3 py-2.5 text-ink text-sm font-medium focus:outline-none focus:border-brand"
            >
              {TABS.map(tab => {
                const count = tab.countKey ? counters[tab.countKey] : null
                return (
                  <option key={tab.key} value={tab.key}>
                    {tab.label}{count !== null && count > 0 ? ` (${count})` : ''}
                  </option>
                )
              })}
            </select>
          </div>
          <div className="hidden md:flex gap-1 mt-3 overflow-x-auto">
            {TABS.map(tab => {
              const count  = tab.countKey ? counters[tab.countKey] : null
              const active = activeTab === tab.key
              const isUrgent = tab.key === 'new' && count !== null && count > 0
              return (
                <button key={tab.key} onClick={() => setActiveTab(tab.key)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition ${
                    active
                      ? (isUrgent ? 'bg-red-600 text-white shadow-lg shadow-red-600/30' : 'bg-brand text-white')
                      : isUrgent
                        ? 'bg-red-600/15 text-red-300 hover:bg-red-600/25 border border-red-600/40'
                        : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'
                  }`}>
                  {isUrgent && !active && <span className="animate-pulse">●</span>}
                  {tab.label}
                  {count !== null && count > 0 && (
                    <span className={`text-xs px-1.5 py-0.5 rounded-full font-bold ${
                      active
                        ? 'bg-white/20 text-white'
                        : isUrgent
                          ? 'bg-red-500 text-white'
                          : 'bg-surface-hover text-ink-secondary'
                    }`}>{count}</span>
                  )}
                </button>
              )
            })}
          </div>
        </div>

        {/* ── Bandeau discret : mission(s) récente(s) à vérifier ──────────
            Réservé au superadmin (diagnostic). Olivier 2026-06-18. */}
        {userRole === 'superadmin' && errorCount > 0 && (
          <div className="px-3 lg:px-8 pt-3">
            <div className="flex items-center justify-between gap-3 flex-wrap bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5">
              <p className="text-amber-900 text-sm">
                {errorCount === 1
                  ? 'Une mission n’a pas pu être traitée automatiquement.'
                  : `${errorCount} missions n’ont pas pu être traitées automatiquement.`}
                <span className="text-amber-700"> Vérification automatique en cours.</span>
              </p>
              <button
                onClick={relaunchParsing}
                disabled={reparsing}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold disabled:opacity-50 whitespace-nowrap">
                {reparsing ? '⏳ Vérification…' : 'Vérifier maintenant'}
              </button>
            </div>
          </div>
        )}

        {/* ── Panel statut chauffeurs ──────────────────────────────────── */}
        {/* Chauffeurs : replié par défaut sur téléphone dans le nouvel affichage
            (Olivier 07/09/2026 : « masquer la liste des chauffeurs… ou du moins les replier »). */}
        {compactList && (
          <button onClick={() => setDriversOpen(v => !v)} className="lg:hidden mx-3 mt-2 px-3 py-2 bg-surface border rounded-xl text-ink-secondary text-sm font-medium text-left flex items-center justify-between">
            <span>👥 Chauffeurs <span className="text-ink-muted">· {driverStatuses.filter(d => d.status !== 'hors_service').length} en service</span></span>
            <span>{driversOpen ? '▾' : '▸'}</span>
          </button>
        )}
        <div className={compactList && !driversOpen ? 'hidden lg:block' : ''}>
          <DriverStatusPanel statuses={driverStatuses} onRefresh={load} userRole={userRole} />
        </div>

        {/* ── Contenu wrappe d'un ambient background ────────────────── */}
        <AmbientBackground>
        <main className="flex-1 overflow-y-auto overflow-x-hidden px-3 lg:px-6 py-4 lg:py-6 ambient-fade-up">
          <div className="mb-3"><AppelsPoliceEnCours /></div>
          {!loading && <RelAttentePaiement items={attentePaiement as any} onDone={load} />}
          {loading ? (
            <div className="flex items-center justify-center h-64 text-ink-muted">Chargement…</div>
          ) : aTraiter.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 text-ink-muted">
              <p className="text-4xl mb-4">📋</p>
              <p>Aucune mission dans cette catégorie</p>
            </div>
          ) : (

            /* ── VUE LISTE ──────────────────────────────────────── */
            <>
              {/* Mobile : nouvelle liste (Olivier + pilotes, 07/09/2026 — maquette
                  validée : même contenu que le desktop empilé, 1 toucher = vue 2,
                  « Dossier complet » remplace le double clic, pas de photos). */}
              {compactList && (
                <div className="lg:hidden space-y-3">
                  {missionGroups.map(g => (
                    <div key={g.key} className="space-y-2">
                      {g.header && (
                        <div className={`px-3 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center gap-2 ${bandClass(g.tone)}`}>
                          {g.header} <span className="opacity-70">({g.items.length})</span>
                        </div>
                      )}
                      {g.items.map(m => (
                        <MobileRow key={m.id} m={m} activeTab={activeTab} drivers={drivers} driverStatuses={driverStatuses} sources={sources}
                          onRefresh={load} onModalChange={onModalChange} userRole={userRole} userModules={userModules} dossierView={dossierView}
                          expanded={expandedId === m.id} onToggle={() => setExpandedId(expandedId === m.id ? null : m.id)} />
                      ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Mobile : cards (la table ne tient pas) */}
              {!compactList && (
              <div className="lg:hidden space-y-4">
                {missionGroups.map(g => (
                  <div key={g.key}>
                    {g.header && (
                      <div className={`mb-2 px-3 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center gap-2 ${bandClass(g.tone)}`}>
                        {g.header} <span className="opacity-70">({g.items.length})</span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {g.items.map(m => (
                        <MissionCard
                          key={m.id}
                          mission={m}
                          drivers={drivers}
                          driverStatuses={driverStatuses}
                          sources={sources}
                          onRefresh={load}
                          onModalChange={onModalChange}
                          userRole={userRole}
                          userModules={userModules}
                          dossierView={dossierView}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              )}

              {/* Desktop : nouvelle liste compacte (superadmin, test) */}
              {compactList && (
                <div className="hidden lg:block space-y-2">
                  <div className={`grid ${activeTab === 'parked' ? 'grid-cols-[150px_56px_140px_minmax(0,1.5fr)_minmax(0,1fr)_230px]' : 'grid-cols-[150px_56px_140px_minmax(0,1.5fr)_minmax(0,1fr)_430px]'} gap-3 px-4 py-1.5 text-[11px] uppercase tracking-wide text-ink-muted font-medium`}>
                    <div>Dossier</div><div>Type</div><div>Véhicule</div><div>Intervention → destination</div><div>Client</div><div>{activeTab === 'parked' ? 'Parc' : 'Chauffeur / actions'}</div>
                  </div>
                  {missionGroups.map(g => (
                    <div key={g.key} className="bg-surface border rounded-2xl overflow-hidden">
                      {g.header && (
                        <div className={`px-4 py-2 text-xs font-bold border-b ${bandClass(g.tone)}`}>{g.header} <span className="opacity-70">({g.items.length})</span></div>
                      )}
                      {g.items.map(m => {
                        const delai   = getDelai(m.intervention_date, m.status)
                        const srcInfo = { label: getSourceLabel(m.source, sources), color: getSourceColor(m.source, sources) }
                        const showDelai = delai.urgency !== 'muted' && activeTab !== 'parked'
                        const isGarage  = !!m.requested_by_garage_id
                        const typeLbl   = getTypeLabel(m)
                        const { kind, cls: kindCls } = getMissionKind(m)
                        const href = dossierView ? `/dispatch/dossier/${m.id}` : `/dispatch/${m.id}`
                        return (
                          <div key={m.id} className={`border-t first:border-t-0 ${expandedId === m.id ? 'ring-1 ring-brand/40' : ''}`}>
                          <div onClick={() => onRowClick(m.id)} onDoubleClick={() => onRowDblClick(href)} title="Clic : déplier · double clic : dossier complet dans un nouvel onglet"
                            className={`grid ${activeTab === 'parked' ? 'grid-cols-[150px_56px_140px_minmax(0,1.5fr)_minmax(0,1fr)_230px]' : 'grid-cols-[150px_56px_140px_minmax(0,1.5fr)_minmax(0,1fr)_430px]'} gap-3 items-center px-4 py-2.5 cursor-pointer transition ${
                              expandedId === m.id ? 'bg-brand/5' : isGarage ? 'bg-amber-500/10 hover:bg-amber-500/20' : delai.urgency === 'critical' ? 'bg-red-500/5 hover:bg-surface-2' : 'hover:bg-surface-2'}`}>
                            <div className="min-w-0">
                              <p className="text-ink font-bold font-mono text-xs">{m.mission_number != null ? `#${m.mission_number}` : (m.dossier_number || m.external_id)}</p>
                              {(m.dossier_number || (m.mission_number != null && m.external_id)) && <p className="text-ink-secondary font-mono text-[11px] truncate" title={m.dossier_number || m.external_id}>{m.dossier_number || m.external_id}</p>}
                              <p className="mt-0.5"><span className={`px-1.5 py-0.5 rounded text-[10.5px] font-bold text-white ${srcInfo.color}`}>{srcInfo.label}</span>{m.source === 'touring' && <span className={`ml-1 px-1 py-0.5 rounded text-[10px] font-bold ${m.source_format === 'comex' ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-800'}`}>{m.source_format === 'comex' ? 'COMEX' : 'Mail'}</span>}</p>
                            </div>
                            <div className="flex flex-col items-start gap-1"><span className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold text-white tracking-wide ${kindCls}`} title={typeLbl}>{kind}</span>{(m as any).hors_rayon_km ? <span title={libelleHorsRayon((m as any).hors_rayon_km)} aria-label={libelleHorsRayon((m as any).hors_rayon_km)} className="ml-1 text-[12px] leading-none opacity-60 cursor-help">🪪</span> : null}{activeTab === 'parked' && <RollableMini v={m.is_rollable} />}</div>
                            <div className="min-w-0"><p className="text-ink font-bold font-mono text-xs">{m.vehicle_plate || '—'}</p><p className="text-ink-secondary text-[11.5px] truncate">{[m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ') || '—'}</p></div>
                            <div className="min-w-0 text-xs">
                              <p className="text-ink font-medium break-words">{m.incident_address || '—'}{m.incident_city ? <span className="text-ink-muted"> · {m.incident_city}</span> : null}</p>
                              <p className="text-ink-secondary break-words">
                                {activeTab === 'parked' ? (m.redelivery_address ? `↪ relivraison : ${m.redelivery_address}` : '↪ relivraison : adresse à définir')
                                  : (m.destination_name || m.destination_address) ? `→ ${[m.destination_name, m.destination_address].filter(Boolean).join(' · ')}`
                                  : kind === 'DSP' ? 'sur place' : kind === 'REM' || kind === 'TRP' ? '→ destination à définir' : ''}
                              </p>
                              {m.vehicule_deja_en_parc && m.status === 'new' && (
                                <Link href={`/dispatch/${m.vehicule_deja_en_parc.mission_id}`} onClick={e => e.stopPropagation()} className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10.5px] font-semibold">⚠ déjà en parc — doublon ? #{m.vehicule_deja_en_parc.mission_number}</Link>
                              )}
                              {m.warnings && m.warnings.length > 0 && <p className="text-red-600 text-[11px] font-semibold truncate" title={m.warnings.join(' · ')}>⚠ {m.warnings[0]}{m.warnings.length > 1 ? ` (+${m.warnings.length - 1})` : ''}</p>}
                            </div>
                            <div className="min-w-0 text-xs">
                              <p className="text-ink truncate">{m.client_name || '—'}</p>
                              {m.client_phone && <a href={`tel:${m.client_phone}`} onClick={e => e.stopPropagation()} className="text-ink-secondary hover:text-brand">{m.client_phone}</a>}
                              {showDelai && <p className="mt-0.5"><span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium ${delai.bgColor} ${delai.color} ${delai.pulse ? 'animate-pulse' : ''}`}>{delai.label}</span></p>}
                            </div>
                            <div onClick={e => e.stopPropagation()} className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {activeTab !== 'parked'
                                  ? <AssignAction mission={m} drivers={drivers} driverStatuses={driverStatuses} onRefresh={load} onModalChange={onModalChange} userRole={userRole} userModules={userModules} />
                                  : <span className="inline-flex items-center gap-2"><span className="w-8 h-8 rounded-lg bg-amber-500 text-white font-bold font-mono text-sm flex items-center justify-center" title="Zone de parc">{(m as any).parc_zone_key || '?'}</span><span className="text-ink-muted text-[11px]">{(m as any).parked_at ? new Date((m as any).parked_at).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit' }) : ''}</span>{m.status === 'parked' && <RelivrerRowButton mission={m} onRefresh={load} />}</span>}
                                <Link href={href} title="Ouvrir le dossier entier" className="px-3 py-1.5 border border-brand/40 text-brand hover:bg-brand/10 rounded-lg text-xs font-semibold transition inline-block">VOIR</Link>
                              </div>
                              {m.auto_dispatch_status && <p className="mt-1 text-brand text-[11px]"><span className="animate-pulse">⚡</span> {m.auto_dispatch_status}</p>}
                              {m.has_pending_derogation && <p className="mt-1 text-amber-400 text-[11px]"><span className="animate-pulse">🆘</span> Dérogation à valider</p>}
                            </div>
                          </div>
                          {expandedId === m.id && <ExpandedRow missionId={m.id} drivers={drivers} sources={sources} />}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}

              {/* Desktop : table */}
              {!compactList && (
              <div className="hidden lg:block bg-surface border border rounded-2xl overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border text-ink-secondary text-xs uppercase tracking-wide">
                    <th className="px-4 py-3 text-left font-medium">Source</th>
                    {activeTab === 'parked' && <th className="px-2 py-3 text-center font-medium">Roul.</th>}
                    <th className="px-4 py-3 text-left font-medium">Dossier</th>
                    <th className="px-4 py-3 text-left font-medium">Client</th>
                    {activeTab !== 'parked' && <th className="px-4 py-3 text-left font-medium">Délai</th>}
                    <th className="px-4 py-3 text-left font-medium">Type</th>
                    <th className="px-4 py-3 text-left font-medium">Véhicule</th>
                    <th className="px-4 py-3 text-left font-medium">Lieu incident</th>
                    <th className="px-4 py-3 text-left font-medium">{activeTab === 'parked' ? 'Adresse de relivraison' : 'Destination'}</th>
                    {activeTab !== 'parked' && <th className="px-4 py-3 text-left font-medium">Chauffeur</th>}
                    <th className="px-4 py-3 text-left font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222]">
                  {missionGroups.map(g => (
                  <Fragment key={g.key}>
                  {g.header && (
                    <tr>
                      <td colSpan={99} className={`px-4 py-2 text-xs font-bold border-y ${bandClass(g.tone)}`}>
                        {g.header} <span className="opacity-70">({g.items.length})</span>
                      </td>
                    </tr>
                  )}
                  {g.items.map(m => {
                    const delai   = getDelai(m.intervention_date, m.status)
                    const srcInfo = { label: getSourceLabel(m.source, sources), color: getSourceColor(m.source, sources) }
                    const showDelai = delai.urgency !== 'muted'
                    const isGarage  = !!m.requested_by_garage_id
                    return (
                      <tr key={m.id}
                        className={`transition cursor-pointer ${
                          m.paused_at ? 'bg-orange-500/10 hover:bg-orange-500/20 outline outline-2 -outline-offset-2 outline-orange-500'
                          : isGarage ? 'bg-amber-500/10 hover:bg-amber-500/20'
                          : delai.urgency === 'critical' ? 'bg-red-500/5 hover:bg-surface-2'
                          : 'hover:bg-surface-2'
                        }`}
                        onClick={() => router.push(dossierView ? `/dispatch/dossier/${m.id}` : `/dispatch/${m.id}`)}>
                        <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                          <span className={`px-2 py-0.5 rounded text-xs font-bold text-white ${srcInfo.color}`}>
                            {srcInfo.label}
                          </span>
                          {m.source === 'touring' && (
                            <span className={`ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${m.source_format === 'comex' ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-800'}`}
                              title={m.source_format === 'comex' ? 'Importée depuis COMEX' : 'Parsée depuis un email Touring'}>
                              {m.source_format === 'comex' ? '🚗 COMEX' : '📧 Mail'}
                            </span>
                          )}
                        </td>
                        {activeTab === 'parked' && (
                          <td className="px-2 py-3 text-center"><RollableMini v={m.is_rollable} /></td>
                        )}
                        <td className="px-4 py-3">
                          <p className="text-ink font-mono text-xs">{m.mission_number != null ? `#${m.mission_number}` : (m.dossier_number || m.external_id)}</p>
                          {(m.dossier_number || (m.mission_number != null && m.external_id)) && (
                            <p className="text-ink-muted text-xs">{m.dossier_number || m.external_id}</p>
                          )}
                          <PauseBadge m={m} className="mt-1 !py-1 !px-2 max-w-xs" />
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-ink">{m.client_name || '—'}</p>
                          {m.client_phone && (
                            <a href={`tel:${m.client_phone}`} onClick={e => e.stopPropagation()}
                              className="text-ink-secondary text-xs hover:text-brand">{m.client_phone}</a>
                          )}
                        </td>
                        {activeTab !== 'parked' && (
                          <td className="px-4 py-3">
                            {showDelai ? (
                              <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${delai.bgColor} ${delai.color} ${delai.pulse ? 'animate-pulse' : ''}`}>
                                {delai.label}
                              </span>
                            ) : (
                              <span className="text-ink-faint text-xs">—</span>
                            )}
                          </td>
                        )}
                        <td className="px-4 py-3 text-ink-secondary text-xs">
                          {getTypeLabel(m)}
                        </td>
                        <td className="px-4 py-3">
                          {m.vehicle_plate && <p className="text-ink font-bold font-mono text-xs">{m.vehicle_plate}</p>}
                          <p className="text-ink-secondary text-xs">
                            {[m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ') || '—'}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-ink text-xs">{m.incident_address || '—'}</p>
                          {m.incident_city && <p className="text-ink-muted text-xs">{m.incident_city}</p>}
                        </td>
                        <td className="px-4 py-3 text-ink-secondary text-xs">
                          {activeTab === 'parked'
                            ? (m.redelivery_address || '—')
                            : (m.destination_name || m.destination_address)
                              ? <>
                                  {m.destination_name && <p className="text-ink text-xs">{m.destination_name}</p>}
                                  {m.destination_address && <p className="text-ink-muted text-xs">{m.destination_address}</p>}
                                </>
                              : '—'}
                        </td>
                        {activeTab !== 'parked' && (
                        <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                          <AssignAction mission={m} drivers={drivers} driverStatuses={driverStatuses} onRefresh={load} onModalChange={onModalChange} userRole={userRole} userModules={userModules} />
                          {m.auto_dispatch_status && (
                            <p className="mt-1.5 text-brand text-[11px] flex items-center gap-1">
                              <span className="animate-pulse">⚡</span>
                              {m.auto_dispatch_status}
                            </p>
                          )}
                          {m.has_pending_derogation && (
                            <p className="mt-1.5 text-amber-400 text-[11px] flex items-center gap-1">
                              <span className="animate-pulse">🆘</span>
                              Dérogation à valider
                            </p>
                          )}
                        </td>
                        )}
                        <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                          <Link href={dossierView ? `/dispatch/dossier/${m.id}` : `/dispatch/${m.id}`}
                            className="px-3 py-1.5 bg-brand hover:bg-brand-dark text-ink rounded-lg text-xs font-medium transition inline-block">
                            VOIR
                          </Link>
                        </td>
                      </tr>
                    )
                  })}
                  </Fragment>
                  ))}
                </tbody>
              </table>
              </div>
              )}
            </>
          )}
        </main>
        </AmbientBackground>
    </AppShell>
  )
}
