'use client'

// Restitution unifiée — écran du parcours (Olivier 28/09/2026, maquette validée :
// https://claude.ai/artifact/F14wwMHQwPtrkR5BHRW9Zd). Une étape à la fois ;
// chaque geste part au serveur qui le trace au journal avec son auteur.

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import EidImportButton, { type EidData } from '@/components/caisse/EidImportButton'
import AddressField from '@/components/AddressField'
import ScanToFicheButton from '@/components/missions/ScanToFicheButton'
import { compressImage } from '@/lib/image-compress'
import PieceCapture from '@/components/restitution/PieceCapture'
import TransportDocsCapture from '@/components/restitution/TransportDocsCapture'
import { usePhotoQueue } from '@/components/qr/AddPhotosButton'
import AddPhotosButton from '@/components/qr/AddPhotosButton'
import PinInput from '@/components/ui/PinInput'

type Ctx = any
const eur = (n: number) => (Number(n) || 0).toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
const hhmm = (iso?: string | null) => iso ? new Date(iso).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
const WHO: [string, string, string?][] = [['owner', 'Le propriétaire'], ['mandate', 'Un mandataire', 'avec procuration'], ['garage', 'Un garage'], ['assistance', 'Une assistance'], ['transport', 'Un transporteur', 'CMR demandé']]

const Card = ({ children, tone }: { children: React.ReactNode; tone?: 'cur' | 'done' }) =>
  <section className={`rounded-card border p-4 flex flex-col gap-3 ${tone === 'cur' ? 'bg-surface border-info shadow-md' : tone === 'done' ? 'bg-surface-2 border-border' : 'bg-surface border-border'}`}>{children}</section>
const Btn = ({ children, onClick, disabled, kind = 'ghost', className = '' }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean; kind?: 'brand' | 'ghost' | 'ok' | 'derog'; className?: string }) =>
  <button type="button" onClick={onClick} disabled={disabled} className={`min-h-[44px] rounded-btn px-3.5 text-sm font-semibold disabled:opacity-45 disabled:cursor-not-allowed ${kind === 'brand' ? 'bg-brand hover:bg-brand-hover text-white shadow-brand' : kind === 'ok' ? 'bg-success-fill text-white' : kind === 'derog' ? 'border border-alert text-alert bg-surface' : 'border border-strong bg-surface text-ink'} ${className}`}>{children}</button>
const Opt = ({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub?: string }) =>
  <button type="button" onClick={onClick} aria-pressed={on} className={`flex-1 basis-40 min-h-[48px] text-left rounded-xl border px-3 py-2.5 ${on ? 'border-info bg-info-soft' : 'border-strong bg-surface'}`}>
    <span className="font-semibold text-ink">{title}</span>{sub && <span className="block text-xs text-ink-muted">{sub}</span>}
  </button>
const input = 'w-full rounded-btn border border-strong bg-surface px-3 py-2.5 text-ink'
const Chk = ({ state, title, children }: { state: 'ok' | 'ko' | 'warn'; title: string; children?: React.ReactNode }) =>
  <div className={`rounded-xl px-3 py-2.5 flex gap-2.5 ${state === 'ok' ? 'bg-success-soft' : state === 'ko' ? 'bg-critical-soft' : 'bg-warning-soft'}`}>
    <span className={`font-extrabold w-4 text-center ${state === 'ok' ? 'text-success' : state === 'ko' ? 'text-critical' : 'text-warning'}`}>{state === 'ok' ? '✓' : state === 'ko' ? '✕' : '•'}</span>
    <div className="flex-1 min-w-0"><div className="font-semibold text-ink">{title}</div><div className="text-sm text-ink-secondary">{children}</div></div>
  </div>

