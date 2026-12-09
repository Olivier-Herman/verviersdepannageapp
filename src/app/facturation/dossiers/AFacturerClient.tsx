'use client'
// src/app/facturation/dossiers/AFacturerClient.tsx
//
// « À FACTURER » — refonte 16/09/2026 (artefact HunVFDnNSQSBiK9VMhmJdu, validé),
// pilote Olivier + Jona (flag facturation_v2). Même lecture que les états de
// frais : une FRISE par dossier (Intervention → Clôture → Montant → Facture →
// Payé), une seule PROCHAINE ACTION, et un badge qui dit QUI A LA MAIN :
//   À nous · Robot (auto-facturation, heure annoncée) · Chez eux (assisteur :
//   COMEX, Hexalite, Comet, Kaze, Parquet, Domaine) · Client (facture émise,
//   paiement suivi dans Odoo) · En cours (parc / relivraison).
// Décisions Olivier 16/09 : le robot ne facture que les missions sèches DSP/REM
// des assisteurs configurés ; combinés, transports, particuliers, garages =
// manuel ; l'encaissement bureau se fait dans Odoo (jamais de bouton Encaisser).
// La mécanique de données (éligibilité robot, COMEX, modale Facturer) est celle
// de DossiersClient. Aucun tarif calculé dans la liste (Olivier 02/10/2026) :
// le montant s'affiche à l'ouverture du dossier, seul endroit de calcul. Ne
// restent que les montants réels (factures, encaissements, montant Touring).

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { Dossier, DossierLeg } from '@/lib/dossier/build'
import BillingModal, { cleanRef, isLegBilled, canPickLeg } from '@/components/dossier/BillingModal'
import TabLegend from '@/components/ui/TabLegend'

const eur = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
const fmtDay = (v: string | null | undefined) => v ? new Date(v).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit' }) : ''
const fmtDT  = (v: string | null | undefined) => v ? new Date(v).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
const fmtHM  = (v: string | null | undefined) => v ? new Date(v).toLocaleTimeString('fr-BE', { timeZone: 'Europe/Brussels', hour: '2-digit', minute: '2-digit' }) : ''
const daysSince = (v?: string | null) => v ? Math.max(0, Math.floor((Date.now() - new Date(v).getTime()) / 86400000)) : null
const AUTO_MAX = 500

// ── Groupes assureur (mêmes règles que la liste par dossier) ─────────────────
interface SourceGroup { key: string; label: string; sources: string[] | null }
const GROUP_LABELS: Record<string, string> = { vab: 'VAB', kaze: 'Kaze · Ethias · P&V · IMA', mondial: 'Mondial', axa: 'AXA', touring: 'Touring' }
const buildGroups = (bg: Record<string, string[]>): SourceGroup[] => [{ key: 'all', label: 'Toutes (hors Touring)', sources: null }, ...Object.keys(GROUP_LABELS).map(k => ({ key: k, label: GROUP_LABELS[k], sources: bg[k] || [] }))]
const isTouringBilled = (d: Dossier) => /touring/i.test(String(d.billed_to.name || '')) || d.legs.some(l => /touring/i.test(String(l.billed_to_name || '')))
const inGroup = (d: Dossier, g: SourceGroup) => {
  const source = (d.source || '').toLowerCase()
  const isTransport = String(d.root_type || '').toLowerCase() === 'transport'
  // Groupe Touring = le circuit COMEX (source touring / TGR) et le Siabis couvert.
  // Un Siabis NON couvert facturé à Touring (client remis à la main, 16/09/2026,
  // 2JEM405) reste dans la liste générale : ce n'est pas un dossier COMEX.
  const touring = (source === 'touring' || source === 'tgr_touring' || (isTouringBilled(d) && source !== 'police_snc')) && !(source === 'touring' && isTransport)
  return g.sources === null ? !touring : g.key === 'touring' ? touring : !!source && g.sources.includes(source)
}

export type AutoInfo = { status: string; eligibleAt?: string; reason?: string }
export type ComexInfo = { id: string; verdict: string | null; montant: number | null; accepted_at: string | null; dossier: string | null }

const isOdoo = (l: DossierLeg) => (l.channel || 'odoo') === 'odoo'
const ready  = (d: Dossier) => d.legs.filter(l => isOdoo(l) && (canPickLeg(l) || (l.amount_unknown && !isLegBilled(l) && !l.nothing_to_bill)) && !(l.kind === 'gard' && l.open))
const isCircuitLegs = (d: Dossier) => d.legs.some(l => !isOdoo(l) && !isLegBilled(l) && !l.nothing_to_bill) && ready(d).length === 0
const isDone = (d: Dossier) => !!d.cancelled || (!d.state.open && d.legs.every(l => isLegBilled(l) || !!l.nothing_to_bill || (l.amount_htva === 0 && !l.amount_unknown)))
const rest   = (d: Dossier) => d.totals.remaining
const remarks = (d: Dossier) => d.legs.flatMap(l => l.billing_remarks || [])
const alerts  = (d: Dossier) => d.legs.flatMap(l => l.alerts || [])

// ── Lecture du dossier : où en est-on, qui a la main, quelle est l'action ────
export type Who = 'nous' | 'robot' | 'eux' | 'client' | 'veille' | 'fini'
type StepState = 'done' | 'now' | 'todo' | 'bad' | 'wait'
interface Step { key: string; label: string; state: StepState; note?: string }
export interface Reading {
  who: Who
  headline: string
  detail?: string
  primary?: { label: string; kind: 'bill' | 'bill_ready' | 'link' | 'dossier' | 'odoo' | 'verify' | 'allianz' | 'comex'; href?: string; tone?: 'brand' | 'ghost' | 'sky' }
  steps: Step[]
}

