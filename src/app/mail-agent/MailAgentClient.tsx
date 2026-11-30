'use client'

// Écran de validation de l'agent mail.
//
// Principe : l'agent n'agit jamais en silence. Chaque mail traité affiche ce
// qu'il a lu, ce qu'il compte faire, et ce que les garde-fous ont dit. Un item
// bloqué explique POURQUOI en clair — pas de statut technique, l'écran est lu
// par Jona et Momo, pas par un développeur.

import { useEffect, useState } from 'react'
import AppShell from '@/components/layout/AppShell'

interface Item {
  id: string
  handler?: string
  mailbox?: string
  status: string
  subject: string | null
  from_email: string | null
  received_at: string | null
  blocked_reason: string | null
  extracted: any
  odoo_move_id: number | null
  odoo_move_name: string | null
  target_partner_name: string | null
  credit_note_name: string | null
  new_invoice_id: number | null
  new_invoice_name: string | null
  mail_moved: boolean
  error: string | null
}

const TABS: { key: string; label: string }[] = [
  { key: 'to_decide', label: 'À décider' },
  { key: 'ready',     label: 'À valider' },
  { key: 'blocked',   label: 'Bloqués' },
  { key: 'to_verify', label: 'À vérifier' },
  { key: 'applied',   label: 'Traités' },
  { key: 'decided',   label: 'Décidés' },
  { key: 'all',       label: 'Tous' },
]

const BADGE: Record<string, string> = {
  to_decide: 'bg-violet-100 dark:bg-violet-500/15 text-violet-800 dark:text-violet-200',
  decided:   'bg-surface-2 text-ink',
  ready:     'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  blocked:   'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200',
  to_verify: 'bg-sky-100 dark:bg-sky-500/15 text-sky-800 dark:text-sky-200',
  applied:   'bg-surface-2 text-ink',
  ignored:   'bg-surface-2 text-ink-secondary',
  error:     'bg-red-100 dark:bg-red-500/15 text-red-800 dark:text-red-200',
  pending:   'bg-surface-2 text-ink-secondary',
}

const LABEL: Record<string, string> = {
  to_decide: 'À décider', decided: 'Décidé', ready: 'Prêt', blocked: 'Bloqué', to_verify: 'À vérifier',
  applied: 'Traité', ignored: 'Ignoré', error: 'Erreur', pending: 'En attente',
}

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'

const eur = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'

interface Props {
  isSuperadmin: boolean
  canApply:     boolean
  odooBase:     string
  userRole:     string
  userName:     string
  userEmail:    string
  userModules:  string[]
  /** Nouvel habillage (préversion ma_journee, Olivier seul, 11/11/2026). */
  habille?:     boolean
}

