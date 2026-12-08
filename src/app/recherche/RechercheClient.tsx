'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useSession } from 'next-auth/react'
import AppShell from '@/components/layout/AppShell'
import { T } from '@/lib/i18n/T'
import { useT } from '@/lib/i18n/I18nProvider'
import { useSheetStack } from '@/components/sheets/SheetStackProvider'
import ScanButton from '@/components/ScanButton'
import { useSourceCatalog } from '@/lib/missions/source-tags-client'
import { useNavRecherche } from '@/components/layout/nav-recherche-context'
import { buildNavTree } from '@/components/layout/nav-tree'
import { Search, Loader2, Sparkles, Clock, X, ExternalLink, FileText, ArrowRight } from 'lucide-react'

interface SearchResult {
  category: string
  id:       string
  title:    string
  subtitle: string
  meta:     string
  href:     string
  pdfUrl?:  string
  external?: boolean
  emailMailbox?: string
  fourriere?: {
    zone_code:  string
    zone_label: string
    ticket_id:  number | null
    mission_id?: string | null
    entry_date: string | null
    days:       number | null
  }
}

const CATEGORY_META: Record<string, {
  label:   string
  emoji:   string
  gradient: string
  accent:   string
  ring:     string
  text:     string
}> = {
  chauffeur:    { label: 'Chauffeurs',       emoji: '👤', gradient: 'from-brand/30   to-brand/5',      accent: 'bg-brand/15 text-brand border-brand/30',       ring: 'ring-brand/40',    text: 'text-brand' },
  mission:      { label: 'Missions',         emoji: '🚗', gradient: 'from-info/30    to-info/5',       accent: 'bg-info/15 text-info border-info/30',         ring: 'ring-info/40',     text: 'text-info' },
  encaissement: { label: 'Encaissements',    emoji: '💳', gradient: 'from-success/30 to-success/5',    accent: 'bg-success/15 text-success border-success/30', ring: 'ring-success/40',  text: 'text-success' },
  avance:       { label: 'Avances de fonds', emoji: '📄', gradient: 'from-warning/30 to-warning/5',    accent: 'bg-warning/15 text-warning border-warning/30', ring: 'ring-warning/40',  text: 'text-warning' },
  invoice:      { label: 'Factures',         emoji: '🧾', gradient: 'from-purple-500/30 to-purple-500/5', accent: 'bg-purple-500/15 text-purple-500 border-purple-500/30', ring: 'ring-purple-500/40', text: 'text-purple-500' },
  vehicle:      { label: 'Véhicules',        emoji: '🚘', gradient: 'from-critical/30 to-critical/5',    accent: 'bg-critical/15 text-critical border-critical/30',         ring: 'ring-critical/40',   text: 'text-critical' },
  email_info:           { label: 'Email · Info',           emoji: '📧', gradient: 'from-blue-500/30 to-blue-500/5',   accent: 'bg-blue-500/15 text-blue-500 border-blue-500/30',     ring: 'ring-blue-500/40',   text: 'text-blue-500' },
  email_fourriere:      { label: 'Email · Fourrière',      emoji: '📧', gradient: 'from-orange-500/30 to-orange-500/5', accent: 'bg-orange-500/15 text-orange-500 border-orange-500/30', ring: 'ring-orange-500/40', text: 'text-orange-500' },
  email_administration: { label: 'Email · Administration', emoji: '📧', gradient: 'from-teal-500/30 to-teal-500/5',   accent: 'bg-teal-500/15 text-teal-500 border-teal-500/30',     ring: 'ring-teal-500/40',   text: 'text-teal-500' },
}

const CATEGORY_ORDER = ['chauffeur', 'mission', 'encaissement', 'avance', 'invoice', 'vehicle', 'email_info', 'email_fourriere', 'email_administration']

const RECENT_KEY     = 'verviers:recent-searches'
const RECENT_MAX     = 8
const DEBOUNCE_MS    = 280
const MIN_LENGTH     = 2

interface Props {
  initialQuery: string
  userRole:     string
  userName:     string
  userEmail:    string
  userId:       string
  userModules:  string[]
}

