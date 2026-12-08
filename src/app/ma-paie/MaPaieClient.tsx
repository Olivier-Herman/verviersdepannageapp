'use client'
// src/app/ma-paie/MaPaieClient.tsx
//
// Écran travailleur : mes fiches de paie (accès perso). Le PDF n'est servi que
// si l'utilisateur est bien le propriétaire (cf /api/paie/pdf). Olivier 2026-08-01.

import { useEffect, useState } from 'react'
import AppShell from '@/components/layout/AppShell'
import AnnouncementModal from './AnnouncementModal'
import { FileText, Download, Wallet, Info, Eye, X, CalendarClock, Save, UserCog, Check, CalendarDays, Send, ChevronRight, ChevronLeft, Sparkles, ShieldCheck, Moon } from 'lucide-react'
import { normalizeEtatCivil } from '@/lib/paie/compare-infos'
import { hoursForRange } from '@/lib/conges/apply'
import MyCalendar from '@/components/personnel/MyCalendar'
import PinInput from '@/components/ui/PinInput'
import { useT } from '@/lib/i18n/I18nProvider'

const CONGE_TYPE_LABEL: Record<string, string> = { conge: 'ma_paie.ct_conge', recup: 'ma_paie.ct_recup', sans_solde: 'ma_paie.ct_sans_solde' }
const fmtDate = (d: string) => { const [, m, j] = (d || '').split('-'); return j ? `${j}/${m}` : d }
// Lundi (ISO) de la semaine d'une date 'YYYY-MM-DD' — pour réafficher le vrai
// début d'une semaine de garde en cours (la liste démarre à aujourd'hui).
const mondayISO = (ds: string) => { const d = new Date(ds + 'T00:00:00'); const off = (d.getDay() + 6) % 7; d.setDate(d.getDate() - off); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }
function CongeStatus({ s }: { s: string }) {
  const { t } = useT()
  const map: any = { approved: ['bg-emerald-500/10 text-emerald-700', 'ma_paie.cs_approved'], refused: ['bg-red-500/10 text-red-600', 'ma_paie.cs_refused'], pending: ['bg-amber-500/10 text-amber-700', 'ma_paie.cs_pending'], cancel_requested: ['bg-orange-500/10 text-orange-700', 'ma_paie.cs_cancel_requested'] }
  const [cls, lbl] = map[s] || map.pending
  return <span className={`text-[11px] px-2 py-0.5 rounded-full ${cls} flex-shrink-0`}>{t(lbl)}</span>
}

// Champ défini au niveau module (sinon perte de focus à chaque frappe).
function MeInput({ label, k, form, onChange, type = 'text', full }: any) {
  return (
    <label className={`block ${full ? 'sm:col-span-2' : ''}`}>
      <span className="text-ink-muted text-xs">{label}</span>
      <input type={type} value={form[k] ?? ''} onChange={e => onChange(k, e.target.value)}
        className="w-full mt-1 bg-surface border rounded-lg px-3 py-2 text-sm text-ink" />
    </label>
  )
}