export default function MailAgentClient({
  isSuperadmin, canApply, odooBase, userRole, userName, userEmail, userModules, habille = false,
}: Props) {
  const [tab, setTab]         = useState('to_decide')
  const [items, setItems]     = useState<Item[]>([])
  const [counts, setCounts]   = useState<Record<string, number>>({})
  const [mode, setMode]       = useState<'draft' | 'auto'>('draft')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy]       = useState<string | null>(null)
  const [flash, setFlash]     = useState<string | null>(null)

  // Lot 4 (préversion, 11/11/2026) : « En retard » (plus de 3 jours), âge sur chaque mail, décision groupée.
  const ACTIONNABLES = ['to_decide', 'ready', 'blocked', 'to_verify']
  const ageJ = (iso?: string | null) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : 0
  const enRetard = (it: any) => ACTIONNABLES.includes(it.status) && ageJ(it.received_at) > 3
  const [nRetard, setNRetard] = useState(0)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [consigneOuverte, setConsigneOuverte] = useState<Record<string, boolean>>({})
  const [classerLot, setClasserLot] = useState(false)
  const load = async (t = tab) => {
    setLoading(true)
    const res = await fetch(`/api/mail-agent/items?status=${t === 'retard' ? 'all' : t}`, { cache: 'no-store' })
    const j   = await res.json()
    if (habille) { const tous = (j.items || []); if (t === 'all' || t === 'retard') setNRetard(tous.filter(enRetard).length) }
    if (t === 'retard') j.items = (j.items || []).filter(enRetard).sort((a: any, b: any) => String(a.received_at).localeCompare(String(b.received_at)))
    setSel(new Set())
    setItems(j.items || []); setCounts(j.counts || {}); setMode(j.mode || 'draft'); setRules(Object.fromEntries((j.rules || []).map((r: any) => [r.sender_email, r.instruction])))
    setLoading(false)
  }
  useEffect(() => { load(tab) /* eslint-disable-next-line */ }, [tab])
  useEffect(() => { if (habille) fetch('/api/mail-agent/items?status=all', { cache: 'no-store' }).then(r => r.json()).then(j => setNRetard((j.items || []).filter(enRetard).length)).catch(() => {}) /* eslint-disable-next-line */ }, [habille])
  const decideLot = async (action: 'laisser' | 'classer', folder?: string) => {
    const ids = [...sel]; if (!ids.length) return
    setBusy('lot'); setFlash(null); let ok = 0; const ko: string[] = []
    for (const id of ids) {
      try { const r = await (await fetch(`/api/mail-agent/${id}/decide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, folder }) })).json(); if (r.ok) ok++; else ko.push(r.error || '?') } catch { ko.push('réseau') }
    }
    setBusy(null); setClasserLot(false)
    setFlash(`✓ ${ok} mail(s) ${action === 'laisser' ? 'laissé(s)' : `classé(s) dans « ${folder} »`}${ko.length ? ` · ⚠ ${ko.length} refusé(s) : ${ko.slice(0, 2).join(' ; ')}` : ''}`)
    load()
  }

  const scan = async () => {
    setBusy('scan'); setFlash(null)
    const r = await (await fetch('/api/mail-agent/scan', { method: 'POST' })).json()
    setBusy(null)
    setFlash(r.error ? `Erreur : ${r.error}`
      : `${r.scanned} mails lus · ${r.captured} pris en charge · ${r.toDecide || 0} à décider · ${r.ready} prêts · ${r.blocked} bloqués · ${r.toVerify} à vérifier`)
    load()
  }

  const apply = async (id: string, duplicate = false) => {
    setBusy(id); setFlash(null)
    const r = await (await fetch(`/api/mail-agent/${id}/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ duplicate }) })).json()
    setBusy(null)
    setFlash(r.ok
      ? `${r.credited?.length ? `Doublon crédité (${r.credited.join(', ')}) · ` : ''}Note de crédit ${r.creditNoteName || '?'} · nouvelle facture ${r.newInvoiceName || '?'} validée et envoyée`
        + (r.warnings?.length ? ` ⚠ ${r.warnings.join(' · ')}` : '')
      : `Non appliqué : ${r.error}`)
    load()
  }

  const ignore = async (id: string) => {
    setBusy(id)
    await fetch(`/api/mail-agent/${id}/ignore`, { method: 'POST' })
    setBusy(null); load()
  }

  const FAMILY_LABEL: Record<string, string> = { demande_avoir: 'Demande de note de crédit', demande_document: 'Demande de facture ou de document', double_paiement: 'Double paiement / remboursement', rappel_paiement: 'Rappel de paiement reçu', question_compta: 'Question comptable', reclamation: 'Réclamation client', contestation: 'Contestation de facture', info: 'Information', autre: 'Autre' }
  const FILE_FOLDERS = ['0 - Jona et Mobi', 'Fournisseur Divers', 'Mail auto-géré', 'clients divers', 'comptable thg']
  // Tous les dossiers de rangement de la boîte, chargés à la demande (classement appris, 06/10/2026).
  const [allFolders, setAllFolders] = useState<Record<string, string[]>>({})
  const loadFolders = async (mailbox: string) => {
    if (allFolders[mailbox]) return
    const r = await fetch(`/api/mail-agent/folders?mailbox=${encodeURIComponent(mailbox)}`, { cache: 'no-store' }).then(x => x.json()).catch(() => null)
    if (r?.folders) setAllFolders(p => ({ ...p, [mailbox]: r.folders }))
  }
  const [folderFor, setFolderFor] = useState<string | null>(null)
  const [invFor, setInvFor] = useState<Record<string, string>>({})
  const [coFor, setCoFor] = useState<Record<string, string>>({})
  const [noteFor, setNoteFor] = useState<Record<string, string>>({})
  // Consignes en clair (comme le Courrier, 29/09/2026) : l'agent comprend → « Faire ça ».
  const [rules, setRules] = useState<Record<string, string>>({})
  const [conFor, setConFor] = useState<Record<string, string>>({})
  const [keepFor, setKeepFor] = useState<Record<string, boolean>>({})
  const [planFor, setPlanFor] = useState<Record<string, any>>({})
  const understand = async (id: string) => {
    setBusy(id); setFlash(null)
    try {
      const r = await fetch(`/api/mail-agent/${id}/consigne`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instruction: conFor[id] || '' }) })
      const j = await r.json(); if (!r.ok) throw new Error(j.error)
      setPlanFor(p => ({ ...p, [id]: j }))
    } catch (e: any) { setFlash(`Refusé : ${e?.message || 'l’agent n’a pas compris'}`) } finally { setBusy(null) }
  }
  const doConsigne = async (id: string) => {
    setBusy(id); setFlash(null)
    const r = await (await fetch(`/api/mail-agent/${id}/decide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'consigne', steps: planFor[id]?.steps || [], instruction: conFor[id] || '', keep: keepFor[id] !== false }) })).json()
    setBusy(null)
    setFlash(r.ok ? `✓ ${(r.results || []).map((x: any) => x.note).join(' · ')}` : `Refusé : ${r.error}`)
    setPlanFor(p => { const n = { ...p }; delete n[id]; return n })
    load()
  }
  const decide = async (id: string, action: string, folder?: string) => {
    setBusy(id); setFlash(null)
    const r = await (await fetch(`/api/mail-agent/${id}/decide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, folder, invoice: invFor[id] || null, company: coFor[id] || null, instruction: noteFor[id] || null }) })).json()
    setBusy(null); setFolderFor(null)
    setFlash(r.ok ? (action === 'classer' ? `Mail classé dans « ${folder} »` : action === 'laisser' ? 'Laissé' : action === 'fait_ailleurs' ? 'Marqué fait ailleurs' : `✓ ${r.note}`) : `Refusé : ${r.error}`)
    load()
  }
  const [auto, setAuto] = useState<{ auto: Record<string, string | null>; stats: Record<string, { action: string; count: number }[]>; families: Record<string, string>; proposals: Record<string, { key: string; label: string }[]> } | null>(null)
  const [autoOpen, setAutoOpen] = useState(false)
  const loadAuto = async () => { try { const j = await (await fetch('/api/mail-agent/auto', { cache: 'no-store' })).json(); if (!j.error) setAuto(j) } catch {} }
  useEffect(() => { loadAuto() }, [])
  const setAutoFamily = async (family: string, action: string | null) => {
    const r = await (await fetch('/api/mail-agent/auto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ family, action }) })).json()
    if (r.error) setFlash(`Refusé : ${r.error}`); else { setFlash(action ? `${auto?.families[family]} : automatique (${action})` : `${auto?.families[family]} : manuel`); loadAuto() }
  }
  const toggleMode = async () => {
    const next = mode === 'draft' ? 'auto' : 'draft'
    const r = await (await fetch('/api/mail-agent/mode', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: next }),
    })).json()
    if (r.ok) { setMode(next); setFlash(next === 'auto'
      ? "Mode automatique activé : l'agent appliquera seul les cas entièrement verts."
      : 'Mode brouillon rétabli : chaque cas attend une validation humaine.') }
  }

  const odooLink = (id: number | null) =>
    id && odooBase ? `${odooBase}/web#id=${id}&model=account.move&view_type=form` : null

  return (
    <AppShell title="Agent Mail" backHref="/dashboard"
      userRole={userRole} userName={userName} userEmail={userEmail} userModules={userModules}>
      <div className={habille ? 'max-w-[1800px] min-w-0 [contain:inline-size] mx-auto p-4 lg:p-6 space-y-4' : 'max-w-5xl mx-auto p-4 space-y-4'}>

        <div className={habille ? 'flex flex-wrap items-end justify-between gap-4 rounded-3xl text-white shadow-md p-5 lg:p-7 bg-[radial-gradient(120%_160%_at_100%_0%,#92400e_0%,#17110f_62%)]' : 'flex flex-wrap items-center justify-between gap-3'}>
          <div>
            {habille && <h1 className="text-2xl lg:text-3xl font-extrabold tracking-tight">Mails et rejets</h1>}
            <p className={habille ? 'text-sm text-white/75 mt-1 [&_strong]:text-white' : 'text-sm text-ink-secondary'}>
              Rejets de facture reçus dans <strong>info@</strong> › « 0 - Jona et Mobi »
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isSuperadmin && (
              <button onClick={toggleMode}
                className={`px-3 py-2 rounded-lg text-sm font-medium border ${
                  mode === 'auto'
                    ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-500/40'
                    : 'bg-surface-2 text-ink-secondary border-strong'}`}>
                {mode === 'auto' ? 'Mode : automatique' : 'Mode : brouillon'}
              </button>
            )}
            <button onClick={scan} disabled={busy === 'scan'}
              className="px-3 py-2 rounded-lg text-sm font-medium bg-slate-900 text-white disabled:opacity-50">
              {busy === 'scan' ? 'Analyse…' : 'Analyser les mails'}
            </button>
          </div>
        </div>

        {mode === 'draft' && (
          <p className="text-xs text-ink-secondary bg-surface-2 border border rounded-lg p-3">
            Rejet « mauvais client » dont tous les contrôles sont verts : l'agent le traite seul — note de crédit
            lettrée avec la facture d'origine, <strong>nouvelle facture au bon client, validée et envoyée par Peppol</strong>,
            mail classé. Dossier facturé deux fois : l'agent repère le doublon (la facture sans fiche ou sans photos)
            et te propose « Créditer le doublon et corriger ». Les autres demandes restent à décider.
          </p>
        )}

        {flash && (
          <div className="text-sm bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/30 text-sky-900 dark:text-sky-200 rounded-lg p-3">{flash}</div>
        )}

        {habille ? (
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] sm:grid-cols-[repeat(4,minmax(0,1fr))] xl:grid-cols-[repeat(8,minmax(0,1fr))] gap-3">
            <button onClick={() => setTab('retard')} className={`text-left rounded-2xl px-4 py-3 min-h-[80px] border shadow-sm ${nRetard ? 'bg-red-50 dark:bg-red-500/15 border-red-300 dark:border-red-500/40 text-red-800 dark:text-red-200' : 'bg-surface border-border text-ink'} ${tab === 'retard' ? 'ring-2 ring-current ring-offset-2' : ''}`}>
              <b className="block text-3xl font-extrabold leading-none tabular-nums">{nRetard}</b>
              <span className="text-[13px] font-semibold">En retard (plus de 3 jours)</span>
            </button>
            {TABS.map(t => (
              <button key={t.key} onClick={() => setTab(t.key)}
                className={`text-left rounded-2xl px-4 py-3 min-h-[80px] border shadow-sm ${t.key === 'to_decide' || t.key === 'ready' ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/40 text-amber-900 dark:text-amber-200' : t.key === 'blocked' ? 'bg-red-50 dark:bg-red-500/15 border-red-300 dark:border-red-500/40 text-red-800 dark:text-red-200' : 'bg-surface border-border text-ink'} ${tab === t.key ? 'ring-2 ring-current ring-offset-2' : ''}`}>
                <b className="block text-3xl font-extrabold leading-none tabular-nums">{t.key === 'all' ? '·' : (counts[t.key] ?? 0)}</b>
                <span className="text-[13px] font-semibold">{t.label}</span>
              </button>
            ))}
          </div>
        ) : (
        <div className="flex gap-1 flex-wrap">
          {TABS.map(t => (
            <button key={t.key} onClick={() => setTab(t.key)}
              className={`px-3 py-1.5 rounded-lg text-sm ${
                tab === t.key ? 'bg-slate-900 text-white' : 'bg-surface-2 text-ink-secondary'}`}>
              {t.label}{counts[t.key] != null && t.key !== 'all' ? ` (${counts[t.key]})` : ''}
            </button>
          ))}
        </div>
        )}

        {auto && (
          <div className="border border rounded-xl bg-surface">
            <button onClick={() => setAutoOpen(o => !o)} className="w-full text-left px-4 py-2.5 text-sm font-medium text-ink flex justify-between items-center">
              <span>Automatisation par famille {Object.values(auto.auto).filter(Boolean).length ? `· ${Object.values(auto.auto).filter(Boolean).length} en automatique` : '· tout en manuel'}</span><span className="text-ink-muted">{autoOpen ? '▾' : '▸'}</span>
            </button>
            {autoOpen && (
              <div className="px-4 pb-3 grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                {Object.entries(auto.families).filter(([k]) => k !== 'info').map(([k, label]) => {
                  const st = auto.stats[k] || []; const top = st[0]; const cur = auto.auto[k] || ''
                  const opts = [...(auto.proposals[k] || []), { key: 'classer', label: 'Classer (Mail auto-géré)' }]
                  return (
                    <div key={k} className="flex items-center justify-between gap-2 border-b border-slate-100 py-1.5">
                      <div className="min-w-0"><p className="text-ink">{label}</p><p className="text-xs text-ink-muted">{top ? `${top.count} décision${top.count > 1 ? 's' : ''} « ${opts.find(o => o.key === top.action)?.label || top.action} »${top.count >= 10 && !cur ? ' · prêt pour l\'automatique' : ''}` : 'aucune décision encore'}</p></div>
                      <select value={cur} disabled={!isSuperadmin} onChange={e => setAutoFamily(k, e.target.value || null)} className="border rounded-lg px-2 py-1 text-xs bg-surface disabled:opacity-60">
                        <option value="">Manuel</option>
                        {opts.map(o => <option key={o.key} value={o.key}>Auto : {o.label}</option>)}
                      </select>
                    </div>
                  )
                })}
                <p className="sm:col-span-2 text-xs text-ink-muted">En automatique, l'action part au triage avec le mode courant ({mode === 'auto' ? 'envoi direct' : 'brouillons'}). Les réponses rédigées restent toujours des brouillons.</p>
              </div>
            )}
          </div>
        )}
        {loading ? (
          <p className="text-sm text-ink-muted py-8 text-center">Chargement…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-ink-muted py-8 text-center">
            Rien dans cette file. Clique sur « Analyser les mails » pour relire le dossier.
          </p>
        ) : <div className={habille ? 'grid grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))] gap-4 items-start' : 'space-y-4'}>{items.map(it => {
          const x = it.extracted || {}
          return (
            <div key={it.id} className={habille ? `border border-slate-200 border-l-[8px] ${enRetard(it) ? 'border-l-red-500' : it.status === 'to_decide' || it.status === 'ready' ? 'border-l-amber-500' : it.status === 'applied' ? 'border-l-green-500' : 'border-l-slate-300'} rounded-2xl p-4 bg-white space-y-3 shadow-sm min-w-0` : 'border border-border rounded-xl p-4 bg-surface space-y-3'}>

              <div className="flex items-start justify-between gap-3">
                {habille && it.status === 'to_decide' && <input type="checkbox" checked={sel.has(it.id)} onChange={() => setSel(p => { const n = new Set(p); n.has(it.id) ? n.delete(it.id) : n.add(it.id); return n })} aria-label="Sélectionner ce mail" className="w-5 h-5 mt-1 shrink-0" />}
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink truncate">{it.subject || '(sans objet)'}</p>
                  <p className="text-xs text-ink-muted">{it.from_email} · {fmt(it.received_at)}{habille && ACTIONNABLES.includes(it.status) && <span className={`ml-1 font-semibold ${enRetard(it) ? 'text-red-700 dark:text-red-300' : 'text-ink-secondary'}`}>· depuis {ageJ(it.received_at)} jour{ageJ(it.received_at) > 1 ? 's' : ''}</span>}</p>
                </div>
                <span className={`shrink-0 px-2 py-1 rounded text-xs font-medium ${BADGE[it.status] || BADGE.pending}`}>
                  {LABEL[it.status] || it.status}
                </span>
              </div>

              {it.handler === 'triage' && (
                <div className="space-y-2 text-sm">
                  <p><span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-violet-50 dark:bg-violet-500/10 text-violet-800 dark:text-violet-200 border border-violet-200 dark:border-violet-500/30">{FAMILY_LABEL[x.family] || x.family}</span>{x.urgent && <span className="ml-2 px-2 py-0.5 rounded-md text-xs font-semibold bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-500/30">urgent</span>}{it.mailbox && <span className="ml-2 text-xs text-ink-muted">{it.mailbox.split('@')[0]}@</span>}</p>
                  <p className="text-ink">{x.summary}</p>
                  {x.asked && <p className="text-ink-secondary">Attendu : <strong className="text-ink">{x.asked}</strong></p>}
                  {(x.facts?.invoices || []).length > 0 && (
                    <ul className="text-ink-secondary list-disc pl-5">
                      {x.facts.invoices.map((i: any, k: number) => <li key={k}>{i.missing ? <>Facture <strong>{i.name}</strong> : introuvable dans l’ERP</> : <>Facture <strong>{i.name}</strong> · {i.partner} · {eur(i.amount_total)} · {i.state === 'posted' ? (i.payment_state === 'paid' ? 'payée' : i.payment_state === 'reversed' ? 'annulée par avoir' : 'impayée') : i.state}{i.has_credit_note ? ' · avoir existant' : ''}{i.plate ? ` · ${i.plate}` : ''}{odooLink(i.id) ? <> · <a className="underline" href={odooLink(i.id)!} target="_blank" rel="noreferrer">Odoo</a></> : null}</>}</li>)}
                    </ul>
                  )}
                  {(x.facts?.fiches || []).length > 0 && (
                    <ul className="text-ink-secondary list-disc pl-5">
                      {x.facts.fiches.map((f: any, k: number) => <li key={k}>{f.plate} · <a className="underline" href={`/dispatch/${f.id}`} target="_blank" rel="noreferrer">fiche {f.number}</a> · {f.source} · {f.status}{f.invoice ? ` · facture ${f.invoice}` : ''}{f.client ? ` · ${f.client}` : ''}</li>)}
                    </ul>
                  )}
                  {(x.facts?.invoices || []).length === 0 && (x.facts?.fiches || []).length === 0 && <p className="text-xs text-ink-muted">Aucune facture ni fiche reconnue dans ce mail.</p>}
                  {it.status === 'to_decide' && (x.facts?.invoices || []).filter((i: any) => !i.missing).length > 1 && (
                    <label className="text-xs text-ink-secondary flex items-center gap-2">Facture concernée
                      <select value={invFor[it.id] || ''} onChange={e => setInvFor(p => ({ ...p, [it.id]: e.target.value }))} className="border rounded-lg px-2 py-1 text-xs bg-surface">
                        <option value="">— choisir —</option>
                        {x.facts.invoices.filter((i: any) => !i.missing).map((i: any) => <option key={i.name} value={i.name}>{i.name} · {eur(i.amount_total)}</option>)}
                      </select>
                    </label>
                  )}
                  {it.status === 'to_decide' && (x.proposals || []).some((p: any) => p.key === 'encoder') && (
                    <label className="text-xs text-ink-secondary flex items-center gap-2">Société
                      <select value={coFor[it.id] || 'vd'} onChange={e => setCoFor(p => ({ ...p, [it.id]: e.target.value }))} className="border rounded-lg px-2 py-1 text-xs bg-surface">
                        <option value="vd">Verviers Dépannage</option><option value="riga">Dépannage Riga</option><option value="dgj">DGJ VHU</option>
                      </select>
                    </label>
                  )}
                  {it.status === 'to_decide' && (x.proposals || []).some((p: any) => ['brouillon', 'repondre', 'contester', 'rembourser'].includes(p.key)) && (
                    <label className="block text-xs text-ink-secondary">Sens de la réponse <span className="text-ink-muted">(facultatif : ce que tu veux dire, l'agent rédige)</span>
                      <textarea value={noteFor[it.id] || ''} onChange={e => setNoteFor(p => ({ ...p, [it.id]: e.target.value }))} rows={2} placeholder="ex. : on accepte l'avoir sur le balisage mais pas sur les km ; proposer un rendez-vous pour restituer les clés…" className="mt-1 w-full border rounded-lg px-2 py-1.5 text-sm bg-surface" />
                    </label>
                  )}
                  {it.status === 'to_decide' && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(x.proposals || []).map((p: any) => p.key === 'classer' ? (
                        folderFor === it.id ? (
                          <span key="classer" className="flex flex-wrap gap-1 items-center">
                            {/* Classement appris (06/10/2026) : le dossier habituel de cet expéditeur d'abord. */}
                            {x.usualFolder?.folder && <button onClick={() => decide(it.id, 'classer', x.usualFolder.folder)} disabled={busy === it.id} className="min-h-[44px] px-3 rounded-lg text-xs font-semibold bg-emerald-700 text-white disabled:opacity-50">→ {x.usualFolder.folder} (habituel)</button>}
                            {FILE_FOLDERS.map(f => <button key={f} onClick={() => decide(it.id, 'classer', f)} disabled={busy === it.id} className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-white disabled:opacity-50">→ {f}</button>)}
                            <select defaultValue="" disabled={busy === it.id} onFocus={() => loadFolders(it.mailbox || "")} onChange={e => e.target.value && decide(it.id, 'classer', e.target.value)} className="min-h-[44px] border rounded-lg px-2 text-xs bg-surface text-ink max-w-[16rem]">
                              <option value="">{allFolders[it.mailbox || ""] ? 'Autre dossier…' : 'Autre dossier… (chargement)'}</option>
                              {(allFolders[it.mailbox || ""] || []).map((f: string) => <option key={f} value={f}>{f}</option>)}
                            </select>
                            <button onClick={() => setFolderFor(null)} className="px-2 py-1.5 text-xs text-ink-muted">annuler</button>
                          </span>
                        ) : <button key="classer" onClick={() => setFolderFor(it.id)} disabled={busy === it.id} className="px-3 py-1.5 rounded-lg text-sm font-medium bg-surface-2 text-ink-secondary disabled:opacity-50">Classer…</button>
                      ) : (
                        <button key={p.key} onClick={() => decide(it.id, p.key)} disabled={busy === it.id} title={mode === 'auto' ? 'Mode automatique : envoi direct' : 'Mode brouillon : rien ne part sans relecture'}
                          className={`px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-40 ${p.key === 'laisser' || p.key === 'fait_ailleurs' ? 'bg-surface-2 text-ink-secondary' : 'bg-emerald-600 text-white'}`}>{busy === it.id ? '…' : p.label}</button>
                      ))}
                    </div>
                  )}
                  {habille && it.status === 'to_decide' && !consigneOuverte[it.id] && (
                    <button type="button" onClick={() => setConsigneOuverte(p => ({ ...p, [it.id]: true }))} className="min-h-[40px] text-sm font-semibold text-sky-800 dark:text-sky-200 hover:underline">
                      Donner une consigne à l’agent{rules[String(it.from_email || '').trim().toLowerCase()] ? ' (une consigne existe pour cet expéditeur)' : ''}
                    </button>
                  )}
                  {it.status === 'to_decide' && (!habille || consigneOuverte[it.id]) && (() => {
                    const rule = rules[String(it.from_email || '').trim().toLowerCase()]
                    const plan = planFor[it.id]
                    return (
                      <div className="mt-2 rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50 dark:bg-sky-500/10 p-3 space-y-2">
                        <p className="text-xs font-semibold text-sky-900 dark:text-sky-200 uppercase tracking-wide">Dis à l’agent quoi faire</p>
                        {rule && !conFor[it.id] && (
                          <div className="text-xs text-ink-secondary bg-surface border border-sky-200 dark:border-sky-500/30 rounded-lg px-2 py-1.5 flex items-start gap-2">
                            <span className="flex-1">Consigne retenue pour cet expéditeur : « {rule} »</span>
                            <button type="button" onClick={() => setConFor(p => ({ ...p, [it.id]: rule }))} className="shrink-0 underline font-semibold text-sky-800 dark:text-sky-200">Utiliser</button>
                          </div>
                        )}
                        <textarea value={conFor[it.id] || ''} onChange={e => { setConFor(p => ({ ...p, [it.id]: e.target.value })); setPlanFor(p => { const n = { ...p }; delete n[it.id]; return n }) }} rows={2}
                          placeholder="ex. : renvoie l’état de frais aux frais de justice au lieu du parquet · crée une NC liée à la facture 2026/09/195 et refacture-la à AXA Belgium · réponds que c’est payé et classe dans comptable thg"
                          className="w-full border rounded-lg px-2 py-1.5 text-sm bg-surface text-ink" aria-label="Consigne pour l’agent" />
                        <label className="flex items-center gap-2 text-xs text-ink-secondary min-h-[32px]"><input type="checkbox" checked={keepFor[it.id] !== false} onChange={e => setKeepFor(p => ({ ...p, [it.id]: e.target.checked }))} className="w-4 h-4" /> Retenir cette consigne pour les prochains mails de {it.from_email}</label>
                        {!plan && <button type="button" onClick={() => understand(it.id)} disabled={busy === it.id || !(conFor[it.id] || '').trim()} className="px-3 py-1.5 rounded-lg text-sm font-medium bg-sky-700 text-white disabled:opacity-40">{busy === it.id ? 'L’agent réfléchit…' : 'L’agent comprend'}</button>}
                        {plan && (
                          <div className="rounded-lg border border-sky-300 dark:border-sky-500/30 bg-surface p-2.5 space-y-1.5">
                            <p className="text-xs font-semibold text-ink-muted uppercase tracking-wide">Ce que j’ai compris</p>
                            {plan.understood && <p className="text-sm text-ink">{plan.understood}</p>}
                            <ol className="list-decimal pl-5 text-sm text-ink space-y-0.5">{(plan.steps || []).map((s: any, k: number) => <li key={k}>{s.label}</li>)}</ol>
                            {plan.impossible && <p className="text-sm text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-md px-2 py-1">Ce que je ne sais pas encore faire : {plan.impossible}</p>}
                            <div className="flex gap-2 pt-1">
                              {(plan.steps || []).length > 0 && <button type="button" onClick={() => doConsigne(it.id)} disabled={busy === it.id} className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-emerald-600 text-white disabled:opacity-40">{busy === it.id ? 'En cours…' : 'Faire ça'}</button>}
                              <button type="button" onClick={() => setPlanFor(p => { const n = { ...p }; delete n[it.id]; return n })} className="px-3 py-1.5 rounded-lg text-sm text-ink-secondary">Reformuler</button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })()}
                  {it.status === 'decided' && x.decision && (
                    <p className="text-xs text-ink-secondary">Décision : <strong>{x.decision.action}</strong>{x.decision.folder ? ` → ${x.decision.folder}` : ''} · {x.decision.by} · {fmt(x.decision.at)}
                      {x.decision.instruction && <span className="block text-ink-muted mt-0.5 italic">Consigne : {x.decision.instruction}</span>}
                      {x.decision.result && <span className="block text-ink mt-0.5">{x.decision.result}</span>}
                      {(x.decision.links || []).map((l: any, k: number) => l.url ? <a key={k} className="underline mr-2" href={l.url} target="_blank" rel="noreferrer">{l.label}</a> : null)}
                    </p>
                  )}
                </div>
              )}

              {x.invoiceNumber && (
                <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
                  <p><span className="text-ink-muted">Facture rejetée</span> <strong className="text-ink">{x.invoiceNumber}</strong> — {eur(x.amount)}</p>
                  <p><span className="text-ink-muted">À réadresser à</span> <strong className="text-ink">{it.target_partner_name || x.entityLabel}</strong></p>
                  <p><span className="text-ink-muted">Référence client</span> <strong className="text-ink">{x.odooRef || x.mailReference || '—'}</strong></p>
                  <p><span className="text-ink-muted">TVA</span> <strong className="text-ink">{x.zeroVat ? 'à retirer (autoliquidation)' : 'inchangée (21 %)'}</strong></p>
                  {x.reason && <p className="sm:col-span-2 text-ink-secondary italic">« {x.reason} »</p>}
                </div>
              )}

              {it.blocked_reason && (
                <p className={`text-sm rounded-lg p-2 ${
                  it.status === 'applied'
                    ? 'bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/40 text-amber-900 dark:text-amber-200'
                    : 'bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/40 text-amber-900 dark:text-amber-200'}`}>
                  {it.status === 'applied' ? '⚠ ' : ''}{it.blocked_reason}
                </p>
              )}
              {['awp_rejet', 'ima_rejet'].includes(it.handler || '') && it.extracted?.replyTo && (
                <p className="text-xs text-ink-secondary">Réponse à : <b>{it.extracted.replyTo}</b>{it.extracted.replyToPhrase ? <span className="text-ink-muted"> — « {it.extracted.replyToPhrase} »</span> : null}</p>
              )}
              {it.error && (
                <p className="text-sm bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-red-800 dark:text-red-200 rounded-lg p-2">{it.error}</p>
              )}

              {it.handler === 'riga' && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-indigo-50 dark:bg-indigo-500/10 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-500/30">Dépannage Riga</span>
                  <span className="text-xs text-ink-muted">{it.mailbox?.split('@')[0]}@</span>
                  {it.status === 'applied' && (
                    <button onClick={() => decide(it.id, 'remettre')} disabled={busy === it.id} className="min-h-[44px] px-3 rounded-lg text-sm font-medium bg-surface-2 text-ink disabled:opacity-50">{busy === it.id ? '…' : 'Remettre dans la boîte de réception'}</button>
                  )}
                  {it.status === 'to_verify' && (<>
                    <button onClick={() => decide(it.id, 'classer_riga')} disabled={busy === it.id} className="min-h-[44px] px-3 rounded-lg text-sm font-medium bg-indigo-700 text-white disabled:opacity-50">{busy === it.id ? '…' : 'Classer dans « Dépannage Riga »'}</button>
                    <button onClick={() => decide(it.id, 'pas_riga')} disabled={busy === it.id} className="min-h-[44px] px-3 rounded-lg text-sm font-medium bg-surface-2 text-ink disabled:opacity-50">Pas Riga : laisser</button>
                  </>)}
                  {it.status === 'decided' && x.decision?.result && <span className="text-xs text-ink-secondary">{x.decision.result} · {x.decision.by} · {fmt(x.decision.at)}</span>}
                </div>
              )}

              {it.status === 'applied' && !['riga', 'fournisseur'].includes(it.handler || '') && (
                <p className="text-sm text-ink-secondary">
                  Note de crédit <strong>{it.credit_note_name || '?'}</strong> ·
                  {' '}nouvelle facture{' '}
                  {odooLink(it.new_invoice_id)
                    ? <a className="underline font-medium" href={odooLink(it.new_invoice_id)!} target="_blank" rel="noreferrer">{it.new_invoice_name}</a>
                    : <strong>{it.new_invoice_name || '?'}</strong>}
                  {String(it.new_invoice_name || '').startsWith('Brouillon') ? ' en brouillon' : ''}{it.mail_moved ? ' · mail classé' : ' · mail non déplacé'}
                </p>
              )}

              {(it.status === 'ready' || it.status === 'blocked' || (it.status === 'to_verify' && it.handler !== 'riga')) && (
                <div className="flex gap-2 pt-1">
                  {it.status === 'blocked' && canApply && it.extracted?.duplicatePlan && (
                    <button onClick={() => apply(it.id, true)} disabled={busy === it.id}
                      className="min-h-[44px] px-3 rounded-lg text-sm font-medium bg-amber-600 text-white disabled:opacity-50">
                      {busy === it.id ? 'Application…' : `Créditer le doublon ${it.extracted.duplicatePlan.credit.map((c: any) => c.name).join(', ')} et corriger`}
                    </button>
                  )}
                  {it.status === 'ready' && canApply && (
                    <button onClick={() => apply(it.id)} disabled={busy === it.id}
                      className="px-3 py-1.5 rounded-lg text-sm font-medium bg-emerald-600 text-white disabled:opacity-50">
                      {busy === it.id ? 'Application…' : 'Appliquer'}
                    </button>
                  )}
                  {odooLink(it.odoo_move_id) && (
                    <a href={odooLink(it.odoo_move_id)!} target="_blank" rel="noreferrer"
                      className="px-3 py-1.5 rounded-lg text-sm font-medium bg-surface-2 text-ink-secondary">
                      Ouvrir dans Odoo
                    </a>
                  )}
                  <button onClick={() => ignore(it.id)} disabled={busy === it.id}
                    className="px-3 py-1.5 rounded-lg text-sm font-medium bg-surface-2 text-ink-secondary disabled:opacity-50">
                    Ignorer
                  </button>
                </div>
              )}
            </div>
          )
        })}</div>}
        {habille && sel.size > 0 && (
          <div className="sticky z-40 bg-surface border border rounded-2xl shadow-lg p-3 space-y-2" style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)' }}>
            <div className="flex items-center gap-2 flex-wrap">
              <b className="text-sm text-ink">{sel.size} mail{sel.size > 1 ? 's' : ''} sélectionné{sel.size > 1 ? 's' : ''}</b>
              <button disabled={busy === 'lot'} onClick={() => decideLot('laisser')} className="min-h-[44px] px-4 rounded-xl bg-surface-2 text-ink text-sm font-semibold disabled:opacity-40">Laisser les {sel.size}</button>
              <button disabled={busy === 'lot'} onClick={() => setClasserLot(v => !v)} className="min-h-[44px] px-4 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40">Classer les {sel.size}…</button>
              <button onClick={() => setSel(new Set())} className="ml-auto min-h-[44px] px-3 rounded-xl border border text-sm text-ink-secondary">Annuler</button>
            </div>
            {classerLot && <div className="flex flex-wrap gap-2">{FILE_FOLDERS.map(f => <button key={f} disabled={busy === 'lot'} onClick={() => decideLot('classer', f)} className="min-h-[44px] px-3 rounded-xl border border bg-surface-2 text-sm text-ink disabled:opacity-40">{f}</button>)}</div>}
          </div>
        )}
      </div>
    </AppShell>
  )
}