export function readDossier(d: Dossier, ai: AutoInfo | undefined, comex: ComexInfo | undefined, autoRule: boolean, now: number): Reading {
  const done = isDone(d)
  const rd = ready(d)
  const inComex = !!comex && !comex.accepted_at && !done
  const circuit = isCircuitLegs(d) || inComex
  const remarksN = remarks(d).length
  const siabisOpen = alerts(d).some(a => /siabis/i.test(a))
  const autoEligible = !done && (ai ? (ai.status === 'eligible' || (ai.status === 'waiting' && !!ai.eligibleAt && new Date(ai.eligibleAt).getTime() <= now))
    : (!d.state.open && rd.length > 0 && autoRule && rest(d) <= AUTO_MAX))
  const autoWaiting = !done && ai?.status === 'waiting' && !!ai.eligibleAt && new Date(ai.eligibleAt).getTime() > now
  const invoices = d.invoices || []
  const lastEnded = d.legs.map(l => l.ended_at).filter(Boolean).sort().pop() || null
  const mainInv = invoices[0]
  // Temps 3 (Olivier 16-21/09/2026) : le statut « payée » est lu dans Odoo par le
  // robot (paid_at) ; les relances J+15 / J+30 partent seules. Rien à cliquer ici.
  const paid = !!d.paid
  const lastReminder = invoices.map(i => i.reminder_30_at ? { at: i.reminder_30_at, level: 30 } : i.reminder_15_at ? { at: i.reminder_15_at, level: 15 } : null).filter(Boolean).sort((a, b) => String(b!.at).localeCompare(String(a!.at)))[0] || null
  const partial = !paid && invoices.some(i => i.payment_state === 'partial')
  const payNote = paid ? `payée le ${fmtDay(d.paid_at)}` : lastReminder ? `relancé le ${fmtDay(lastReminder.at)} (J+${lastReminder.level})` : partial ? 'partiellement payée' : 'suivi dans l’ERP'

  const steps: Step[] = [
    { key: 'int', label: 'Intervention', state: 'done', note: fmtDay(d.received_at) },
    { key: 'clo', label: 'Clôture', state: d.state.open ? 'now' : 'done', note: d.state.open ? (d.state.reason || 'en cours') : fmtDT(lastEnded) },
    { key: 'amt', label: 'Montant', state: invoices.length ? 'done' : 'todo', note: invoices.length ? eur(invoices.reduce((s, i) => s + i.amount, 0)) + ' HTVA' : 'dans le dossier' },
    { key: 'fac', label: 'Facture', state: done && invoices.length ? 'done' : done ? 'done' : circuit ? 'wait' : (rd.length ? 'now' : 'todo'), note: done && invoices.length ? cleanRef(mainInv.number) : done ? (d.cancelled ? 'annulé' : 'rien à facturer') : circuit ? (inComex ? 'COMEX' : d.parquet ? 'Parquet' : 'Domaine') : undefined },
    { key: 'pay', label: 'Payé', state: done && invoices.length ? (paid ? 'done' : 'now') : 'todo', note: done && invoices.length ? payNote : d.totals.collected > 0 ? `${eur(d.totals.collected)} sur place` : undefined },
  ]
  const base = { steps }

  if (d.cancelled) return { ...base, who: 'fini', headline: 'Dossier annulé' }
  if (done) {
    if (invoices.length && paid) return { ...base, who: 'fini', headline: `Payée le ${fmtDay(d.paid_at)} — dossier terminé`, detail: `Facture ${invoices.map(i => cleanRef(i.number)).join(', ')} · ${eur(invoices.reduce((s, i) => s + i.amount, 0))} HTVA · ${invoices.map(i => i.client).filter(Boolean).join(', ')}.`, primary: mainInv.url ? { label: 'Ouvrir dans Odoo', kind: 'odoo', href: mainInv.url, tone: 'ghost' } : undefined }
    if (invoices.length) {
      const openDays = daysSince(mainInv.at)
      const follow = lastReminder ? `Relancé le ${fmtDay(lastReminder.at)} (J+${lastReminder.level})${lastReminder.level === 15 ? ' · seconde relance à J+30' : ''}.` : 'Relance client à J+15 puis J+30 après l\'échéance.'
      return { ...base, who: 'client', headline: `Facture ${invoices.map(i => cleanRef(i.number)).join(', ')} émise${mainInv.at ? ` le ${fmtDay(mainInv.at)}` : ''}${openDays != null && openDays > 0 ? ` — ouverte depuis ${openDays} j` : ''}`, detail: `${eur(invoices.reduce((s, i) => s + i.amount, 0))} HTVA · ${invoices.map(i => i.client).filter(Boolean).join(', ')}${partial ? ' · partiellement payée' : ''} · le paiement se lit dans l’ERP, le dossier se ferme seul. ${follow}`, primary: mainInv.url ? { label: 'Ouvrir dans Odoo', kind: 'odoo', href: mainInv.url, tone: 'ghost' } : undefined }
    }
    return { ...base, who: 'fini', headline: 'Rien à facturer', detail: d.legs.map(l => l.nothing_to_bill).filter(Boolean)[0] || undefined }
  }
  if (inComex) {
    // Montant proposé par Touring et verdict du rapprochement COMEX ; notre
    // montant se lit dans le dossier (pas de tarif calculé en liste, 02/10/2026).
    const tm = comex!.montant != null ? Number(comex!.montant) : null
    const cmp = tm != null ? `Touring ${eur(tm)}` : 'Montant Touring pas encore publié'
    const accord = comex!.verdict === 'verify' ? 'Écart à regarder avant de valider.' : 'Prêt à valider.'
    return { ...base, who: 'eux',
      headline: `Chez Touring (COMEX BKO) — ${comex!.verdict === 'verify' ? 'à vérifier' : 'en attente de validation'}`,
      detail: `Dossier ${comex!.dossier || '—'} · ${cmp}. ${accord} La validation écrit chez Touring et crée la facture.`,
      primary: { label: 'Valider et facturer', kind: 'comex', tone: comex!.verdict === 'verify' ? 'ghost' : 'sky' } }
  }
  // Touring pas encore dans COMEX (Olivier 13/11/2026) : on ne facture pas tant que
  // Touring n'a pas proposé le montant dans COMEX ou n'a pas répondu « à facturer
  // hors COMEX » (tampon du Check Touring). Exception : dossiers BX (jamais dans COMEX).
  const touring = d.source === 'touring' || /touring/i.test(d.billed_to.name || '') || d.legs.some(l => !l.billed_done && /touring/i.test(l.billed_to_name || ''))
  const horsComex = /^\d{4}BX/i.test(d.dossier_number || '') || /hors\s*comex/i.test(d.stamps?.touring_check || '')
  if (!done && touring && !horsComex && !comex?.accepted_at) {
    const j = lastEnded ? Math.floor((now - new Date(lastEnded).getTime()) / 86_400_000) : null
    return { ...base, who: 'eux',
      headline: `Touring — pas encore dans COMEX${j != null ? ` (clôturé il y a ${j} j)` : ''}`,
      detail: `Touring propose lui-même le montant dans COMEX : on facture à ce moment-là, ou quand Touring répond « à facturer hors COMEX ».${j != null && j > 21 ? ' Plus de 3 semaines : à réclamer à Touring.' : ''}`,
      primary: { label: 'Liste Touring', kind: 'link', href: '/touring-comex', tone: 'ghost' } }
  }
  if (isCircuitLegs(d)) {
    const ef = d.parquet?.efs?.length ? d.parquet.efs[d.parquet.efs.length - 1] : null
    return d.parquet
      ? { ...base, who: 'eux', headline: ef ? `Parquet — état de frais n°${ef.numero ?? ''} ${ef.status === 'refuse' ? 'refusé' : ef.liquide_at ? 'liquidé' : 'en attente'}` : 'Parquet — état de frais à venir', detail: 'Circuit états de frais : rien ne se facture d\'ici.', primary: { label: 'États de frais', kind: 'link', href: '/fourriere/saisies', tone: 'ghost' } }
      : { ...base, who: 'eux', headline: 'Domaine — relevé trimestriel', detail: 'Facturé via le module Domaine.', primary: { label: 'Domaine', kind: 'link', href: '/fourriere/domaine', tone: 'ghost' } }
  }
  if (ai?.status === 'hexalite') return { ...base, who: 'nous', headline: 'Dans Hexalite — clôture Allianz à faire', detail: 'Un clic : affectation + tarifs + soumission du résultat dans Hexalite avec les pointages réels, puis facture automatique. Action réelle.', primary: { label: 'Clôturer dans Allianz', kind: 'allianz', tone: 'sky' } }
  if (d.state.open) {
    const gardOpen = d.legs.find(l => l.kind === 'gard' && l.open)
    const relOpen  = d.legs.find(l => l.kind === 'rel' && l.open)
    const why = relOpen ? `Relivraison ${relOpen.letter} en cours` : gardOpen ? `Véhicule au parc (${gardOpen.subtitle || 'gardiennage'} · ${gardOpen.days ?? 0} j)` : (d.state.reason || 'Dossier en cours')
    return { ...base, who: 'veille', headline: `${why} — on facture à la clôture`, detail: rd.length ? `Groupe${rd.length > 1 ? 's' : ''} ${rd.map(l => l.letter).join(', ')} déjà prêt${rd.length > 1 ? 's' : ''} : tu peux facturer maintenant, le reste partira à la sortie.` : 'Tout part ensemble quand le dernier groupe est clos (combiné = manuel).', primary: rd.length ? { label: 'Facturer les groupes prêts', kind: 'bill_ready', tone: 'ghost' } : undefined }
  }
  if (siabisOpen) return { ...base, who: 'nous', headline: 'Siabis : couvert ou non couvert à trancher', detail: alerts(d).find(a => /siabis/i.test(a)), primary: { label: 'Trancher sur le dossier', kind: 'dossier', tone: 'brand' } }
  if (autoEligible) return { ...base, who: 'robot', headline: 'Le robot facture au prochain passage', detail: `→ ${d.billed_to.name || '—'}${remarksN ? ` · ${remarksN} remarque(s) de facturation à lire` : ''}.`, primary: { label: 'Facturer maintenant', kind: 'bill', tone: 'ghost' } }
  if (autoWaiting) return { ...base, who: 'robot', headline: `Le robot facture à ${fmtHM(ai!.eligibleAt)}`, detail: `→ ${d.billed_to.name || '—'} · délai après clôture.${remarksN ? ` ${remarksN} remarque(s) à lire.` : ''}`, primary: { label: 'Facturer maintenant', kind: 'bill', tone: 'ghost' } }
  if (rd.length) {
    // Payeur inconnu (Siabis non couvert avant décision, particulier sans fiche client) : on nomme la personne sur place, sinon on le dit.
    const clients = Array.from(new Set(rd.map(l => l.billed_to_name || d.billed_to.name || d.client.name || 'client à préciser')))
    const why = ai?.reason ? ` · hors robot : ${ai.reason}` : ''
    return { ...base, who: 'nous', headline: `Facturer à ${clients.join(' + ')}`, detail: `${d.legs.length > 1 ? `${rd.length} groupe(s) prêt(s) sur ${d.legs.length} · ` : ''}montant à l'ouverture du dossier${d.totals.collected > 0 ? ` · ${eur(d.totals.collected)} déjà encaissé sur place` : ''}${remarksN ? ` · ${remarksN} remarque(s) à lire` : ''}${why}`, primary: { label: 'Facturer', kind: 'bill', tone: 'brand' } }
  }
  // Rien de prêt et rien d'ouvert : on dit POURQUOI, groupe par groupe.
  const why = d.legs.map(l => `${l.letter} : ${isLegBilled(l) ? 'facturé' : l.nothing_to_bill ? l.nothing_to_bill : l.amount_htva === 0 ? '0 €' : l.status_label}`).join(' · ')
  return { ...base, who: 'veille', headline: 'Rien à facturer pour l\'instant', detail: [ai?.reason, why].filter(Boolean).join(' — ') }
}