const COMPANIES: Record<string, string> = { '438': 'Verviers Dépannage', '3068': 'DGJ VHU' }
const MONTHS = ['', 'janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const monthLabel = (p: string, t?: (k: string) => string) => { const m = parseInt((p || '').split('-')[1]); const name = MONTHS[m]; return name ? (t ? t(`ma_paie.m${m}`) : name) : p }
const TYPE_LABELS: Record<string, string> = { salaire: 'ma_paie.ty_salaire', prime: 'ma_paie.ty_prime', vacances: 'ma_paie.ty_vacances', conge: 'ma_paie.ty_conge', autre: 'ma_paie.ty_autre' }
export const ficheLabel = (s: any, t: (k: string) => string) => s.label || (TYPE_LABELS[s.type] ? t(TYPE_LABELS[s.type]) : (s.type ? s.type : t('ma_paie.ty_salaire')))

export default function MaPaieClient({ userRole, userName, userEmail, userModules }: {
  userRole: string; userName: string; userEmail: string; userModules: string[]
}) {
  const { t } = useT()
  const [data, setData]   = useState<any>(null)
  const [loading, setLd]  = useState(true)
  const [preview, setPreview] = useState<any>(null)
  const [meForm, setMeForm] = useState<any>({})
  const [savingInfo, setSavingInfo] = useState(false)
  const [savedInfo, setSavedInfo] = useState(false)
  const [congeForm, setCongeForm] = useState<any>({ type: 'conge' })
  const [submittingConge, setSubmittingConge] = useState(false)
  const [tab, setTab] = useState<'home' | 'fiches' | 'conges' | 'infos' | 'gardes'>('home')
  const [myGarde, setMyGarde] = useState<any[]>([])
  const [swap, setSwap] = useState<any>({ incoming: [], outgoing: [], colleagues: [] })
  const [swapForm, setSwapForm] = useState<any>({ date: '', target_id: '', note: '' })
  const [acceptPin, setAcceptPin] = useState<any>(null)
  const [pinVal, setPinVal] = useState('')
  const [fyear, setFyear] = useState<string>('')

  const loadMine = () => fetch('/api/paie/mine', { cache: 'no-store' }).then(r => r.json())
    .then(d => { setData(d); if (d?.me) { if (d.me.etat_civil) d.me.etat_civil = normalizeEtatCivil(d.me.etat_civil); setMeForm(d.me) } })

  useEffect(() => { loadMine().catch(() => setData({ payslips: [], linked: false })).finally(() => setLd(false)) }, [])
  const loadMyGarde = () => {
    const f = new Date(), t2 = new Date(); t2.setDate(t2.getDate() + 90)
    const p = (d: Date) => d.toISOString().slice(0, 10)
    return fetch(`/api/garde/plan?events=1&from=${p(f)}&to=${p(t2)}&mine=1`, { cache: 'no-store' }).then(r => r.json()).then(j => setMyGarde(j.days || [])).catch(() => {})
  }
  const loadSwap = () => fetch('/api/garde/swap', { cache: 'no-store' }).then(r => r.json()).then(setSwap).catch(() => {})
  useEffect(() => { loadMyGarde(); loadSwap() }, [])

  const sendSwap = async () => {
    if (!swapForm.date || !swapForm.target_id) { alert(t('ma_paie.al_pick_guard')); return }
    const g = myGarde.find((x: any) => x.date === swapForm.date)
    const scope = g?.mine_role === 'nuit1' ? 'night' : 'day'
    const r = await fetch('/api/garde/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request', date: swapForm.date, scope, target_id: swapForm.target_id, note: swapForm.note }) })
    const j = await r.json(); if (j.error) { alert(j.error); return }
    alert(t('ma_paie.al_swap_sent')); setSwapForm({ date: '', target_id: '', note: '' }); loadSwap()
  }
  const decideSwap = async (id: string, decision: 'approve' | 'refuse', pin = '') => {
    const r = await fetch('/api/garde/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'decide', id, decision, pin }) })
    const j = await r.json(); if (j.error) { alert(j.error); return }
    setAcceptPin(null); setPinVal(''); await Promise.all([loadSwap(), loadMyGarde()])
  }
  const cancelSwap = async (id: string) => { await fetch('/api/garde/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', id }) }); loadSwap() }

  const submitConge = async (impose = false) => {
    if (!congeForm.start_date || !congeForm.end_date) { alert(t('ma_paie.al_dates')); return }
    if (impose && !confirm(t('ma_paie.cf_impose'))) return
    setSubmittingConge(true)
    try {
      const r = await fetch('/api/conges', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request', impose, ...congeForm }) })
      const j = await r.json()
      if (j.error) { alert(j.error); return }
      alert(impose ? t('ma_paie.al_imposed') : t('ma_paie.al_leave_sent'))
      setCongeForm({ type: 'conge' }); await loadMine()
    } finally { setSubmittingConge(false) }
  }

  const cancelMine = async (id: string) => {
    if (!confirm(t('ma_paie.cf_cancel'))) return
    const r = await fetch('/api/conges', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', id }) })
    const j = await r.json(); if (j.error) { alert(j.error); return }
    await loadMine()
  }
  const requestCancelMine = async (id: string) => {
    if (!confirm(t('ma_paie.cf_req_cancel'))) return
    const r = await fetch('/api/conges', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request_cancel', id }) })
    const j = await r.json(); if (j.error) { alert(j.error); return }
    await loadMine()
  }

  const congeHours = (congeForm.start_date && congeForm.end_date) ? hoursForRange(data?.dayHours || {}, congeForm.start_date, congeForm.end_date) : 0
  // Indépendants (sous-traitants) : pas de fiche de présence → un seul type « Congé ».
  const isIndep = data?.me?.kind === 'independant'
  const congeTypesShown: Record<string, string> = isIndep ? { conge: 'ma_paie.ct_indep' } : CONGE_TYPE_LABEL
  const congeLabel = (ty: string) => (isIndep && ty === 'conge') ? t('ma_paie.ct_indep') : (CONGE_TYPE_LABEL[ty] ? t(CONGE_TYPE_LABEL[ty]) : ty)

  const setMe = (k: string, v: any) => { setMeForm((f: any) => ({ ...f, [k]: v })); setSavedInfo(false) }
  const saveInfos = async () => {
    setSavingInfo(true)
    try {
      const r = await fetch('/api/paie/mes-infos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meForm) })
      const j = await r.json()
      if (j.error) { alert(j.error); return }
      setSavedInfo(true)
      if (j.changed > 0) alert(t(j.changed > 1 ? 'ma_paie.al_saved_n' : 'ma_paie.al_saved_1'))
    } finally { setSavingInfo(false) }
  }

  const slips: any[] = data?.payslips || []
  const dispName = data?.name || userName || ''
  // Nom stocké « NOM Prénom » → prénom = dernier mot, joliment capitalisé.
  const prenom = (dispName.split(/\s+/).slice(-1)[0] || '').toLowerCase().replace(/(^|[-'])([a-zà-ÿ])/g, (_: string, s: string, c: string) => s + c.toUpperCase())
  const hello = (typeof window !== 'undefined' && new Date().getHours() >= 18) ? t('ma_paie.good_evening') : t('ma_paie.good_day')
  const initials = (dispName || '?').split(' ').map((w: string) => w[0]).slice(0, 2).join('')
  const congesPending = (data?.conges || []).filter((c: any) => c.status === 'pending' || c.status === 'cancel_requested').length
  const multiCompany = new Set(slips.map(s => s.company_code)).size > 1
  // Groupé par année (desc).
  const byYear: Record<string, any[]> = {}
  for (const s of slips) { const y = (s.period || '').split('-')[0]; (byYear[y] = byYear[y] || []).push(s) }
  const years = Object.keys(byYear).sort().reverse()
  const activeYear = fyear && years.includes(fyear) ? fyear : years[0]

  return (
    <AppShell title={t('ma_paie.title')} userRole={userRole} userName={userName} userEmail={userEmail} userModules={userModules}>
      <AnnouncementModal />
      <div className="max-w-3xl mx-auto px-4 py-6">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-brand/15 via-brand/5 to-transparent border border-brand/10 p-6 mb-6">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-brand text-white flex items-center justify-center font-bold text-xl shadow-sm flex-shrink-0">{initials || <Wallet size={26} />}</div>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-ink leading-tight flex items-center gap-2 flex-wrap">{hello}{prenom ? ` ${prenom}` : ''} <Sparkles size={18} className="text-brand" /></h1>
              <p className="text-ink-muted text-sm">{t('ma_paie.welcome')}</p>
            </div>
          </div>
        </div>

        {/* Solde congés (dernier compteur connu) — accueil */}
        {!loading && tab === 'home' && data?.vacation && (data.vacation.available != null || data.vacation.total != null) && (
          <div className="bg-gradient-to-br from-brand/10 to-brand/[0.03] border border-brand/20 rounded-2xl p-5 mb-6">
            <div className="flex items-center gap-2 mb-3">
              <CalendarClock size={18} className="text-brand" />
              <h2 className="font-semibold text-ink text-sm">{t('ma_paie.vac_title')}</h2>
              <span className="text-ink-muted text-xs ml-auto">{t('ma_paie.vac_at', { month: monthLabel(data.vacation.period, t), year: (data.vacation.period || '').split('-')[0] })}</span>
            </div>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div><div className="text-3xl font-bold text-brand tabular-nums">{data.vacation.available ?? '—'}</div><div className="text-ink-muted text-xs mt-0.5">{t('ma_paie.vac_avail')}</div></div>
              <div><div className="text-2xl font-bold text-ink tabular-nums">{data.vacation.used ?? '—'}</div><div className="text-ink-muted text-xs mt-0.5">{t('ma_paie.vac_used')}</div></div>
              <div><div className="text-2xl font-bold text-ink-secondary tabular-nums">{data.vacation.total ?? '—'}</div><div className="text-ink-muted text-xs mt-0.5">{t('ma_paie.vac_total')}</div></div>
            </div>
          </div>
        )}

        {/* Accueil : grands boutons colorés + calendrier */}
        {!loading && data?.linked && tab === 'home' && (
          <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            {[
              { k: 'infos',  title: t('ma_paie.c_infos'),          desc: t('ma_paie.c_infos_d'), Icon: UserCog,      from: 'from-sky-500/15',    to: 'to-sky-500/5',    ring: 'hover:border-sky-500/40',    ic: 'bg-sky-500/15 text-sky-500' },
              { k: 'fiches', title: t('ma_paie.c_slips'), desc: t(slips.length > 1 ? 'ma_paie.slips_n' : 'ma_paie.slips_1', { n: slips.length }), Icon: FileText, from: 'from-brand/15', to: 'to-brand/5', ring: 'hover:border-brand/40', ic: 'bg-brand/15 text-brand' },
              { k: 'conges', title: t('ma_paie.c_leave'),         desc: congesPending ? t('ma_paie.leave_pending', { n: congesPending }) : t('ma_paie.leave_ask'), Icon: CalendarDays, from: 'from-amber-500/15', to: 'to-amber-500/5', ring: 'hover:border-amber-500/40', ic: 'bg-amber-500/15 text-amber-500' },
              { k: 'gardes', title: t('ma_paie.c_guard'),          desc: t('ma_paie.c_guard_d'), Icon: ShieldCheck, from: 'from-indigo-500/15', to: 'to-indigo-500/5', ring: 'hover:border-indigo-500/40', ic: 'bg-indigo-500/15 text-indigo-500' },
            ].map(c => (
              <button key={c.k} onClick={() => setTab(c.k as any)}
                className={`group relative flex flex-col gap-2.5 sm:gap-4 bg-gradient-to-br ${c.from} ${c.to} border rounded-2xl p-4 sm:p-5 text-left transition-all hover:shadow-lg hover:-translate-y-1 ${c.ring}`}>
                <div className={`w-11 h-11 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center ${c.ic}`}><c.Icon size={22} /></div>
                <div>
                  <div className="flex items-center gap-1 text-ink font-bold text-base sm:text-lg leading-tight">{c.title}<ChevronRight size={16} className="text-ink-muted group-hover:text-ink group-hover:translate-x-0.5 transition-transform flex-shrink-0" /></div>
                  <p className="text-ink-muted text-xs sm:text-sm mt-0.5">{c.desc}</p>
                </div>
              </button>
            ))}
          </div>
          <div className="bg-surface border rounded-2xl p-5 mt-6">
            <div className="flex items-center gap-2 mb-3"><ShieldCheck size={18} className="text-indigo-500" /><h2 className="font-semibold text-ink text-sm">{t('ma_paie.calendar')}</h2></div>
            <MyCalendar conges={data.conges || []} />
          </div>
          </>
        )}

        {/* Retour à l'accueil */}
        {!loading && data?.linked && tab !== 'home' && (
          <button onClick={() => setTab('home')} className="inline-flex items-center gap-1.5 text-ink-muted hover:text-brand text-sm mb-4"><ChevronLeft size={16} /> {t('ma_paie.title')}</button>
        )}

        {/* Mes congés : demande + suivi */}
        {!loading && data?.linked && tab === 'conges' && (
          <div className="bg-surface border rounded-2xl p-5 mb-6">
            <div className="flex items-center gap-2 mb-3"><CalendarDays size={18} className="text-brand" /><h2 className="font-semibold text-ink text-sm">{t('ma_paie.c_leave')}</h2></div>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block"><span className="text-ink-muted text-xs">{t('ma_paie.t_type')}</span>
                <select value={congeForm.type} onChange={e => setCongeForm({ ...congeForm, type: e.target.value })} className="w-full mt-1 bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink">
                  {Object.entries(congeTypesShown).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
                </select></label>
              <div className="hidden sm:block" />
              <label className="block"><span className="text-ink-muted text-xs">{t('ma_paie.t_from')}</span>
                <input type="date" value={congeForm.start_date || ''} onChange={e => setCongeForm({ ...congeForm, start_date: e.target.value })} className="w-full mt-1 bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink" /></label>
              <label className="block"><span className="text-ink-muted text-xs">{t('ma_paie.t_to')}</span>
                <input type="date" value={congeForm.end_date || ''} onChange={e => setCongeForm({ ...congeForm, end_date: e.target.value })} className="w-full mt-1 bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink" /></label>
            </div>
            <input value={congeForm.reason || ''} onChange={e => setCongeForm({ ...congeForm, reason: e.target.value })} placeholder={t('ma_paie.reason_ph')} className="w-full mt-3 bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink" />
            <div className="flex flex-wrap items-center gap-3 mt-3">
              <button onClick={() => submitConge(false)} disabled={submittingConge} className="inline-flex items-center gap-1.5 bg-brand text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50"><Send size={15} /> {submittingConge ? t('ma_paie.sending') : t('ma_paie.send_req')}</button>
              {isIndep && <button onClick={() => submitConge(true)} disabled={submittingConge} className="inline-flex items-center gap-1.5 border border-brand/40 text-brand text-sm font-medium px-4 py-2 rounded-lg hover:bg-brand/5 disabled:opacity-50"><Check size={15} /> {t('ma_paie.impose')}</button>}
              {congeHours > 0 && <span className="text-xs text-ink-muted">≈ <b className="text-ink-secondary">{congeHours} h</b> {t('ma_paie.hours_counted')}</span>}
            </div>
            {isIndep && <p className="text-[11px] text-ink-muted/70 mt-2">{t('ma_paie.indep_note')}</p>}

            {(data.conges || []).length > 0 && (
              <div className="mt-5 border-t pt-4 flex flex-col gap-1.5">
                <div className="text-ink-muted text-xs mb-1">{t('ma_paie.my_requests')}</div>
                {data.conges.map((c: any) => (
                  <div key={c.id} className="flex items-center gap-2 text-sm bg-surface-2 rounded-lg px-3 py-2">
                    <span className="text-ink">{congeLabel(c.type)}</span>
                    <span className="text-ink-muted text-xs">{fmtDate(c.start_date)}→{fmtDate(c.end_date)} · {c.hours != null ? `${c.hours} h` : t('ma_paie.days_abbr', { n: c.days })}</span>
                    {c.status === 'pending' && <button onClick={() => cancelMine(c.id)} className="text-[11px] text-ink-muted hover:text-red-400 underline">{t('ma_paie.cancel_lc')}</button>}
                    {c.status === 'approved' && <button onClick={() => requestCancelMine(c.id)} className="text-[11px] text-ink-muted hover:text-orange-500 underline">{t('ma_paie.req_cancel_lc')}</button>}
                    <span className="ml-auto"><CongeStatus s={c.status} /></span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Mes prochaines gardes */}
        {!loading && data?.linked && tab === 'gardes' && (() => {
          const semaine = myGarde.filter((d: any) => d.mine_role === 'semaine')
          const nuits = myGarde.filter((d: any) => d.mine_role === 'nuit1')
          const wk0 = semaine.length ? semaine[0].week_no : null
          const nextWeek = wk0 != null ? semaine.filter((d: any) => d.week_no === wk0) : []
          const nextNuit = nuits[0] || null
          const _t = new Date(); const todayStr = `${_t.getFullYear()}-${String(_t.getMonth() + 1).padStart(2, '0')}-${String(_t.getDate()).padStart(2, '0')}`
          return (
            <div className="bg-surface border rounded-2xl p-5 mb-6">
              <div className="flex items-center gap-2 mb-3"><ShieldCheck size={18} className="text-indigo-500" /><h2 className="font-semibold text-ink text-sm">{t('ma_paie.next_guards')}</h2></div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-sky-500/20 bg-sky-500/10 p-3">
                  <div className="text-[11px] text-sky-700/80 mb-1 flex items-center gap-1"><ShieldCheck size={12} /> {t('ma_paie.next_week_guard')}</div>
                  {nextWeek.length
                    ? <>
                        <div className="text-ink font-semibold text-sm">S{nextWeek[0].week_no} · {fmtDate(mondayISO(nextWeek[0].date))} → {fmtDate(nextWeek[nextWeek.length - 1].date)}</div>
                        {nextWeek[0].date <= todayStr && <div className="text-[11px] text-sky-700/70 mt-0.5">{t('ma_paie.in_progress_week')}</div>}
                      </>
                    : <div className="text-ink-muted text-sm">{t('ma_paie.none_planned_f')}</div>}
                </div>
                <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/10 p-3">
                  <div className="text-[11px] text-indigo-700/80 mb-1 flex items-center gap-1"><Moon size={12} /> {t('ma_paie.next_night')}</div>
                  {nextNuit
                    ? <div className="text-ink font-semibold text-sm">{fmtDate(nextNuit.date)}</div>
                    : <div className="text-ink-muted text-sm">{t('ma_paie.none_planned_m')}</div>}
                </div>
              </div>
            </div>
          )
        })()}

        {/* Remplacements de garde */}
        {!loading && data?.linked && tab === 'gardes' && (
          <div className="bg-surface border rounded-2xl p-5 mb-6 space-y-5">
            <div className="flex items-center gap-2"><Send size={18} className="text-brand" /><h2 className="font-semibold text-ink text-sm">{t('ma_paie.swaps')}</h2></div>

            {/* Demandes reçues */}
            {swap.incoming.length > 0 && (
              <div>
                <div className="text-ink-muted text-xs mb-1.5">{t('ma_paie.swap_asked')}</div>
                <div className="flex flex-col gap-1.5">
                  {swap.incoming.map((s: any) => (
                    <div key={s.id} className="flex flex-wrap items-center gap-2 bg-amber-50 dark:bg-amber-500/10 border border-amber-400/40 rounded-lg px-3 py-2 text-sm">
                      <span className="text-ink"><b>{s.requester_name}</b> — {fmtDate(s.date)} ({s.scope === 'night' ? t('ma_paie.night_start') : t('ma_paie.day_guard')})</span>
                      {s.note && <span className="text-ink-muted text-xs italic">« {s.note} »</span>}
                      <div className="ml-auto flex gap-2">
                        <button onClick={() => setAcceptPin({ id: s.id })} className="text-xs px-2.5 py-1.5 rounded-lg bg-brand text-white">{t('ma_paie.accept_pin')}</button>
                        <button onClick={() => decideSwap(s.id, 'refuse')} className="text-xs px-2.5 py-1.5 rounded-lg border text-ink-muted hover:text-red-500">{t('ma_paie.refuse')}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Demander un remplacement */}
            <div>
              <div className="text-ink-muted text-xs mb-1.5">{t('ma_paie.swap_me')}</div>
              <div className="grid sm:grid-cols-2 gap-2">
                <select value={swapForm.date} onChange={e => setSwapForm({ ...swapForm, date: e.target.value })} className="bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink">
                  <option value="">{t('ma_paie.guard_day_ph')}</option>
                  {myGarde.map((g: any) => <option key={g.date} value={g.date}>{fmtDate(g.date)} — {g.mine_role === 'nuit1' ? t('ma_paie.night_start') : t('ma_paie.guard_day')}</option>)}
                </select>
                <select value={swapForm.target_id} onChange={e => setSwapForm({ ...swapForm, target_id: e.target.value })} className="bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink">
                  <option value="">{t('ma_paie.colleague_ph')}</option>
                  {swap.colleagues.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <input value={swapForm.note} onChange={e => setSwapForm({ ...swapForm, note: e.target.value })} placeholder={t('ma_paie.note_ph')} className="sm:col-span-2 bg-surface-2 border rounded-lg px-3 py-2 text-sm text-ink" />
                <button onClick={sendSwap} disabled={!swapForm.date || !swapForm.target_id} className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 bg-brand text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50"><Send size={15} /> {t('ma_paie.send_req')}</button>
              </div>
              {!myGarde.length && <p className="text-[11px] text-ink-muted mt-1">{t('ma_paie.no_guard_to_swap')}</p>}
            </div>

            {/* Mes demandes envoyées */}
            {swap.outgoing.length > 0 && (
              <div>
                <div className="text-ink-muted text-xs mb-1.5">{t('ma_paie.my_requests')}</div>
                <div className="flex flex-col gap-1.5">
                  {swap.outgoing.map((s: any) => {
                    const st: any = { pending: ['bg-amber-500/10 text-amber-700', 'ma_paie.sw_pending'], approved: ['bg-emerald-500/10 text-emerald-700', 'ma_paie.sw_approved'], refused: ['bg-red-500/10 text-red-600', 'ma_paie.sw_refused'], cancelled: ['bg-ink-muted/10 text-ink-muted', 'ma_paie.sw_cancelled'] }
                    const [cls, lbl] = st[s.status] || st.pending
                    return (
                      <div key={s.id} className="flex items-center gap-2 bg-surface-2 rounded-lg px-3 py-2 text-sm">
                        <span className="text-ink">{fmtDate(s.date)} → <b>{s.target_name}</b></span>
                        <span className={`text-[11px] px-2 py-0.5 rounded-full ${cls}`}>{t(lbl)}</span>
                        {s.status === 'pending' && <button onClick={() => cancelSwap(s.id)} className="ml-auto text-[11px] text-ink-muted hover:text-red-400 underline">{t('ma_paie.cancel_lc')}</button>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Self-service : mes informations personnelles */}
        {!loading && data?.linked && tab === 'infos' && (
          <div className="bg-surface border rounded-2xl p-5 mb-6">
            <div className="flex items-center gap-2 mb-1">
              <UserCog size={18} className="text-brand" />
              <h2 className="font-semibold text-ink text-sm">{t('ma_paie.my_info')}</h2>
            </div>
            <p className="text-ink-muted text-xs mb-4">{t('ma_paie.info_hint')}</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <MeInput label={t('ma_paie.f_address')} k="adresse" form={meForm} onChange={setMe} full />
              <MeInput label={t('ma_paie.f_zip')} k="code_postal" form={meForm} onChange={setMe} />
              <MeInput label={t('ma_paie.f_city')} k="ville" form={meForm} onChange={setMe} />
              <label className="block"><span className="text-ink-muted text-xs">{t('ma_paie.f_civil')}</span>
                <select value={meForm.etat_civil || ''} onChange={e => setMe('etat_civil', e.target.value)} className="w-full mt-1 bg-surface border rounded-lg px-3 py-2 text-sm text-ink">
                  <option value="">—</option>{([['Célibataire', 'ec_single'], ['Marié(e)', 'ec_married'], ['Cohabitant(e) légal(e)', 'ec_cohab'], ['Divorcé(e)', 'ec_divorced'], ['Séparé(e)', 'ec_separated'], ['Veuf/Veuve', 'ec_widow']] as const).map(([v, k]) => <option key={v} value={v}>{t(`ma_paie.${k}`)}</option>)}
                </select></label>
              <MeInput label={t('ma_paie.f_dependents')} k="personnes_charge" type="number" form={meForm} onChange={setMe} />
              <MeInput label={t('ma_paie.f_iban')} k="iban" form={meForm} onChange={setMe} full />
              <MeInput label={t('ma_paie.f_phone')} k="phone" form={meForm} onChange={setMe} />
              <MeInput label={t('ma_paie.f_email')} k="email" form={meForm} onChange={setMe} />
              <MeInput label={t('ma_paie.f_emerg_name')} k="contact_urgence_nom" form={meForm} onChange={setMe} />
              <MeInput label={t('ma_paie.f_emerg_tel')} k="contact_urgence_tel" form={meForm} onChange={setMe} />
            </div>
            <div className="flex items-center gap-3 mt-4">
              <button onClick={saveInfos} disabled={savingInfo}
                className="inline-flex items-center gap-1.5 bg-brand text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50">
                <Save size={15} /> {savingInfo ? t('ma_paie.saving') : t('ma_paie.save')}
              </button>
              {savedInfo && <span className="inline-flex items-center gap-1 text-emerald-600 text-xs"><Check size={14} /> {t('ma_paie.sent_admin')}</span>}
            </div>
          </div>
        )}

        {loading && <p className="text-ink-muted text-sm">{t('ma_paie.loading')}</p>}

        {!loading && !data?.linked && (
          <div className="bg-info-soft border border-info rounded-2xl p-5 flex items-start gap-3">
            <Info size={20} className="text-info flex-shrink-0 mt-0.5" />
            <div className="text-sm text-ink">
              <p className="font-medium mb-1">{t('ma_paie.no_link')}</p>
              <p className="text-ink-secondary">{t('ma_paie.no_link_hint')}</p>
            </div>
          </div>
        )}

        {!loading && data?.linked && tab === 'fiches' && slips.length === 0 && (
          <p className="text-ink-muted text-sm italic">{t('ma_paie.no_slips')}</p>
        )}

        {!loading && tab === 'fiches' && slips.length > 0 && (
          <div className="flex flex-col gap-4">
            {years.length > 1 && (
              <div className="inline-flex gap-1 p-1 bg-surface border rounded-xl self-start max-w-full overflow-x-auto">
                {years.map(y => (
                  <button key={y} onClick={() => setFyear(y)}
                    className={`px-3.5 py-1.5 rounded-lg text-sm whitespace-nowrap ${activeYear === y ? 'bg-brand text-white font-medium' : 'text-ink-muted hover:text-ink'}`}>{y}</button>
                ))}
              </div>
            )}
            <div className="flex flex-col gap-2">
              {(byYear[activeYear] || []).map((s: any) => (
                <button key={s.id} onClick={() => setPreview(s)}
                  className="flex items-center gap-3 bg-surface border rounded-xl px-4 py-3 hover:border-brand/40 transition group text-left w-full">
                  <div className="w-9 h-9 rounded-lg bg-brand/10 text-brand flex items-center justify-center flex-shrink-0"><FileText size={18} /></div>
                  <div className="flex-1 min-w-0">
                    <div className="text-ink font-medium"><span className="capitalize">{monthLabel(s.period, t)}</span> {activeYear}</div>
                    <div className="text-ink-muted text-xs">
                      {ficheLabel(s, t)}{multiCompany ? ` · ${COMPANIES[s.company_code] || s.company_code}` : ''}
                    </div>
                  </div>
                  <Eye size={18} className="text-ink-muted group-hover:text-brand flex-shrink-0" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Prévisualisation in-app du PDF */}
      {preview && (
        <div className="fixed inset-0 z-[200] bg-black/70 flex flex-col">
          <div className="flex items-center gap-2 px-4 py-3 bg-surface border-b">
            <FileText size={18} className="text-brand" />
            <div className="flex-1 min-w-0">
              <div className="text-ink font-medium text-sm"><span className="capitalize">{monthLabel(preview.period, t)}</span> {(preview.period || '').split('-')[0]}</div>
              <div className="text-ink-muted text-xs">{ficheLabel(preview, t)}</div>
            </div>
            <a href={`/api/paie/pdf?id=${preview.id}`} download target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm text-ink-secondary hover:text-brand"><Download size={15} /> {t('ma_paie.download')}</a>
            <button onClick={() => setPreview(null)} className="p-1.5 text-ink-muted hover:text-ink"><X size={20} /></button>
          </div>
          <iframe src={`/api/paie/pdf?id=${preview.id}`} className="flex-1 w-full bg-white" title={t('ma_paie.pdf_title')} />
        </div>
      )}

      {acceptPin && (
        <div className="fixed inset-0 z-[200] bg-black/50 flex items-center justify-center p-4">
          <div className="bg-surface border rounded-2xl p-5 w-full max-w-xs" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-ink text-sm">{t('ma_paie.pin_title')}</h3>
              <button onClick={() => { setAcceptPin(null); setPinVal('') }} className="text-ink-muted hover:text-ink"><X size={18} /></button>
            </div>
            <p className="text-ink-muted text-xs mb-3">{t('ma_paie.pin_text')}</p>
            <PinInput value={pinVal} onChange={setPinVal} className="w-full bg-surface-2 border rounded-lg px-3 py-2 text-base text-ink" />
            <button onClick={() => decideSwap(acceptPin.id, 'approve', pinVal)} disabled={!pinVal} className="w-full mt-3 inline-flex items-center justify-center gap-1.5 bg-brand text-white text-sm font-medium px-4 py-2.5 rounded-lg disabled:opacity-50"><Check size={15} /> {t('ma_paie.accept_swap')}</button>
          </div>
        </div>
      )}
    </AppShell>
  )
}