// Recherche approfondie (Olivier 30/11/2026 : « marque + période, marque + rue, etc. ») : chaque champ rempli s'ajoute.
type Criteres = { marque: string; modele: string; plaque: string; vin: string; lieu: string; personne: string; police: string; dossier: string; texte: string; source: string; type: string; etat: string; du: string; au: string }
const CRIT_VIDES: Criteres = { marque: '', modele: '', plaque: '', vin: '', lieu: '', personne: '', police: '', dossier: '', texte: '', source: '', type: '', etat: '', du: '', au: '' }
const CHAMPS_TEXTE: { k: keyof Criteres; label: string; ph: string }[] = [
  { k: 'marque',   label: 'Marque',                ph: 'ex. Volkswagen' },
  { k: 'modele',   label: 'Modèle',                ph: 'ex. Golf' },
  { k: 'plaque',   label: 'Plaque (ou un morceau)', ph: 'ex. 1ABC ou 123' },
  { k: 'vin',      label: 'N° de châssis (ou la fin)', ph: 'ex. 218817' },
  { k: 'lieu',     label: 'Rue, commune ou adresse', ph: 'ex. rue de Liège, Pepinster' },
  { k: 'personne', label: 'Client, assisté ou téléphone', ph: 'ex. Dupont, 0475…' },
  { k: 'police',   label: 'Policier, zone ou n° de PV', ph: 'ex. Vesdre, LI.12…' },
  { k: 'dossier',  label: 'N° de dossier ou de fiche', ph: 'ex. 2026BE46…' },
  { k: 'texte',    label: 'Dans les remarques',    ph: 'ex. clé chez le garage' },
]
const TYPES_AV: [string, string][] = [['', 'Tous les types'], ['remorquage', 'Remorquage'], ['depannage', 'Dépannage sur place'], ['relivraison', 'Relivraison'], ['trajet_vide', 'Trajet à vide'], ['transport', 'Transport'], ['gardiennage', 'Gardiennage (assistance, saisie, Siabis)'], ['autre', 'Autre']]
const ETATS_AV: [string, string][] = [['', 'Tous (sauf annulées)'], ['parc', 'Au parc maintenant'], ['gardiennage', 'Gardiennage'], ['en_cours', 'En cours'], ['terminees', 'Terminées'], ['annulees', 'Annulées']]

function getRecent(): string[] {
  if (typeof window === 'undefined') return []
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') } catch { return [] }
}

function pushRecent(q: string) {
  if (typeof window === 'undefined') return
  const trimmed = q.trim()
  if (trimmed.length < MIN_LENGTH) return
  const existing = getRecent().filter(x => x.toLowerCase() !== trimmed.toLowerCase())
  const next = [trimmed, ...existing].slice(0, RECENT_MAX)
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch {}
}

function clearRecent() {
  if (typeof window === 'undefined') return
  try { localStorage.removeItem(RECENT_KEY) } catch {}
}