const WHO: Record<Who, { label: string; cls: string; dot: string }> = {
  nous:   { label: 'À nous',   cls: 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/40 text-amber-900 dark:text-amber-200',   dot: 'bg-amber-500' },
  robot:  { label: 'Robot',    cls: 'bg-violet-50 dark:bg-violet-500/15 border-violet-300 dark:border-violet-500/40 text-violet-900 dark:text-violet-200', dot: 'bg-violet-500' },
  eux:    { label: 'Chez eux', cls: 'bg-sky-50 dark:bg-sky-500/15 border-sky-300 dark:border-sky-500/40 text-sky-900 dark:text-sky-200',         dot: 'bg-sky-500' },
  client: { label: 'Client',   cls: 'bg-teal-50 dark:bg-teal-500/15 border-teal-300 dark:border-teal-500/40 text-teal-900 dark:text-teal-200',      dot: 'bg-teal-500' },
  veille: { label: 'Pas prêt', cls: 'bg-slate-50 dark:bg-slate-500/15 border-slate-200 dark:border-slate-500/40 text-slate-700 dark:text-slate-300',   dot: 'bg-slate-400' },
  fini:   { label: 'Terminé',  cls: 'bg-slate-50 dark:bg-slate-500/15 border-slate-200 dark:border-slate-500/40 text-slate-500',   dot: 'bg-slate-300' },
}
// Bande de couleur à gauche de la carte (habillage) : qui a la main.
const BAND: Record<Who, string> = { nous: 'border-l-amber-500', robot: 'border-l-violet-500', eux: 'border-l-sky-500', client: 'border-l-teal-500', veille: 'border-l-slate-300', fini: 'border-l-slate-200' }
const TONE = { brand: 'bg-brand hover:bg-brand-hover text-white', ghost: 'bg-surface hover:bg-surface-hover border text-ink', sky: 'bg-sky-600 hover:bg-sky-700 text-white' }
const STEP: Record<StepState, { dot: string; text: string; line: string }> = {
  done: { dot: 'bg-green-500 border-green-500 text-white', text: 'text-ink', line: 'bg-green-400' },
  now:  { dot: 'bg-amber-400 border-amber-400 text-white ring-4 ring-amber-100', text: 'text-ink font-bold', line: 'bg-slate-200' },
  wait: { dot: 'bg-sky-400 border-sky-400 text-white', text: 'text-ink', line: 'bg-slate-200' },
  todo: { dot: 'bg-surface border-slate-300 text-slate-300', text: 'text-ink-faint', line: 'bg-slate-200' },
  bad:  { dot: 'bg-red-500 border-red-500 text-white ring-4 ring-red-100', text: 'text-red-700 font-bold', line: 'bg-slate-200' },
}
function Timeline({ steps }: { steps: Step[] }) {
  return (
    <ol className="flex items-start overflow-x-auto pb-1">
      {steps.map((s, i) => {
        const c = STEP[s.state]
        return (
          <li key={s.key} className="flex items-start min-w-[86px] flex-1">
            <div className="flex flex-col items-center w-full">
              <div className="flex items-center w-full">
                <div className={`h-0.5 flex-1 ${i === 0 ? 'bg-transparent' : steps[i - 1].state === 'done' ? STEP.done.line : 'bg-slate-200'}`} />
                <span className={`w-6 h-6 rounded-full border-2 flex items-center justify-center text-[11px] font-bold shrink-0 ${c.dot}`}>{s.state === 'done' ? '✓' : s.state === 'bad' ? '!' : s.state === 'now' ? '●' : s.state === 'wait' ? '…' : ''}</span>
                <div className={`h-0.5 flex-1 ${i === steps.length - 1 ? 'bg-transparent' : s.state === 'done' ? STEP.done.line : 'bg-slate-200'}`} />
              </div>
              <div className={`text-[11px] leading-tight text-center mt-1 ${c.text}`}>{s.label}</div>
              {s.note && <div className="text-[10px] text-ink-faint text-center leading-tight mt-0.5 max-w-[120px] truncate" title={s.note}>{s.note}</div>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

type Filter = 'all' | Who
export default function AFacturerClient({ initial, autoById, comexById = {}, isSuperadmin, capped, billingGroups = {}, habille = false, afterHeader }: {
  initial: Dossier[]; autoById: Record<string, boolean>; comexById?: Record<string, ComexInfo>; isSuperadmin: boolean; capped: boolean; billingGroups?: Record<string, string[]>
  /** Nouvel habillage (préversion ma_journee, Olivier seul, 11/11/2026) : mêmes données, mêmes boutons. */
  habille?: boolean
  /** Bloc affiché sous le bandeau (habillage : « Pourquoi ça bloque » d'Olivier). */
  afterHeader?: React.ReactNode
}) {
  const router = useRouter()
  const SOURCE_GROUPS = useMemo(() => buildGroups(billingGroups), [billingGroups])
  const [rows, setRows] = useState<Dossier[]>(initial)
  const [filter, setFilter] = useState<Filter>('nous')
  const [group, setGroupState] = useState<string>('all')
  const [search, setSearch] = useState('')
  // Arrivée depuis « Ma journée » : /facturation/dossiers?q=… ouvre la liste filtrée (11/11/2026).
  useEffect(() => { try { const p = new URLSearchParams(window.location.search).get('q'); if (p) setSearch(p) } catch {} }, [])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [billing, setBilling] = useState<Dossier | null>(null)
  const [loadingBill, setLoadingBill] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [report, setReport] = useState<string | null>(null)
  const [reportLinks, setReportLinks] = useState<{ label: string; url: string }[]>([])
  const [now, setNow] = useState(Date.now())
  const [showTools, setShowTools] = useState(false)
  const [autoElig, setAutoElig] = useState<{ eligible: number; waiting: number; hexalite?: number; delayHours: number; byMission?: Record<string, AutoInfo> } | null>(null)

  useEffect(() => { try { const g = localStorage.getItem('fact_group_filter'); if (g && SOURCE_GROUPS.some(x => x.key === g)) setGroupState(g) } catch {} }, [SOURCE_GROUPS])
  const setGroup = (k: string) => { setGroupState(k); try { localStorage.setItem('fact_group_filter', k) } catch {} }
  const loadAuto = () => fetch('/api/facturation/auto-eligible', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => { if (j) setAutoElig(j) }).catch(() => {})
  useEffect(() => { loadAuto(); const t = setInterval(loadAuto, 60_000); return () => clearInterval(t) }, [])
  // Dossiers clôturés dans Allianz depuis la carte : la facture se crée derrière
  // (asynchrone) — on le montre tout de suite au lieu de laisser le bouton.
  const [allianzClosed, setAllianzClosed] = useState<Set<string>>(new Set())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t) }, [])
  useEffect(() => { if (!report) return; const t = setTimeout(() => { setReport(null); setReportLinks([]) }, 12_000); return () => clearTimeout(t) }, [report])

  const activeGroup = SOURCE_GROUPS.find(g => g.key === group) || SOURCE_GROUPS[0]
  const readings = useMemo(() => new Map(rows.map(d => {
    const r = readDossier(d, autoElig?.byMission?.[d.root_id], comexById[d.root_id], !!autoById[d.root_id], now)
    if (allianzClosed.has(d.root_id) && r.who !== 'client' && r.who !== 'fini')
      return [d.root_id, { ...r, who: 'robot' as Who, headline: 'Clôturé dans Allianz — la facture se crée', detail: 'Quelques secondes ; la carte quitte ensuite la liste.', primary: undefined }] as const
    return [d.root_id, r] as const
  })), [rows, autoElig, comexById, autoById, now, allianzClosed])
  const norm = (s: string) => s.toLowerCase().replace(/[\s.-]/g, '')
  const matches = (d: Dossier) => {
    const q = norm(search); if (!q) return true
    return norm([d.ref, String(d.number ?? ''), d.vehicle.plate, d.vehicle.brand, d.vehicle.model, d.client.name, d.billed_to.name, d.dossier_number, d.source_label,
      ...d.legs.map(l => l.billed_to_name), ...d.legs.flatMap(l => l.billed_refs), ...d.legs.map(l => l.external_id)].filter(Boolean).join(' ')).includes(q)
  }
  // Un dossier facturé QUITTE la liste : on n'attend pas le paiement (Olivier
  // 13/10/2026, 1FUB427). Le paiement et les relances se suivent ailleurs.
  const scoped = useMemo(() => rows.filter(d => { const w = readings.get(d.root_id)?.who; return w !== 'client' && w !== 'fini' && inGroup(d, activeGroup) && matches(d) }), [rows, activeGroup, search, readings])   // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => { const c: Record<string, number> = { all: scoped.length }; for (const d of scoped) { const w = readings.get(d.root_id)!.who; c[w] = (c[w] || 0) + 1 } return c }, [scoped, readings])
  const rank: Record<Who, number> = { nous: 0, robot: 1, eux: 2, veille: 3, client: 4, fini: 5 }
  const visible = useMemo(() => scoped.filter(d => filter === 'all' || readings.get(d.root_id)!.who === filter)
    .sort((a, b) => (rank[readings.get(a.root_id)!.who] - rank[readings.get(b.root_id)!.who]) || String(b.received_at || '').localeCompare(String(a.received_at || ''))), [scoped, filter, readings])
  const groupCounts = useMemo(() => Object.fromEntries(SOURCE_GROUPS.map(g => [g.key, rows.filter(d => !['client', 'fini'].includes(readings.get(d.root_id)!.who) && inGroup(d, g) && matches(d) && (filter === 'all' || readings.get(d.root_id)!.who === filter)).length])), [rows, SOURCE_GROUPS, filter, search, readings])   // eslint-disable-line react-hooks/exhaustive-deps

  const refreshOne = async (rootId: string) => {
    try { const j = await fetch(`/api/dossier/${rootId}?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.json()); if (j?.dossier) setRows(p => p.map(d => d.root_id === rootId ? j.dossier : d)) } catch {}
  }
  // Liste légère : « Facturer » charge le dossier complet, tarifé à ce moment-là.
  const openBilling = async (d: Dossier) => {
    setLoadingBill(d.root_id)
    try { const j = await fetch(`/api/dossier/${d.root_id}?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.json()); setBilling(j?.dossier || d) }
    catch { setBilling(d) } finally { setLoadingBill(null) }
  }
  const primary = (d: Dossier, r: Reading) => {
    const p = r.primary; if (!p) return
    if (p.kind === 'bill') openBilling(d)
    else if (p.kind === 'bill_ready') openBilling(d)
    else if (p.kind === 'dossier') router.push(`/dispatch/dossier/${d.root_id}`)
    else if (p.kind === 'allianz') closeAllianz(d)
    else if (p.kind === 'comex') acceptComex(d)
    else if ((p.kind === 'link' || p.kind === 'odoo') && p.href) { if (p.kind === 'odoo') window.open(p.href, '_blank'); else router.push(p.href) }
  }
  // Validation COMEX BKO depuis la carte : même appel que le module Touring
  // COMEX (écriture chez Touring + auto-facturation). Olivier 21/09 : la
  // comparaison des montants et la validation doivent rester ici.
  const acceptComex = async (d: Dossier) => {
    const c = comexById[d.root_id]
    if (!c?.id) { setReport('⚠ Dossier COMEX introuvable — passe par le module Touring COMEX.'); return }
    const tm = c.montant != null ? Number(c.montant) : null
    if (!window.confirm(`Valider ${d.ref} · ${d.vehicle.plate || ''} chez Touring ?\n\nDossier ${c.dossier || '—'}${tm != null ? `\nTouring ${eur(tm)}` : ''}\n\nÉcriture réelle chez Touring, puis facture automatique.`)) return
    setBusy(d.root_id); setReport(null)
    try {
      const res = await fetch('/api/touring/comex-bko/accept', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [c.id] }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j?.accepted) { setReport(`⚠ Validation refusée : ${j?.error || (j?.results || []).map((x: any) => x.error).filter(Boolean)[0] || `HTTP ${res.status}`}`); return }
      setReport(`✓ ${d.ref} validé chez Touring · facture en cours de création`)
      await refreshOne(d.root_id); loadAuto()
      setTimeout(() => { refreshOne(d.root_id); loadAuto() }, 5000)
    } catch (e: any) { setReport(`⚠ ${e?.message || 'Erreur'}`) } finally { setBusy(null) }
  }
  // Clôture Hexalite depuis la carte (Olivier 16/09 : « autant qu'en cliquant
  // dessus, la clôture se fasse »). Même appel que la page Clôture Allianz :
  // rapprochement Hexalite → km de la fiche → POST close (heures réelles côté serveur).
  // R5 (préversion, Olivier 11/11/2026) : connexion Allianz expirée → reconnexion SUR PLACE (code envoyé par
  // Allianz, lu automatiquement dans les mails), puis la clôture reprend, sans changer d'écran.
  const [allianzCoupe, setAllianzCoupe] = useState<null | 'expiree' | 'reconnexion'>(null)
  const listerAllianz = () => fetch('/api/facturation/allianz/list', { cache: 'no-store' }).then(async r => ({ ok: r.ok, j: await r.json().catch(() => ({})) }))
  const reconnecterAllianz = async (): Promise<boolean> => {
    setAllianzCoupe('reconnexion')
    const r = await fetch('/api/facturation/allianz/reconnect', { method: 'POST' }).catch(() => null)
    if (!r?.ok) { setAllianzCoupe('expiree'); return false }
    for (let i = 0; i < 9; i++) {   // ~90 s : le code arrive par mail et se vérifie seul
      await new Promise(res => setTimeout(res, 10_000))
      const l = await listerAllianz()
      if (l.ok) { setAllianzCoupe(null); return true }
    }
    setAllianzCoupe('expiree'); return false
  }
  const closeAllianz = async (d: Dossier) => {
    setBusy(d.root_id); setReport(null)
    try {
      let lst = await listerAllianz()
      if (!lst.ok && lst.j?.needsAuth && habille) {
        setReport('⏳ Connexion Allianz expirée : reconnexion en cours (environ une minute)…')
        if (await reconnecterAllianz()) lst = await listerAllianz()
        else { setReport('⚠ La reconnexion Allianz n\'a pas abouti. Réessaie dans quelques minutes, ou ouvre Clôture Allianz (menu ⋯).'); return }
      }
      if (!lst.ok) { if (lst.j?.needsAuth) { setReport('⚠ Connexion Allianz à refaire (OTP) — ouvre Clôture Allianz.'); router.push('/facturation/allianz') } else setReport(`⚠ ${lst.j?.error || 'Listing Allianz impossible'}`); return }
      const row = (lst.j.rows || []).find((r: any) => r.vdsoft?.id === d.root_id)
      if (!row) { setReport(`⚠ ${d.ref} n'est pas (ou plus) dans la liste Hexalite à clôturer — vérifie dans Clôture Allianz.`); return }
      const km = await fetch(`/api/missions/${d.root_id}/km?calcul=oui`).then(r => r.json()).then(j => typeof j.total_km === 'number' ? j.total_km : null).catch(() => null)
      const mt = String(row.vdsoft.mission_type || '').toLowerCase()
      const isTow = !/depannage|dsp|reparation|trajet_vide|dpr/.test(mt)
      // Heures envoyées à Allianz + leur origine + alertes, lues avant de confirmer (Olivier 09/12/2026).
      const h = await fetch(`/api/facturation/allianz/heures?missionId=${encodeURIComponent(d.root_id)}&receivedIso=${encodeURIComponent(row.dispatchTime || row.vdsoft.received_at || '')}`, { cache: 'no-store' }).then(r => r.json()).catch(() => null)
      const heures = h?.ok ? `\n\nHeures envoyées : ${String(h.detail).split(' — ')[0]}${(h.alertes || []).length ? `\n\n⚠ À VÉRIFIER :\n• ${h.alertes.join('\n• ')}` : ''}` : '\n\n⚠ Heures non lues : elles seront calculées à l’envoi.'
      if (!window.confirm(`Clôturer ${d.ref} · ${d.vehicle.plate || ''} dans Allianz (Hexalite) ?\n\nMission ${row.assignmentNumber} · ${km != null ? km + ' km' : 'km inconnus'} · ${isTow ? 'remorquage' : mt}.${heures}\n\nAction réelle et irréversible ; la facture suit automatiquement.`)) return
      const body: any = {
        assignmentId: row.assignmentId, caseId: row.caseId, missionType: row.vdsoft.mission_type,
        receivedIso: row.dispatchTime || row.vdsoft.received_at,
        tariffZip: row.breakdown?.zipCode || null, tariffLat: row.breakdown?.latitude || null, tariffLng: row.breakdown?.longitude || null,
        distanceKm: km ?? undefined, vdsoftMissionId: d.root_id, dryRun: false,
      }
      if (isTow && row.vdsoft.destination_address) body.destination = { name: row.vdsoft.destination_address, countryCode: 'BE', countryName: 'Belgique', latitude: row.vdsoft.destination_lat ?? undefined, longitude: row.vdsoft.destination_lng ?? undefined }
      const res = await fetch('/api/facturation/allianz/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j.ok) { setReport(`⚠ Clôture Allianz refusée : ${j.error || `HTTP ${res.status}`}${j.detail ? ' — ' + String(j.detail).slice(0, 200) : ''}`); return }
      setReport(`✓ ${d.ref} clôturé dans Allianz${j.amount != null ? ` · ${eur(Number(j.amount))}` : ''}${j.invoice ? ' · facture créée' : ' · facture en cours de création'}`)
      setAllianzClosed(p => new Set(p).add(d.root_id))
      await refreshOne(d.root_id); loadAuto()
      // La facture arrive quelques secondes après la clôture : on repasse deux fois.
      setTimeout(() => { refreshOne(d.root_id); loadAuto() }, 4000)
      setTimeout(() => { refreshOne(d.root_id); loadAuto() }, 12000)
    } catch (e: any) { setReport(`⚠ ${e?.message || 'Erreur'}`) } finally { setBusy(null) }
  }
  const verifyAll = async () => {
    setBusy('verify'); setShowTools(false); setReport('🔎 Vérification des factures…')
    try { const r = await fetch('/api/facturation/verify-invoices', { method: 'POST' }); const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); const s = j.summary || {}; setReport(`✓ ${s.completed ?? 0} fiche(s) complétée(s), ${s.draft ?? 0} brouillon(s), ${s.none ?? 0} sans facture.`); router.refresh() }
    catch (e: any) { setReport(`⚠ ${e.message}`) } finally { setBusy(null) }
  }
  const siabis = async () => {
    setBusy('siabis'); setShowTools(false); setReport('🔎 Analyse Siabis non couvert (factures + prises en charge ANWB)…')
    try { const r = await fetch('/api/facturation/check-siabis-anwb', { method: 'POST' }); const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); setReport(j.message || j.report || `✓ Check Siabis / ANWB terminé.`); if (Array.isArray(j.links)) setReportLinks(j.links); router.refresh() }
    catch (e: any) { setReport(`⚠ ${e.message}`) } finally { setBusy(null) }
  }
  const TABS: { key: Filter; label: string; dot?: string; help: string }[] = [
    { key: 'nous', label: 'À nous', dot: WHO.nous.dot, help: 'à facturer ou à corriger par le bureau, un seul bouton' },
    { key: 'robot', label: 'Robot', dot: WHO.robot.dot, help: 'auto-facturation programmée, heure annoncée' },
    { key: 'eux', label: 'Chez eux', dot: WHO.eux.dot, help: 'on attend l\'assisteur (COMEX, Hexalite, Comet, Kaze), le Parquet ou le Domaine' },
    { key: 'veille', label: 'Pas prêt', dot: WHO.veille.dot, help: 'véhicule au parc ou relivraison en cours : on facture à la clôture' },
    { key: 'all', label: 'Tous', help: 'tout ce qui reste à facturer' },
  ]

  return (
    <div className={habille ? 'px-3 lg:px-6 py-5 space-y-4 max-w-[1800px] min-w-0 [contain:inline-size] mx-auto' : 'px-3 lg:px-6 py-5 space-y-4 max-w-5xl mx-auto'}>
      {/* En-tête */}
      <div className={habille ? 'rounded-3xl text-white shadow-md p-5 lg:p-7 flex items-end justify-between flex-wrap gap-4 bg-[radial-gradient(120%_160%_at_100%_0%,#6d111c_0%,#17110f_62%)]' : 'flex items-end justify-between flex-wrap gap-3'}>
        <div>
          <h1 className={habille ? 'text-2xl lg:text-3xl font-extrabold tracking-tight' : 'text-ink text-2xl font-bold leading-tight'}>{habille ? 'À facturer' : '🧾 À facturer'}</h1>
          <p className={habille ? 'text-white/75 text-sm mt-1 [&_b]:text-white' : 'text-ink-muted text-sm mt-0.5'}>
            {/* Total en tête = la pastille de l'onglet « À facturer » (même travail, 30/11/2026), puis son détail. */}
            {(() => { const t = (counts.nous || 0) + (counts.robot || 0) + (counts.eux || 0); return t > (counts.nous || 0) ? <><b className="text-ink">{t}</b> à facturer : </> : null })()}
            <b className="text-ink">{counts.nous || 0}</b> dossier{(counts.nous || 0) > 1 ? 's' : ''} nous attend{(counts.nous || 0) > 1 ? 'ent' : ''}
            {counts.robot ? ` · ${counts.robot} au robot` : ''}{counts.eux ? ` · ${counts.eux} chez eux` : ''} · le montant s'affiche à l'ouverture du dossier
          </p>
        </div>
        <div className={habille ? 'flex items-center gap-2 w-full sm:w-auto' : 'flex items-center gap-2'}>
          <div className={habille ? 'relative flex-1 min-w-0' : 'relative'}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Plaque, n°, client, dossier, facture…" className={habille ? 'w-full sm:w-80 bg-white/10 border border-white/25 rounded-2xl pl-4 pr-9 min-h-[48px] text-base text-white placeholder:text-white/60 focus:outline-none focus:border-white' : 'w-56 bg-surface-2 border rounded-xl pl-3 pr-8 py-2 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:border-brand'} />
            {search && <button onClick={() => setSearch('')} className={`absolute right-2 top-1/2 -translate-y-1/2 ${habille ? 'text-white/70 hover:text-white p-2' : 'text-ink-faint hover:text-ink'}`}>×</button>}
          </div>
          <button onClick={() => router.refresh()} className={habille ? 'min-h-[48px] min-w-[48px] bg-white/10 hover:bg-white/20 border border-white/25 rounded-2xl text-base' : 'px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-sm text-ink-secondary'} title="Rafraîchir">↻</button>
          <div className="relative">
            <button onClick={() => setShowTools(s => !s)} className={habille ? 'min-h-[48px] min-w-[48px] bg-white/10 hover:bg-white/20 border border-white/25 rounded-2xl text-base' : 'px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-sm text-ink-secondary'} title="Outils">⋯</button>
            {showTools && (
              <div className="absolute right-0 mt-1 w-80 bg-surface border rounded-2xl shadow-xl p-2 z-20 space-y-1 text-ink">
                <button onClick={verifyAll} disabled={!!busy} className="w-full text-left px-3 py-2 rounded-xl hover:bg-surface-hover text-sm text-ink disabled:opacity-40">🔎 Vérifier les factures (numéros, liens)</button>
                <button onClick={siabis} disabled={!!busy} className="w-full text-left px-3 py-2 rounded-xl hover:bg-surface-hover text-sm text-ink disabled:opacity-40">🇳🇱 Check Siabis / ANWB</button>
                <Link href="/facturation/allianz" className="block px-3 py-2 rounded-xl hover:bg-surface-hover text-sm text-ink">🟦 Clôture Allianz (Hexalite)</Link>
                <Link href="/touring-comex" className="block px-3 py-2 rounded-xl hover:bg-surface-hover text-sm text-ink">🅣 Touring COMEX</Link>
                {isSuperadmin && <Link href="/touring-check" className="block px-3 py-2 rounded-xl hover:bg-surface-hover text-sm text-ink">🅣 Check Touring</Link>}
                <Link href="/facturation?classic=1" className="block px-3 py-2 rounded-xl hover:bg-surface-hover text-sm text-ink-secondary border-t mt-1">Liste par fiche (ancienne) ↗</Link>
                {autoElig && <div className="px-3 py-1.5 text-[11px] text-ink-faint border-t mt-1">Robot : {autoElig.eligible} prêt(s), {autoElig.waiting} en attente du délai ({autoElig.delayHours} h)</div>}
              </div>
            )}
          </div>
        </div>
      </div>

      {habille && allianzCoupe && (
        <div role="alert" className="rounded-2xl border border-sky-300 bg-sky-50 text-sky-900 px-4 py-3 flex items-center gap-3 flex-wrap">
          <span className="flex-1 min-w-[220px] text-sm"><b>{allianzCoupe === 'reconnexion' ? 'Reconnexion Allianz en cours…' : 'Connexion Allianz expirée.'}</b> {allianzCoupe === 'reconnexion' ? 'Le code envoyé par Allianz est lu automatiquement ; la clôture reprend ensuite.' : 'Les clôtures Allianz (à la main et par le robot) sont bloquées tant qu\'elle n\'est pas refaite.'}</span>
          {allianzCoupe === 'expiree' && <button onClick={() => reconnecterAllianz()} className="min-h-[44px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-bold">Se reconnecter</button>}
        </div>
      )}
      {afterHeader}
      {/* Onglets = qui a la main */}
      {habille ? (
        <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] sm:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(5,minmax(0,1fr))] gap-2 sm:gap-3">
          {TABS.map(t => { const w = t.key !== 'all' ? WHO[t.key as Who] : null; return (
            <button key={t.key} onClick={() => setFilter(t.key)} title={t.help} className={`text-left rounded-2xl px-3 sm:px-4 py-2.5 sm:py-3 min-h-[64px] sm:min-h-[80px] border shadow-sm ${w ? w.cls : 'bg-surface text-ink'} ${filter === t.key ? 'ring-2 ring-current ring-offset-2 ring-offset-surface' : ''}`}>
              <b className="block text-2xl sm:text-3xl font-extrabold leading-none tabular-nums">{counts[t.key] || 0}</b>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold mt-1">{t.dot && <span className={`inline-block w-2 h-2 rounded-full ${t.dot}`} />}{t.label}</span>
            </button>) })}
        </div>
      ) : (
      <div className="flex items-center gap-1.5 flex-wrap">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setFilter(t.key)} title={t.help} className={`px-3 py-1.5 rounded-xl text-sm font-semibold border transition flex items-center gap-1.5 ${filter === t.key ? 'bg-ink text-surface border-ink' : 'bg-surface-2 text-ink-secondary hover:bg-surface-hover'}`}>
            {t.dot && <span className={`inline-block w-2 h-2 rounded-full ${t.dot}`} />}{t.label} <span className={filter === t.key ? 'opacity-80' : 'text-ink-faint'}>{counts[t.key] || 0}</span>
          </button>
        ))}
      </div>
      )}
      <TabLegend items={[...TABS.filter(t => t.dot).map(t => ({ dot: t.dot, label: t.label, text: t.help })), { dot: 'bg-green-500', label: 'Payé', text: 'lu dans l’ERP toutes les 2 h → le dossier passe « Terminé » seul ; le client est relancé à J+15 puis J+30 après l\'échéance (jamais le Parquet ni les assisteurs)' }]} />
      {/* Assisteurs */}
      <div className="flex items-center gap-1.5 flex-wrap text-xs">
        {SOURCE_GROUPS.map(g => (
          <button key={g.key} onClick={() => setGroup(g.key)} className={`${habille ? 'px-3.5 min-h-[40px] text-[13px]' : 'px-2.5 py-1'} rounded-full border ${group === g.key ? (habille ? 'bg-ink text-surface border-ink font-semibold' : 'bg-surface-2 text-ink border-strong font-semibold') : 'bg-surface text-ink-muted hover:text-ink'}`}>{g.label} <span className="opacity-60">{groupCounts[g.key]}</span></button>
        ))}
      </div>

      {report && (
        <div className="bg-surface border rounded-xl px-4 py-2 text-xs text-ink-secondary">{report}
          {reportLinks.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-2">{reportLinks.map(l => <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="px-2 py-1 rounded-lg border bg-surface-2 text-brand hover:underline">🧾 {l.label}</a>)}</div>}
        </div>
      )}

      {visible.length === 0 && (
        <div className="bg-surface border rounded-2xl p-10 text-center text-ink-muted">
          <p className="text-4xl mb-2">{filter === 'nous' ? '🎉' : '🧾'}</p>
          <p className="font-medium text-ink">{filter === 'nous' ? 'Rien ne nous attend' : search ? 'Aucun dossier ne correspond' : 'Aucun dossier ici'}</p>
          <p className="text-sm mt-1">{filter === 'nous' ? `${counts.robot || 0} au robot · ${counts.eux || 0} chez eux · ${counts.veille || 0} en cours.` : 'Change d\'onglet ou vide la recherche.'}</p>
        </div>
      )}

      <div className={habille ? 'grid grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))] gap-4 items-start' : 'space-y-4'}>
      {visible.map(d => {
        const r = readings.get(d.root_id)!
        const who = WHO[r.who]
        const isOpen = open.has(d.root_id)
        const p = r.primary
        return (
          <div key={d.root_id} className={habille ? `bg-surface border border-l-[8px] ${BAND[r.who]} rounded-2xl overflow-hidden shadow-sm` : 'bg-surface border rounded-2xl overflow-hidden'}>
            <div className="px-4 pt-3.5 pb-3 flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-black text-ink text-xl tracking-wide">{d.vehicle.plate || '—'}</span>
                  <span className="text-ink-secondary text-sm">{[d.vehicle.brand, d.vehicle.model].filter(Boolean).join(' ') || '—'}</span>
                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-surface-2 border text-ink-muted">{d.ref}</span>
                  {d.dossier_number && <span className="text-[11px] font-mono text-ink-muted">{d.dossier_number}</span>}
                </div>
                <div className="text-ink-muted text-xs mt-1 flex items-center gap-x-3 gap-y-0.5 flex-wrap">
                  <span>{d.source_label}{d.root_type ? ` · ${d.root_type}` : ''}</span>
                  <span>{d.legs.length} groupe{d.legs.length > 1 ? 's' : ''} {d.legs.map(l => l.letter).join('')}</span>
                  <span>→ {d.billed_to.name || (d.client.name ? `${d.client.name} (client)` : 'payeur à préciser')}</span>
                  {d.totals.collected > 0 && <span className="text-amber-700">💶 {eur(d.totals.collected)} encaissé sur place</span>}
                  {d.stamps?.touring_check && <span className="text-sky-700">{d.stamps.touring_check}</span>}
                </div>
              </div>
              <div className="flex items-center gap-3">
                {d.invoices.length > 0 && (
                  <div className="text-right tabular-nums">
                    <div className="font-bold text-ink text-lg leading-tight">{eur(d.invoices.reduce((s, i) => s + i.amount, 0))}</div>
                    <div className="text-[10.5px] text-ink-faint">HTVA facturé</div>
                  </div>
                )}
                <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border ${who.cls}`}><span className={`w-1.5 h-1.5 rounded-full ${who.dot}`} />{who.label}</span>
              </div>
            </div>
            <div className="px-4 pb-3"><Timeline steps={r.steps} /></div>
            <div className={`mx-4 mb-3 rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap ${who.cls}`}>
              <div className="min-w-0"><div className="text-sm font-bold">{r.headline}</div>{r.detail && <div className="text-xs opacity-80 mt-0.5">{r.detail}</div>}</div>
              {p && <button disabled={!!busy || loadingBill === d.root_id} onClick={() => primary(d, r)} className={`${habille ? 'min-h-[44px] px-4' : 'px-3.5 py-2'} rounded-xl text-sm font-bold shrink-0 disabled:opacity-50 ${TONE[p.tone || 'brand']}`}>{loadingBill === d.root_id ? '…' : p.label}{p.kind === 'bill' ? ' →' : p.kind === 'odoo' || p.kind === 'link' ? ' ↗' : ''}</button>}
            </div>
            <div className="px-4 py-2 border-t bg-surface-2/60 flex items-center gap-3 text-xs">
              <button onClick={() => setOpen(s => { const n = new Set(s); n.has(d.root_id) ? n.delete(d.root_id) : n.add(d.root_id); return n })} className="text-ink-secondary hover:text-ink font-semibold">{isOpen ? '▾' : '▸'} Détails · {d.legs.length} groupe{d.legs.length > 1 ? 's' : ''}{d.invoices.length ? ` · ${d.invoices.length} facture${d.invoices.length > 1 ? 's' : ''}` : ''}</button>
              <span className="ml-auto flex items-center gap-3">
                {d.legs.some(l => l.billed_refs.some(x => /^brouillon ERP/i.test(x))) && <button disabled={busy === d.root_id} onClick={async () => { setBusy(d.root_id); try { await fetch(`/api/dossier/${d.root_id}/verify-invoices`, { method: 'POST' }); await refreshOne(d.root_id) } finally { setBusy(null) } }} className="text-ink-secondary hover:text-ink">Vérifier la facture</button>}
                {comexById[d.root_id] && !comexById[d.root_id].accepted_at && <Link href="/touring-comex" className="text-ink-secondary hover:text-ink">Ouvrir COMEX ↗</Link>}
                <Link href={`/facturation/dossiers/${d.root_id}`} className="text-brand hover:underline font-semibold">Facturation du dossier</Link>
                <Link href={`/dispatch/dossier/${d.root_id}`} className="text-ink-secondary hover:text-ink">Vue dossier ↗</Link>
              </span>
            </div>
            {isOpen && (
              <div className="px-4 pb-4 pt-3 border-t bg-surface-2/30 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div>
                  <p className="text-[11px] uppercase tracking-wide text-ink-muted font-semibold mb-1">Groupes</p>
                  {d.legs.map(l => (
                    <div key={l.letter} className="grid grid-cols-[24px_1fr_auto] gap-2 items-center py-1 border-t first:border-t-0 text-ink-secondary">
                      <span className="font-mono font-bold text-ink">{l.letter}</span>
                      <span>{l.title}{l.kind === 'gard' && l.days != null ? ` · ${l.days} j` : ''}{l.billed_to_name && l.billed_to_name !== d.billed_to.name ? <span className="text-ink-muted"> · → {l.billed_to_name}</span> : null}{l.driver_name ? <span className="text-ink-muted"> · {l.driver_name}</span> : null}</span>
                      <span>{isLegBilled(l) ? <span className="px-1.5 py-0.5 rounded-full bg-surface border text-ink-muted font-mono">{cleanRef(l.billed_refs[0])}</span> : l.nothing_to_bill ? <span className="text-ink-faint">{l.nothing_to_bill}</span> : l.open ? <span className="text-sky-700">en cours</span> : <span className="text-green-700">prêt</span>}</span>
                    </div>
                  ))}
                  {remarks(d).length > 0 && (<><p className="text-[11px] uppercase tracking-wide text-ink-muted font-semibold mt-3 mb-1">Remarques de facturation</p>{remarks(d).map((m, i) => <p key={i} className="text-ink-secondary border-l-2 pl-2 py-0.5">{m.text}{m.author ? <span className="text-ink-faint"> — {m.author}</span> : null}</p>)}</>)}
                  {alerts(d).length > 0 && (<><p className="text-[11px] uppercase tracking-wide text-ink-muted font-semibold mt-3 mb-1">Alertes</p>{alerts(d).map((a, i) => <p key={i} className="text-amber-800 border-l-2 border-amber-400 pl-2 py-0.5">{a}</p>)}</>)}
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wide text-ink-muted font-semibold mb-1">Factures & encaissements</p>
                  {d.invoices.length ? d.invoices.map(i => (
                    <div key={i.number} className="flex items-center justify-between gap-2 py-1 border-t first:border-t-0">
                      <span>{i.url ? <a href={i.url} target="_blank" rel="noreferrer" className="text-brand font-mono hover:underline">{cleanRef(i.number)}</a> : <span className="font-mono">{cleanRef(i.number)}</span>} <span className="text-ink-muted">{i.covers.join('')} · {i.client || '—'}{i.at ? ` · ${fmtDay(i.at)}` : ''}</span>
                        {i.paid_at ? <span className="ml-2 px-1.5 py-0.5 rounded-full bg-green-50 border border-green-300 text-green-800 font-semibold">payée le {fmtDay(i.paid_at)}</span>
                          : i.reminder_30_at ? <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-800">relancé le {fmtDay(i.reminder_30_at)} (J+30)</span>
                          : i.reminder_15_at ? <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-800">relancé le {fmtDay(i.reminder_15_at)} (J+15)</span>
                          : i.payment_state === 'partial' ? <span className="ml-2 text-amber-700">partiellement payée</span> : null}</span>
                      <span className="tabular-nums">{eur(i.amount)}</span>
                    </div>
                  )) : <p className="text-ink-muted">Aucune facture pour l'instant.</p>}
                  {d.legs.flatMap(l => l.payments || []).map((pm, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 py-1 border-t text-ink-secondary"><span>💶 {pm.mode || 'paiement'} sur place{pm.driver ? ` · ${pm.driver}` : ''}{pm.at ? ` · ${fmtDay(pm.at)}` : ''}</span><span className="tabular-nums">{eur(pm.amount)} TVAC</span></div>
                  ))}
                  {comexById[d.root_id] && <p className="mt-2 text-ink-muted border-l-2 pl-2">COMEX : dossier {comexById[d.root_id].dossier || '—'}{comexById[d.root_id].montant != null ? ` · ${eur(Number(comexById[d.root_id].montant))}` : ''}{comexById[d.root_id].accepted_at ? ` · accepté le ${fmtDay(comexById[d.root_id].accepted_at)}` : ' · pas encore accepté'}</p>}
                  {autoElig?.byMission?.[d.root_id]?.reason && <p className="mt-2 text-ink-muted border-l-2 pl-2">Robot : {autoElig.byMission[d.root_id].reason}</p>}
                </div>
              </div>
            )}
          </div>
        )
      })}

      </div>

      {capped && <p className="text-[11px] text-ink-faint px-1">Liste limitée aux 80 dossiers les plus récents — pour une autre fiche, passe par Recherche.</p>}
      {billing && <BillingModal valider={habille} d={billing} onClose={() => setBilling(null)} onDone={async (res) => { const id = billing.root_id; if (res?.invoices?.length) { setBilling(null); setReport(`✓ ${res.invoices.length} facture(s) brouillon créée(s)`); setReportLinks((res.invoices || []).filter((i: any) => i.url).map((i: any) => ({ label: `${billing.ref} → ${i.client_name}`, url: i.url }))) } await refreshOne(id) }} />}
    </div>
  )
}