export default function RestitutionClient({ missionId, gmKey }: { missionId: string; gmKey: string }) {
  const [c, setC] = useState<Ctx | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)
  const [derog, setDerog] = useState<{ kind: string; label: string } | null>(null)
  const [signSkip, setSignSkip] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/restitution/${missionId}`, { cache: 'no-store' })
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText)
      setC(j); setErr(null)
    } catch (e: any) { setErr(e?.message || 'Chargement impossible') }
  }, [missionId])
  useEffect(() => { load() }, [load])
  // Retour sur l'écran (onglet repris, téléphone déverrouillé) : le navigateur
  // suspend le suivi en arrière-plan, on recharge pour voir la réponse du
  // responsable (Olivier 29/09 : dérogation validée, étape restée figée).
  useEffect(() => {
    const onBack = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
    return () => { document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack) }
  }, [load])
  // Une dérogation en attente : on suit la réponse du responsable.
  useEffect(() => {
    if (!c?.pending?.length) return
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [c?.pending?.length, load])

  const act = async (action: string, extra: any = {}, opts: { multipart?: FormData } = {}) => {
    setBusy(true); setErr(null)
    try {
      let r: Response
      if (opts.multipart) { opts.multipart.append('action', action); r = await fetch(`/api/restitution/${missionId}`, { method: 'POST', body: opts.multipart }) }
      else r = await fetch(`/api/restitution/${missionId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }) })
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText)
      if (j.mission) setC(j)
      return j
    } catch (e: any) { setErr(e?.message || 'Action impossible'); return null } finally { setBusy(false) }
  }
  const say = (m: string) => { setFlash(m); setTimeout(() => setFlash(null), 2600) }

  if (!c) return <div className="max-w-3xl mx-auto px-4 py-6 text-sm text-ink-muted">{err || 'Chargement…'}</div>
  const m = c.mission, R = c.restitution && c.restitution.status === 'open' ? c.restitution : null
  const approved = (k: string) => c.derogations.some((d: any) => d.kind === k && d.status === 'approved')
  const derogBy = (k: string) => c.derogations.find((d: any) => d.kind === k && d.status === 'approved')?.responsable_name || (approved(k) ? 'un responsable' : null)
  const who = R?.who_kind || null
  const clientOk = !!R?.odoo_partner_id || approved('identite')
  const blockers = (c.checks || []).filter((k: any) => k.state === 'ko')
  const needSplit = m.saisie && (who === 'owner' || who === 'mandate')
  const splitOk = !needSplit || !!R?.split
  const inv = c.invoice
  const paidOdoo = inv && inv.state === 'posted' && (['paid', 'in_payment'].includes(inv.payment_state) || Number(inv.residual) <= 0.01)
  const driverPaid = c.due.tvac > 0 && c.driverCollected >= c.due.tvac - 0.01
  // Une facture existe : seule sa situation dans Odoo compte (le dossier la voit déjà « facturée »).
  // Factures du dossier déjà émises et encore ouvertes : chacune doit être tranchée
  // (payée — constaté dans Odoo — ou laissée ouverte, qui décide étant tracé). 30/09/2026.
  const openLeft = (c.openInvoices || []).filter((i: any) => !i.third && !(c.openDecisions || {})[i.id] && !approved(`ouvert_${i.id}`))
  // Groupes au nom d'un autre client (paiement à terme) : leur facture doit être créée
  // avant la sortie, comme l'exige le serveur ; sinon l'étape passait au vert (rien à
  // payer ici) et la sortie était refusée sans montrer le bouton (Olivier 01/10/2026).
  const thirdLeft = (c.legs || []).some((l: any) => l.payer === 'third' && l.due_htva > 0) && !approved('paiement')
  const settled = (!!R?.settlement || (inv ? paidOdoo : c.due.htva <= 0) || driverPaid || approved('paiement')) && openLeft.length === 0 && !thirdLeft
  const signOk = !!R?.signed_at || signSkip

  const steps = [
    { id: 'who', title: 'Qui vient le reprendre ?', done: !!who && clientOk },
    // Validé par « Suivant », même tout au vert (Olivier 29/09/2026).
    { id: 'checks', title: 'Peut-il sortir ?', done: !!who && clientOk && blockers.length === 0 && !!R?.checks_validated_at },
    ...(needSplit ? [{ id: 'split', title: 'Qui paie quoi ?', done: splitOk }] : []),
    { id: 'amount', title: 'Montant et paiement', done: settled, note: !R?.settlement && !paidOdoo && !driverPaid && derogBy('paiement') ? `Départ sans paiement autorisé par ${derogBy('paiement')}` : null },
    { id: 'sign', title: 'Signature et photos (facultatif)', done: signOk },
    { id: 'exit', title: 'Sortie du parc', done: false },
  ]
  const cur = steps.find(s => !s.done)?.id || 'exit'
  const done = c.restitution?.status === 'done'

  return (
    <div className="max-w-5xl mx-auto px-4 py-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] items-start">
      <main className="flex flex-col gap-3 min-w-0">
        <div className="rounded-card border border-border bg-surface p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-mono text-2xl font-semibold text-ink">{m.plate || '—'}</div>
            <div className="text-sm text-ink-muted">{[m.brand, m.model].filter(Boolean).join(' ')} · zone {m.zone || '?'} · au parc depuis le {m.parked_at ? new Date(m.parked_at).toLocaleDateString('fr-BE') : '?'} · <Link className="underline" href={`/dispatch/${m.id}`}>fiche {m.number}</Link></div>
          </div>
          <div className="flex gap-2 flex-wrap"><span className="rounded-full bg-purple-soft text-purple px-2.5 py-0.5 text-xs font-bold">{m.source_label}</span>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${m.status === 'parked' ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success'}`}>{m.status === 'parked' ? (m.temp_out ? 'Chez le garagiste' : 'Au parc') : 'Sorti'}</span></div>
        </div>
        {err && <p className="rounded-xl bg-critical-soft text-critical px-3 py-2 text-sm font-semibold">{err}</p>}

        {c.mode === 'rel_assistance' && !done && (
          <Card>
            <div className="font-display text-lg font-bold text-ink">Repris par l’assistance en relivraison</div>
            <p className="text-sm text-ink-secondary">Ce véhicule part avec la relivraison de {c.rel?.label}. Pas de restitution au comptoir : la sortie se fait par la relivraison.</p>
            {m.saisie && !m.levee.ok && <Chk state="ko" title="Levée de saisie">Le véhicule était saisi : la levée doit être au dossier avant la sortie par relivraison.</Chk>}
            {m.saisie && !m.levee.ok && <LeveeCapture missionId={m.id} onDone={() => { say('Levée jointe au dossier'); load() }} setErr={setErr} />}
            {c.rel?.id && <Link href={`/dispatch/${c.rel.id}`} className="self-start underline text-sm font-semibold">Ouvrir la fiche de relivraison</Link>}
          </Card>
        )}

        {(c.mode === 'not_parked' || done) && (
          <Card tone="done">
            <div className="font-display text-lg font-bold text-success">{done ? '✓ Véhicule restitué' : 'Le véhicule n’est plus au parc'}</div>
            {c.restitution?.status === 'done' && <p className="text-sm text-ink-secondary">Restitution terminée par {c.restitution.completed_by_name || '—'} le {hhmm(c.restitution.completed_at)}{c.restitution.client?.name ? `, à ${c.restitution.client.name}` : ''}.</p>}
            <Link href={`/dispatch/${m.id}`} className="self-start underline text-sm font-semibold">Retour à la fiche</Link>
          </Card>
        )}

        {c.mode === 'restitution' && !done && steps.map((s, i) => (
          <Card key={s.id} tone={s.id === cur ? 'cur' : s.done ? 'done' : undefined}>
            <div className="flex items-center gap-2.5">
              <span className={`w-7 h-7 rounded-full grid place-items-center text-xs font-bold border-2 ${s.done ? 'bg-success-fill border-success-fill text-white' : s.id === cur ? 'border-info-fill text-info' : 'border-strong text-ink-muted'}`}>{s.done ? '✓' : i + 1}</span>
              <span className="font-display font-bold text-ink flex-1">{s.title}{(s as any).note && <span className="block text-xs font-semibold text-alert">{(s as any).note}</span>}</span>
            </div>
            {s.id === cur && (
              <div className="flex flex-col gap-3 sm:pl-9">
                {s.id === 'who' && <WhoStep c={c} R={R} act={act} busy={busy} gmKey={gmKey} setErr={setErr} setC={setC} load={load} missionId={m.id} onDerog={() => setDerog({ kind: 'identite', label: 'Pas de pièce d’identité' })} />}
                {s.id === 'checks' && <ChecksStep c={c} act={act} busy={busy} missionId={m.id} load={load} say={say} setErr={setErr} onDerog={(k: string, l: string) => setDerog({ kind: k, label: l })} />}
                {s.id === 'split' && <SplitStep c={c} R={R} act={act} busy={busy} />}
                {s.id === 'amount' && <AmountStep c={c} R={R} act={act} busy={busy} gmKey={gmKey} setErr={setErr} say={say} onDerog={(k: string, l: string) => setDerog({ kind: k, label: l })} />}
                {s.id === 'sign' && <SignStep act={act} busy={busy} onSkip={() => setSignSkip(true)} missionId={m.id} photoCount={c.photoCount || 0} />}
                {s.id === 'exit' && <>
                  <p className="text-sm text-ink-secondary">{m.levee.temporaire ? 'Levée temporaire : le véhicule part chez le garagiste, son emplacement est libéré et le dossier reste ouvert jusqu’à son retour.' : `Le véhicule quitte la zone ${m.zone || '?'}, l’emplacement est libéré et la fiche passe en « terminé ».`}</p>
                  <div className="flex gap-2 flex-wrap"><Btn kind="brand" disabled={busy} onClick={async () => { const j = await act('complete'); if (j) say('Véhicule restitué') }}>{busy ? 'Sortie en cours…' : 'Sortir le véhicule du parc'}</Btn></div>
                </>}
              </div>
            )}
          </Card>
        ))}
        {c.mode === 'restitution' && R && !done && <button type="button" onClick={() => act('cancel')} className="self-start text-sm font-semibold text-ink-muted underline">Abandonner cette restitution</button>}
      </main>

      <aside className="flex flex-col gap-3">
        {c.pending?.length > 0 && c.pending.map((p: any) => (
          <div key={p.id} className="rounded-card border border-alert bg-alert-soft p-3 flex flex-col gap-2">
            <div className="font-semibold text-ink">En attente de {p.responsable_name}</div>
            <div className="text-sm text-ink-secondary">Notification envoyée : il valide avec son code sur son téléphone. Cet écran se met à jour tout seul.</div>
            <div className="flex gap-2"><Btn onClick={async () => { await fetch(`/api/restitution/${missionId}/derogation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cancel_id: p.id }) }); load() }}>Annuler la demande</Btn></div>
          </div>
        ))}
        <div className="rounded-card border border-border bg-surface p-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-ink-muted mb-1">Journal de la restitution</div>
          {c.journal.length === 0 ? <p className="text-sm text-ink-muted">Rien encore. Chaque geste s’inscrit ici avec son auteur.</p> :
            <ul className="flex flex-col divide-y divide-border max-h-[420px] overflow-auto">{c.journal.map((l: any, i: number) => <li key={i} className="py-1.5 text-sm"><span className="font-mono text-xs text-ink-muted">{hhmm(l.at)}</span> · <b>{l.by || '—'}</b> : {l.notes}</li>)}</ul>}
        </div>
      </aside>

      {derog && <DerogModal c={c} missionId={missionId} kind={derog.kind} label={derog.label} onClose={() => setDerog(null)} onSent={() => { setDerog(null); say('Demande envoyée'); load() }} />}
      {flash && <div className="fixed left-1/2 -translate-x-1/2 bottom-5 rounded-full bg-ink text-surface px-4 py-2 text-sm font-semibold shadow-md z-50">{flash}</div>}
    </div>
  )
}

// ── 1. Qui vient + identité ──────────────────────────────────────────────
function WhoStep({ c, R, act, busy, gmKey, setErr, setC, load, missionId, onDerog }: any) {
  const [mode, setMode] = useState<'eid' | 'photo' | 'existing' | null>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<any[]>([])
  const [searching, setSearching] = useState(false)
  const [kind, setKind] = useState<'prive' | 'pro'>('prive')
  const [f, setF] = useState<any>({ first_name: '', last_name: '', street: '', zip: '', city: '', country: 'BE', phone: '', email: '', vat: '', company: '', contact: '' })
  const [vies, setVies] = useState<'idle' | 'checking' | 'ok' | 'ko'>('idle')
  const [addr, setAddr] = useState('')
  const [waitPhone, setWaitPhone] = useState(false)
  const [prefilled, setPrefilled] = useState(false)
  const pcFileRef = useRef<HTMLInputElement>(null)
  const set = (k: string, v: string) => setF((p: any) => ({ ...p, [k]: v }))
  // Choix affiché tout de suite, sans attendre le serveur.
  const [whoLocal, setWhoLocal] = useState<string | null>(R?.who_kind || null)
  useEffect(() => { if (R?.who_kind) setWhoLocal(R.who_kind) }, [R?.who_kind])
  const who = whoLocal
  const hasPhoto = !!c.idDoc?.count
  // Dérogation « pas de pièce d'identité » accordée : le client existant redevient sélectionnable (Olivier 24/11/2026 :
  // l'étape passait sans client choisi, les résultats restaient grisés).
  const derogId = (c.derogations || []).some((d: any) => d.kind === 'identite' && d.status === 'approved')
  // Téléphone (app ou navigateur mobile) : l'appareil photo s'ouvre ici. PC : on
  // envoie une notification au téléphone de l'utilisateur (Olivier 28/09/2026).
  const onPhone = typeof navigator !== 'undefined' && (/VDNav\//.test(navigator.userAgent) || /iPhone|iPad|Android/i.test(navigator.userAgent))

  // Documents du transporteur photographiés sur le téléphone : on suit le compteur.
  const [waitDocs, setWaitDocs] = useState(false)
  useEffect(() => {
    if (!waitDocs) return
    const t = setInterval(load, 3000); const stop = setTimeout(() => setWaitDocs(false), 10 * 60 * 1000)
    return () => { clearInterval(t); clearTimeout(stop) }
  }, [waitDocs, load])
  // En attente de la photo prise sur le téléphone : on regarde toutes les 3 s.
  useEffect(() => {
    if (!waitPhone || hasPhoto) { if (hasPhoto) setWaitPhone(false); return }
    const t = setInterval(load, 3000); return () => clearInterval(t)
  }, [waitPhone, hasPhoto, load])
  // Pré-remplissage depuis la lecture de la pièce.
  useEffect(() => {
    const o = c.idDoc?.ocr; if (!o || prefilled) return
    setPrefilled(true)
    setF((p: any) => ({ ...p, first_name: p.first_name || o.firstName || '', last_name: p.last_name || o.lastName || '', street: p.street || o.street || '', zip: p.zip || o.zip || '', city: p.city || o.city || '' }))
    if (o.street || o.city) setAddr([o.street, [o.zip, o.city].filter(Boolean).join(' ')].filter(Boolean).join(', '))
  }, [c.idDoc?.ocr, prefilled])

  const fromEid = async (d: EidData) => {
    await act('client', { client: { kind: 'prive', source: 'eid', first_name: d.firstName, last_name: d.lastName, street: d.street, zip: d.zip, city: d.city, country: d.country || 'BE', phone: d.phone, email: d.email, national_number: d.nationalNumber, birth_date: d.birthDate, photo_path: d.photoPath || null } })
  }
  // Coordonnées tapées par le client sur l'écran comptoir.
  const fromCounter = (d: any) => {
    const isPro = !!d.isCompany || !!d.vat
    if (isPro) { setKind('pro'); setF((p: any) => ({ ...p, company: d.name || p.company, vat: d.vat || p.vat, street: d.street || p.street, zip: d.zip || p.zip, city: d.city || p.city, country: d.countryCode || p.country, phone: d.phone || p.phone, email: d.email || p.email })); setVies('ko') }
    else {
      const parts = String(d.name || '').trim().split(/\s+/)
      setF((p: any) => ({ ...p, last_name: p.last_name || parts.slice(-1)[0] || '', first_name: p.first_name || parts.slice(0, -1).join(' '), street: d.street || p.street, zip: d.zip || p.zip, city: d.city || p.city, country: d.countryCode || p.country, phone: d.phone || p.phone, email: d.email || p.email }))
    }
    setAddr([d.street, [d.zip, d.city].filter(Boolean).join(' ')].filter(Boolean).join(', '))
  }
  const pcPhoto = async (file: File) => {
    const small = await compressImage(file, 1800)
    const fd = new FormData(); fd.append('files', new File([small], 'piece-identite.jpg', { type: small.type || 'image/jpeg' }))
    await act('id_photo', {}, { multipart: fd })
  }
  const [searched, setSearched] = useState(false)
  const doSearch = async () => {
    if (q.trim().length < 3) return
    setSearching(true)
    try { const j = await (await fetch(`/api/odoo/search-client?q=${encodeURIComponent(q.trim())}`)).json(); setHits((j.clients || []).slice(0, 10)) } catch { setHits([]) } finally { setSearching(false); setSearched(true) }
  }
  const askPhone = async () => { const j = await act('phone_photo'); if (j) setWaitPhone(true) }
  const checkVies = async () => {
    const vat = f.vat.replace(/\s|\./g, '').toUpperCase(); if (vat.length < 8) return
    setVies('checking')
    try {
      const j = await (await fetch(`/api/vies?vat=${encodeURIComponent(vat)}`)).json()
      if (j.valid) {
        setVies('ok')
        const a = String(j.address || '').split('\n').map((x: string) => x.trim()).filter(Boolean)
        const last = a[a.length - 1] || ''; const mm = last.match(/^(\d{4,5})\s+(.+)$/)
        setF((p: any) => ({ ...p, vat, company: j.name || p.company, street: a[0] || p.street, zip: mm ? mm[1] : p.zip, city: mm ? mm[2] : p.city, country: j.countryCode || p.country }))
      } else setVies('ko')
    } catch { setVies('ko') }
  }
  const save = () => act('client', { client: { ...f, kind, source: 'manual' } })

  return <>
    <div className="flex flex-wrap gap-2">{WHO.map(([k, l, sub]) => <Opt key={k} on={who === k} onClick={() => { setWhoLocal(k); act('who', { who: k }) }} title={l} sub={sub} />)}</div>
    {who && !R?.odoo_partner_id && <div className="rounded-xl bg-surface-2 border border-border p-3 flex flex-col gap-2.5">
      <div className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">Pièce d’identité (obligatoire)</div>
      <div className="flex flex-wrap gap-2">
        {!onPhone && <Btn kind={mode === 'eid' ? 'ok' : 'ghost'} onClick={() => setMode('eid')}>🪪 Lire la carte eID</Btn>}
        <Btn kind={mode === 'photo' ? 'ok' : 'ghost'} onClick={() => setMode('photo')}>📷 Photographier la pièce{onPhone ? ' (recto et verso)' : ''}</Btn>
        {!onPhone && <Btn kind={mode === 'existing' ? 'ok' : 'ghost'} onClick={() => setMode('existing')}>🔎 Client existant</Btn>}
      </div>
      {mode === 'existing' && <div className="flex flex-col gap-2">
        {['owner', 'mandate'].includes(who) && !hasPhoto && !derogId && <p className="text-sm text-warning font-semibold">Propriétaire ou mandataire : photographiez d’abord la pièce d’identité (bouton ci-dessus), puis choisissez le client. Sans pièce : « Pas de pièce : dérogation… » en bas.</p>}
        {['owner', 'mandate'].includes(who) && !hasPhoto && derogId && <p className="text-sm text-ink-secondary font-semibold">Dérogation « pas de pièce d’identité » accordée : choisissez le client.</p>}
        <div className="flex gap-2">
          <input className={input} placeholder="Nom, téléphone, e-mail ou n° de TVA (3 lettres min.)" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') doSearch() }} aria-label="Rechercher un client" />
          <Btn onClick={doSearch} disabled={searching || q.trim().length < 3}>{searching ? '…' : 'Rechercher'}</Btn>
        </div>
        {hits.length > 0 && <div className="flex flex-col gap-1.5">{hits.map((h: any) => (
          <button key={h.id} type="button" onClick={() => act('client_existing', { partner_id: h.id })} disabled={busy || (['owner', 'mandate'].includes(who) && !hasPhoto && !derogId)}
            className="text-left rounded-xl border border-strong bg-surface px-3 py-2.5 min-h-[48px] disabled:opacity-50">
            <span className="font-semibold text-ink">{h.name}</span>
            <span className="block text-xs text-ink-muted">{[h.street, [h.zip, h.city].filter(Boolean).join(' '), h.phone, h.email, h.vat].filter(Boolean).join(' · ') || 'sans coordonnées'}</span>
          </button>))}</div>}
        {searched && !hits.length && !searching && <p className="text-sm text-ink-muted">Aucun client trouvé : utilisez la carte eID ou la photo de la pièce pour le créer.</p>}
      </div>}
      {mode === 'eid' && <div className="flex flex-col gap-1.5">
        <p className="text-sm text-ink-secondary">Le client insère sa carte dans le lecteur du comptoir et valide sur l’écran client. Ses données servent à la restitution et à la facture.</p>
        <EidImportButton onImport={fromEid} showPhoto={false} />
      </div>}
      {mode === 'photo' && !hasPhoto && (onPhone
        ? <PieceCapture missionId={missionId} onSent={(j: any) => setC(j)} />
        : <div className="flex flex-col gap-2">
            {waitPhone
              ? <div className="rounded-xl bg-info-soft px-3 py-2.5 text-sm text-info font-semibold flex items-center gap-2"><span className="inline-block w-3 h-3 border-2 border-info border-t-transparent rounded-full animate-spin" />Notification envoyée sur votre téléphone : photographiez le recto puis le verso. Cet écran se met à jour tout seul.</div>
              : <Btn kind="brand" disabled={busy} onClick={askPhone}>📱 Prendre la photo avec mon téléphone</Btn>}
            <button type="button" onClick={() => pcFileRef.current?.click()} className="self-start text-sm font-semibold text-ink-muted underline">ou choisir une photo sur ce PC</button>
            <input ref={pcFileRef} type="file" accept="image/*" hidden onChange={e => { const x = e.target.files?.[0]; if (x) pcPhoto(x); e.target.value = '' }} />
          </div>)}
      {mode === 'photo' && hasPhoto && <>
        <Chk state="ok" title={`Pièce photographiée (${c.idDoc.count} photo${c.idDoc.count > 1 ? 's' : ''}) et rangée dans le dossier`}>{c.idDoc.ocr?.lastName ? `Lu : ${[c.idDoc.ocr.firstName, c.idDoc.ocr.lastName].filter(Boolean).join(' ')}. Vérifiez et complétez.` : 'Complétez les données du client.'}</Chk>
        {!onPhone && <div className="flex flex-col gap-1">
          <EidImportButton mode="manual" label="🖥️ Envoyer à l’écran comptoir pour les coordonnées" onImport={fromCounter} />
          <p className="text-xs text-ink-muted">Le client tape son adresse, son téléphone et son e-mail sur l’écran du comptoir ; elles arrivent ici.</p>
        </div>}
        <div className="flex gap-2"><Opt on={kind === 'prive'} onClick={() => setKind('prive')} title="Privé" /><Opt on={kind === 'pro'} onClick={() => setKind('pro')} title="Pro" /></div>
        {kind === 'pro' && <>
          <div className="flex gap-2"><input className={`${input} font-mono flex-1`} placeholder="N° de TVA (BE0123456789)" value={f.vat} onChange={e => { set('vat', e.target.value); setVies('idle') }} aria-label="Numéro de TVA" /><Btn onClick={checkVies} disabled={vies === 'checking'}>{vies === 'checking' ? '…' : 'Vérifier (VIES)'}</Btn></div>
          {vies === 'ok' && <Chk state="ok" title={`TVA valide : ${f.company}`}>{[f.street, `${f.zip} ${f.city}`].filter(Boolean).join(', ')}</Chk>}
          {vies === 'ko' && <Chk state="warn" title="TVA non confirmée par VIES">Vérifiez le numéro, ou encodez la société à la main.</Chk>}
          {(vies === 'ok' || vies === 'ko') && <>
            <input className={input} placeholder="Nom de la société" value={f.company} onChange={e => set('company', e.target.value)} aria-label="Nom de la société" />
            {vies === 'ko' && <AddressField value={addr} onChange={setAddr} onParts={p => setF((x: any) => ({ ...x, street: [p.rue, p.num].filter(Boolean).join(' '), zip: p.cp || '', city: p.loc || '' }))} gmKey={gmKey} placeholder="Adresse de la société" />}
            <input className={input} placeholder="Personne présente (nom et prénom)" value={f.contact} onChange={e => set('contact', e.target.value)} aria-label="Personne présente" />
          </>}
        </>}
        {kind === 'prive' && <>
          <div className="flex gap-2"><input className={input} placeholder="Nom" value={f.last_name} onChange={e => set('last_name', e.target.value)} aria-label="Nom" /><input className={input} placeholder="Prénom" value={f.first_name} onChange={e => set('first_name', e.target.value)} aria-label="Prénom" /></div>
          <AddressField value={addr} onChange={setAddr} onParts={p => setF((x: any) => ({ ...x, street: [p.rue, p.num].filter(Boolean).join(' '), zip: p.cp || '', city: p.loc || '' }))} gmKey={gmKey} placeholder="Adresse : commencez à taper…" />
        </>}
        <div className="flex gap-2"><input className={input} placeholder="Téléphone" inputMode="tel" value={f.phone} onChange={e => set('phone', e.target.value)} aria-label="Téléphone" /><input className={input} placeholder="E-mail pour la facture" inputMode="email" value={f.email} onChange={e => set('email', e.target.value)} aria-label="E-mail" /></div>
        <div className="flex gap-2"><Btn kind="brand" disabled={busy || (kind === 'pro' ? !(f.company && f.vat) : !(f.last_name && f.first_name))} onClick={save}>Créer le client</Btn></div>
      </>}
    </div>}
    {c.holderPhoto && <div className="flex items-center gap-3 rounded-xl border border-strong bg-surface p-2.5">
      <a href={c.holderPhoto} target="_blank" rel="noreferrer"><img src={c.holderPhoto} alt="Photo du titulaire de la pièce" className="w-24 h-32 object-cover rounded-lg border border-strong" /></a>
      <div className="text-sm"><div className="font-semibold text-ink">Photo du titulaire</div><div className="text-ink-secondary">Comparez avec la personne présente. Rangée dans la fiche.</div></div>
    </div>}
    {R?.odoo_partner_id && <Chk state="ok" title={`${R.client?.name} · ${R.client?.kind === 'pro' ? 'Pro' : 'Privé'}`}>{[R.client?.street, [R.client?.zip, R.client?.city].filter(Boolean).join(' '), R.client?.phone, R.client?.email].filter(Boolean).join(' · ')} — {R.client?.source === 'eid' ? 'lu sur la carte eID' : R.client?.source === 'odoo' ? 'client existant' : 'encodé d’après la pièce photographiée'}.</Chk>}
    {who === 'transport' && <TransportDocsCapture missionId={missionId} initial={c.transportDocs || 0} pcMode={!onPhone} waiting={waitDocs}
      onAskPhone={async () => { const j = await act('phone_docs', { type: 'transport' }); if (j) setWaitDocs(true) }} />}
    {who && !R?.odoo_partner_id && <div><Btn kind="derog" onClick={onDerog}>Pas de pièce : dérogation…</Btn></div>}
  </>
}


// ── 2. Contrôles ─────────────────────────────────────────────────────────
function ChecksStep({ c, act, busy, missionId, load, say, setErr, onDerog }: any) {
  const [capture, setCapture] = useState<null | 'definitive' | 'temporaire'>(null)
  return <div className="flex flex-col gap-2">
    {c.checks.map((k: any) => <div key={k.id} className="flex flex-col gap-1.5">
      <Chk state={k.state} title={k.title}>{k.detail}</Chk>
      {k.state === 'ko' && <div className="flex flex-wrap gap-2 sm:pl-6">
        {k.actions?.includes('levee_capture') && <Btn onClick={() => setCapture('definitive')}>📷 Photographier ou scanner la levée</Btn>}
        {k.actions?.includes('levee_temporaire') && <Btn onClick={() => setCapture('temporaire')}>Levée temporaire (garagiste)</Btn>}
        {k.actions?.includes('exit_control') && <Link href={`/qr/mission/${missionId}`} className="min-h-[44px] rounded-btn border border-strong bg-surface px-3.5 text-sm font-semibold text-ink inline-flex items-center">Faire la procédure de sortie</Link>}
        {k.actions?.includes('open_fiche') && <Link href={`/dispatch/${missionId}`} className="min-h-[44px] rounded-btn border border-strong bg-surface px-3.5 text-sm font-semibold text-ink inline-flex items-center">Ouvrir la fiche</Link>}
        {k.derog && <Btn kind="derog" onClick={() => onDerog(k.derog, k.id === 'blk' ? 'Déblocage du véhicule' : `Dérogation : ${k.title}`)}>{k.id === 'blk' ? 'Demander le déblocage à un responsable…' : 'Dérogation…'}</Btn>}
      </div>}
    </div>)}
    {capture && <LeveeCapture missionId={missionId} type={capture} onDone={() => { setCapture(null); say('Levée jointe au dossier'); load() }} setErr={setErr} />}
    {c.checks.every((k: any) => k.state !== 'ko') && <>
      <p className="text-sm text-success font-semibold">Rien ne bloque la sortie.</p>
      <div><Btn kind="brand" disabled={busy} onClick={() => act('checks_ok')}>Suivant</Btn></div>
    </>}
  </div>
}

function LeveeCapture({ missionId, type = 'definitive', onDone, setErr }: { missionId: string; type?: 'definitive' | 'temporaire'; onDone: () => void; setErr: (e: string | null) => void }) {
  const [files, setFiles] = useState<File[]>([])
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [payer, setPayer] = useState<'frais_justice' | 'client'>('client')
  const [busy, setBusy] = useState(false)
  const camRef = useRef<HTMLInputElement>(null)
  const add = async (list: File[]) => { const out: File[] = []; for (const f of list) { const s = await compressImage(f, 1800); out.push(new File([s], f.name.replace(/\.[^.]+$/, '') + (s.type === 'application/pdf' ? '.pdf' : '.jpg'), { type: s.type || f.type })) } setFiles(p => [...p, ...out]) }
  const send = async () => {
    setBusy(true); setErr(null)
    try {
      const fd = new FormData(); fd.append('type', type); fd.append('date', date); fd.append('payer', payer)
      fd.append('note', type === 'temporaire' ? 'Levée temporaire (sortie vers un garagiste), jointe pendant la restitution.' : 'Levée jointe pendant la restitution.')
      files.forEach(f => fd.append('files', f))
      const r = await fetch(`/api/missions/${missionId}/levee-saisie`, { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Levée non enregistrée')
      onDone()
    } catch (e: any) { setErr(e?.message || 'Levée non enregistrée') } finally { setBusy(false) }
  }
  return <div className="rounded-xl border border-border bg-surface-2 p-3 flex flex-col gap-2">
    <div className="font-semibold text-ink">{type === 'temporaire' ? 'Levée temporaire (sortie vers un garagiste)' : 'Levée de saisie'}</div>
    <div className="flex flex-wrap gap-2">
      <Btn onClick={() => camRef.current?.click()}>📷 Photographier</Btn>
      <ScanToFicheButton label="🖨️ Scanner" onScanned={fs => add(fs)} />
    </div>
    <input ref={camRef} type="file" accept="image/*,application/pdf" capture="environment" multiple hidden onChange={e => { add(Array.from(e.target.files || [])); e.target.value = '' }} />
    {files.length > 0 && <p className="text-sm text-ink-secondary">{files.length} page{files.length > 1 ? 's' : ''} prête{files.length > 1 ? 's' : ''}.</p>}
    <label className="text-[11px] font-bold uppercase tracking-wider text-ink-muted" htmlFor="lv-date">Date de la levée</label>
    <input id="lv-date" type="date" className={input} value={date} onChange={e => setDate(e.target.value)} />
    <div className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">Frais selon la levée</div>
    <div className="flex gap-2"><Opt on={payer === 'client'} onClick={() => setPayer('client')} title="Client" /><Opt on={payer === 'frais_justice'} onClick={() => setPayer('frais_justice')} title="Frais de justice" /></div>
    <div className="flex gap-2"><Btn kind="brand" disabled={busy || !files.length} onClick={send}>{busy ? 'Envoi…' : 'Joindre la levée au dossier'}</Btn></div>
  </div>
}

// ── 3. Qui paie quoi (saisie reprise par le client) ────────────────────────
function SplitStep({ c, R, act, busy }: any) {
  const init = R?.split || c.splitDefault || { dep: 'client', avant: 'client', apres: 'client' }
  const [s, setS] = useState<Record<string, string>>(init)
  const postes: [string, string][] = [['dep', 'Dépannage'], ['avant', 'Gardiennage jusqu’à la levée'], ['apres', 'Gardiennage après la levée']]
  const amount = (p: string) => c.legs.filter((l: any) => l.poste === p).reduce((t: number, l: any) => t + (l.due_htva || 0), 0)
  return <>
    <p className="text-sm text-ink-secondary">Le client reprend le véhicule : pour chaque poste, qui le paie ?</p>
    {postes.map(([k, l]) => <div key={k} className="rounded-xl border border-border p-3 flex flex-col gap-2">
      <div className="flex justify-between gap-2"><span className="font-semibold text-ink">{l}</span><span className="font-mono text-sm">{eur(amount(k))} HTVA</span></div>
      <div className="flex gap-1.5 flex-wrap">{[['client', 'Client'], ['parquet', 'Parquet'], ['fdj', 'Frais de justice']].map(([v, t]) => <button key={v} type="button" onClick={() => setS(p => ({ ...p, [k]: v }))} aria-pressed={s[k] === v} className={`min-h-[40px] rounded-full border px-3.5 text-sm font-semibold ${s[k] === v ? 'border-info bg-info-soft text-info' : 'border-strong bg-surface text-ink'}`}>{t}</button>)}</div>
    </div>)}
    <p className="text-xs text-ink-muted">Client : payé ici. Parquet : repris dans l’état de frais. Frais de justice : facturé aux Frais de Justice de Verviers par le bureau.</p>
    <div><Btn kind="brand" disabled={busy} onClick={() => act('split', { split: s })}>Répartition correcte, continuer</Btn></div>
  </>
}

// ── 4. Montant et paiement ─────────────────────────────────────────────
/** Factures du dossier déjà émises et pas encore soldées (Olivier 30/09/2026 : « il faut
 *  absolument les afficher pour qu'on puisse décider de ce qu'on fait des montants ouverts »). */
function OpenInvoices({ c, R, act, busy }: any) {
  const list = c.openInvoices || []
  if (!list.length) return null
  const dec = c.openDecisions || {}
  const own = list.filter((i: any) => !i.third)
  const left = own.filter((i: any) => !dec[i.id])
  return <div className={`mt-2 rounded-xl border-2 p-3 flex flex-col gap-2 ${left.length ? 'border-warning bg-warning-soft' : 'border-border bg-surface-2'}`}>
    <div className="font-semibold text-ink">Déjà facturé et encore ouvert sur ce dossier : {eur(list.reduce((t: number, i: any) => t + i.residual, 0))}</div>
    {left.length > 0 && <div className="text-xs text-ink-secondary">Pour chaque facture : encaissez-la dans l’ERP puis « Revérifier », ou laissez-la ouverte si le client la paiera plus tard. Le véhicule ne sort pas tant que chaque montant n’a pas sa décision.</div>}
    {list.map((i: any) => {
      const d = dec[i.id]
      return <div key={i.id} className="rounded-lg bg-surface border border-border p-2.5 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="text-ink"><b>{i.name}</b>{i.date ? ` · ${new Date(i.date).toLocaleDateString('fr-BE')}` : ''} · {i.partner}{i.third ? (i.circuit === 'assistance' ? ' (assistance, payée par son circuit habituel)' : ' (autre client, paiement à terme)') : ''}</span>
          <span className="font-mono text-ink">reste <b>{eur(i.residual)}</b>{i.residual < i.total - 0.01 ? <span className="text-ink-muted"> sur {eur(i.total)}</span> : ''}</span>
        </div>
        {d ? <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span className="text-ink-secondary">Laissée ouverte par {d.by_name || '—'}{d.at ? ` le ${new Date(d.at).toLocaleString('fr-BE', { dateStyle: 'short', timeStyle: 'short' })}` : ''} : le client la paiera plus tard.</span>
            <button type="button" className="min-h-[36px] rounded-btn border border-strong px-3 font-semibold text-ink" disabled={busy} onClick={() => act('open_decide', { invoice_id: i.id, decision: 'clear' })}>Annuler ce choix</button></div>
          : !i.third && <div className="flex flex-wrap gap-2">
            <a href={i.url} target="_blank" rel="noreferrer" className="min-h-[44px] inline-flex items-center rounded-btn border border-strong px-3 text-sm font-semibold text-ink">Encaisser dans l’ERP</a>
            <button type="button" className="min-h-[44px] rounded-btn border border-strong px-3 text-sm font-semibold text-ink" disabled={busy} onClick={() => act('refresh')}>Revérifier</button>
            <button type="button" className="min-h-[44px] rounded-btn bg-warning text-white px-3 text-sm font-semibold" disabled={busy} onClick={() => act('open_decide', { invoice_id: i.id, decision: 'later' })}>Laisser ouverte : payée plus tard</button>
          </div>}
      </div>
    })}
  </div>
}

function AmountStep({ c, R, act, busy, gmKey, setErr, say, onDerog }: any) {
  const [pick, setPick] = useState<any>(null)
  const [nc, setNc] = useState<{ id: string; reason: string } | null>(null)   // « ne pas facturer ce groupe » en cours
  const inv = c.invoice
  const due = c.due
  const later = ['garage', 'assistance'].includes(R?.who_kind)
  const noPay = later ? <Btn onClick={() => act('later')} disabled={busy}>Part sans payer : à facturer ({R?.who_kind === 'garage' ? 'garage' : 'assistance'})</Btn>
    : <Btn kind="derog" onClick={() => onDerog('paiement', 'Départ sans paiement')}>Part sans payer : dérogation…</Btn>
  // Encaissement direct par défaut ; « Paiement différé » en option, retenu pour ce
  // client et coché d'office la fois suivante (Olivier 29/09/2026).
  const [payMode, setPayMode] = useState<'direct' | 'invoice'>(c.payDeferred ? 'invoice' : 'direct')
  useEffect(() => { setPayMode(c.payDeferred ? 'invoice' : 'direct') }, [c.payDeferred])
  const modePick = !later && c.me.hasOdoo && due.htva > 0 && (
    <label className="flex items-start gap-3 rounded-xl border border-strong bg-surface px-3 py-2.5 min-h-[48px] cursor-pointer">
      <input type="checkbox" className="mt-1 w-5 h-5" checked={payMode === 'invoice'} disabled={busy}
        onChange={e => { const v = e.target.checked; setPayMode(v ? 'invoice' : 'direct'); act('pay_pref', { deferred: v }) }} />
      <span><span className="font-semibold text-ink">Paiement différé</span>
        <span className="block text-xs text-ink-muted">Le client paiera à réception de la facture ; le véhicule peut partir. Retenu pour ce client la prochaine fois.</span></span>
    </label>)
  const payerTxt = (l: any) => l.payer === 'client' ? `payé ici${R?.client?.name ? ` par ${R.client.name}` : ''}` : l.payer === 'parquet' ? 'état de frais au Parquet' : l.payer === 'fdj' ? 'facturé aux Frais de justice' : l.payer === 'third' ? `facturé à ${l.payer_partner_name || 'un autre client'} (paiement à terme)` : `facturé à ${l.payer_partner_name || 'l’assistance'} par le circuit habituel`
  const thirdPending = c.legs.filter((l: any) => l.payer === 'third' && l.due_htva > 0)
  const thirdTotal = thirdPending.reduce((t: number, l: any) => t + l.due_htva, 0)
  const table = <div className="flex flex-col gap-1.5">
    {c.legs.map((l: any) => <div key={l.mission_id} className="flex justify-between gap-3 border-b border-border pb-1.5 text-sm">
      <div className="min-w-0"><div className="text-ink">{l.letter ? `${l.letter} · ` : ''}{l.title}</div>
        <div className="text-xs text-ink-muted">{l.nothing ? l.nothing : l.unknown ? `à calculer : ${l.amount_note || 'voir la fiche'}` : <>Facturé à : <b className="text-ink-secondary">{payerTxt(l)}</b></>}{l.billed_refs?.length ? ` · déjà facturé ${l.billed_refs.join(', ')}` : ''}</div>
        {l.due_htva > 0 && !l.nothing && <div className="flex flex-wrap gap-x-4">
          <button type="button" onClick={() => setPick(l)} className="mt-0.5 min-h-[32px] text-xs font-semibold text-info underline">Changer le client de ce groupe</button>
          {/* Décider de ne pas facturer un groupe (Olivier 01/10/2026) : facturation seulement, motif obligatoire. */}
          {c.me.hasOdoo && nc?.id !== l.mission_id && <button type="button" onClick={() => setNc({ id: l.mission_id, reason: '' })} className="mt-0.5 min-h-[32px] text-xs font-semibold text-warning underline">Ne pas facturer ce groupe</button>}
          {/* Sans accès à la facturation (chauffeur) : seulement par dérogation (Olivier 01/10/2026). */}
          {!c.me.hasOdoo && ((c.pending || []).some((p: any) => p.kind === `sans_frais:${l.mission_id}`)
            ? <span className="mt-0.5 min-h-[32px] inline-flex items-center text-xs font-semibold text-ink-secondary">Ne pas facturer : dérogation en attente</span>
            : <button type="button" onClick={() => onDerog(`sans_frais:${l.mission_id}`, `Ne pas facturer : ${l.letter ? `${l.letter} · ` : ''}${l.title}`)} className="mt-0.5 min-h-[32px] text-xs font-semibold text-warning underline">Ne pas facturer ce groupe : dérogation…</button>)}
        </div>}
        {nc && nc.id === l.mission_id && <div className="mt-1.5 rounded-lg border border-warning bg-warning-soft p-2.5 flex flex-col gap-2">
          <label className="text-xs font-semibold text-ink">Pourquoi ce groupe n’est-il pas facturé ? (obligatoire, noté au journal avec votre nom)</label>
          <input autoFocus value={nc.reason} onChange={e => setNc({ id: l.mission_id, reason: e.target.value })} placeholder="Ex. geste commercial, accord avec le client, erreur de fiche…" className="min-h-[44px] rounded-btn border border-strong bg-surface px-3 text-sm text-ink" />
          <div className="flex flex-wrap gap-2">
            <Btn kind="brand" disabled={busy || nc.reason.trim().length < 4} onClick={async () => { const j = await act('leg_no_charge', { mission_id: l.mission_id, reason: nc.reason.trim() }); if (j) { setNc(null); say('Groupe non facturé') } }}>Confirmer : ne pas facturer</Btn>
            <Btn disabled={busy} onClick={() => setNc(null)}>Annuler</Btn>
          </div>
        </div>}
        {c.me.hasOdoo && (c.noChargeHere || []).includes(l.mission_id) && <button type="button" disabled={busy} onClick={async () => { const j = await act('leg_no_charge_undo', { mission_id: l.mission_id }); if (j) say('Groupe à facturer à nouveau') }} className="mt-0.5 min-h-[32px] text-xs font-semibold text-info underline">Facturer à nouveau ce groupe</button>}
      </div>
      <div className="font-mono whitespace-nowrap">{eur(l.due_htva)}</div>
    </div>)}
    <div className="flex justify-between gap-3 font-bold text-ink"><span>À payer maintenant</span><span className="font-mono">{eur(due.htva)} HTVA · {eur(due.tvac)} TVAC</span></div>
    {thirdPending.length > 0 && <div className="flex justify-between gap-3 text-sm text-ink-secondary"><span>Facturé à d’autres clients (paiement à terme)</span><span className="font-mono">{eur(thirdTotal)} HTVA</span></div>}
    {(c.thirdInvoices || []).length > 0 && <div className="flex flex-col gap-1 pt-1">{c.thirdInvoices.map((t: any) => <div key={t.odoo_id} className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="text-ink">Facture en brouillon pour <b>{t.client_name}</b> · {eur(t.total_htva)} HTVA</span><a href={t.url} target="_blank" rel="noreferrer" className="min-h-[36px] inline-flex items-center rounded-btn border border-strong px-3 text-xs font-semibold text-ink">Ouvrir dans Odoo</a></div>)}</div>}
    {pick && <PayerPicker leg={pick} R={R} gmKey={gmKey} busy={busy} onClose={() => setPick(null)} onPick={async (x: any) => { const j = await act('leg_payer', { mission_id: pick.mission_id, ...x }); if (j) { setPick(null); say('Client du groupe modifié') } }} />}
    <OpenInvoices c={c} R={R} act={act} busy={busy} />
  </div>
  const invoiceClick = async () => {
    const w = window.open('about:blank', '_blank')   // ouvert dans le clic, sinon le navigateur bloque
    const j = await act('invoice')
    if (j?.opened && w) w.location.href = j.opened
    else if (w) w.close()
  }
  const thirdNames = Array.from(new Set(thirdPending.map((l: any) => l.payer_partner_name || 'un autre client'))).join(', ')
  // Sans accès à la facturation (Olivier 01/10/2026) : dérogation, OU le client présent
  // paie aussi ces groupes par l'encaissement chauffeur (ils passent à son nom) et reçoit
  // la facture à l'ouverture des bureaux.
  const payAllDriver = async () => {
    let j: any = null
    for (const l of thirdPending) { j = await act('leg_payer', { mission_id: l.mission_id, kind: 'present' }); if (!j) return }
    const amount = Math.round((Number(j?.due?.tvac || 0) - Number(j?.driverCollected || 0)) * 100) / 100   // déjà encaissé déduit
    if (amount <= 0) { setErr('Montant à encaisser introuvable : rechargez la page.'); return }
    const k = await act('driver_cash', { amount_tvac: amount })
    if (k?.url) window.location.href = k.url
  }
  const thirdBtn = thirdPending.length > 0 && (c.me.hasOdoo
    ? <Btn kind="brand" disabled={busy} onClick={invoiceClick}>{busy ? 'Création…' : `Créer la facture des autres clients (${thirdNames})`}</Btn>
    : <div className="flex flex-col gap-2 w-full">
      <p className="text-sm text-warning font-semibold">Sans accès à la facturation, la facture de {thirdNames} ne peut pas être créée ici. Deux possibilités :</p>
      <div className="flex flex-wrap gap-2">
        <Btn kind="brand" disabled={busy} onClick={payAllDriver}>{`Le client présent paie tout (${eur(Math.max(0, Math.round((due.htva + thirdTotal) * 121 - (c.driverCollected || 0) * 100) / 100))} TVAC) par l’encaissement chauffeur`}</Btn>
        {noPay}
      </div>
      <p className="text-xs text-ink-muted">Par l’encaissement chauffeur, ces montants passent au nom du client présent ; il recevra la facture à l’ouverture des bureaux.</p>
    </div>)
  if (c.legs.some((l: any) => l.unknown && l.payer === 'client')) return <>{table}<p className="text-sm text-warning font-semibold">Un montant n’est pas calculable : corrigez la fiche avant de facturer.</p></>
  if (due.htva <= 0 && !inv) return <>{table}<Chk state="ok" title="Reste à payer ici : 0 €">{thirdPending.length ? (c.me.hasOdoo ? 'Créez d’abord la facture des autres clients (en brouillon, paiement à terme).' : 'Rien à payer pour le client présent, mais des montants sont au nom d’un autre client.') : 'Aucune facture à créer.'}</Chk><div className="flex flex-wrap gap-2">{thirdPending.length ? thirdBtn : <Btn kind="brand" disabled={busy} onClick={() => act('nothing_due')}>Continuer</Btn>}</div></>

  if (!c.me.hasOdoo) {
    const paid = c.driverCollected >= due.tvac - 0.01
    return <>{table}
      {paid ? <Chk state="ok" title="Encaissé">{eur(c.driverCollected)} encaissés par l’encaissement chauffeur.</Chk> : <p className="text-sm text-ink-secondary">Vous n’avez pas d’accès Odoo : le paiement se fait dans l’encaissement chauffeur, comme d’habitude, puis vous revenez ici.</p>}
      {!paid && !thirdPending.length && <div className="flex flex-wrap gap-2"><Btn kind="brand" disabled={busy} onClick={async () => { const j = await act('driver_cash', { amount_tvac: due.tvac }); if (j?.url) window.location.href = j.url }}>Confirmer et ouvrir l’encaissement</Btn>{noPay}</div>}
      {thirdPending.length > 0 && thirdBtn}
    </>
  }
  if (!inv) return <>{table}
    {modePick}
    <p className="text-sm text-ink-secondary">En confirmant, la facture de <b>{eur(due.tvac)}</b> est créée en brouillon dans l’ERP au nom du client et s’ouvre dans un nouvel onglet : adaptez-la si besoin, validez-la{payMode === 'invoice' ? ' ; le client la paiera à réception et le véhicule peut partir' : ' et encaissez-la'}.{thirdPending.length ? ' Les groupes des autres clients sont facturés en même temps, chacun à son nom, en brouillon.' : ''}</p>
    <div className="flex flex-wrap gap-2">
      <Btn kind="brand" disabled={busy || !R?.odoo_partner_id} onClick={async () => { await invoiceClick(); if (payMode === 'invoice') await act('later', { pay_on_invoice: true }) }}>{busy ? 'Création de la facture…' : payMode === 'invoice' ? 'Confirmer, créer la facture (paiement différé) et continuer' : 'Confirmer, créer la facture et l’ouvrir dans l’ERP'}</Btn>
    </div>
    <div className="flex flex-wrap gap-2">{noPay}</div>
  </>
  const paid = inv.state === 'posted' && (['paid', 'in_payment'].includes(inv.payment_state) || Number(inv.residual) <= 0.01)
  return <>{table}
    <Chk state={paid ? 'ok' : 'warn'} title={paid ? `Facture ${inv.name || ''} payée` : inv.state === 'draft' ? 'Facture en brouillon dans l’ERP' : `Facture ${inv.name || ''} validée`}>{paid ? 'Reste à payer : 0 €.' : inv.state === 'draft' ? 'Adaptez-la si besoin, validez-la et encaissez-la dans l’ERP, puis revenez ici et vérifiez.' : `Encaissez-la dans l’ERP (reste ${eur(inv.residual ?? due.tvac)}), revenez ici et vérifiez.`}</Chk>
    <div className="flex flex-wrap gap-2">
      {!paid && <a href={inv.url} target="_blank" rel="noreferrer" className="min-h-[44px] rounded-btn border border-strong bg-surface px-3.5 text-sm font-semibold text-ink inline-flex items-center">Rouvrir la facture dans l’ERP</a>}
      {!paid && <Btn kind="brand" disabled={busy} onClick={async () => { const j = await act('check_payment'); if (j && j.paymentChecked !== 'paid') setErr(j.paymentChecked) ; else if (j) say('Facture payée') }}>Vérifier le paiement</Btn>}
      {paid && <Btn kind="brand" disabled={busy} onClick={() => act('check_payment')}>Payée, continuer</Btn>}
    </div>
    {thirdPending.length > 0 && <div className="flex flex-wrap gap-2">{thirdBtn}</div>}
    {!paid && modePick}
    {!paid && payMode === 'invoice' && !later && <div className="flex flex-wrap gap-2"><Btn kind="ok" disabled={busy} onClick={() => act('later', { pay_on_invoice: true })}>Paiement différé : continuer</Btn></div>}
    {!paid && (payMode === 'direct' || later) && <div className="flex flex-wrap gap-2">{noPay}</div>}
  </>
}

// Téléphone (app ou navigateur mobile) : l'appareil photo s'ouvre ici ; PC : on
// envoie une notification au téléphone de l'utilisateur (Olivier 29/09/2026 :
// « ça ouvre la caméra du PC au lieu d'envoyer sur le téléphone »).
const isPhone = () => typeof navigator !== 'undefined' && (/VDNav\//.test(navigator.userAgent) || /iPhone|iPad|Android/i.test(navigator.userAgent))

function PcPhotos({ missionId, photoCount, act }: any) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [asked, setAsked] = useState(false)
  const q = usePhotoQueue(missionId, 'restitution')
  const count = q.total ?? photoCount + q.sent
  return <div className="rounded-xl bg-surface-2 border border-border p-3 flex flex-col gap-2">
    <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={e => { Array.from(e.target.files || []).forEach(f => q.enqueue(f)); e.target.value = '' }} />
    <div className="flex flex-wrap gap-2">
      <Btn kind="brand" disabled={asked} onClick={async () => { const j = await act('phone_docs', { type: 'divers' }); if (j) setAsked(true) }}>{asked ? 'Notification envoyée : photographiez sur le téléphone' : '📱 Photographier avec mon téléphone'}</Btn>
      <Btn onClick={() => fileRef.current?.click()}>Choisir des fichiers sur ce PC</Btn>
    </div>
    <p className="text-xs text-ink-muted">{count === 0 ? 'Aucune photo sur la fiche pour l’instant.' : `${count} photo${count > 1 ? 's' : ''} sur la fiche`}{q.sent ? ` · ${q.sent} ajoutée${q.sent > 1 ? 's' : ''} ✓` : ''}{q.pending ? ` · ${q.pending} en cours` : ''}{q.failed ? ` · ${q.failed} en échec` : ''}</p>
  </div>
}

// Client d'un groupe : celui de la fiche par défaut, ou le client présent, un client
// existant, un nouveau client (Olivier 29/09/2026).
function PayerPicker({ leg, R, gmKey, busy, onClose, onPick }: any) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<any[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const [creating, setCreating] = useState(false)
  const [kind, setKind] = useState<'prive' | 'pro'>('pro')
  const [f, setF] = useState<any>({ company: '', vat: '', first_name: '', last_name: '', street: '', zip: '', city: '', country: 'BE', phone: '', email: '' })
  const [addr, setAddr] = useState('')
  const [vies, setVies] = useState<'idle' | 'checking' | 'ok' | 'ko'>('idle')
  const set = (k: string, v: string) => setF((p: any) => ({ ...p, [k]: v }))
  const doSearch = async () => {
    if (q.trim().length < 3) return
    setSearching(true)
    try { const j = await (await fetch(`/api/odoo/search-client?q=${encodeURIComponent(q.trim())}`)).json(); setHits((j.clients || []).slice(0, 10)) } catch { setHits([]) } finally { setSearching(false); setSearched(true) }
  }
  const checkVies = async () => {
    const vat = f.vat.replace(/\s|\./g, '').toUpperCase(); if (vat.length < 8) return
    setVies('checking')
    try {
      const j = await (await fetch(`/api/vies?vat=${encodeURIComponent(vat)}`)).json()
      if (j.valid) {
        setVies('ok')
        const a = String(j.address || '').split('\n').map((x: string) => x.trim()).filter(Boolean)
        const last = a[a.length - 1] || ''; const mm = last.match(/^(\d{4,5})\s+(.+)$/)
        setF((p: any) => ({ ...p, vat, company: j.name || p.company, street: a[0] || p.street, zip: mm ? mm[1] : p.zip, city: mm ? mm[2] : p.city, country: j.countryCode || p.country }))
      } else setVies('ko')
    } catch { setVies('ko') }
  }
  const Row = ({ title, sub, on, onClick }: any) => <button type="button" disabled={busy} onClick={onClick} className={`text-left rounded-xl border px-3 py-2.5 min-h-[48px] disabled:opacity-50 ${on ? 'border-success-fill bg-success-soft' : 'border-strong bg-surface'}`}><span className="font-semibold text-ink">{title}</span>{sub && <span className="block text-xs text-ink-muted">{sub}</span>}</button>
  return <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4" role="dialog" aria-label="Client du groupe">
    <div className="bg-surface rounded-card w-full max-w-lg max-h-[90vh] overflow-auto p-4 flex flex-col gap-2.5 shadow-md">
      <div className="flex items-center justify-between gap-2"><div className="font-display text-lg font-bold text-ink">Qui paie : {leg.letter ? `${leg.letter} · ` : ''}{leg.title}</div><button type="button" onClick={onClose} aria-label="Fermer" className="min-h-[36px] min-w-[36px] rounded-btn border border-strong">✕</button></div>
      <Row title="Client de la fiche" sub={leg.payer_chosen ? 'Revenir au client prévu sur la fiche' : 'Choix actuel'} on={!leg.payer_chosen} onClick={() => onPick({ kind: 'default' })} />
      {R?.odoo_partner_id && <Row title={`Client présent : ${R.client?.name || '—'}`} sub="Payé ici, au comptoir" on={leg.payer_chosen && leg.payer === 'client'} onClick={() => onPick({ kind: 'present' })} />}
      <div className="text-[11px] font-bold uppercase tracking-wider text-ink-muted mt-1">Autre client</div>
      {!creating && <>
        <div className="flex gap-2">
          <input className={input} placeholder="Nom, téléphone, e-mail ou n° de TVA (3 lettres min.)" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') doSearch() }} aria-label="Rechercher un client" />
          <Btn onClick={doSearch} disabled={searching || q.trim().length < 3}>{searching ? '…' : 'Rechercher'}</Btn>
        </div>
        {hits.map((h: any) => <Row key={h.id} title={h.name} sub={[h.street, [h.zip, h.city].filter(Boolean).join(' '), h.phone, h.email, h.vat].filter(Boolean).join(' · ') || 'sans coordonnées'} on={leg.payer_chosen && Number(leg.payer_partner_id) === Number(h.id)} onClick={() => onPick({ kind: 'third', partner_id: h.id, name: h.name })} />)}
        {searched && !hits.length && !searching && <p className="text-sm text-ink-muted">Aucun client trouvé.</p>}
        <div><Btn onClick={() => { setCreating(true); if (q.trim() && !f.company) set('company', q.trim()) }}>+ Nouveau client</Btn></div>
      </>}
      {creating && <div className="rounded-xl bg-surface-2 border border-border p-3 flex flex-col gap-2">
        <div className="flex gap-2"><Opt on={kind === 'pro'} onClick={() => setKind('pro')} title="Pro" /><Opt on={kind === 'prive'} onClick={() => setKind('prive')} title="Privé" /></div>
        {kind === 'pro' && <>
          <div className="flex gap-2"><input className={`${input} font-mono flex-1`} placeholder="N° de TVA (BE0123456789)" value={f.vat} onChange={e => { set('vat', e.target.value); setVies('idle') }} aria-label="Numéro de TVA" /><Btn onClick={checkVies} disabled={vies === 'checking'}>{vies === 'checking' ? '…' : 'Vérifier (VIES)'}</Btn></div>
          {vies === 'ok' && <Chk state="ok" title={`TVA valide : ${f.company}`}>{[f.street, `${f.zip} ${f.city}`].filter(Boolean).join(', ')}</Chk>}
          {vies === 'ko' && <Chk state="warn" title="TVA non confirmée par VIES">Vérifiez le numéro, ou encodez la société à la main.</Chk>}
          <input className={input} placeholder="Nom de la société" value={f.company} onChange={e => set('company', e.target.value)} aria-label="Nom de la société" />
        </>}
        {kind === 'prive' && <div className="flex gap-2"><input className={input} placeholder="Nom" value={f.last_name} onChange={e => set('last_name', e.target.value)} aria-label="Nom" /><input className={input} placeholder="Prénom" value={f.first_name} onChange={e => set('first_name', e.target.value)} aria-label="Prénom" /></div>}
        {!(kind === 'pro' && vies === 'ok') && <AddressField value={addr} onChange={setAddr} onParts={p => setF((x: any) => ({ ...x, street: [p.rue, p.num].filter(Boolean).join(' '), zip: p.cp || '', city: p.loc || '' }))} gmKey={gmKey} placeholder="Adresse : commencez à taper…" />}
        <div className="flex gap-2"><input className={input} placeholder="Téléphone" inputMode="tel" value={f.phone} onChange={e => set('phone', e.target.value)} aria-label="Téléphone" /><input className={input} placeholder="E-mail pour la facture" inputMode="email" value={f.email} onChange={e => set('email', e.target.value)} aria-label="E-mail" /></div>
        <div className="flex flex-wrap gap-2">
          <Btn kind="brand" disabled={busy || (kind === 'pro' ? !(f.company && f.vat) : !(f.last_name && f.first_name))} onClick={() => onPick({ kind: 'new', client: { ...f, kind } })}>{busy ? 'Création…' : 'Créer le client et l’attribuer'}</Btn>
          <Btn onClick={() => setCreating(false)}>Retour à la recherche</Btn>
        </div>
      </div>}
    </div>
  </div>
}

// ── 5. Signature (facultatif) ─────────────────────────────────────────────
function SignStep({ act, busy, onSkip, missionId, photoCount = 0 }: any) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const cv = ref.current; if (!cv) return
    const ctx = cv.getContext('2d')!; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#1F1A17'
    let down = false
    const pos = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height] }
    const d = (e: PointerEvent) => { down = true; const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); cv.setPointerCapture(e.pointerId) }
    const mv = (e: PointerEvent) => { if (!down) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); setDrawn(true) }
    const up = () => { down = false }
    cv.addEventListener('pointerdown', d); cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up)
    return () => { cv.removeEventListener('pointerdown', d); cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up) }
  }, [])
  return <>
    <p className="text-sm text-ink-secondary">Le client reconnaît avoir repris le véhicule dans l’état constaté ce jour. Facultatif.</p>
    <canvas ref={ref} width={900} height={260} className="w-full h-32 rounded-xl border border-dashed border-strong bg-white touch-none" aria-label="Zone de signature" />
    <div className="flex flex-wrap gap-2">
      <Btn kind="brand" disabled={busy || !drawn} onClick={() => act('sign', { signature: ref.current!.toDataURL('image/png') })}>Enregistrer la signature</Btn>
      <Btn onClick={() => { const cv = ref.current!; cv.getContext('2d')!.clearRect(0, 0, cv.width, cv.height); setDrawn(false) }}>Effacer</Btn>
      <Btn onClick={onSkip}>Continuer sans signature</Btn>
    </div>
    <div className="text-[11px] font-bold uppercase tracking-wider text-ink-muted mt-1">Photos diverses (état du véhicule, dégâts, documents…)</div>
    {isPhone() ? <AddPhotosButton missionId={missionId} initialCount={photoCount} via="restitution" /> : <PcPhotos missionId={missionId} photoCount={photoCount} act={act} />}
  </>
}

// ── Dérogation : responsable + motif → notification ──────────────────────
function DerogModal({ c, missionId, kind, label, onClose, onSent }: any) {
  const [resp, setResp] = useState<string>((c.responsables.find((r: any) => r.me && r.has_pin) || c.responsables.find((r: any) => r.has_pin))?.id || '')
  const [reason, setReason] = useState('')
  const [amount, setAmount] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const isMe = !!c.responsables.find((r: any) => r.id === resp)?.me
  // Bouton grisé : dire ce qui manque (Jona 29/09 ne voyait pas pourquoi).
  const missing = [
    !resp && 'un responsable',
    reason.trim().length < 5 && 'le motif (5 caractères minimum)',
    isMe && pin.length !== 4 && 'votre code à 4 chiffres',
  ].filter(Boolean) as string[]
  const send = async () => {
    setBusy(true); setErr(null)
    try {
      const r = await fetch(`/api/restitution/${missionId}/derogation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, reason, responsable_id: resp, amount_tvac: amount ? Number(amount.replace(',', '.')) : undefined }) })
      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Demande non envoyée')
      // Responsable qui se l'accorde : validation immédiate avec son code.
      if (isMe) {
        const d = await fetch(`/api/derogations/${j.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', pin }) })
        const dj = await d.json(); if (!d.ok) { await fetch(`/api/restitution/${missionId}/derogation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cancel_id: j.id }) }); throw new Error(dj.error || 'Code refusé') }
      }
      onSent()
    } catch (e: any) { setErr(e?.message) } finally { setBusy(false) }
  }
  return <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4" role="dialog" aria-label="Dérogation">
    <div className="bg-surface rounded-card w-full max-w-md p-4 flex flex-col gap-2.5 shadow-md">
      <div className="flex items-center justify-between"><div className="font-display text-lg font-bold text-ink">{label}</div><button type="button" onClick={onClose} aria-label="Fermer" className="min-h-[36px] min-w-[36px] rounded-btn border border-strong">✕</button></div>
      <p className="text-sm text-ink-secondary">{isMe ? 'Vous êtes responsable : validez vous-même avec votre code.' : 'Le responsable reçoit une notification et valide avec son code sur son téléphone ou dans VD Soft.'}</p>
      <label className="text-[11px] font-bold uppercase tracking-wider text-ink-muted" htmlFor="dg-resp">Responsable</label>
      <select id="dg-resp" className={input} value={resp} onChange={e => setResp(e.target.value)}>
        {c.responsables.map((r: any) => <option key={r.id} value={r.id} disabled={!r.has_pin}>{r.name}{r.has_pin ? '' : ' (pas encore de code)'}</option>)}
      </select>
      <label className="text-[11px] font-bold uppercase tracking-wider text-ink-muted" htmlFor="dg-why">Motif (obligatoire)</label>
      <textarea id="dg-why" rows={3} className={input} value={reason} onChange={e => setReason(e.target.value)} placeholder="Ex. accord de l’agent Dumont par téléphone à 9h40" />
      {kind === 'montant' && <><label className="text-[11px] font-bold uppercase tracking-wider text-ink-muted" htmlFor="dg-amt">Nouveau montant TVAC</label><input id="dg-amt" className={input} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0,00" /></>}
      {isMe && <><label className="text-[11px] font-bold uppercase tracking-wider text-ink-muted" htmlFor="dg-pin">Votre code</label><PinInput id="dg-pin" value={pin} onChange={setPin} className={`${input} text-xl`} /></>}
      {err && <p className="text-sm text-critical font-semibold">{err}</p>}
      <Btn kind="brand" disabled={busy || missing.length > 0} onClick={send}>{busy ? 'Envoi…' : isMe ? 'Valider la dérogation' : 'Envoyer la demande'}</Btn>
      {missing.length > 0 && <p className="text-xs text-ink-muted">Il manque : {missing.join(', ')}.{isMe ? ' Pour demander à un autre responsable, choisissez-le dans la liste.' : ''}</p>}
    </div>
  </div>
}