export default function RechercheClient({ initialQuery, userRole, userName, userEmail, userId, userModules }: Props) {
  const router = useRouter()
  const { t } = useT()
  const searchParams = useSearchParams()
  const { openVehicle, openInvoice, openEmail } = useSheetStack()
  const { data: session } = useSession()
  const hasOdooAccess = !!(session?.user as any)?.hasOdooAccess
  const [query,         setQuery]         = useState(initialQuery)
  const [results,       setResults]       = useState<Record<string, SearchResult[]>>({})
  const [loading,       setLoading]       = useState(false)
  const [total,         setTotal]         = useState(0)
  const [error,         setError]         = useState<string | null>(null)
  // Olivier 2026-06-03 : par defaut, categorie Mission selectionnee (chip
  // highlighted). L user clique sur les autres chips pour approfondir
  // (encaissements, factures, emails, vehicules...). Si l user deselectionne
  // mission, on retombe sur mission par defaut (jamais de Set vide).
  // Catégories initiales : depuis l'URL (?cats=all ou ?cats=a,b,c — posé par le
  // bouton « Recherche plus » de la barre en-tête), sinon « mission » par défaut.
  // Olivier 2026-07-10.
  const [activeCats,    setActiveCats]    = useState<Set<string>>(() => {
    const raw = (searchParams?.get('cats') || '').trim()
    if (raw === 'all') return new Set(CATEGORY_ORDER)
    if (raw) {
      const picked = raw.split(',').map(c => c.trim()).filter(c => CATEGORY_ORDER.includes(c))
      if (picked.length) return new Set(picked)
    }
    return new Set(['mission'])
  })
  const [recent,        setRecent]        = useState<string[]>([])
  const [crit,          setCrit]          = useState<Criteres>(() => {
    const c = { ...CRIT_VIDES }
    for (const k of Object.keys(c) as (keyof Criteres)[]) c[k] = searchParams?.get(`av_${k}`) || ''
    return c
  })
  const [plafond,       setPlafond]       = useState(false)
  const sourcesCat = useSourceCatalog()
  const critParams = new URLSearchParams(Object.entries(crit).filter(([, v]) => v.trim()) as [string, string][]).toString()
  const nbCrit = Object.values(crit).filter(v => v.trim()).length
  // Module unique (Olivier 30/11/2026) : dès qu'un champ approfondi est rempli, la barre et les champs se combinent.
  const avancee = nbCrit > 0
  const navR = useNavRecherche()
  const ecrans = (() => {
    const term = query.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (!navR || term.length < 2 || avancee) return [] as { href: string; titre: string; dans: string | null; icon: string }[]
    const fold = (x: string) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    const out: { href: string; titre: string; dans: string | null; icon: string }[] = []
    for (const mo of buildNavTree(navR.items, navR.userRole, navR.userModules, navR.espaces, navR.flags)) {
      if (mo.href && fold(mo.label).includes(term)) out.push({ href: mo.href, titre: mo.label, dans: null, icon: String(mo.icon || '📂') })
      for (const se of mo.visibleSections) if (se.href !== mo.href && (fold(se.label).includes(term) || fold(mo.label).includes(term) && fold(se.label).includes(term))) out.push({ href: se.href, titre: se.label, dans: mo.label, icon: String(mo.icon || '📂') })
    }
    return out.filter((x, i, a) => a.findIndex(y => y.href === x.href) === i).slice(0, 8)
  })()

  // Ctrl K pressé alors qu'on est déjà ici : le champ reprend la main.
  useEffect(() => {
    const f = () => { inputRef.current?.focus(); inputRef.current?.select() }
    window.addEventListener('vd-recherche-focus', f)
    return () => window.removeEventListener('vd-recherche-focus', f)
  }, [])
  const debounceRef = useRef<any>(null)
  const abortRef    = useRef<AbortController | null>(null)
  const inputRef    = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setRecent(getRecent())
  }, [])

  // Autofocus + select au mount
  useEffect(() => {
    setTimeout(() => {
      inputRef.current?.focus()
      if (initialQuery) inputRef.current?.select()
    }, 80)
  }, [])

  // Sync URL ?q=
  useEffect(() => {
    const url = new URL(window.location.href)
    if (query.trim()) url.searchParams.set('q', query.trim())
    else url.searchParams.delete('q')
    window.history.replaceState({}, '', url.toString())
  }, [query])

  // Fetch debounced
  useEffect(() => {
    clearTimeout(debounceRef.current)
    abortRef.current?.abort()

    if (avancee) return
    const trimmed = query.trim()
    if (trimmed.length < MIN_LENGTH) {
      setResults({}); setTotal(0); setError(null); setLoading(false)
      return
    }
    setLoading(true); setError(null)

    debounceRef.current = setTimeout(async () => {
      const ctl = new AbortController()
      abortRef.current = ctl
      try {
        const catsParam = activeCats.size > 0 ? `&cats=${Array.from(activeCats).join(',')}` : ''
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}&full=1${catsParam}`, { signal: ctl.signal })
        if (!res.ok) { setError(t('recherche.err_search')); setResults({}); setTotal(0); return }
        const j = await res.json()
        setResults(j.categories || {})
        setTotal(j.total || 0)
        pushRecent(trimmed)
        setRecent(getRecent())
      } catch (e: any) {
        if (e.name !== 'AbortError') setError(e.message || t('recherche.err_net'))
      } finally {
        setLoading(false)
      }
    }, DEBOUNCE_MS)
  }, [query, activeCats, avancee])

  // Recherche approfondie : relancée à chaque changement de critère ou de la barre (après une courte pause de frappe).
  const qAv = avancee ? query.trim() : ''
  useEffect(() => {
    if (!avancee) {
      const url = new URL(window.location.href)
      for (const k of Object.keys(CRIT_VIDES)) url.searchParams.delete(`av_${k}`)
      url.searchParams.delete('avancee')
      window.history.replaceState({}, '', url.toString())
      return
    }
    clearTimeout(debounceRef.current)
    abortRef.current?.abort()
    const url = new URL(window.location.href)
    for (const k of Object.keys(CRIT_VIDES)) url.searchParams.delete(`av_${k}`)
    for (const [k, v] of Object.entries(crit)) if (v.trim()) url.searchParams.set(`av_${k}`, v.trim())
    window.history.replaceState({}, '', url.toString())
    if (!critParams) { setResults({}); setTotal(0); setError(null); setLoading(false); setPlafond(false); return }
    setLoading(true); setError(null)
    debounceRef.current = setTimeout(async () => {
      const ctl = new AbortController()
      abortRef.current = ctl
      try {
        const res = await fetch(`/api/search/avancee?${critParams}${qAv.length >= 2 ? `&q=${encodeURIComponent(qAv)}` : ''}`, { signal: ctl.signal, cache: 'no-store' })
        const j = await res.json().catch(() => ({}))
        if (!res.ok) { setError(j.error || 'La recherche a échoué, réessayez.'); setResults({}); setTotal(0); return }
        setResults(j.categories || {}); setTotal(j.total || 0); setPlafond(!!j.plafond)
      } catch (e: any) {
        if (e.name !== 'AbortError') setError(e.message || 'Connexion perdue, réessayez.')
      } finally { setLoading(false) }
    }, DEBOUNCE_MS)
  }, [avancee, critParams, qAv])

  function toggleCat(cat: string) {
    setActiveCats(prev => {
      const next = new Set(prev)
      if (next.has(cat)) next.delete(cat)
      else next.add(cat)
      // Jamais de Set totalement vide → revient sur mission par defaut
      if (next.size === 0) next.add('mission')
      return next
    })
  }

  function navigate(r: SearchResult) {
    // Sheets in-app pour vehicules, factures Odoo et emails M365
    if (r.category === 'vehicle') { openVehicle(parseInt(r.id, 10)); return }
    if (r.category === 'invoice') { openInvoice(parseInt(r.id, 10)); return }
    if (r.category.startsWith('email_') && r.emailMailbox) {
      openEmail(r.emailMailbox, r.id)
      return
    }
    const isExternal = /^https?:\/\//.test(r.href)
    if (isExternal) {
      window.open(r.href, '_blank', 'noopener,noreferrer')
    } else {
      router.push(r.href)
    }
  }

  /** Ouvre /encaissement preremplit pour restituer un vehicule en fourriere.
   *  Extrait plaque/marque/modele depuis le titre de result (format
   *  "🚓 Zone X · PLATE · BRAND MODEL"). */
  function restituer(r: SearchResult) {
    if (!r.fourriere) return
    // Le titre contient "🚓 Zone X · PLAQUE · BRAND MODEL"
    const cleaned = r.title.replace(/^🚓\s+[^·]+·\s*/, '').trim()
    const parts = cleaned.split('·').map(s => s.trim())
    const plate = parts[0] || ''
    const veh   = parts[1] || ''
    const [brand, ...modelParts] = veh.split(/\s+/)
    const model = modelParts.join(' ')

    const params = new URLSearchParams()
    params.set('prefill_type',       'fourriere')
    params.set('prefill_vehicle_id', r.id)
    params.set('prefill_plate',      plate)
    params.set('prefill_brand',      brand || '')
    params.set('prefill_model',      model || '')
    if (r.fourriere.ticket_id)  params.set('prefill_ticket_id',  String(r.fourriere.ticket_id))
    if (r.fourriere.entry_date) params.set('prefill_entry_date', r.fourriere.entry_date)
    if (r.fourriere.days != null) params.set('prefill_days',     String(r.fourriere.days))
    params.set('return_to', '/recherche?q=' + encodeURIComponent(query))

    router.push(`/encaissement?${params.toString()}`)
  }

  function handleRecentClick(q: string) {
    setQuery(q)
  }

  function handleClearRecent() {
    clearRecent()
    setRecent([])
  }

  const hasQuery   = avancee ? nbCrit > 0 : query.trim().length >= MIN_LENGTH
  const noResults  = hasQuery && !loading && total === 0 && !error && ecrans.length === 0
  const showWelcome = !hasQuery && !avancee

  return (
    <AppShell
      title={t('search.title')}
      userRole={userRole}
      userName={userName}
      userEmail={userEmail || undefined}
      userId={userId || undefined}
      userModules={userModules}
    >
      <style>{`
        @keyframes rs-fade-up {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes rs-pulse-soft {
          0%, 100% { opacity: 1; }
          50%      { opacity: 0.6; }
        }
        @keyframes rs-glow {
          0%, 100% { box-shadow: 0 0 0 0 rgba(var(--brand-rgb, 99 102 241), 0.35); }
          50%      { box-shadow: 0 0 0 6px rgba(var(--brand-rgb, 99 102 241), 0); }
        }
        .rs-card-enter { animation: rs-fade-up 320ms ease-out both; }
        .rs-stagger-1 { animation-delay: 30ms; }
        .rs-stagger-2 { animation-delay: 70ms; }
        .rs-stagger-3 { animation-delay: 120ms; }
        .rs-stagger-4 { animation-delay: 180ms; }
        .rs-pulse { animation: rs-pulse-soft 1.4s ease-in-out infinite; }
      `}</style>

      <div className="relative min-h-[calc(100vh-4rem)]">
        {/* Subtle ambient gradient background */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden opacity-60">
          <div className="absolute -top-32 -left-32 w-[480px] h-[480px] rounded-full bg-gradient-to-br from-brand/15 to-purple-500/10 blur-3xl" />
          <div className="absolute top-1/3 -right-32 w-[420px] h-[420px] rounded-full bg-gradient-to-br from-info/15 to-success/10 blur-3xl" />
        </div>

        <div className="relative p-4 lg:p-8 max-w-6xl mx-auto space-y-6">

          {/* Hero search */}
          <div className="rs-card-enter">
            <div className="relative">
              {/* Decorative glow */}
              <div className="absolute -inset-1 rounded-3xl bg-gradient-to-r from-brand/25 via-purple-500/20 to-info/25 blur opacity-70 hidden lg:block" />
              <div className="relative bg-surface border rounded-3xl p-1.5 shadow-xl">
                <div className="flex items-center gap-3 px-4 lg:px-5 py-3 lg:py-4">
                  <div className="relative flex-shrink-0">
                    <Search size={24} className={`text-brand ${loading ? 'opacity-0' : ''}`} />
                    {loading && (
                      <Loader2 size={24} className="absolute inset-0 text-brand animate-spin" />
                    )}
                  </div>
                  <input
                    ref={inputRef}
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={t('recherche.ph')}
                    className="flex-1 bg-transparent text-ink text-base lg:text-lg font-medium focus:outline-none placeholder:text-ink-faint placeholder:font-normal"
                  />
                  {query && (
                    <button
                      onClick={() => { setQuery(''); inputRef.current?.focus() }}
                      className="p-1.5 text-ink-muted hover:text-critical hover:rotate-90 transition-all duration-200 flex-shrink-0"
                      title={t('recherche.clear')}
                    >
                      <X size={18} />
                    </button>
                  )}
                  <ScanButton
                    mode="any"
                    value={query}
                    onScan={text => { setQuery(text); inputRef.current?.focus() }}
                    className="p-1.5 text-ink-muted hover:text-brand transition flex-shrink-0 text-lg"
                    label="📷"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Recherche approfondie : plusieurs champs qui s'additionnent */}
          <div className="rs-card-enter -mt-2 space-y-3">
            {(
              <div className={`bg-surface border-2 rounded-2xl p-4 space-y-3 ${avancee ? 'border-brand/60' : 'border-brand/25'}`}>
                <p className="text-sm text-ink-secondary"><b className="text-ink">Recherche approfondie</b> : remplissez un ou plusieurs champs, ils s’additionnent entre eux et avec la barre du haut (par exemple marque + période, ou marque + rue). Barre seule : on cherche partout (fiches, écrans, factures, mails…).</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {CHAMPS_TEXTE.map(c => (
                    <label key={c.k} className="block">
                      <span className="block text-xs font-medium text-ink-secondary mb-1">{c.label}</span>
                      <input value={crit[c.k]} onChange={e => setCrit(x => ({ ...x, [c.k]: e.target.value }))} placeholder={c.ph}
                        className="w-full h-11 rounded-xl border border-strong bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand" />
                    </label>
                  ))}
                  <label className="block">
                    <span className="block text-xs font-medium text-ink-secondary mb-1">Source</span>
                    <select value={crit.source} onChange={e => setCrit(x => ({ ...x, source: e.target.value }))}
                      className="w-full h-11 rounded-xl border border-strong bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand">
                      <option value="">Toutes les sources</option>
                      {(sourcesCat || []).slice().sort((a, b) => a.label.localeCompare(b.label, 'fr')).map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                    </select>
                  </label>
                  <label className="block">
                    <span className="block text-xs font-medium text-ink-secondary mb-1">Type d’intervention</span>
                    <select value={crit.type} onChange={e => setCrit(x => ({ ...x, type: e.target.value }))}
                      className="w-full h-11 rounded-xl border border-strong bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand">
                      {TYPES_AV.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  <label className="block">
                    <span className="block text-xs font-medium text-ink-secondary mb-1">État</span>
                    <select value={crit.etat} onChange={e => setCrit(x => ({ ...x, etat: e.target.value }))}
                      className="w-full h-11 rounded-xl border border-strong bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand">
                      {ETATS_AV.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  <div className="sm:col-span-2 lg:col-span-2 grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="block text-xs font-medium text-ink-secondary mb-1">Période : du</span>
                      <input type="date" value={crit.du} onChange={e => setCrit(x => ({ ...x, du: e.target.value }))}
                        className="w-full h-11 rounded-xl border border-strong bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand" />
                    </label>
                    <label className="block">
                      <span className="block text-xs font-medium text-ink-secondary mb-1">au</span>
                      <input type="date" value={crit.au} onChange={e => setCrit(x => ({ ...x, au: e.target.value }))}
                        className="w-full h-11 rounded-xl border border-strong bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand" />
                    </label>
                  </div>
                </div>
                {nbCrit > 0 && (
                  <button type="button" onClick={() => setCrit({ ...CRIT_VIDES })} className="min-h-[44px] px-3 text-sm text-ink-muted hover:text-critical">✕ Tout effacer</button>
                )}
              </div>
            )}
          </div>

          {/* Layout 2 col desktop, stack mobile */}
          <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-6">

            {/* Sidebar filtres (sticky desktop) */}
            <aside className="lg:sticky lg:top-4 lg:self-start space-y-4">
              <div className="bg-surface border rounded-2xl p-4 space-y-3">
                <p className="text-ink-muted text-xs uppercase tracking-wide font-semibold">{t('recherche.categories')}</p>
                <div className="space-y-1.5">
                  {CATEGORY_ORDER.map(cat => {
                    const meta   = CATEGORY_META[cat]
                    const count  = results[cat]?.length || 0
                    const active = activeCats.has(cat)
                    return (
                      <button
                        key={cat}
                        onClick={() => toggleCat(cat)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm transition-all border ${
                          active
                            ? `${meta.accent} border-current shadow-sm`
                            : 'border-transparent text-ink-secondary hover:text-ink hover:bg-surface-hover'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span>{meta.emoji}</span>
                          <span className="text-xs lg:text-sm">{t(`recherche.cat_${cat}`)}</span>
                        </span>
                        {count > 0 && (
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono ${
                            active ? 'bg-white/20' : 'bg-ink-faint/10 text-ink-muted'
                          }`}>{count}</span>
                        )}
                      </button>
                    )
                  })}
                </div>
                {activeCats.size > 0 && (
                  <button
                    onClick={() => setActiveCats(new Set())}
                    className="w-full text-xs text-ink-muted hover:text-critical transition pt-1"
                  >
                    {t('recherche.clear_all')}
                  </button>
                )}
              </div>

              {/* Recherches récentes */}
              {recent.length > 0 && (
                <div className="bg-surface border rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-ink-muted text-xs uppercase tracking-wide font-semibold flex items-center gap-1.5">
                      <Clock size={12} /> {t('recherche.recent')}
                    </p>
                    <button
                      onClick={handleClearRecent}
                      className="text-[10px] text-ink-faint hover:text-critical transition"
                    >
                      {t('recherche.clear_lc')}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recent.map(q => (
                      <button
                        key={q}
                        onClick={() => handleRecentClick(q)}
                        className="px-2.5 py-1 rounded-lg text-xs bg-surface-2 hover:bg-brand/10 hover:text-brand text-ink-secondary border transition"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </aside>

            {/* Résultats */}
            <main className="space-y-4 min-w-0">

              {error && (
                <div className="bg-critical-soft border border-critical rounded-2xl p-4 text-critical text-sm">
                  ⚠ {error}
                </div>
              )}

              {/* Welcome state */}
              {showWelcome && (
                <div className="rs-card-enter bg-surface border rounded-3xl p-8 lg:p-12 text-center space-y-4">
                  <div className="w-20 h-20 mx-auto rounded-2xl bg-gradient-to-br from-brand/25 via-purple-500/20 to-info/20 flex items-center justify-center shadow-xl shadow-brand/10">
                    <Sparkles size={36} className="text-brand rs-pulse" />
                  </div>
                  <div>
                    <h2 className="text-ink text-xl lg:text-2xl font-bold"><T k="search.title" /></h2>
                    <p className="text-ink-muted text-sm mt-1">{t('recherche.type_min', { n: MIN_LENGTH })}</p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl mx-auto pt-3 text-left">
                    {[
                      { icon: '🚗', label: t('recherche.tip_plate'),   ex: '1ABC123 = 1-abc-123' },
                      { icon: '🔧', label: t('recherche.tip_vin'),         ex: 'WBA, 123XYZ' },
                      { icon: '📅', label: t('recherche.tip_date'),                 ex: '12/05, 2026-05-12' },
                      { icon: '👤', label: t('recherche.tip_client'),  ex: 'Touring INV/2026/...' },
                    ].map((tip, i) => (
                      <div key={tip.label} className={`flex items-start gap-3 p-3 bg-surface-2 border rounded-xl rs-card-enter rs-stagger-${(i % 4) + 1}`}>
                        <span className="text-2xl flex-shrink-0">{tip.icon}</span>
                        <div className="min-w-0">
                          <p className="text-ink text-sm font-medium">{tip.label}</p>
                          <p className="text-ink-muted text-xs mt-0.5 font-mono truncate">{tip.ex}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Empty results */}
              {noResults && (
                <div className="bg-surface border rounded-3xl p-8 lg:p-12 text-center space-y-3 rs-card-enter">
                  <div className="w-16 h-16 mx-auto rounded-full bg-gradient-to-br from-brand/20 to-purple-500/20 flex items-center justify-center text-3xl">
                    🔍
                  </div>
                  <p className="text-ink font-semibold text-lg"><T k="search.no_results" /></p>
                  {avancee
                    ? <p className="text-ink-muted text-sm">Aucune fiche ne réunit tous ces critères : retirez-en un pour élargir.</p>
                    : <p className="text-ink-muted text-sm">{t('recherche.for')} <span className="font-mono bg-surface-2 px-2 py-0.5 rounded">{query}</span></p>}
                  <p className="text-ink-faint text-xs">{t('recherche.check_spelling')}</p>
                </div>
              )}

              {/* Compteur */}
              {hasQuery && !loading && total > 0 && (
                <div className="flex items-center justify-between text-sm">
                  <p className="text-ink-muted">
                    <span className="text-ink font-semibold">{total}</span> {t(total > 1 ? 'recherche.results_n' : 'recherche.results_1')}
                    {avancee
                      ? <span className="ml-1">pour {nbCrit} critère{nbCrit > 1 ? 's' : ''}{plafond ? ' · les 200 plus récents seulement : ajoutez un critère pour affiner' : ''}</span>
                      : <span className="font-mono bg-surface-2 px-1.5 py-0.5 rounded ml-1">{query}</span>}
                  </p>
                </div>
              )}

              {/* Loading skeleton */}
              {loading && hasQuery && total === 0 && (
                <div className="space-y-3">
                  {[1, 2, 3].map(i => (
                    <div key={i} className="bg-surface border rounded-2xl p-4 animate-pulse">
                      <div className="h-3 bg-surface-2 rounded w-1/4 mb-3" />
                      <div className="h-4 bg-surface-2 rounded w-3/4 mb-2" />
                      <div className="h-3 bg-surface-2 rounded w-1/2" />
                    </div>
                  ))}
                </div>
              )}

              {/* Écrans de l'app (remplace la palette « Aller à ») */}
              {ecrans.length > 0 && (
                <section className="rs-card-enter">
                  <div className="flex items-center gap-2 px-1 mb-2">
                    <span className="text-lg">🧭</span>
                    <h3 className="text-sm font-bold uppercase tracking-wide text-ink">Écrans</h3>
                    <div className="flex-1 h-px bg-border ml-2" />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {ecrans.map(e => (
                      <button key={e.href} type="button" onClick={() => router.push(e.href)}
                        className="min-h-[48px] bg-surface hover:bg-surface-hover border hover:border-brand/40 rounded-2xl px-3.5 py-2.5 text-left flex items-center gap-3">
                        <span className="text-lg" aria-hidden>{e.icon}</span>
                        <span className="min-w-0"><span className="block text-ink text-sm font-semibold truncate">{e.titre}</span>{e.dans && <span className="block text-ink-muted text-xs truncate">dans {e.dans}</span>}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Résultats par catégorie */}
              {CATEGORY_ORDER.map(cat => {
                const items = results[cat]
                if (!items || items.length === 0) return null
                const meta = CATEGORY_META[cat]
                return (
                  <section key={cat} className="rs-card-enter">
                    <div className={`flex items-center gap-2 px-1 mb-2`}>
                      <span className="text-lg">{meta.emoji}</span>
                      <h3 className={`text-sm font-bold uppercase tracking-wide ${meta.text}`}>{t(`recherche.cat_${cat}`)}</h3>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${meta.accent} font-medium border`}>{items.length}</span>
                      <div className="flex-1 h-px bg-border ml-2" />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {items.map((r, i) => (
                        <button
                          key={`${r.category}-${r.id}`}
                          onClick={() => navigate(r)}
                          className={`group relative bg-surface hover:bg-surface-hover border hover:border-brand/40 hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 rounded-2xl p-3.5 text-left overflow-hidden rs-card-enter`}
                          style={{ animationDelay: `${(i % 6) * 30}ms` }}
                        >
                          {/* Gradient overlay subtle */}
                          <div className={`absolute inset-0 bg-gradient-to-br ${meta.gradient} opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none`} />
                          <div className="relative">
                            <div className="flex items-start justify-between gap-2 mb-1.5">
                              <p className="text-ink text-sm font-semibold leading-snug min-w-0 truncate">{r.title}</p>
                              <ArrowRight size={14} className="text-ink-faint group-hover:text-brand group-hover:translate-x-0.5 transition-all flex-shrink-0 mt-0.5" />
                            </div>
                            {r.subtitle && (
                              <p className="text-ink-secondary text-xs mb-1 truncate">{r.subtitle}</p>
                            )}
                            {r.meta && (
                              <p className="text-ink-faint text-[11px] truncate">{r.meta}</p>
                            )}
                            {r.pdfUrl && (
                              <div className="flex items-center gap-1.5 mt-2 pt-2 border-t">
                                {hasOdooAccess && (
                                  <a
                                    href={r.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={e => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-surface-2 hover:bg-surface text-ink-secondary hover:text-ink border rounded-md transition"
                                  >
                                    <ExternalLink size={11} /> Odoo
                                  </a>
                                )}
                                <a
                                  href={r.pdfUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  download
                                  onClick={e => e.stopPropagation()}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-gradient-to-r from-brand to-purple-500 hover:opacity-90 text-white rounded-md transition shadow-sm"
                                >
                                  <FileText size={11} /> PDF
                                </a>
                              </div>
                            )}
                            {r.fourriere && (
                              <div className="flex items-center gap-1.5 mt-2 pt-2 border-t">
                                {r.fourriere.mission_id && (
                                  <a
                                    href={`/qr/mission/${r.fourriere.mission_id}`}
                                    onClick={e => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-surface-2 hover:bg-surface text-ink-secondary hover:text-ink border rounded-md transition"
                                  >
                                    <FileText size={11} /> {t('recherche.fiche_parc')}
                                  </a>
                                )}
                                <button
                                  onClick={e => { e.stopPropagation(); restituer(r) }}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-gradient-to-r from-success to-emerald-500 hover:opacity-90 text-white rounded-md transition shadow-sm font-medium"
                                  title={t('recherche.restore_title')}
                                >
                                  {t('recherche.restore')}
                                </button>
                              </div>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                )
              })}

            </main>
          </div>
        </div>
      </div>
    </AppShell>
  )
}
