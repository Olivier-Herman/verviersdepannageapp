'use client'
import PauseBadge, { pauseFrame } from '@/components/missions/PauseBadge'
// Vue dossier — écran. Un groupe par action (REM, gardiennage, REL…), lettré,
// chronologique, le dernier ouvert. Chaque groupe : résumé, client de
// facturation (hérité du dossier, modifiable), estimation de TOUT le dossier
// avec total, et « Ouvrir la fiche complète » = ta fiche dispatch actuelle en
// embed. Les mails sans action sont des lignes fines. Olivier 07/09/2026.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MISSION_TYPE_KEYS, GARDIENNAGE_TYPE_KEYS, TYPE_LABEL_SELECT } from '@/lib/missions/mission-types'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import MissionDetailClient from '@/app/dispatch/[id]/MissionDetailClient'
import CreateClientModal from '@/components/CreateClientModal'
import BillingModal from '@/components/dossier/BillingModal'
import EidImportButton, { type EidData } from '@/components/caisse/EidImportButton'
import ManualInfoButton, { type ManualClientData } from '@/components/caisse/ManualInfoButton'
import IdPhotoButton from '@/components/caisse/IdPhotoButton'
import { loadGoogleMaps } from '@/components/AddressField'
import RelivraisonModalButton from '@/components/missions/RelivraisonModalButton'
import SaisiePanel from '@/components/missions/SaisiePanel'
import RemarksAddModal from '@/components/missions/RemarksAddModal'
import { onMissionChanged } from '@/lib/missions/changed-event'
import CommunDossier from './CommunDossier'
import EnteteDossierV2 from './EnteteDossierV2'
import type { EnteteDossierV2 as EnteteDonnees } from '@/lib/dossier/entete-v2'
import type { MentionEpave } from '@/lib/epaves/mention'
import { AttentePaiementDossier } from '@/components/dispatch/RelAttentePaiement'
import BandeauEpave from './BandeauEpave'
import NotifyDriverButton from '@/app/dispatch/NotifyDriverButton'
import { isHighwayAddress } from '@/lib/highways/parse'

// Pays lu sur la carte d'identité → code ISO pour Odoo (même règle que la fiche).
const countryToIso = (name?: string | null) => {
  const c = (name || '').trim().toLowerCase()
  if (!c) return undefined
  if (/belg|belgi/.test(c)) return 'BE'
  if (/france|français/.test(c)) return 'FR'
  if (/pays.?bas|nederl|holland/.test(c)) return 'NL'
  if (/allemagne|deutsch|german/.test(c)) return 'DE'
  if (/luxemb/.test(c)) return 'LU'
  return undefined
}
import type { Dossier, DossierLeg } from '@/lib/dossier/build'
import { useGardiennageRegimeLabels } from '@/lib/tarifs/gardiennage-labels-client'
import { isLegBilled } from '@/lib/dossier/billed'

const eur = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
// TVAC = HTVA × 1,21, arrondi au cent — affiché à côté du HTVA (Olivier 08/09/2026).
const tvac = (n: number) => eur(Math.round(Number(n || 0) * 121) / 100)
const fmt = (v: string | null) => v ? new Date(v).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
const fmtDay = (v: string | null) => v ? new Date(v).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit' }) : ''

// Le numéro de facture est parfois stocké avec son commentaire (« Déjà facturé
// avec numéro d'accord 2026AC001812 ») : on n'affiche que le numéro, le reste
// va dans le title du tampon.
const cleanRef = (raw: string) => {
  const m = raw.match(/([0-9]{4}\/[0-9]{2}\/[0-9A-Z-]+|[0-9]{4}[A-Z]{1,3}[0-9]{3,}|[A-Z]{1,3}-?[0-9]{4,}[A-Z0-9-]*|[0-9]{6,})\s*$/i)
  return m ? m[1] : raw
}
const refKind = (raw: string) => /accord/i.test(raw) ? 'n° d’accord' : /EF|état de frais|justinvoice/i.test(raw) ? 'état de frais' : 'facture'

// Tampon « FACTURÉ » avec le numéro, comme sur les cartes du module Facturation.
function Stamp({ refs, small }: { refs: string[]; small?: boolean }) {
  if (!refs.length) return null
  const raw = refs[0]
  return (
    <span title={refs.join(' · ')} className={`inline-flex items-center gap-1.5 ${small ? 'px-1.5 py-0 text-[10px]' : 'px-2.5 py-0.5 text-[11.5px]'} rounded-md font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-300 border-[3px] border-emerald-600 bg-emerald-500/15 shadow -rotate-2 whitespace-nowrap`}>
      <span>Facturé</span><span className="font-mono normal-case tracking-normal font-bold">{cleanRef(raw)}</span>{refs.length > 1 && <span className="font-mono normal-case tracking-normal">+{refs.length - 1}</span>}
    </span>
  )
}

// Types proposés selon la source — même règle que la fiche (audit B5, 08/09/2026).
const MISSION_TYPE_OPTIONS: [string, string][] = MISSION_TYPE_KEYS.map(k => [k, TYPE_LABEL_SELECT[k] || k])
// Régimes de gardiennage : libellés construits depuis la grille (hook) — lot B, 09/09/2026.
const typeOptionsFor = (src: string | null, gard: Record<string, string>): [string, string][] => String(src || '').toLowerCase() === 'gardiennage' ? GARDIENNAGE_TYPE_KEYS.map(k => [k, gard[k] || k] as [string, string]) : MISSION_TYPE_OPTIONS
const isSncSource = (src: string | null) => ['police_snc', 'sia_couvert'].includes(String(src || '').toLowerCase())

const KIND = {
  rem:  { label: 'Remorquage / dépannage', head: 'bg-blue-600/15 border-l-4 border-l-blue-600',       dot: 'bg-blue-600 text-white border-blue-700' },
  gard: { label: 'Gardiennage',            head: 'bg-amber-500/20 border-l-4 border-l-amber-500',     dot: 'bg-amber-500 text-white border-amber-600' },
  rel:  { label: 'Relivraison',            head: 'bg-emerald-600/15 border-l-4 border-l-emerald-600', dot: 'bg-emerald-600 text-white border-emerald-700' },
  out:  { label: 'Sortie',                 head: 'bg-violet-600/15 border-l-4 border-l-violet-600',   dot: 'bg-violet-600 text-white border-violet-700' },
} as const
const TONE = {
  ok:    'bg-emerald-600 text-white',
  warn:  'bg-amber-500 text-white',
  live:  'bg-blue-600 text-white',
  bad:   'bg-red-600 text-white',
  muted: 'bg-surface-2 text-ink-muted border',
} as const

