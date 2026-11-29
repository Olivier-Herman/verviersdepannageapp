'use client'

import { useEffect, useRef, useState } from 'react'
import AppShell from '@/components/layout/AppShell'

type Item = {
  id: string; status: string; visitor: string; phone: string | null; email: string | null; lang: string
  motif: string | null; motif_color: string | null; section: string | null
  waiting_since: string | null; note: string | null
  handled_by: string | null; handler: string | null; mine: boolean
  mission_id: string | null
  mission: { number: number | null; plate: string | null; vehicle: string | null; zone: string | null } | null
  serviceSec: number | null
}
type Staff = { id: string; name: string }

function ago(iso: string | null, now: number): string {
  if (!iso) return ''
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  const m = Math.floor(s / 60)
  return m < 1 ? "à l'instant" : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}
const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

export default function ReceptionConsoleClient({ userRole, userName, userEmail, userModules, userId }: {
  userRole: string; userName: string; userEmail: string; userModules: string[]; userId: string
}) {
  const meName = userName
  const [items, setItems] = useState<Item[]>([])
  const [priv, setPriv]   = useState(false)
  const [staff, setStaff] = useState<Staff[]>([])
  const [meId, setMeId]   = useState('')
  const [handling, setHandling] = useState<Item | null>(null)
  const [note, setNote]   = useState('')
  const [busy, setBusy]   = useState(false)
  const [pickUser, setPickUser] = useState(false)
  const [linkQ, setLinkQ] = useState('')
  const [linkHits, setLinkHits] = useState<any[]>([])
  const [linkLoading, setLinkLoading] = useState(false)
  const linkRef = useRef<any>(null)
  const [now, setNow]     = useState(() => Date.now())
  const [loaded, setLoaded] = useState(false)
  const hRef = useRef<string | null>(null)
  hRef.current = handling?.id || null

  async function load() {
    try {
      const r = await fetch('/api/reception/queue', { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) return
      setItems(j.items || []); setPriv(!!j.priv); setStaff(j.staff || []); setMeId(j.me || '')
      // Synchronise le panneau ouvert avec les données fraîches.
      if (hRef.current) {
        const cur = (j.items || []).find((x: Item) => x.id === hRef.current)
        if (!cur || cur.status === 'done' || cur.handled_by !== j.me) setHandling(null)
        else setHandling(cur)
      }
    } catch {} finally { setLoaded(true) }
  }
  useEffect(() => {
    load()
    const t = setInterval(load, 6000)
    const c = setInterval(() => setNow(Date.now()), 1000)
    return () => { clearInterval(t); clearInterval(c) }
  }, [])

  async function act(action: string, id: string, extra: any = {}) {
    setBusy(true)
    try {
      const r = await fetch('/api/reception/queue', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id, ...extra }),
      })
      return r.ok
    } catch { return false } finally { setBusy(false) }
  }

  async function claim(it: Item) {
    if (await act('claim', it.id)) { setNote(it.note || ''); setHandling({ ...it, status: 'in_progress', handled_by: meId, mine: true }); await load() }
  }
  async function complete() {
    if (!handling) return
    if (await act('complete', handling.id, { note: note.trim() || null })) { setHandling(null); setNote(''); await load() }
  }
  async function reassign(userId: string) {
    if (!handling) return
    if (await act('reassign', handling.id, { user_id: userId })) { setPickUser(false); setHandling(null); await load() }
  }
  async function linkMission(mid: string) {
    if (!handling) return
    if (await act('link', handling.id, { mission_id: mid })) { setLinkQ(''); setLinkHits([]); await load() }
  }
  // Recherche fiche à lier (staff connecté → pas de géofence).
  useEffect(() => {
    if (!handling) { setLinkHits([]); return }
    const q = linkQ.trim()
    if (q.length < 2) { setLinkHits([]); setLinkLoading(false); return }
    setLinkLoading(true)
    clearTimeout(linkRef.current)
    linkRef.current = setTimeout(async () => {
      try { const r = await fetch(`/api/reception/vehicle-search?q=${encodeURIComponent(q)}`, { cache: 'no-store' }); const j = await r.json(); setLinkHits(j.results || []) }
      catch { setLinkHits([]) } finally { setLinkLoading(false) }
    }, 300)
    return () => clearTimeout(linkRef.current)
  }, [linkQ, handling])

  const waiting = items.filter(i => i.status === 'waiting')
  const inProg  = items.filter(i => i.status === 'in_progress')

  const dot = (c: string | null) => <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: c || '#cbd5e1' }} />

  return (
    <AppShell title="Réception" userRole={userRole} userName={userName} userEmail={userEmail} userModules={userModules}>
      <main className="p-4 lg:p-6 max-w-5xl mx-auto space-y-4">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex-1">
            <p className="text-ink-muted text-sm">File d'attente des visiteurs · mise à jour automatique</p>
          </div>
          <span className="text-xs px-3 py-1.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/40 font-bold whitespace-nowrap">● en direct</span>
        </div>

        <div className="grid lg:grid-cols-2 gap-5">
          {/* File d'attente */}
          <section className="bg-surface border rounded-2xl overflow-hidden flex flex-col min-h-[340px]">
            <div className="px-4 py-3 border-b bg-surface-2 font-bold text-ink text-sm flex items-center justify-between">
              <span>⏳ En attente</span>
              <span className="w-7 h-7 rounded-full bg-amber-100 text-amber-700 border border-amber-300 flex items-center justify-center text-xs font-extrabold">{waiting.length}</span>
            </div>
            <div className="divide-y flex-1">
              {!waiting.length && (
                <div className="h-full flex flex-col items-center justify-center py-14 text-center gap-2">
                  <span className="text-4xl">🎉</span>
                  <p className="text-ink-muted text-sm">{loaded ? 'Personne en attente' : '…'}</p>
                </div>
              )}
              {waiting.map(it => (
                <div key={it.id} className="p-4 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">{dot(it.motif_color)}<span className="font-semibold text-ink truncate">{it.visitor}</span>
                      {it.lang === 'en' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 border text-ink-faint">EN</span>}</div>
                    <div className="text-ink-muted text-xs mt-0.5 truncate">
                      {it.motif || '—'}{it.mission ? ` · ${it.mission.plate || ''} ${it.mission.vehicle || ''}` : ''}{it.mission?.number ? ` · #${it.mission.number}` : ''}
                    </div>
                  </div>
                  <span className="text-xs px-2 py-1 rounded-full bg-amber-100 text-amber-700 border border-amber-300 font-semibold whitespace-nowrap">{ago(it.waiting_since, now)}</span>
                  <button onClick={() => claim(it)} disabled={busy}
                    className="px-3.5 py-2 bg-brand text-white rounded-xl text-sm font-bold disabled:opacity-50 whitespace-nowrap">Je prends</button>
                </div>
              ))}
            </div>
          </section>

          {/* En cours */}
          <section className="bg-surface border rounded-2xl overflow-hidden flex flex-col min-h-[340px]">
            <div className="px-4 py-3 border-b bg-surface-2 font-bold text-ink text-sm flex items-center justify-between">
              <span>🧑‍💼 En cours</span>
              <span className="w-7 h-7 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-300 flex items-center justify-center text-xs font-extrabold">{inProg.length}</span>
            </div>
            <div className="divide-y flex-1">
              {!inProg.length && (
                <div className="h-full flex flex-col items-center justify-center py-14 text-center gap-2">
                  <span className="text-4xl opacity-40">🛋️</span>
                  <p className="text-ink-muted text-sm">Aucun visiteur en cours</p>
                </div>
              )}
              {inProg.map(it => (
                <div key={it.id} className="p-4 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">{dot(it.motif_color)}<span className="font-semibold text-ink truncate">{it.visitor}</span></div>
                    <div className="text-ink-muted text-xs mt-0.5 truncate">{it.motif || '—'} · <span className="text-emerald-600 font-semibold">{it.handler}</span>{priv && it.serviceSec != null ? ` · ⏱ ${fmtSec(it.serviceSec)}` : ''}</div>
                  </div>
                  {it.mine && <button onClick={() => { setNote(it.note || ''); setHandling(it) }}
                    className="px-3 py-1.5 bg-surface-2 border rounded-lg text-xs font-semibold">Ouvrir</button>}
                </div>
              ))}
            </div>
          </section>
        </div>
        {priv && <p className="text-ink-faint text-xs">👑 Superadmin : le chrono de service ⏱ est visible pour toi (masqué pour les autres).</p>}
      </main>

      {/* Panneau de traitement VERROUILLÉ (pas de fermeture au clic-fond) */}
      {handling && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 px-4">
          <div className="bg-surface w-full max-w-md rounded-2xl border p-5 space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-lg">🛎️</span>
              <h3 className="text-ink font-bold text-base flex-1">Traitement — {handling.visitor}</h3>
              <span className="text-xs px-2 py-0.5 rounded-full bg-surface-2 border text-ink-faint">🔒</span>
            </div>

            <div className="text-sm text-ink-secondary flex items-center gap-2">{dot(handling.motif_color)} {handling.motif || '—'}
              {handling.lang === 'en' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 border">EN</span>}</div>

            {handling.mission ? (
              <div className="bg-surface-2 border rounded-xl p-3 text-sm flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-brand">#{handling.mission.number ?? '—'}</div>
                  <div className="text-ink-muted text-xs truncate">{[handling.mission.vehicle, handling.mission.plate, handling.mission.zone ? `Zone ${handling.mission.zone}` : null].filter(Boolean).join(' · ')}</div>
                </div>
                {handling.mission_id && (
                  <a href={`/dispatch/${handling.mission_id}`} target="_blank" rel="noreferrer"
                    className="px-3 py-1.5 bg-surface border rounded-lg text-xs font-semibold whitespace-nowrap hover:border-brand/40">Ouvrir la fiche ↗</a>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-ink-muted text-xs font-semibold mb-1.5">Lier une fiche véhicule</label>
                <input value={linkQ} onChange={e => setLinkQ(e.target.value)} placeholder="Plaque / n° de dossier"
                  className="w-full bg-surface-2 border rounded-xl px-3 py-2 text-ink text-sm uppercase" />
                {(linkLoading || linkHits.length > 0) && (
                  <div className="mt-2 border rounded-xl divide-y max-h-44 overflow-y-auto">
                    {linkLoading && <div className="px-3 py-2 text-xs text-ink-faint">Recherche…</div>}
                    {!linkLoading && linkHits.map((h: any) => (
                      <button key={h.id} onClick={() => linkMission(h.id)} disabled={busy}
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-2 disabled:opacity-50">
                        <span className="font-bold">{h.plate || '—'}</span>
                        <span className="text-ink-muted text-xs truncate">{[h.vehicle, h.ref].filter(Boolean).join(' · ')}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {(handling.phone || handling.email) && (
              <div className="text-xs text-ink-muted">{[handling.phone, handling.email].filter(Boolean).join(' · ')}</div>
            )}

            <textarea value={note} onChange={e => setNote(e.target.value)} rows={3}
              placeholder="Remarque (ex. « a récupéré GPS + papiers, signé décharge »)"
              className="w-full bg-surface-2 border rounded-xl px-3 py-2 text-ink text-sm" />

            <button onClick={complete} disabled={busy}
              className="w-full py-3 bg-emerald-600 text-white rounded-xl font-bold text-sm disabled:opacity-50">✅ Enregistrer — fin d'intervention (visiteur parti)</button>

            <div className="flex items-center justify-between">
              <span className="text-ink-faint text-xs">Pris par {meName}</span>
              <button onClick={() => setPickUser(v => !v)} className="text-xs text-ink-secondary underline">🙋 Ce n'est pas moi</button>
            </div>
            {pickUser && (
              <div className="border rounded-xl divide-y max-h-52 overflow-y-auto">
                {staff.filter(s => s.id !== meId).map(s => (
                  <button key={s.id} onClick={() => reassign(s.id)} disabled={busy}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-surface-2 disabled:opacity-50">{s.name}</button>
                ))}
                {!staff.length && <div className="px-3 py-2 text-xs text-ink-faint">Aucun autre agent.</div>}
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  )
}