export default function DossierGroups({ initial, fiches, shared, isSuperadmin, openMissionId, compact = false, mobile = false, startCollapsed = false, restitutionV2 = false, bureauV2 = false, enteteV2 = null, epave = null, relAttente = [] }: {
  initial: Dossier; fiches: Record<string, any>; shared: any; isSuperadmin: boolean; openMissionId: string
  // Bureau revu (préversion bureau_v2, Olivier 29/11/2026) : le commun (véhicule, client, assisté, relivraison) remonte au
  // niveau du dossier ; chaque bloc A, B, C ne le répète que s'il diffère.
  bureauV2?: boolean
  /** En-tête revu (verdict, véhicule, paiement, repères), placé SOUS la barre du dossier (Olivier 29/11 : « ce bandeau doit aller juste au-dessus du bandeau Retenu »). */
  enteteV2?: { d: EnteteDonnees; plaque: string | null; vehicule: string | null; reference?: string | null } | null
  /** Abandon ou épave (CPR / Axel) : bandeau sous le bandeau principal et mention dans la pastille « Était en zone » (Olivier 07/12/2026). */
  epave?: MentionEpave | null
  /** Relivraisons pas encore attribuées : « Paiement reçu » ou « Attendre le paiement du client » (08/12/2026). */
  relAttente?: { missionId: string; lettre: string; depuisIso: string | null }[]
  // Restitution unifiée (pilote, Olivier 28/09/2026) : la restitution se fait depuis le dossier et le clôt entier.
  restitutionV2?: boolean
  // compact : rendu dans une ligne dépliée de la liste dispatch — pas de
  // bandeau preview, pas de bouton Retour, marges réduites.
  compact?: boolean
  // mobile : vue 2 de la maquette téléphone (Olivier 07/09/2026) — lettres,
  // champs modifiables, « Facturer à » ; PAS de fiche complète dépliée, pas de
  // légende ni de faits secondaires. Tout tient dans la largeur de l'écran.
  mobile?: boolean
  // startCollapsed : arrivée depuis la recherche → aucun groupe déplié (Olivier 08/09/2026).
  startCollapsed?: boolean
}) {
  const router = useRouter()
  const goBack = () => { if (typeof window !== 'undefined' && window.history.length > 1) router.back(); else router.push('/dispatch') }
  const [d, setD] = useState<Dossier>(initial)
  // Montants, « Facturer à », estimation du dossier et bouton Facturer : réservés
  // au module Facturation et aux admins (même règle que /facturation). Un
  // dispatcher voit le dossier, ses groupes et ses états, sans les chiffres.
  const canBill = ['admin', 'superadmin'].includes(String(shared.userRole || '')) || (Array.isArray(shared.userModules) && shared.userModules.includes('facturation'))
  const [flagMode, setFlagMode] = useState('')
  // Le dispatch doit voir la mission ENTIÈRE d'emblée (Olivier 07/09) : le
  // dernier groupe est déplié ET sa fiche complète est ouverte. Si le dernier
  // groupe n'est pas une fiche (Domaine, Sortie), on ouvre aussi la dernière
  // fiche réelle avec son embed.
  const initialTarget = initial.legs.find(l => l.mission_id === openMissionId) || initial.legs[initial.legs.length - 1]
  const lastFiche = [...initial.legs].reverse().find(l => l.kind !== 'out')
  const [open, setOpen] = useState<Set<string>>(() => startCollapsed ? new Set() : new Set([initialTarget?.letter, initialTarget?.kind === 'out' ? lastFiche?.letter : undefined].filter(Boolean) as string[]))
  const [embed, setEmbed] = useState<Set<string>>(() => {
    // Bureau revu : la fiche complète ne s'ouvre plus d'office (la page faisait 7 000 px), un appui la déplie.
    if (mobile || startCollapsed || bureauV2) return new Set()
    const t = initialTarget && initialTarget.kind !== 'out' ? initialTarget : lastFiche
    return new Set(t ? [t.letter] : [])
  })
  const [billing, setBilling] = useState(false)
  // Ne jamais ouvrir Facturer sur des montants légers/non recalculés : un remorquage
  // non figé y vaut 0 € et n'est pas cochable (2GUV245, Jona, 08/09/2026).
  const [openingBilling, setOpeningBilling] = useState(false)
  // Bandeau après création de facture / « Facturation OK » (Olivier 08/09/2026).
  const [banner, setBanner] = useState<{ tone: 'ok' | 'warn'; text: string; links?: { url: string; label: string }[] } | null>(null)
  const [verifying, setVerifying] = useState(false)
  const hasDrafts = d.legs.some(l => l.billed_refs.some(r => /^brouillon ERP/i.test(r)))
  const verifyInvoices = async () => {
    setVerifying(true)
    try {
      const r = await fetch(`/api/dossier/${d.root_id}/verify-invoices`, { method: 'POST' })
      const j = await r.json().catch(() => ({}))
      setBanner({ tone: r.ok && Object.keys(j.synced || {}).length ? 'ok' : 'warn', text: j.message || j.error || `Erreur ${r.status}` })
      await refresh()
    } finally { setVerifying(false) }
  }
  const billable = d.legs.filter(l => !l.nothing_to_bill && !isLegBilled(l) && l.amount_htva > 0)
  const toggle = (l: string) => setOpen(p => { const n = new Set(p); n.has(l) ? n.delete(l) : n.add(l); return n })
  const toggleEmbed = (l: string) => setEmbed(p => { const n = new Set(p); n.has(l) ? n.delete(l) : n.add(l); return n })

  // Client de facturation : mise à jour IMMÉDIATE de l'état du dossier après le
  // PATCH (le bouton Facturer et la modale lisent `d`), puis recalcul en fond.
  // Olivier 08/09/2026 : « qu'on ne doive pas faire de refresh pour que le
  // bouton Facturer affiche les infos modifiées ».
  // Une reponse de dossier partie AVANT la derniere ecriture est perimee : elle
  // porte l'etat d'avant et ecraserait ce qu'on vient d'enregistrer. Le
  // recalcul de fond (2 a 4 s) le faisait systematiquement quand on choisissait
  // le client dans la foulee de l'ouverture — d'ou « je dois l'encoder deux
  // fois » (Olivier 09/09/2026). Chaque ecriture incremente ce compteur ; une
  // reponse ne s'applique que si le compteur n'a pas bouge depuis son depart.
  const writeSeq = useRef(0)
  const applyBilledTo = (ids: string[], c: { id: number | null; name: string | null }) => {
    writeSeq.current++
    setD(prev => ({
      ...prev,
      billed_to: ids.includes(prev.root_id) ? { ...prev.billed_to, id: c.id, name: c.name } : prev.billed_to,
      legs: prev.legs.map(l => ids.includes(l.mission_id) ? { ...l, billed_to_id: c.id, billed_to_name: c.name, billed_inherited: ids.includes(prev.root_id) || (c.id ?? null) === (prev.billed_to.id ?? null) } : l),
    }))
  }
  const [refining, setRefining] = useState(false)
  // Audit B8 : une action dans une fiche embarquée (mise en parc, transfert…) → le dossier se recharge.
  useEffect(() => onMissionChanged(id => { if (d.legs.some(l => l.mission_id === id)) refresh() }), [d.legs])   // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = async () => {
    const seq = ++writeSeq.current
    try {
      const r = await fetch(`/api/dossier/${d.root_id}?t=${Date.now()}`, { cache: 'no-store' })
      const j = await r.json()
      if (!j?.dossier) { console.warn('[dossier] refresh KO', r.status, j?.error); return }
      if (writeSeq.current === seq) setD(j.dossier)   // une ecriture est passee depuis : sa version est plus fraiche
    } catch (e) { console.warn('[dossier] refresh KO', e) }
  }
  // Ouverture immédiate avec les montants figés, puis recalcul des tarifs en
  // arrière-plan (moteur de prix + itinéraires) pour qui les voit.
  useEffect(() => {
    if (!initial.light || !canBill) return
    let cancelled = false
    setRefining(true)
    const seq = writeSeq.current
    fetch(`/api/dossier/${initial.root_id}?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.json())
      .then(j => { if (!cancelled && j?.dossier && writeSeq.current === seq) setD(j.dossier) }).catch(() => {}).finally(() => { if (!cancelled) setRefining(false) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.root_id])

  useEffect(() => {
    if (!isSuperadmin) return
    fetch('/api/admin/feature-flags').then(r => r.json()).then(j => {
      const f = (j.flags || []).find((x: any) => x.key === 'dossier_view'); if (f) setFlagMode(f.mode)
    }).catch(() => {})
  }, [isSuperadmin])
  const setMode = async (mode: string) => {
    setFlagMode(mode)
    await fetch('/api/admin/feature-flags', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'dossier_view', mode }) }).catch(() => {})
  }

  // Groupes + événements fusionnés dans l'ordre du temps.
  const timeline = useMemo(() => {
    const items: Array<{ t: number; leg?: DossierLeg; ev?: Dossier['events'][number] }> = []
    for (const leg of d.legs) items.push({ t: leg.started_at ? new Date(leg.started_at).getTime() : 0, leg })
    for (const ev of d.events) items.push({ t: ev.at ? new Date(ev.at).getTime() : 0, ev })
    // À date égale (REM créé à la mise en parc), l'ordre des lettres fait foi :
    // A avant B, jamais l'inverse. Un événement à la même date passe après.
    const rank = (x: typeof items[number]) => x.leg ? d.legs.indexOf(x.leg) : d.legs.length + 1
    return items.sort((a, b) => a.t - b.t || rank(a) - rank(b))
  }, [d])

  const vehicle = [d.vehicle.brand, d.vehicle.model].filter(Boolean).join(' ')

  const communLeg = d.legs.find(l => l.mission_id === d.root_id && l.editable) || d.legs.find(l => l.editable) || null
  return (
    <div className={`${compact ? 'px-2 py-3' : 'px-3 lg:px-6 py-5'} space-y-3 max-w-full overflow-x-hidden ${mobile ? 'break-words [&_.font-mono]:break-all' : ''}`}>

      {isSuperadmin && !compact && !bureauV2 && (
        <div className="flex items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl px-4 py-2">
          <span className="text-amber-700 dark:text-amber-300 text-xs font-semibold">🧪 Preview « Vue dossier » — visible par toi seul tant que le flag est sur « Moi »</span>
          <div className="flex items-center gap-1">
            {([['off', 'Off'], ['superadmin', 'Moi'], ['all', 'Tout le monde']] as const).map(([m, lbl]) => (
              <button key={m} onClick={() => setMode(m)} className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${flagMode === m ? 'bg-amber-500 text-white' : 'bg-surface border text-ink-secondary hover:text-ink'}`}>{lbl}</button>
            ))}
          </div>
        </div>
      )}

      {/* Bureau revu : d'abord TOUT ce qui est commun au dossier, puis les actions A, B, C (Olivier 29/11/2026). */}

      {/* ── En-tête du dossier ── */}
      <div className="bg-surface border rounded-2xl overflow-hidden">
        <div className={`${mobile ? 'px-3' : 'px-5'} py-3 grid grid-cols-1 md:grid-cols-[1fr_auto] gap-x-6 gap-y-2 items-start min-w-0`}>
          <div>
            <h1 className="text-ink font-bold text-lg flex flex-wrap items-center gap-2">
              {!compact && <button onClick={goBack} title="Retour à l'écran précédent" className="px-2.5 py-1 rounded-lg border bg-surface text-ink-secondary hover:text-ink text-sm font-semibold">← <span className="hidden sm:inline">Retour</span></button>}
              {compact && !mobile && <Link href={`/dispatch/dossier/${d.root_id}?open=${openMissionId}`} target="_blank" className="px-2.5 py-1 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover">Vue complète ↗</Link>}
              Dossier {d.ref}
              <span className="text-xs font-semibold text-ink-secondary bg-surface-2 border rounded-lg px-2 py-0.5">{d.source_label}</span>
              {d.dossier_number && <span className="text-xs font-mono text-ink-secondary bg-surface-2 border rounded-lg px-2 py-0.5">{d.dossier_number}</span>}
              <span className={`text-xs font-bold rounded-lg px-2.5 py-0.5 shadow-sm ${d.cancelled ? TONE.bad : d.state.open ? TONE.live : TONE.ok}`}>{d.cancelled ? 'Annulé' : d.state.open ? `En cours · ${d.state.reason}` : 'Terminé'}</span>
              {!d.state.open && d.last_parc && (
                <span className="text-xs font-semibold rounded-lg px-2.5 py-0.5 bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/40" title={`Groupe ${d.last_parc.letter}${d.last_parc.reason ? ' · motif : ' + d.last_parc.reason.replace(/_/g, ' ') : ''}`}>
                  🅿 Était en zone {d.last_parc.zone || '?'}{d.last_parc.exited_at ? ` · sorti le ${fmt(d.last_parc.exited_at)}` : ''}{epave ? ` · ${epave.genre === 'abandon' ? 'Abandon' : 'Épave'}${epave.libelleChoix ? ` · ${epave.libelleChoix}` : epave.enAttente ? ' · en attente CPR / Axel' : ''}` : ''}
                </span>
              )}
            </h1>
            {!bureauV2 && <><p className="text-ink-secondary text-sm mt-0.5">{vehicle}{d.vehicle.plate ? <> · <span className="font-mono">{d.vehicle.plate}</span></> : null}{d.vehicle.vin ? <span className="text-ink-faint"> · VIN <span className="font-mono">{d.vehicle.vin}</span></span> : null}</p>
            <p className="text-ink-muted text-xs mt-0.5">{d.client.name ? `Client sur place : ${d.client.name}${d.client.phone ? ' · ' + d.client.phone : ''}` : 'Client sur place : —'} · reçu le {fmt(d.received_at)}</p></>}
            {/* Olivier 08/09/2026 : bloc relivraison en tête de dossier, entre le client
                sur place et le fil de suivi. Même adresse (racine) que dans les groupes. */}
            {!bureauV2 && (() => { const rootLeg = d.legs.find(l => l.mission_id === d.root_id) || d.legs[0]; return rootLeg && rootLeg.kind !== 'rel' && rootLeg.kind !== 'out' ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs bg-surface-2 border rounded-xl px-3 py-1.5">
                <span className="text-ink-muted font-semibold">🚚 Relivraison</span>
                <span className="min-w-0 flex-1"><EditableAddress value={rootLeg.redelivery_address} field="redelivery" missionId={d.root_id} gmKey={shared.googleMapsKey} onSaved={refresh} placeholder="adresse de relivraison à définir" /></span>
                <RelivrerFromDossier d={d} leg={rootLeg} gmKey={shared.googleMapsKey} onDone={refresh} />
              </div>
            ) : null })()}
            {/* Olivier 09/09/2026 : réquisitoire, levée de saisie et sortie du parc
                DANS l'en-tête — « comme ça on ne doit pas chaque fois ouvrir toute
                la fiche pour les compléter ». Même panneau que la fiche (racine). */}
            {(() => {
              // fiches[id] = enveloppe { mission, logs, parcZoneType, … } (load-fiche-props) : le panneau veut la fiche.
              const rootFiche = fiches[d.root_id]?.mission || null
              const rootZoneType = fiches[d.root_id]?.parcZoneType || null
              const rootLeg = d.legs.find(l => l.mission_id === d.root_id) || d.legs[0]
              const isSaisie = String(d.source || '') === 'police_saisie' || !!rootFiche?.saisie_motif_code || rootZoneType === 'saisie'
              const atParc = rootLeg?.status === 'parked' || d.legs.some(l => l.kind === 'gard' && l.open)
              const onChanged = async () => { await refresh(); router.refresh() }
              return (
                <>
                  {isSaisie && rootFiche && !bureauV2 && (
                    <SaisieHeaderBlock fiche={rootFiche} zoneType={rootZoneType} onChanged={onChanged} />
                  )}
                  {isSaisie && !rootFiche && (
                    <p className="mt-2 text-xs text-ink-muted">🚔 Saisie : réquisitoire et levée depuis la <Link href={`/dispatch/${d.root_id}?fiche=1`} className="text-brand underline">fiche</Link>.</p>
                  )}
                  {!restitutionV2 && !isSaisie && atParc && rootLeg && rootLeg.kind !== 'rel' && (
                    <ExitParcFromDossier d={d} onDone={onChanged} />
                  )}
                </>
              )
            })()}
          </div>
          {canBill && <div className="md:text-right">
            <div className="flex md:justify-end items-center gap-2 flex-wrap">
              {(() => { const rootLeg = d.legs.find(l => l.mission_id === d.root_id) || d.legs[0]; return rootLeg ? <BillingRow d={d} leg={rootLeg} onChanged={refresh} gmKey={shared.googleMapsKey} allLegs onApplied={applyBilledTo} /> : null })()}
              {hasDrafts && <button disabled={verifying} onClick={verifyInvoices} title="Lit l'état des brouillons dans l'ERP : s'ils sont confirmés, le numéro de facture remplace le tampon brouillon" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">{verifying ? '⏳ Vérification…' : '✓ Facturation OK'}</button>}
              <button disabled={!billable.length || openingBilling} onClick={async () => { if (d.light || refining) { setOpeningBilling(true); try { await refresh() } finally { setOpeningBilling(false) } } setBilling(true) }} title={billable.length ? 'Une facture par client, créée directement' : 'Rien à facturer'} className={`px-3 py-1.5 rounded-lg text-xs font-semibold bg-brand text-white ${billable.length ? 'hover:bg-brand-hover' : 'opacity-40 cursor-not-allowed'}`}>Facturer{billable.length ? ` (${billable.length})` : ''}</button>
              {/* Restitution unifiée (pilote) : à côté de Facturer, elle clôt tout le dossier. */}
              {restitutionV2 && (() => { const rl = d.legs.find(l => l.mission_id === d.root_id); const parc = rl?.status === 'parked' || d.legs.some(l => l.kind === 'gard' && l.open); return parc && rl && rl.kind !== 'rel' })() && (
                <a href={`/restitution/${d.root_id}`} title="Restitue le véhicule et clôt tout le dossier" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">🚪 Restituer</a>
              )}
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1 mt-2 text-[11px] text-ink-muted md:justify-items-end">
              <div>Estimé<b className="block text-ink text-sm tabular-nums">{eur(d.totals.estimated)} <span className="text-[10px] font-normal text-ink-muted">HTVA</span></b><span className="block text-ink-secondary text-xs tabular-nums">{tvac(d.totals.estimated)} <span className="text-[10px]">TVAC</span></span></div>
              <div>Facturé<b className="block text-ink text-sm tabular-nums">{eur(d.totals.billed)} <span className="text-[10px] font-normal text-ink-muted">HTVA</span></b><span className="block text-ink-secondary text-xs tabular-nums">{tvac(d.totals.billed)} <span className="text-[10px]">TVAC</span></span></div>
              <div>Encaissé sur place<b className="block text-ink text-sm tabular-nums">{eur(d.totals.collected)} <span className="text-[10px] font-normal text-ink-muted">TVAC</span></b><span className="block text-ink-secondary text-xs tabular-nums" title="Estimé TVAC − encaissé sur place">{d.paid ? 'facture réglée' : ['assistance', 'frais_justice', 'a_facturer'].includes(String(enteteV2?.d?.paiement?.genre || '')) ? 'rien à encaisser sur place' : <>reste dû {eur(d.totals.due_tvac)} <span className="text-[10px]">TVAC</span></>}</span></div>
              <div>Reste<b className="block text-ink text-sm tabular-nums">{eur(d.totals.remaining)} <span className="text-[10px] font-normal text-ink-muted">HTVA</span></b><span className="block text-ink-secondary text-xs tabular-nums">{tvac(d.totals.remaining)} <span className="text-[10px]">TVAC</span></span></div>
            </div>
            {refining && <p className="text-[11px] text-brand mt-1 animate-pulse">⏳ Calcul des tarifs en cours…</p>}
            {d.state.open && <p className="text-[11px] text-ink-faint mt-1">Dossier en cours : pas de facturation automatique avant la sortie du véhicule.</p>}
          </div>}
        </div>
        {/* Garantie de paiement d'une assistance (Olivier 04/11/2026) : part assistance / solde client, sur toute la largeur. */}
        <div className="mx-3 md:mx-5 mb-2"><GarantiePanel dossierId={d.root_id} canBill={canBill} onChanged={async () => { await refresh(); router.refresh() }} /></div>
        {banner && (
          <div className={`mx-3 md:mx-5 mb-2 rounded-xl px-3 py-2 text-xs flex flex-wrap items-center gap-2 ${banner.tone === 'ok' ? 'bg-emerald-600/10 border border-emerald-600/40 text-emerald-800 dark:text-emerald-300' : 'bg-amber-500/10 border border-amber-500/40 text-amber-800 dark:text-amber-300'}`}>
            <span className="flex-1 min-w-0">{banner.text}</span>
            {banner.links?.map((l, i) => l.url ? <a key={i} href={l.url} target="_blank" rel="noreferrer" className="underline font-semibold">{l.label} ↗</a> : null)}
            <button onClick={() => setBanner(null)} className="text-ink-faint">✕</button>
          </div>
        )}
        {/* Frise */}
        <div className="border-t px-3 md:px-5 py-2.5 flex items-center overflow-x-auto gap-0 max-w-full">
          {timeline.map((it, i) => it.leg ? (
            <div key={`l${it.leg.letter}`} className="flex items-center flex-shrink-0">
              <button onClick={() => { toggle(it.leg!.letter); document.getElementById(`grp-${it.leg!.letter}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                className={`w-8 h-8 rounded-lg border flex items-center justify-center text-[11px] font-bold font-mono shadow-sm ${KIND[it.leg.kind].dot} ${it.leg.open ? 'ring-2 ring-offset-1 ring-brand' : ''}`} title={it.leg.title}>{it.leg.letter}</button>
              <div className="ml-2 mr-3">
                <p className="text-xs font-semibold text-ink leading-tight">{it.leg.title}</p>
                <p className="text-[10.5px] text-ink-muted leading-tight">{fmtDay(it.leg.started_at)}{it.leg.ended_at ? ` → ${fmtDay(it.leg.ended_at)}` : it.leg.open ? ' → …' : ''}{it.leg.driver_name ? ` · ${it.leg.driver_name}` : ''}</p>
              </div>
              {i < timeline.length - 1 && <div className="w-5 h-0.5 bg-border mr-3" />}
            </div>
          ) : (
            <div key={`e${i}`} className="flex items-center flex-shrink-0">
              <div className="w-2.5 h-2.5 rounded-full border border-dashed border-ink-faint mx-2" title={it.ev!.label} />
              <div className="mr-3"><p className="text-[10.5px] text-ink-muted leading-tight max-w-[160px] truncate">{it.ev!.label}</p><p className="text-[10px] text-ink-faint leading-tight">{fmtDay(it.ev!.at)}</p></div>
              {i < timeline.length - 1 && <div className="w-5 h-0.5 bg-border mr-3" />}
            </div>
          ))}
        </div>
      </div>

      {!enteteV2 && epave && !compact && <BandeauEpave m={epave} />}
      {enteteV2 && <div className="-mx-3 lg:-mx-6"><EnteteDossierV2 {...enteteV2} epave={epave} rootId={d.root_id} commun={communLeg?.editable ? <ChampsCommuns d={d} leg={communLeg} shared={shared} onChanged={refresh} /> : null} /></div>}
      {!compact && relAttente.map(r => <AttentePaiementDossier key={r.missionId} missionId={r.missionId} lettre={r.lettre} depuisIso={r.depuisIso} />)}
      {bureauV2 && fiches[d.root_id] && (
        <CommunDossier fiche={fiches[d.root_id]} gardCible={(() => { const g = d.legs.find(l => l.kind === 'gard' && l.open) || d.legs.find(l => l.kind === 'gard'); const id = g?.mission_id || d.root_id; return { id, waived: !!fiches[id]?.mission?.storage_waived } })()} responsable={!!enteteV2?.d?.responsable} cleManque={!!enteteV2?.d?.reperes?.cleManque} dansLeParc={enteteV2?.d ? (!!enteteV2.d.auParc && !enteteV2.d.sorti) : undefined} idsDossier={d.legs.map(l => l.mission_id)} entree={d.legs.find(l => l.kind === 'gard')?.started_at || null} userModules={shared.userModules || []} userRole={shared.userRole || ''}
          logs={Array.from(new Map(d.legs.flatMap(l => ((fiches[l.mission_id]?.logs || []) as any[]).map(x => [x.id, { ...x, _lettre: l.letter }] as const))).values())
            .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))} />
      )}
      {bureauV2 && canBill && !mobile && <EstimationTable d={d} me="" />}
      {bureauV2 && <h2 id="actions-dossier" className="scroll-mt-24 text-2xl tracking-wide text-ink pt-3 px-1" style={{ fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }}>LES ACTIONS DU DOSSIER <small className="text-sm text-ink-muted font-sans tracking-normal">ce qui est propre à chaque intervention</small></h2>}
      {!mobile && <div className="flex flex-wrap gap-3 text-[11px] text-ink-muted px-1">
        {(Object.keys(KIND) as Array<keyof typeof KIND>).map(k => <span key={k}><i className={`inline-block w-2.5 h-2.5 rounded-sm mr-1 align-[-1px] ${KIND[k].dot}`} />{KIND[k].label}</span>)}
        <span><i className="inline-block w-2.5 h-2.5 rounded-full border border-dashed border-ink-faint mr-1 align-[-1px]" />Mail reçu, sans action</span>
      </div>}

      {/* ── Groupes + événements ── */}
      {timeline.map((it, i) => it.ev ? (
        <div key={`ev${i}`} className="ml-5 pl-3 border-l-2 border-dashed border-border text-xs text-ink-muted flex flex-wrap items-center gap-x-2 py-1">
          <span className="font-semibold text-ink-secondary">{fmt(it.ev.at)}</span>
          <span>{it.ev.label}</span>
          {it.ev.detail && <span className="text-ink-faint">· {it.ev.detail}</span>}
          {it.ev.kind === 'a_verifier' && <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${TONE.warn}`}>à vérifier</span>}
          {it.ev.kind === 'autre_dossier'
            ? <Link href={`/dispatch/dossier/${it.ev.mission_id}`} className="text-brand hover:underline">ouvrir ce dossier</Link>
            : <Link href={`/dispatch/${it.ev.mission_id}`} className="text-brand hover:underline">voir la fiche</Link>}
          {(it.ev.kind === 'orphan' || it.ev.kind === 'a_verifier') && (
            <button onClick={async () => {
              if (!window.confirm('Rattacher ce mail à ce dossier ? Il apparaîtra dans sa chronologie.')) return
              const r = await fetch(`/api/dossier/${d.root_id}/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mission_id: it.ev!.mission_id }) })
              const j = await r.json().catch(() => ({})); if (!r.ok) { alert(j.error || `HTTP ${r.status}`); return } await refresh()
            }} className="px-2 py-0.5 rounded-lg border text-[11px] font-semibold text-ink-secondary hover:text-ink">Rattacher à ce dossier</button>
          )}
        </div>
      ) : (
        <Group key={it.leg!.letter} d={d} leg={it.leg!} canBill={canBill} isOpen={open.has(it.leg!.letter)} onToggle={() => toggle(it.leg!.letter)}
          embedOpen={embed.has(it.leg!.letter)} onToggleEmbed={() => toggleEmbed(it.leg!.letter)} fiche={fiches[it.leg!.mission_id]} shared={shared} onChanged={refresh} mobile={mobile} onApplied={applyBilledTo}
          commun={bureauV2 ? communLeg?.editable || null : null} />
      ))}

      {!mobile && <p className="text-[11px] text-ink-faint px-1 pt-2">Les fiches Gardiennage sont créées automatiquement à la mise en parc et n'apparaissent que sur cet écran. « Facturer » crée directement les factures en brouillon, une par client.</p>}

      {billing && <BillingModal d={d} onClose={() => setBilling(false)} onDone={async (res) => { if (res?.invoices?.length) { setBilling(false); setBanner({ tone: 'ok', text: `✓ ${res.invoices.length} facture${res.invoices.length > 1 ? 's' : ''} brouillon créée${res.invoices.length > 1 ? 's' : ''} et ouverte${res.invoices.length > 1 ? 's' : ''} dans un nouvel onglet. Confirme-la dans l'ERP, puis clique « Facturation OK » ici (ou attends la vérification automatique, toutes les 20 min).`, links: res.invoices.map((i: any) => ({ url: i.url, label: `${i.client_name} · ${Number(i.total_htva).toFixed(2)} € HTVA` })) }) } await refresh() }} />}
    </div>
  )
}

// ── Un groupe ─────────────────────────────────────────────────────────────
// ── Commun au dossier (bureau revu, Olivier 29/11/2026 : « dans chaque bloc revient beaucoup d'informations communes
// qui pourraient intégrer le dossier lui-même ») : véhicule, client, assisté, relivraison. Les champs se modifient ici,
// sur la fiche racine ; un bloc A, B, C qui a une valeur différente la garde et l'affiche.
// Champs communs du dossier, dans la carte du véhicule de l'en-tête (Olivier 29/11 : « les infos ici doivent être reprises
// dans le bloc » du véhicule). Modifiables sur place, enregistrés sur la fiche racine.
function ChampsCommuns({ d, leg, shared, onChanged }: { d: Dossier; leg: DossierLeg; shared: any; onChanged: () => void }) {
  const [plateEdited, setPlateEdited] = useState<string | null>(null)
  const e = leg.editable!
  const L = 'grid grid-cols-[110px_minmax(0,1fr)] gap-2 items-center'
  return (
    <div className="grid grid-cols-1 gap-y-1.5 text-[13px]">
      <div className={L}><dt className="text-ink-muted">Véhicule</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
        <EditableText value={e.vehicle_plate} placeholder="plaque" missionId={leg.mission_id} field="vehicle_plate" onSaved={onChanged} onSavedValue={v => setPlateEdited(v)} mono upper />
        <EditableText value={e.vehicle_brand} placeholder="marque" missionId={leg.mission_id} field="vehicle_brand" onSaved={onChanged} />
        <EditableText value={e.vehicle_model} placeholder="modèle" missionId={leg.mission_id} field="vehicle_model" onSaved={onChanged} />
        <EditableText value={e.vehicle_vin} placeholder="VIN" missionId={leg.mission_id} field="vehicle_vin" onSaved={onChanged} mono upper />
        <EditableText value={e.vehicle_fuel} placeholder="carburant" missionId={leg.mission_id} field="vehicle_fuel" onSaved={onChanged} />
        <EditableText value={e.vehicle_gearbox} placeholder="boîte" missionId={leg.mission_id} field="vehicle_gearbox" onSaved={onChanged} />
        <EditableText value={e.vehicle_mileage} placeholder="km" missionId={leg.mission_id} field="vehicle_mileage" onSaved={onChanged} mono numeric /></dd></div>
      {/* Date et heure d'intervention (Olivier 30/11 : « il manque date et heure d'intervention »), modifiables sur place. */}
      <div className={L}><dt className="text-ink-muted">Intervention</dt><dd>
        <EditableDateTime value={e.intervention_date} missionId={leg.mission_id} field="intervention_date" onSaved={onChanged} /></dd></div>
      {plateEdited && <OdooVehicleSuggest missionId={leg.mission_id} plate={plateEdited} current={{ brand: e.vehicle_brand, model: e.vehicle_model, vin: e.vehicle_vin }} onDone={async () => { setPlateEdited(null); await onChanged() }} />}
      <div className={L}><dt className="text-ink-muted">Lieu</dt><dd>
        <EditableAddress value={e.incident_address} field="incident" missionId={leg.mission_id} gmKey={shared.googleMapsKey} hasCoords={!!e.incident_has_coords} onSaved={onChanged} /></dd></div>
      <div className={L}><dt className="text-ink-muted">Destination</dt><dd className="space-y-0.5">
        {/* Nom du lieu et adresse sur deux lignes : en ligne, ils se collaient (« Garage incar Motor SeraingRue Lefin 12 », 30/11/2026). */}
        <div><EditableText value={e.destination_name} placeholder="nom du lieu (garage, hôtel…)" missionId={leg.mission_id} field="destination_name" onSaved={onChanged} /></div>
        <div><EditableAddress value={e.destination_address} field="destination" missionId={leg.mission_id} gmKey={shared.googleMapsKey} hasCoords={!!e.destination_has_coords} onSaved={onChanged} placeholder="à définir" /></div></dd></div>
      <div className={L}><dt className="text-ink-muted">Assisté</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
        <EditableText value={e.assisted_name} placeholder="nom de l’assisté (si ≠ client)" missionId={leg.mission_id} field="assisted_name" onSaved={onChanged} />
        <EditableText value={e.assisted_phone} placeholder="téléphone" missionId={leg.mission_id} field="assisted_phone" onSaved={onChanged} mono /></dd></div>
      <div className={L}><dt className="text-ink-muted">Relivraison</dt><dd className="flex flex-wrap items-center gap-2">
        <EditableAddress value={leg.redelivery_address} field="redelivery" missionId={d.root_id} gmKey={shared.googleMapsKey} onSaved={onChanged} placeholder="adresse de relivraison à définir" />
        <RelivrerFromDossier d={d} leg={leg} gmKey={shared.googleMapsKey} onDone={onChanged} /></dd></div>
      {/* Remarque écrite depuis le bloc commun, sur la fiche de départ (Olivier 01/12/2026) : elle s'affiche dans l'encadré
          orange des remarques du bureau, en haut du dossier, et sur la fiche. */}
      <div className={L}><dt className="text-ink-muted">Remarques</dt><dd className="min-w-0">
        <AddRemarkInline missionId={d.root_id} onAdded={onChanged} /></dd></div>
    </div>
  )
}

function Group({ d, leg, canBill, isOpen, onToggle, embedOpen, onToggleEmbed, fiche, shared, onChanged, mobile = false, onApplied, commun = null }: {
  d: Dossier; leg: DossierLeg; canBill: boolean; isOpen: boolean; onToggle: () => void; embedOpen: boolean; onToggleEmbed: () => void; fiche: any; shared: any; onChanged: () => void; mobile?: boolean; onApplied?: (ids: string[], c: { id: number | null; name: string | null }) => void
  /** Commun du dossier (bureau revu) : les lignes identiques ne sont pas répétées dans le bloc. */
  commun?: DossierLeg['editable'] | null
}) {
  const differe = (champs: string[]) => !commun || !leg.editable || champs.some(c => String((leg.editable as any)[c] ?? '').trim().toUpperCase() !== String((commun as any)[c] ?? '').trim().toUpperCase())
  // B6 (P2) : plaque modifiée en ligne → proposer le véhicule Odoo correspondant.
  const [plateEdited, setPlateEdited] = useState<string | null>(null)
  const gardiennageLabels = useGardiennageRegimeLabels()
  const k = KIND[leg.kind]
  return (
    <div id={`grp-${leg.letter}`} className={`border rounded-2xl overflow-hidden bg-surface ${fiche?.mission?.paused_at ? pauseFrame(fiche.mission) : leg.open ? 'border-brand/50' : ''}`}>
      <PauseBadge m={fiche?.mission} className="rounded-none" />
      <button onClick={onToggle} className={`w-full grid grid-cols-[44px_minmax(0,1fr)_auto] gap-2 md:gap-3 items-center px-3 md:px-3.5 py-2.5 text-left ${k.head} hover:brightness-95 transition`}>
        <span className={`h-9 w-9 rounded-lg border flex items-center justify-center text-sm font-bold font-mono shadow-sm ${k.dot}`} title={d.number != null ? `${d.number}${leg.letter}` : leg.letter}>{leg.letter}</span>
        <span className="min-w-0">
          <span className="block text-ink text-sm font-semibold truncate">{leg.title}{leg.subtitle && <span className="text-ink-muted font-normal"> · {leg.subtitle}</span>}</span>
          <span className="block text-ink-secondary text-xs truncate">
            {leg.driver_name ? `${leg.driver_name} · ` : ''}{fmt(leg.started_at)}{leg.ended_at ? ` → ${fmt(leg.ended_at)}` : ''}{leg.days != null ? ` · ${leg.days} j` : ''}
            {canBill ? (leg.nothing_to_bill ? ` · ${leg.nothing_to_bill}` : ` · ${eur(leg.amount_htva)} HTVA · ${tvac(leg.amount_htva)} TVAC`) : ''}
          </span>
        </span>
        <span className="flex items-center gap-2 flex-shrink-0 max-w-[45%] md:max-w-none">
          {isLegBilled(leg)
            ? <Stamp refs={leg.billed_refs} />
            : <span className={`text-[11px] font-semibold rounded-full px-2 py-0.5 truncate ${TONE[leg.status_tone]}`} title={leg.status_label}>{leg.status_label}</span>}
          <span className="text-ink-muted text-sm">{isOpen ? '▾' : '▸'}</span>
        </span>
      </button>

      {isOpen && (
        <div className={`border-t px-3 md:px-3.5 py-3 ${mobile ? '' : 'md:pl-[70px]'} space-y-3 min-w-0 max-w-full overflow-x-hidden`}>
          {/* Gardiennage en cours = c'est ici que vit la relivraison (adresse + action).
              Olivier 08/09/2026 : « donc tu n'affiches le bloc relivraison que dans A ? » */}
          {/* Olivier 08/09 : « le module relivraison présent sur toutes les fiches des groupes ». */}
          {leg.kind !== 'rel' && leg.kind !== 'out' && (
            <div className="grid grid-cols-1 gap-y-1 text-xs bg-surface-2 border rounded-xl px-3 py-2">
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Relivraison</dt><dd>
                <EditableAddress value={leg.redelivery_address} field="redelivery" missionId={d.root_id} gmKey={shared.googleMapsKey} onSaved={onChanged} placeholder="adresse de relivraison à définir" /></dd></div>
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Action</dt><dd><RelivrerFromDossier d={d} leg={leg} gmKey={shared.googleMapsKey} onDone={onChanged} /></dd></div>
            </div>
          )}
          {leg.editable && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 text-xs bg-surface-2 border rounded-xl px-3 py-2">
              {/* Olivier 07/09/2026 : tout ce qui est modifiable l'est ici, sans ouvrir la fiche. */}
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Type</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                <EditableSelect value={leg.editable.mission_type} missionId={leg.mission_id} field="mission_type" onSaved={onChanged}
                  options={typeOptionsFor(leg.editable.source, gardiennageLabels)} />
                <SourceSelectInline value={leg.editable.source} missionId={leg.mission_id} closed={['completed', 'to_invoice', 'invoiced'].includes(String(leg.status || ''))} scenario={fiche?.mission?.snc_scenario ?? null} onSaved={onChanged}
                  options={(shared.sources || []).map((x: any) => [x.key, x.label])} /></dd></div>
              {isSncSource(leg.editable.source) && (
                <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center md:col-span-2"><dt className="text-ink-muted">Scénario SNC</dt><dd>
                  <SncScenarioInline missionId={leg.mission_id} source={leg.editable.source} closed={['completed', 'to_invoice', 'invoiced'].includes(String(leg.status || ''))} scenario={fiche?.mission?.snc_scenario ?? null} balisage={!!fiche?.mission?.snc_requires_balisage} onSaved={onChanged} /></dd></div>
              )}
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Réf. assistance</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                <EditableText value={leg.editable.dossier_number} placeholder="référence du dossier assistance" missionId={leg.mission_id} field="dossier_number" onSaved={onChanged} mono />
                <EditableDateTime value={leg.editable.intervention_date} missionId={leg.mission_id} field="intervention_date" onSaved={onChanged} /></dd></div>
              {<div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Client</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                <EditableText value={leg.editable.client_name} placeholder="nom du client" missionId={leg.mission_id} field="client_name" onSaved={onChanged} />
                <EditableText value={leg.editable.client_phone} placeholder="téléphone" missionId={leg.mission_id} field="client_phone" onSaved={onChanged} mono />
                <EditableText value={leg.editable.client_address} placeholder="adresse du client" missionId={leg.mission_id} field="client_address" onSaved={onChanged} /></dd></div>}
              {differe(['assisted_name', 'assisted_phone']) && <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Assisté</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                <EditableText value={leg.editable.assisted_name} placeholder="nom de l’assisté (si ≠ client)" missionId={leg.mission_id} field="assisted_name" onSaved={onChanged} />
                <EditableText value={leg.editable.assisted_phone} placeholder="téléphone" missionId={leg.mission_id} field="assisted_phone" onSaved={onChanged} mono /></dd></div>}
              {differe(['vehicle_plate', 'vehicle_brand', 'vehicle_model', 'vehicle_vin']) && <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Véhicule</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                <EditableText value={leg.editable.vehicle_plate} placeholder="plaque" missionId={leg.mission_id} field="vehicle_plate" onSaved={onChanged} onSavedValue={v => setPlateEdited(v)} mono upper />
                <EditableText value={leg.editable.vehicle_brand} placeholder="marque" missionId={leg.mission_id} field="vehicle_brand" onSaved={onChanged} />
                <EditableText value={leg.editable.vehicle_model} placeholder="modèle" missionId={leg.mission_id} field="vehicle_model" onSaved={onChanged} />
                <EditableText value={leg.editable.vehicle_vin} placeholder="VIN" missionId={leg.mission_id} field="vehicle_vin" onSaved={onChanged} mono upper />
                <EditableText value={leg.editable.vehicle_fuel} placeholder="carburant" missionId={leg.mission_id} field="vehicle_fuel" onSaved={onChanged} />
                <EditableText value={leg.editable.vehicle_gearbox} placeholder="boîte" missionId={leg.mission_id} field="vehicle_gearbox" onSaved={onChanged} />
                <EditableText value={leg.editable.vehicle_mileage} placeholder="km" missionId={leg.mission_id} field="vehicle_mileage" onSaved={onChanged} mono numeric /></dd></div>}
              {plateEdited && (
                <div className="md:col-span-2"><OdooVehicleSuggest missionId={leg.mission_id} plate={plateEdited} current={{ brand: leg.editable.vehicle_brand, model: leg.editable.vehicle_model, vin: leg.editable.vehicle_vin }} onDone={async () => { setPlateEdited(null); await onChanged() }} /></div>
              )}
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Incident</dt><dd className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                <EditableText value={leg.editable.incident_type} placeholder="type d’incident" missionId={leg.mission_id} field="incident_type" onSaved={onChanged} />
                <EditableText value={leg.editable.incident_description} placeholder="description" missionId={leg.mission_id} field="incident_description" onSaved={onChanged} /></dd></div>
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">{leg.kind === 'rel' ? 'Départ' : 'Intervention'}</dt><dd>
                <EditableAddress value={leg.editable.incident_address} field="incident" missionId={leg.mission_id} gmKey={shared.googleMapsKey} hasCoords={!!leg.editable.incident_has_coords} onSaved={onChanged} /></dd></div>
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">{leg.kind === 'rel' ? 'Livrer à' : 'Destination'}</dt><dd className="space-y-0.5">
                <div><EditableText value={leg.editable.destination_name} placeholder="nom du lieu (garage, hôtel…)" missionId={leg.mission_id} field="destination_name" onSaved={onChanged} /></div>
                <EditableAddress value={leg.editable.destination_address} field="destination" missionId={leg.mission_id} gmKey={shared.googleMapsKey} hasCoords={!!leg.editable.destination_has_coords} onSaved={onChanged} placeholder={/d[ée]pannage|sur place/i.test(leg.title) ? 'sur place' : 'à définir'} /></dd></div>
              {/* Audit B2 (08/09/2026) : les remarques de la SOURCE (mail assistance, checklist
                  Touring) ne se modifient pas ici — elles sont affichées au chauffeur. Une
                  remarque dispatch passe par le module de remarques (auteur, type, PJ). */}
              <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-start md:col-span-2"><dt className="text-ink-muted pt-0.5">Remarques</dt><dd className="min-w-0">
                {leg.editable.remarks_general && <p className="text-ink-secondary whitespace-pre-wrap break-words"><span className="text-ink-muted">source : </span>{leg.editable.remarks_general}</p>}
                <AddRemarkInline missionId={leg.mission_id} onAdded={onChanged} /></dd></div>
            </div>
          )}
          {!mobile && <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 text-xs">
            {leg.facts.filter(f => !leg.editable || !['Chauffeur', 'Intervention', 'Départ', 'Destination', 'Livré à'].includes(f.label) || f.label === 'Chauffeur').filter(f => !commun || f.label !== 'Photos').map((f, i) => (
              <div key={i} className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2"><dt className="text-ink-muted">{f.label}</dt><dd className="text-ink break-words min-w-0">{f.value}</dd></div>
            ))}
            {leg.payments?.length > 0 && <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2"><dt className="text-ink-muted">Encaissé</dt><dd className="text-ink">{leg.payments.map((p, i) => <span key={i} className="mr-2">{eur(p.amount)}{p.mode ? ` (${p.mode})` : ''}{p.driver ? ` · ${p.driver}` : ''}{p.at ? ` · ${fmt(p.at)}` : ''}</span>)}</dd></div>}
            {canBill && leg.amount_note && <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2"><dt className="text-ink-muted">Estimation</dt><dd className="text-ink">{leg.nothing_to_bill ? leg.nothing_to_bill : <>{leg.amount_note} = <b>{eur(leg.amount_htva)} HTVA</b></>}</dd></div>}
            {canBill && leg.billed_refs.length > 0 && <div className="grid grid-cols-[92px_minmax(0,1fr)] md:grid-cols-[110px_1fr] gap-2 items-center"><dt className="text-ink-muted">Facturé</dt><dd className="text-ink flex flex-wrap items-center gap-2">{eur(leg.billed_htva)} <Stamp refs={leg.billed_refs} small /> <span className="text-ink-faint text-[11px]">{refKind(leg.billed_refs[0])}</span></dd></div>}
          </dl>}

          {leg.billing_remarks?.length > 0 && (
            <div className="bg-slate-800 text-white rounded-xl px-3 py-2 text-xs space-y-1">
              {leg.billing_remarks.map((r, i) => <p key={i}><span className="text-slate-300">📝 Remarque de facturation{r.author ? ' · ' + r.author : ''} : </span><span className="font-semibold whitespace-pre-line">{r.text}</span></p>)}
            </div>
          )}
          {canBill && leg.kind !== 'out' && leg.channel !== 'parquet' && <BillingRow d={d} leg={leg} onChanged={onChanged} gmKey={shared.googleMapsKey} onApplied={onApplied} />}
          {canBill && leg.channel === 'parquet' && (
            <div className="bg-surface-2 border border-dashed rounded-xl px-3 py-2 text-xs text-ink-secondary flex flex-wrap items-center gap-2">
              <span>Circuit <b>Parquet</b> : réglé par état de frais (module Saisie, JustInvoice), pas par une facture de ce dossier.</span>
              {d.parquet?.efs?.length ? <span className="text-ink-muted">{d.parquet.efs.map(e => `EF n°${e.numero ?? '?'} ${e.status === 'refuse' ? 'refusé' : e.liquide_at ? 'liquidé' : (e.status || 'envoyé')}`).join(' · ')}</span> : null}
              <Link href="/fourriere/saisies" className="ml-auto px-2 py-0.5 rounded-lg border bg-surface text-ink-secondary hover:text-ink font-semibold">Module Saisie ↗</Link>
            </div>
          )}
          {canBill && leg.kind === 'out' && leg.channel === 'domaine' && <div className="bg-surface-2 border border-dashed rounded-xl px-3 py-2 text-xs text-ink-secondary">Facturé au <b>SPF Finances — Domaine</b> par le relevé trimestriel (Fourrière → Domaine), pas par une facture de ce dossier.</div>}

          {canBill && !mobile && !commun && <EstimationTable d={d} me={leg.letter} />}

          {leg.kind !== 'out' && !mobile && (
            <div className="flex flex-wrap gap-1.5">
              {fiche
                ? <button onClick={onToggleEmbed} className="px-2.5 py-1 rounded-lg text-xs font-semibold border bg-surface text-ink-secondary hover:text-ink">{embedOpen ? 'Replier la fiche complète' : 'Ouvrir la fiche complète'}</button>
                : <Link href={`/dispatch/dossier/${d.root_id}?open=${leg.mission_id}`} target="_blank" className="px-2.5 py-1 rounded-lg text-xs font-semibold border bg-surface text-ink-secondary hover:text-ink">Ouvrir ce groupe dans le dossier ↗</Link>}
              <Link href={`/dispatch/${leg.mission_id}?fiche=1`} className="px-2.5 py-1 rounded-lg text-xs font-semibold border bg-surface text-ink-secondary hover:text-ink">Fiche seule ↗</Link>
              <NotifyDriverButton missionId={leg.mission_id} status={leg.status} compact />
            </div>
          )}
          {leg.kind !== 'out' && mobile && (
            <div className="flex flex-wrap gap-1.5">
              <NotifyDriverButton missionId={leg.mission_id} status={leg.status} compact />
              <Link href={`/dispatch/${leg.mission_id}?fiche=1`} className="px-2.5 py-1 rounded-lg text-xs font-semibold border bg-surface text-ink-secondary">Fiche seule ↗</Link>
            </div>
          )}
          {leg.kind === 'out' && leg.channel === 'domaine' && (
            <div className="flex flex-wrap gap-1.5"><Link href="/fourriere/domaine" className="px-2.5 py-1 rounded-lg text-xs font-semibold border bg-surface text-ink-secondary hover:text-ink">Module Domaine ↗</Link></div>
          )}

          {embedOpen && fiche && leg.kind !== 'out' && (
            <div className={`border rounded-xl bg-page overflow-x-auto max-w-full ${mobile ? '' : 'md:-ml-[56px]'}`}>
              {mobile && <button onClick={onToggleEmbed} className="m-2 px-2.5 py-1 rounded-lg text-xs font-semibold border bg-surface text-ink-secondary">Replier la fiche</button>}
              <MissionDetailClient
                mission={fiche.mission} logs={fiche.logs} drivers={shared.drivers} sources={shared.sources}
                linkedParent={fiche.linkedParent} linkedChild={fiche.linkedChild}
                userName={shared.userName} userEmail={shared.userEmail} userId={shared.userId} userRole={shared.userRole}
                userModules={shared.userModules} userHasOdooAccess={shared.userHasOdooAccess} googleMapsKey={shared.googleMapsKey}
                autoDispatchStatus={fiche.autoDispatchStatus} parcZoneType={fiche.parcZoneType} embed dossierView sansCommun={!!commun}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Adresse modifiable sur place (Olivier 07/09/2026 : « quand je modifie une
// adresse dans la liste, ça redirige sur la fiche complète, c'est pas
// friendly ») : même recherche Google que la fiche, coordonnées persistées
// (géocodage = navigateur), le moteur de prix se recalcule côté API.
function EditableAddress({ value, field, missionId, gmKey, onSaved, placeholder = 'adresse à définir', hasCoords = false }: {
  value: string | null; field: 'incident' | 'destination' | 'redelivery'; missionId: string; gmKey?: string; onSaved: () => void | Promise<void>; placeholder?: string
  /** B4 (P2) : la fiche a déjà des coordonnées → on ne les efface pas sans confirmation. */
  hasCoords?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(value || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Suggestions Google rendues DANS la ligne (boutons), pas la liste flottante
  // de Google qui répond mal au toucher sur iPhone (Olivier 07/09/2026 :
  // « les adresses ne sont pas connectées à l'autocomplete »).
  const [preds, setPreds] = useState<{ id: string; main: string; sub: string }[]>([])
  const [gm, setGm] = useState<'loading' | 'ok' | 'ko'>('loading')
  const tokenRef = useRef<any>(null)
  const timerRef = useRef<any>(null)
  useEffect(() => { if (!editing) setV(value || '') }, [value, editing])
  useEffect(() => {
    if (!editing) return
    let dead = false
    loadGoogleMaps(gmKey || '').then(() => { if (!dead) { setGm('ok'); tokenRef.current = new (window as any).google.maps.places.AutocompleteSessionToken() } })
      .catch(() => { if (!dead) setGm('ko') })
    return () => { dead = true }
  }, [editing, gmKey])
  const search = (q: string) => {
    setV(q)
    if (timerRef.current) clearTimeout(timerRef.current)
    if (!q.trim() || gm !== 'ok') { setPreds([]); return }
    timerRef.current = setTimeout(() => {
      const g = (window as any).google
      try {
        new g.maps.places.AutocompleteService().getPlacePredictions({
          input: q, sessionToken: tokenRef.current, bounds: new g.maps.LatLngBounds({ lat: 49.49, lng: 2.51 }, { lat: 51.51, lng: 6.41 }),
        }, (res: any[], status: string) => {
          if (status !== g.maps.places.PlacesServiceStatus.OK || !res) { setPreds([]); return }
          setPreds(res.slice(0, 5).map(r => ({ id: r.place_id, main: r.structured_formatting?.main_text || r.description, sub: r.structured_formatting?.secondary_text || '' })))
        })
      } catch { setPreds([]) }
    }, 220)
  }
  const pick = (id: string) => {
    const g = (window as any).google
    setBusy(true)
    new g.maps.places.PlacesService(document.createElement('div')).getDetails({ placeId: id, sessionToken: tokenRef.current, fields: ['name', 'formatted_address', 'geometry', 'address_components', 'types'] }, (p: any, status: string) => {
      if (status !== g.maps.places.PlacesServiceStatus.OK || !p?.geometry) { setBusy(false); setErr('Adresse introuvable chez Google'); return }
      const addr = p.formatted_address || ''
      const isEstab = (p.types || []).some((t: string) => t === 'establishment' || t === 'point_of_interest')
      // B4 (P2) : pour la destination, le nom de l'établissement Google va dans
      // le champ « nom du lieu », pas collé dans l'adresse (doublons dans la liste).
      const display = field !== 'destination' && isEstab && p.name && !addr.startsWith(p.name) ? `${p.name}, ${addr}` : addr
      const cityComp = (p.address_components || []).find((c: any) => c.types.includes('locality')) || (p.address_components || []).find((c: any) => c.types.includes('postal_town'))
      setV(display); setPreds([])
      save(display, p.geometry.location.lat(), p.geometry.location.lng(), cityComp?.long_name, { placeName: field === 'destination' && isEstab && p.name ? p.name : undefined })
    })
  }
  const save = async (addr: string, lat: number | null, lng: number | null, city?: string, extra: { placeName?: string; borne?: string | null; sens?: string | null; keepCoords?: boolean } = {}) => {
    setBusy(true); setErr(null)
    try {
      // B4 (P2) : une adresse qui change remet la borne autoroute à zéro (sauf si on
      // vient d'en résoudre une) ; « keepCoords » = texte inchangé, on ne touche pas au GPS.
      const coords = extra.keepCoords ? {} : field === 'incident' ? { incident_lat: lat, incident_lng: lng } : field === 'destination' ? { destination_lat: lat, destination_lng: lng } : { redelivery_lat: lat, redelivery_lng: lng }
      const borne = field === 'incident' ? { incident_borne_km: extra.borne ?? null, incident_sens: extra.sens ?? null }
        : field === 'destination' ? { destination_borne_km: extra.borne ?? null, destination_sens: extra.sens ?? null } : {}
      const body: Record<string, any> = field === 'incident'
        ? { incident_address: addr || null, ...coords, ...borne, ...(city ? { incident_city: city } : {}) }
        : field === 'destination'
          ? { destination_address: addr || null, ...coords, ...borne, ...(extra.placeName ? { destination_name: extra.placeName } : {}) }
          : { redelivery_address: addr || null, ...coords }
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`) }
      setEditing(false); setPreds([]); await onSaved()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  // « Garder le texte tel quel » (B4, P2) : texte inchangé → on ferme sans toucher
  // au GPS ; autoroute (« A27 BK22.3 ») → borne SPW → coordonnées + borne + sens,
  // comme la fiche ; sinon, si la fiche a des coordonnées, on demande avant de
  // les effacer (le recalcul SNC tournerait à vide).
  const keepAsIs = async () => {
    const text = v.trim()
    if (text === (value || '').trim()) { setEditing(false); setPreds([]); return }
    if (isHighwayAddress(text)) {
      setBusy(true)
      try {
        const r = await fetch(`/api/highways/resolve-bk?address=${encodeURIComponent(text)}`)
        const j = await r.json().catch(() => ({}))
        if (r.ok && j?.ok && j.lat != null && j.lng != null) {
          const label = `${j.highway} BK ${j.borneLabel}${j.direction ? ' dir. ' + j.direction : ''}`
          setV(label)
          await save(label, j.lat, j.lng, undefined, { borne: j.borneLabel || null, sens: j.direction || null })
          return
        }
        setErr(j?.error || 'Borne introuvable — adresse gardée sans coordonnées')
      } catch { setErr('Résolution autoroute impossible') } finally { setBusy(false) }
    }
    if (hasCoords && !window.confirm('Cette adresse a des coordonnées GPS. Garder le texte tel quel les efface (le recalcul de distance ne pourra plus se faire). Continuer ?')) return
    await save(text, null, null)
  }
  if (!editing) return (
    <button type="button" onClick={() => setEditing(true)} title="Toucher pour modifier"
      className={`text-left rounded px-1 -mx-1 hover:bg-brand/10 hover:ring-1 hover:ring-brand/30 break-words ${value ? 'text-ink' : 'text-ink-faint italic'}`}>
      {value || placeholder} <span className="text-ink-faint">✎</span>{err && <span className="ml-1 text-red-600 not-italic">⚠ {err}</span>}
    </button>
  )
  return (
    <div className="space-y-1.5 min-w-0">
      <input autoFocus value={v} disabled={busy} onChange={e => search(e.target.value)} placeholder="Tape l’adresse…" autoComplete="off"
        onKeyDown={e => { if (e.key === 'Escape') { setV(value || ''); setPreds([]); setEditing(false) } }}
        className="border rounded-lg px-2 py-1.5 bg-surface text-ink text-sm w-full min-w-0" />
      {gm === 'ko' && <p className="text-amber-700 text-xs">Google indisponible : l’adresse sera gardée sans coordonnées.</p>}
      {preds.length > 0 && (
        <div className="border rounded-lg overflow-hidden bg-surface divide-y">
          {preds.map(p => (
            <button key={p.id} type="button" disabled={busy} onClick={() => pick(p.id)} className="w-full text-left px-2.5 py-2 hover:bg-brand/10 active:bg-brand/20 disabled:opacity-50">
              <span className="block text-ink text-sm font-medium">{p.main}</span>
              {p.sub && <span className="block text-ink-muted text-xs">{p.sub}</span>}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 text-xs">
        <button type="button" disabled={busy} onClick={() => { setV(value || ''); setPreds([]); setEditing(false); setErr(null) }} className="px-2.5 py-1 rounded-lg border bg-surface text-ink-secondary">Annuler</button>
        <button type="button" disabled={busy || !v.trim()} onClick={() => keepAsIs()} title="Sans suggestion Google : l’adresse est gardée telle quelle, sans coordonnées"
          className="px-2.5 py-1 rounded-lg border bg-surface text-ink-secondary disabled:opacity-50">{busy ? '…' : 'Garder le texte tel quel'}</button>
        {value && <button type="button" disabled={busy} onClick={() => save('', null, null)} className="px-2.5 py-1 rounded-lg border bg-surface text-red-700 disabled:opacity-50">Effacer</button>}
      </div>
      {err && <p className="text-red-600 text-xs">⚠ {err}</p>}
    </div>
  )
}

// ── Saisie dans l'en-tête : une ligne de résumé, le panneau au dépliage ──────
// Olivier 09/09/2026 : « quelque chose de plus discret, ça prend quasi tout
// l'écran ». Replié par défaut ; le résumé dit l'essentiel (réquisitoire,
// levée, parc) et les actions sont à un clic.
function SaisieHeaderBlock({ fiche, zoneType, onChanged }: { fiche: any; zoneType: string | null; onChanged: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false)
  const fmtD = (iso?: string | null) => iso ? new Date(iso).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : null
  const req = fiche.requisitoire_at ? `réquisitoire ${fmtD(fiche.requisitoire_at)}` : 'réquisitoire manquant'
  const levee = (fiche.levee_saisie_at || fiche.levee_saisie_date)
    ? `levée ${fiche.levee_saisie_type === 'temporaire' ? 'temporaire' : 'définitive'} ${fmtD(fiche.levee_saisie_date || fiche.levee_saisie_at)}${fiche.levee_saisie_payer === 'frais_justice' ? ' · frais de justice' : fiche.levee_saisie_payer === 'client' ? ' · à charge du client' : ''}`
    : 'pas de levée'
  const parc = fiche.status === 'parked' ? 'au parc' : fiche.status === 'to_invoice' || fiche.status === 'completed' ? 'sorti du parc' : null
  const todo = !fiche.requisitoire_at ? 'réquisitoire à annexer' : !(fiche.levee_saisie_at || fiche.levee_saisie_date) ? null : fiche.status === 'parked' && fiche.levee_saisie_type !== 'temporaire' ? 'véhicule à sortir du parc' : null
  return (
    <div className="mt-2 text-xs bg-surface-2 border rounded-xl px-3 py-1.5">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex flex-wrap items-center gap-x-2 gap-y-0.5 text-left">
        <span className="text-ink-muted font-semibold">🚔 Saisie</span>
        <span className={fiche.requisitoire_at ? 'text-ink-secondary' : 'text-red-700 font-semibold'}>{req}</span>
        <span className="text-ink-faint">·</span>
        <span className="text-ink-secondary">{levee}</span>
        {parc && <><span className="text-ink-faint">·</span><span className="text-ink-secondary">{parc}</span></>}
        {todo && <span className="ml-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold">{todo}</span>}
        <span className="ml-auto text-brand font-semibold">{open ? 'Replier ▴' : 'Actions ▾'}</span>
      </button>
      {open && (
        <div className="mt-2 pt-2 border-t">
          <SaisiePanel mission={fiche} onChanged={onChanged} forceSaisie={zoneType === 'saisie' && !['police_saisie', 'police_mg', 'police_rodeo', 'police_avp'].includes(String(fiche.source || ''))} />
        </div>
      )}
    </div>
  )
}

// ── Sortie du parc depuis l'en-tête (véhicule restitué / enlevé) ─────────────
// Olivier 09/09/2026. Pas de facture ici : la facturation se fait par
// « Facturer » (Odoo) ou par l'état de frais. Gardes serveur : contrôle de
// sortie des épaves, scénario SNC, levée de saisie.
function ExitParcFromDossier({ d, onDone }: { d: Dossier; onDone: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const go = async (reason: 'restitution' | 'enlevement_transporteur') => {
    const who = reason === 'restitution' ? 'restitué au client / propriétaire' : 'enlevé par un transporteur'
    if (!window.confirm(`Le véhicule ${d.vehicle.plate || ''} est ${who} ?\n\nLa fiche sort du parc maintenant : le gardiennage s'arrête, la place est libérée. Aucune facture n'est créée ici.`)) return
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${d.root_id}/exit-parc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Sortie impossible')
      await onDone()
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs bg-surface-2 border rounded-xl px-3 py-1.5">
      <span className="text-ink-muted font-semibold">🅿 Sortie du parc</span>
      <button disabled={busy} onClick={() => go('restitution')} className="px-2.5 py-1 rounded-lg border bg-surface text-ink font-medium hover:border-brand/50 disabled:opacity-50">🔑 Restitué au client</button>
      <button disabled={busy} onClick={() => go('enlevement_transporteur')} className="px-2.5 py-1 rounded-lg border bg-surface text-ink font-medium hover:border-brand/50 disabled:opacity-50">🚛 Enlevé par un transporteur</button>
      <span className="text-ink-faint">gardiennage arrêté, place libérée, pas de facture ici</span>
      {err && <span className="text-red-600">⚠ {err}</span>}
    </div>
  )
}

// ── Relivrer depuis le groupe Gardiennage ──────────────────────────────────
// Audit B7 (08/09/2026) : même modale que la fiche (assistance qui reprend —
// obligatoire pour Siabis —, instructions chauffeur, tarif imposé). « Au parc »
// se lit sur le statut de la racine, pas seulement sur un volet gardiennage.
function RelivrerFromDossier({ d, leg, gmKey, onDone }: { d: Dossier; leg: DossierLeg; gmKey: string; onDone: () => void }) {
  const relOpen = d.legs.find(l => l.kind === 'rel' && l.open)
  if (relOpen) return <span className="text-ink-secondary">Relivraison en cours : groupe <b className="font-mono">{relOpen.letter}</b>{relOpen.driver_name ? ` · ${relOpen.driver_name}` : ''}</span>
  const relDone = [...d.legs].reverse().find(l => l.kind === 'rel')
  const rootLeg = d.legs.find(l => l.mission_id === d.root_id)
  const atParc = d.legs.some(l => l.kind === 'gard' && l.open) || rootLeg?.status === 'parked'
  if (!atParc) return <span className="text-ink-muted">{relDone ? `Relivrée · groupe ${relDone.letter}${relDone.driver_name ? ' · ' + relDone.driver_name : ''}` : 'Véhicule pas au parc : rien à relivrer pour l’instant'}</span>
  const saisieWarning = String(d.source || '') === 'police_saisie' && !!d.parquet && d.parquet.state !== 'clos'
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <RelivraisonModalButton compact missionId={d.root_id} currentAddress={leg.redelivery_address || ''} currentReprise={(leg as any).redelivery_source ?? null} currentConsignes={(leg as any).redelivery_driver_comments ?? null} currentTarifHtva={(leg as any).redelivery_imposed_htva ?? null} gmKey={gmKey} onDone={onDone} parentSource={d.source || ''} saisieWarning={saisieWarning} />
      {!(leg.redelivery_address || '').trim() && <span className="text-amber-700 text-[11px]">adresse à renseigner d’abord</span>}
    </span>
  )
}

// ── Scénario SNC + balisage (audit B5) ─────────────────────────────────────
function SncScenarioInline({ missionId, source, scenario, balisage, onSaved, closed = false }: { missionId: string; source: string | null; scenario: string | null; balisage: boolean; onSaved: () => void | Promise<void>; closed?: boolean }) {
  const [cur, setCur] = useState(scenario || '')
  const [bal, setBal] = useState(balisage)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { setCur(scenario || '') }, [scenario])
  useEffect(() => { setBal(balisage) }, [balisage])
  const src = String(source || '').toLowerCase()
  // Fiche clôturée : plus de chauffeur pour choisir — le scénario est obligatoire.
  const opts: [string, string][] = [
    ...(closed ? [] : [['', '🤷 Laisser le chauffeur choisir'] as [string, string]]), ['dsp', '🔧 DSP — dépannage sur place'],
    ...(src === 'police_snc' ? [['rem_client', '🚛 REM client — paiement immédiat'] as [string, string]] : []),
    ...(src === 'sia_couvert' ? [['rem_direct', '🚛 REM directe'] as [string, string]] : []),
    ['rem_depot', '🏢 REM dépôt Pepinster'],
  ]
  const save = async (body: Record<string, any>) => {
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`) }
      await onSaved()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <select value={cur} disabled={busy} onChange={e => { const k = e.target.value; setCur(k); save({ snc_scenario: k || null, ...(k === 'dsp' ? { mission_type: 'depannage' } : k.startsWith('rem_') ? { mission_type: 'remorquage' } : {}) }) }}
        className="border rounded px-1.5 py-0.5 bg-surface text-ink text-xs max-w-[240px]">
        {opts.map(([k, l]) => <option key={k || 'none'} value={k}>{l}</option>)}
      </select>
      <label className="inline-flex items-center gap-1 text-xs text-ink-secondary"><input type="checkbox" checked={bal} disabled={busy} onChange={e => { setBal(e.target.checked); save({ snc_requires_balisage: e.target.checked }) }} /> balisage (SIABAL)</label>
      {err && <span className="text-red-600">⚠ {err}</span>}
    </span>
  )
}

// ── Source : vers un Siabis sur une fiche clôturée, le scénario est demandé ──
// dans la foulée (Olivier 12/09/2026 : scénario obligatoire, jamais « non
// sélectionné » en facturation). Le serveur refuse sinon.
function SourceSelectInline({ value, options, missionId, closed, scenario, onSaved }: {
  value: string | null; options: [string, string][]; missionId: string; closed: boolean; scenario: string | null; onSaved: () => void | Promise<void>
}) {
  const [pending, setPending] = useState<string | null>(null)
  const [sc, setSc] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const label = options.find(o => o[0] === value)?.[1] || value || '—'
  const patch = async (body: Record<string, any>) => {
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`) }
      setPending(null); setSc(''); await onSaved()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  // Le serveur déduit le scénario quand la clôture le dit (DSP / REM dépôt /
  // REM directe) ; il ne renvoie need_scenario qu'en cas d'hésitation → modale.
  const change = async (next: string) => {
    if (!next || next === value) return
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: next }) })
      const j = await r.json().catch(() => ({}))
      if (r.ok) { await onSaved(); return }
      if (j.need_scenario) { setPending(next); setSc(''); return }
      throw new Error(j.error || `HTTP ${r.status}`)
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  void closed; void scenario
  const scOpts: [string, string][] = pending === 'police_snc'
    ? [['dsp', '🔧 DSP — dépannage sur place'], ['rem_client', '🚛 REM client — paiement immédiat'], ['rem_depot', '🏢 REM dépôt Pepinster']]
    : [['dsp', '🔧 DSP — dépannage sur place'], ['rem_direct', '🚛 REM directe'], ['rem_depot', '🏢 REM dépôt Pepinster']]
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select value={pending || value || ''} disabled={busy} onChange={e => change(e.target.value)} title={label}
        className="border rounded px-1.5 py-0.5 bg-surface text-ink text-xs max-w-[220px]">
        {!value && <option value="">—</option>}
        {!options.some(o => o[0] === value) && value && <option value={value}>{value}</option>}
        {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {pending && (
        <span className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-xs">
          <span className="text-amber-900 font-semibold">Scénario Siabis obligatoire :</span>
          <select value={sc} disabled={busy} onChange={e => setSc(e.target.value)} className="border rounded px-1.5 py-0.5 bg-surface text-ink text-xs">
            <option value="">— choisir —</option>
            {scOpts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <button type="button" disabled={busy || !sc} onClick={() => patch({ source: pending, snc_scenario: sc, mission_type: sc === 'dsp' ? 'depannage' : 'remorquage' })}
            className="px-2 py-0.5 rounded border bg-brand text-white font-semibold disabled:opacity-50">Valider</button>
          <button type="button" disabled={busy} onClick={() => { setPending(null); setSc('') }} className="px-2 py-0.5 rounded border bg-surface text-ink-secondary">Annuler</button>
        </span>
      )}
      {err && <span className="text-red-600">⚠ {err}</span>}
    </span>
  )
}

// ── Ajouter une remarque (audit B2) ────────────────────────────────────────
function AddRemarkInline({ missionId, onAdded }: { missionId: string; onAdded: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="mt-0.5 px-2 py-0.5 rounded border bg-surface text-ink-secondary text-[11px] font-semibold hover:text-ink">➕ Remarque</button>
      {open && <RemarksAddModal missionId={missionId} onClose={() => setOpen(false)} onAdded={() => { setOpen(false); onAdded() }} />}
    </>
  )
}

// ── Liste déroulante modifiable (type, source) ─────────────────────────────
function EditableSelect({ value, options, missionId, field, onSaved }: {
  value: string | null; options: [string, string][]; missionId: string; field: string; onSaved: () => void | Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const label = options.find(o => o[0] === value)?.[1] || value || '—'
  const change = async (next: string) => {
    if (!next || next === value) return
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: next }) })
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`) }
      await onSaved()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  return (
    <span className="inline-flex items-center gap-1">
      <select value={value || ''} disabled={busy} onChange={e => change(e.target.value)} title={label}
        className="border rounded px-1.5 py-0.5 bg-surface text-ink text-xs max-w-[220px]">
        {!value && <option value="">—</option>}
        {!options.some(o => o[0] === value) && value && <option value={value}>{value}</option>}
        {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {err && <span className="text-red-600">⚠ {err}</span>}
    </span>
  )
}

// ── Date et heure modifiables (intervention / RDV) ─────────────────────────
function EditableDateTime({ value, missionId, field, onSaved }: { value: string | null; missionId: string; field: string; onSaved: () => void | Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const toLocal = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}` }
  const [v, setV] = useState(toLocal(value))
  useEffect(() => { if (!editing) setV(toLocal(value)) }, [value, editing])
  const save = async () => {
    const next = v ? new Date(v).toISOString() : null
    if ((next || '') === (value ? new Date(value).toISOString() : '')) { setEditing(false); return }
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: next }) })
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`) }
      setEditing(false); await onSaved()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  if (!editing) return (
    <button type="button" onClick={() => setEditing(true)} title="Date et heure d’intervention — toucher pour modifier"
      className={`text-left rounded px-1 -mx-1 hover:bg-brand/10 hover:ring-1 hover:ring-brand/30 ${value ? 'text-ink' : 'text-ink-faint italic'}`}>
      🕒 {value ? new Date(value).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'date d’intervention'}{err && <span className="ml-1 text-red-600 not-italic">⚠ {err}</span>}
    </button>
  )
  return (
    <span className="inline-flex items-center gap-1">
      <input type="datetime-local" autoFocus value={v} disabled={busy} onChange={e => setV(e.target.value)} onBlur={save}
        onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setV(toLocal(value)); setEditing(false) } }}
        className="border rounded px-1.5 py-0.5 bg-surface text-ink text-xs" />
    </span>
  )
}

// ── Valeur modifiable d'un clic (client, véhicule…) ────────────────────────
function EditableText({ value, placeholder, missionId, field, onSaved, onSavedValue, mono, upper, numeric }: {
  value: string | null; placeholder: string; missionId: string; field: string; onSaved: () => void | Promise<void>; onSavedValue?: (v: string) => void; mono?: boolean; upper?: boolean
  /** B6 (P2) : kilométrage en nombre entier (la colonne est un integer). */
  numeric?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(value || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { if (!editing) setV(value || '') }, [value, editing])
  const save = async () => {
    const next = numeric ? v.replace(/[^\d]/g, '') : upper ? v.trim().toUpperCase() : v.trim()
    if (next === (value || '')) { setEditing(false); return }
    setBusy(true); setErr(null)
    try {
      const payload = numeric ? (next ? Number(next) : null) : next
      const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: payload }) })
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`) }
      setEditing(false); onSavedValue?.(next); await onSaved()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  if (!editing) return (
    <button type="button" onClick={() => setEditing(true)} title="Cliquer pour modifier"
      className={`text-left rounded px-1 -mx-1 hover:bg-brand/10 hover:ring-1 hover:ring-brand/30 ${mono ? 'font-mono' : ''} ${value ? 'text-ink' : 'text-ink-faint italic'}`}>
      {value || placeholder}{err && <span className="ml-1 text-red-600 not-italic">⚠ {err}</span>}
    </button>
  )
  return (
    <input autoFocus value={v} disabled={busy} onChange={e => setV(e.target.value)} placeholder={placeholder} inputMode={numeric ? 'numeric' : undefined} pattern={numeric ? '[0-9]*' : undefined}
      onBlur={save} onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setV(value || ''); setEditing(false) } }}
      className={`border rounded px-1.5 py-0.5 bg-surface text-ink text-xs w-full max-w-[260px] min-w-0 ${mono ? 'font-mono' : ''}`} />
  )
}

// ── Client de facturation du groupe (hérité du dossier, modifiable) ───────
// allLegs : depuis l'en-tête du dossier, le client choisi s'applique à TOUS les
// groupes d'un coup ; un groupe se corrige ensuite sur sa propre ligne
// (Olivier 08/09/2026).
function BillingRow({ d, leg, onChanged, gmKey, allLegs = false, onApplied }: { d: Dossier; leg: DossierLeg; onChanged: () => void | Promise<void>; gmKey?: string; allLegs?: boolean; onApplied?: (ids: string[], c: { id: number | null; name: string | null }) => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<{ id: number; name: string }[]>([])
  const [searching, setSearching] = useState(false)
  const [editing, setEditing] = useState(false)
  const [creating, setCreating] = useState(false)
  // Préremplissage du formulaire « Créer un client » : carte d'identité lue au
  // comptoir, photo de la carte, ou saisie par le client sur l'écran comptoir.
  const [prefill, setPrefill] = useState<any>(null)
  const fromEid = (e: EidData) => {
    setPrefill({ name: [e.firstName, e.lastName].filter(Boolean).join(' ').trim() || undefined, phone: e.phone || undefined, email: e.email || undefined,
      street: e.street || undefined, zip: e.zip || undefined, city: e.city || undefined, country: e.country || undefined, countryCode: countryToIso(e.country) })
    setCreating(true)
  }
  const fromManual = (m: ManualClientData) => {
    setPrefill({ name: m.name || undefined, phone: m.phone || undefined, email: m.email || undefined, street: m.street || undefined, zip: m.zip || undefined,
      city: m.city || undefined, country: m.country || undefined, countryCode: m.countryCode || countryToIso(m.country), vat: m.vat || undefined, isCompany: m.isCompany || undefined })
    setCreating(true)
  }
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Affichage optimiste : dès que le PATCH a réussi, on montre le nouveau client
  // sans attendre le rechargement du dossier (Olivier 07/09 : « il faut que je
  // l'encode deux fois »).
  const [local, setLocal] = useState<{ id: number | null; name: string | null } | null>(null)
  const timer = useRef<any>(null)
  useEffect(() => { setLocal(null) }, [leg.billed_to_id, leg.billed_to_name])
  useEffect(() => {
    if (q.trim().length < 3) { setResults([]); setSearching(false); return }
    clearTimeout(timer.current); setSearching(true)
    timer.current = setTimeout(async () => {
      try { const j = await fetch(`/api/odoo/search-client?q=${encodeURIComponent(q.trim())}`).then(r => r.json()); setResults(j.clients || []) } catch {}
      finally { setSearching(false) }
    }, 300)
  }, [q])
  const shownId   = local ? local.id : (allLegs ? d.billed_to.id : leg.billed_to_id)
  const shownName = local ? local.name : (allLegs ? d.billed_to.name : leg.billed_to_name)
  const inherited = allLegs || (shownId ?? null) === (d.billed_to.id ?? null)
  // « Client du dossier » se lit sur la fiche RACINE : si elle sort de la liste
  // (groupe facturé au Parquet), le choix n'est écrit nulle part et l'écran
  // revient à « à définir » au rechargement. La racine en fait donc toujours
  // partie. Olivier 09/09/2026.
  const targets   = allLegs
    ? Array.from(new Set([d.root_id, ...d.legs.filter(l => l.kind !== 'out' && l.channel !== 'parquet').map(l => l.mission_id)]))
    : [leg.mission_id]
  const save = async (c: { id: number | null; name: string | null }) => {
    setBusy(true); setErr(null)
    try {
      const rs = await Promise.all(targets.map(id => fetch(`/api/missions/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ billed_to_id: c.id, billed_to_name: c.name }) })))
      const bad = rs.find(r => !r.ok)
      if (bad) { const j = await bad.json().catch(() => ({})); throw new Error(j.error || `HTTP ${bad.status}`) }
      setLocal(c); setEditing(false); setQ(''); setResults([])
      onApplied?.(targets, c)
      await onChanged()
    } catch (e: any) { setErr(String(e.message || e)) } finally { setBusy(false) }
  }
  return (
    <div className={`flex flex-wrap items-center gap-2 text-xs ${allLegs ? '' : 'bg-surface-2 border border-dashed rounded-xl px-3 py-2'}`}>
      <span className="text-ink-muted">{allLegs ? 'Client du dossier' : 'Facturer à'}</span>
      {!editing ? (
        <>
          <button disabled={busy} onClick={() => setEditing(true)} className="border rounded-lg px-2.5 py-1 bg-surface text-ink font-medium min-w-[200px] text-left hover:border-brand/50">{busy ? '⏳ ' : ''}{shownName || '— à définir'} <span className="text-ink-faint float-right">▾</span></button>
          {allLegs
            ? <span className="text-ink-faint text-[11px]" title={`Choisir ici applique le client à tous les groupes${d.legs.some(l => l.channel === 'parquet') ? ' sauf ceux facturés au Parquet (état de frais)' : ''} ; un groupe se corrige sur sa ligne`}>→ tous les groupes{d.legs.some(l => l.channel === 'parquet') ? ' (hors Parquet)' : ''}</span>
            : inherited
            ? <span className="text-ink-faint text-[11px]">= client du dossier</span>
            : <span className="text-amber-700 dark:text-amber-300 text-[11px] font-semibold">⚠ différent du dossier ({d.billed_to.name || '—'})</span>}
          {!inherited && d.billed_to.id != null && (
            <button disabled={busy} onClick={() => save({ id: d.billed_to.id, name: d.billed_to.name })} className="ml-auto text-[11px] border border-dashed rounded-lg px-2 py-0.5 text-ink-muted hover:text-ink">Revenir au client du dossier</button>
          )}
          {err && <span className="text-red-600 text-[11px]">{err}</span>}
        </>
      ) : (
        <div className="relative flex-1 min-w-[240px]">
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Chercher un client (3 lettres min.)" className="w-full border-2 border-brand/60 rounded-lg px-3 h-10 bg-surface text-ink text-sm" />
          <button onClick={() => { setEditing(false); setQ('') }} aria-label="Fermer" className="absolute right-1 top-0 h-10 w-9 text-ink-muted text-sm">✕</button>
          <div className="flex items-center gap-3 flex-wrap mt-1.5 text-[11px]">
            <span className="text-ink-faint">ou compléter depuis</span>
            <EidImportButton onImport={fromEid} missionId={d.root_id} />
            <IdPhotoButton onImport={fromEid} />
            <ManualInfoButton onImport={fromManual} />
          </div>
          {q.trim().length >= 3 && (
            // Dans le flux de la page (plus en surimpression) : le bloc coupait la liste, on ne voyait que la 1re ligne
            // (Olivier 30/11/2026 : « pas très visible »).
            <div className="mt-2 bg-surface-2 border-2 border-brand/60 rounded-xl shadow-lg max-h-72 overflow-auto divide-y divide-[color:var(--border)]">
              {results.map(c => <button key={c.id} disabled={busy} onClick={() => save(c)} className="block w-full text-left px-3 min-h-[40px] py-2 text-sm font-medium text-ink hover:bg-brand/15">{c.name} <span className="text-ink-muted text-xs">#{c.id}</span></button>)}
              {searching && <div className="px-3 py-2 text-sm text-ink-muted">Recherche…</div>}
              {!searching && results.length === 0 && <div className="px-3 py-2 text-sm text-ink-muted">Aucun client ne correspond.</div>}
              {!searching && <button onClick={() => setCreating(true)} className="block w-full text-left px-3 min-h-[40px] py-2 text-sm font-semibold text-brand hover:bg-brand/10">＋ Créer « {q.trim()} » comme nouveau client</button>}
            </div>
          )}
        </div>
      )}
      {creating && (
        <CreateClientModal initialName={q.trim()} prefill={prefill || undefined} gmKey={gmKey} onClose={() => { setCreating(false); setPrefill(null) }}
          onCreated={(c: any) => { setCreating(false); setPrefill(null); save({ id: Number(c.id), name: String(c.name || prefill?.name || q.trim()) }) }} />
      )}
    </div>
  )
}

// ── Estimation de tout le dossier, ligne courante en surbrillance ─────────
function EstimationTable({ d, me }: { d: Dossier; me: string }) {
  return (
    <div className="border rounded-xl overflow-x-auto text-xs max-w-full">
      <div className="bg-surface-2 px-3 py-1.5 font-semibold text-ink-secondary flex justify-between"><span>Estimation du dossier {d.ref}</span><span>HTVA · <span className="font-normal">TVAC</span></span></div>
      <table className="w-full min-w-[420px]">
        <tbody>
          {d.legs.map(l => {
            const done = isLegBilled(l)
            return (
              <tr key={l.letter} className={`border-t ${l.letter === me ? 'bg-brand/10 text-ink font-semibold' : done ? 'text-ink-faint' : 'text-ink-secondary'}`}>
                <td className="px-3 py-1">
                  <span className="font-mono">{l.letter}</span> {l.title}{l.kind === 'gard' && l.days != null ? ` ${l.days} j` : ''}{l.letter === me ? ' · cette fiche' : ''}
                  {done && <span className="ml-2 inline-block align-middle"><Stamp refs={l.billed_refs} small /></span>}
                  {!done && l.billed_htva > 0 && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${TONE.warn}`}>partiel {eur(l.billed_htva)}</span>}
                  {l.open && l.kind === 'gard' && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${TONE.live}`}>en cours</span>}
                  {!l.billed_inherited && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${TONE.warn}`}>→ {l.billed_to_name || '?'}</span>}
                  {l.nothing_to_bill && <span className="ml-1.5 text-ink-faint">({l.nothing_to_bill})</span>}
                </td>
                <td className="px-3 py-1 text-right tabular-nums whitespace-nowrap">{eur(l.amount_htva)} <span className="text-ink-muted font-normal">· {tvac(l.amount_htva)}</span></td>
              </tr>
            )
          })}
          <tr className="border-t bg-surface-2 text-ink font-bold"><td className="px-3 py-1">Total du dossier</td><td className="px-3 py-1 text-right tabular-nums">{eur(d.totals.estimated)} <span className="text-ink-muted font-normal">· {tvac(d.totals.estimated)}</span></td></tr>
          <tr className="border-t bg-surface-2 text-ink font-bold"><td className="px-3 py-1">Reste à facturer</td><td className="px-3 py-1 text-right tabular-nums">{eur(d.totals.remaining)} <span className="text-ink-muted font-normal">· {tvac(d.totals.remaining)}</span></td></tr>
        </tbody>
      </table>
      {d.invoices.length > 0 && (
        <div className="border-t px-3 py-1.5 text-[11px] text-ink-muted">
          Factures : {d.invoices.map(i => <span key={i.number} className="mr-3 inline-flex items-center gap-1.5">{i.url ? <a href={i.url} target="_blank" rel="noreferrer" title={i.number}><Stamp refs={[i.number]} small /></a> : <Stamp refs={[i.number]} small />}<span className="text-ink-faint">{refKind(i.number)} · couvre {i.covers.join(' ')} · {eur(i.amount)}</span></span>)}
        </div>
      )}
    </div>
  )
}


// ── B6 (P2, 11/09/2026) : plaque modifiée en ligne → proposer le véhicule Odoo ──
// La fiche relance la recherche à chaque plaque et relie l'identifiant Odoo ; en
// ligne, l'ancien identifiant restait et le parc Odoo pointait sur le mauvais
// véhicule. Ici : proposition après la sauvegarde, lien en un clic, champs vides
// complétés depuis Odoo (source de vérité), jamais écrasés.
function OdooVehicleSuggest({ missionId, plate, current, onDone }: {
  missionId: string; plate: string; current: { brand: string | null; model: string | null; vin: string | null }; onDone: () => void | Promise<void>
}) {
  const [list, setList] = useState<any[] | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let dead = false
    fetch(`/api/odoo/search-vehicle?q=${encodeURIComponent(plate)}`).then(r => r.json()).then(j => { if (!dead) setList(j.vehicles || []) }).catch(() => { if (!dead) setList([]) })
    return () => { dead = true }
  }, [plate])
  const link = async (v: any) => {
    setBusy(true)
    try {
      const body: Record<string, any> = { odoo_vehicle_id: v.id }
      if (!current.brand && v.brand) body.vehicle_brand = v.brand
      if (!current.model && v.model) body.vehicle_model = v.model
      if (!current.vin && v.vin) body.vehicle_vin = v.vin
      await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      await onDone()
    } finally { setBusy(false) }
  }
  if (list === null) return <p className="text-[11px] text-ink-muted">Recherche du véhicule dans l'ERP…</p>
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] bg-surface-2 border rounded-lg px-2 py-1.5">
      <span className="text-ink-muted">{list.length ? 'Véhicule lié pour cette plaque :' : 'Aucun véhicule enregistré pour cette plaque — il sera créé à la facturation.'}</span>
      {list.slice(0, 3).map(v => (
        <button key={v.id} type="button" disabled={busy} onClick={() => link(v)} className="px-2 py-0.5 rounded border bg-surface text-ink font-semibold hover:bg-brand/10 disabled:opacity-50">
          🔗 {v.plate} {[v.brand, v.model].filter(Boolean).join(' ')}
        </button>
      ))}
      <button type="button" disabled={busy} onClick={() => onDone()} className="px-2 py-0.5 rounded border bg-surface text-ink-secondary">Ignorer</button>
    </div>
  )
}

// ── Garantie de paiement d'une assistance (maquette validée 04/11/2026) ───────────────────────
// Qui paie quoi : la part de l'assistance (plafonnée) et le solde du client, gardiennage inclus
// ou exclu au choix. « Facturer la part de l'assistance » crée sa facture en brouillon ; la
// facture du client et la restitution ne demandent ensuite que le solde.
function GarantiePanel({ dossierId, canBill, onChanged }: { dossierId: string; canBill: boolean; onChanged: () => void | Promise<void> }) {
  const [list, setList] = useState<any[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const load = useCallback(async () => {
    try { const r = await fetch(`/api/dossier/${dossierId}/garantie`, { cache: 'no-store' }); const j = await r.json(); setList(r.ok ? j.garanties || [] : []) } catch { setList([]) }
  }, [dossierId])
  useEffect(() => { load() }, [load])
  if (!list || !list.length) return null
  const e2 = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
  async function call(method: 'PATCH' | 'POST', body: any, key: string) {
    setBusy(key); setErr(null); setDone(null)
    try {
      const r = await fetch(`/api/dossier/${dossierId}/garantie`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await r.json()
      if (!r.ok || j.ok === false) throw new Error(j.error || `Erreur ${r.status}`)
      if (method === 'POST') setDone('Facture de l’assistance créée en brouillon. Le client ne paie plus que le solde.')
      await load(); await onChanged()
    } catch (e: any) { setErr(e.message || 'Erreur réseau') } finally { setBusy(null) }
  }
  return (
    <div className="space-y-2">
      {list.map(g => {
        const p = g.plan, validated = g.invoice?.state === 'posted'
        return (
          <div key={g.id} className="rounded-xl border-2 border-emerald-600/50 bg-emerald-600/5 px-3 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-emerald-800 dark:text-emerald-300">💶 Garantie de paiement</span>
              <span className="text-ink">{g.assistance}</span>
              <span className="text-ink-muted">dossier <b className="font-mono text-ink">{g.dossier_ref || '—'}</b></span>
              <span className="text-ink-muted">jusqu’à <b className="text-ink">{g.amount_ttc != null ? e2(Number(g.amount_ttc)) : '—'} TVAC</b></span>
              {g.doc_url && <a href={g.doc_url} target="_blank" rel="noreferrer" className="text-brand underline">voir la garantie</a>}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-ink-muted">Gardiennage</span>
              <div className="inline-flex rounded-lg border overflow-hidden">
                {[{ v: false, l: 'Exclu (client)' }, { v: true, l: 'Inclus' }].map(o => (
                  <button key={String(o.v)} disabled={!canBill || validated || !!busy} onClick={() => g.gardiennage_inclus !== o.v && call('PATCH', { id: g.id, gardiennage_inclus: o.v }, 'gard' + g.id)}
                    className={`min-h-[44px] sm:min-h-0 px-3 py-1.5 font-semibold ${g.gardiennage_inclus === o.v ? 'bg-emerald-600 text-white' : 'bg-surface text-ink-secondary hover:bg-surface-2'} disabled:opacity-60`}>{o.l}</button>
                ))}
              </div>
            </div>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:max-w-3xl gap-2">
              <div className="rounded-lg bg-surface border px-3 py-2">
                <div className="text-ink-muted">Part de l’assistance{p.plafond_atteint ? ' (plafond atteint)' : ''}</div>
                <div className="text-ink text-base font-bold tabular-nums">{e2(p.assistance_ttc)} <span className="text-[10px] font-normal text-ink-muted">TVAC</span></div>
                <div className="text-ink-muted">{p.parts.filter((x: any) => x.part_htva > 0).map((x: any) => `${x.letter} ${x.title}`).join(' · ') || 'tarif du remorquage pas encore calculé'}</div>
              </div>
              <div className="rounded-lg bg-surface border px-3 py-2">
                <div className="text-ink-muted">Solde à payer par le client{g.client_name ? ` (${g.client_name})` : ''}</div>
                <div className="text-ink text-base font-bold tabular-nums">{e2(p.client_ttc)} <span className="text-[10px] font-normal text-ink-muted">TVAC</span></div>
                <div className="text-ink-muted">{p.hors_garantie.length ? `dont non couvert : ${p.hors_garantie.map((h: any) => `${h.letter} ${h.title}`).join(' · ')}` : 'reste au-delà de la garantie'} · la sortie du parc attend ce paiement</div>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {g.invoice ? (
                <span className="text-ink-secondary">{validated ? '✓ Facture de l’assistance validée' : '🧾 Facture de l’assistance en brouillon'}{g.invoice.url && <> · <a href={g.invoice.url} target="_blank" rel="noreferrer" className="text-brand underline">Ouvrir dans Odoo</a></>}</span>
              ) : canBill ? (
                <button disabled={!!busy || p.assistance_htva <= 0} onClick={() => call('POST', { id: g.id }, 'bill' + g.id)} className="min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">
                  {busy === 'bill' + g.id ? '⏳ Facturation…' : `Facturer la part de l’assistance (${e2(p.assistance_ttc)} TVAC)`}
                </button>
              ) : null}
              {busy && busy.startsWith('gard') && <span className="text-ink-muted">⏳ Recalcul…</span>}
            </div>
            {err && <p className="mt-1.5 text-red-700 dark:text-red-300">⚠ {err}</p>}
            {done && <p className="mt-1.5 text-emerald-800 dark:text-emerald-300">✓ {done}</p>}
          </div>
        )
      })}
    </div>
  )
}
