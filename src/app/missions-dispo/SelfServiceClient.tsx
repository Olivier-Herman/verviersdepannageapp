'use client'

import { useEffect, useState } from 'react'
import { useRouter }           from 'next/navigation'
import { createClient }        from '@supabase/supabase-js'
import { useT }                from '@/lib/i18n/I18nProvider'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)

// Statuts visibles sur l'étal : "En commande" (new) + "En attente" (dispatching).
const ELIGIBLE_STATUSES = ['new', 'dispatching']

interface Mission {
  id:              string
  mission_number:  number | null
  source:          string | null
  mission_type:    string | null
  status:          string
  vehicle_plate:   string | null
  vehicle_brand:   string | null
  vehicle_model:   string | null
  incident_address:string | null
  incident_city:   string | null
  client_name:     string | null
  received_at:     string
  remarks_general: string | null
}

function fmtSource(s: string | null): string {
  if (!s) return '—'
  return s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function fmtAge(iso: string, now: number, t: (k: string, p?: Record<string, string | number>) => string): string {
  const ageMin = Math.floor((now - new Date(iso).getTime()) / 60000)
  if (ageMin <= 0) return t('self_service.just_now')
  if (ageMin === 1) return t('self_service.min_1')
  return t('self_service.min_n', { n: ageMin })
}

export default function SelfServiceClient({ initialMissions, currentUserId, freshMinutes }: { initialMissions: Mission[]; currentUserId: string; freshMinutes: number }) {
  // Fenêtre d'affichage = réglage métier (momo_market_fresh_minutes), passé par la page.
  const FRESH_MINUTES = freshMinutes
  const router = useRouter()
  const { t } = useT()
  const [missions, setMissions] = useState<Mission[]>(initialMissions)
  const [now, setNow]           = useState<number>(Date.now())
  const [busyId, setBusyId]     = useState<string | null>(null)
  const [error, setError]       = useState<string | null>(null)

  // Tick toutes les 10s pour le countdown + auto-cleanup > 30 min
  useEffect(() => {
    const tick = () => {
      setNow(Date.now())
      setMissions(ms => ms.filter(m => (Date.now() - new Date(m.received_at).getTime()) <= FRESH_MINUTES * 60 * 1000))
    }
    const id = setInterval(tick, 10_000)
    return () => clearInterval(id)
  }, [])

  // Realtime : nouvelles missions OR assignation par un autre → retire
  useEffect(() => {
    const ch = sb.channel('missions-dispo-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'incoming_missions' }, payload => {
        if (payload.eventType === 'INSERT') {
          const m = payload.new as any
          if (ELIGIBLE_STATUSES.includes(m.status) && !m.assigned_to && m.source !== 'garage' && m.source !== 'unknown') {
            setMissions(prev => prev.some(x => x.id === m.id) ? prev : [m, ...prev])
          }
        } else if (payload.eventType === 'UPDATE') {
          const m = payload.new as any
          // Le placeholder est inséré en source='unknown' puis enrichi à l'UPDATE
          // (source réelle + données parsées). On (re)joue donc l'éligibilité ici :
          // mission fraîche + correctement sourcée → ajout/refresh ; sinon retrait.
          const fresh = (Date.now() - new Date(m.received_at).getTime()) <= FRESH_MINUTES * 60 * 1000
          const eligible = ELIGIBLE_STATUSES.includes(m.status) && !m.assigned_to && !m.touring_missing_since
            && m.source !== 'garage' && m.source !== 'unknown' && fresh
          if (!eligible) {
            setMissions(prev => prev.filter(x => x.id !== m.id))
          } else {
            setMissions(prev => prev.some(x => x.id === m.id)
              ? prev.map(x => (x.id === m.id ? { ...x, ...m } : x))
              : [m, ...prev])
          }
        }
      })
      .subscribe()
    return () => { sb.removeChannel(ch) }
  }, [])

  async function claim(id: string) {
    setBusyId(id); setError(null)
    try {
      const res = await fetch(`/api/missions/${id}/claim`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || t('self_service.err_generic'))
      // Mission prise → redirect vers la fiche
      router.replace(`/mission/${id}`)
    } catch (e: any) {
      setError(e?.message || t('self_service.err_generic'))
      setMissions(prev => prev.filter(x => x.id !== id))  // probablement deja prise par autre
    } finally { setBusyId(null) }
  }

  return (
    <div className="p-4 max-w-2xl mx-auto space-y-4">
      <div>
        <h1 className="text-ink font-bold text-xl">🛒 Momo Market</h1>
        <p className="text-ink-muted text-sm mt-1">
          {t('self_service.intro_1')} <strong>{t('self_service.intro_minutes', { n: FRESH_MINUTES })}</strong>{t('self_service.intro_2')}
          {t('self_service.intro_3')}
        </p>
        <p className="text-ink-faint text-xs mt-1">
          {t('self_service.warning')}
        </p>
      </div>

      {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-xl px-3 py-2">⚠️ {error}</p>}

      {missions.length === 0 ? (
        <div className="bg-surface border rounded-2xl p-10 text-center">
          <div className="text-5xl mb-3">⏳</div>
          <p className="text-ink font-semibold">{t('self_service.empty_title')}</p>
          <p className="text-ink-muted text-sm mt-1">{t('self_service.empty_hint')}</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {missions.map(m => (
            <li key={m.id} className="bg-surface border-2 border-brand/30 rounded-2xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span className="bg-brand text-white text-xs font-bold px-2 py-0.5 rounded">{fmtSource(m.source)}</span>
                    {m.mission_type === 'depannage'  && <span className="text-xs text-ink-muted font-semibold">🔧 DSP</span>}
                    {m.mission_type === 'remorquage' && <span className="text-xs text-ink-muted font-semibold">🚛 REM</span>}
                    <span className="text-ink-faint text-xs ml-auto">{fmtAge(m.received_at, now, t)}</span>
                  </div>
                  <p className="text-ink font-bold text-base">
                    {m.client_name || t('self_service.client')}
                  </p>
                  {(m.vehicle_plate || m.vehicle_brand) && (
                    <p className="text-ink-secondary text-sm mt-0.5">
                      {m.vehicle_plate && <span className="font-mono font-bold">{m.vehicle_plate}</span>}
                      {(m.vehicle_brand || m.vehicle_model) && <span> · {[m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ')}</span>}
                    </p>
                  )}
                  {m.incident_address && (
                    <p className="text-ink-muted text-xs mt-1">📍 {m.incident_address}{m.incident_city ? `, ${m.incident_city}` : ''}</p>
                  )}
                  {m.remarks_general && (
                    <p className="text-ink-faint text-xs mt-1 italic line-clamp-2">{m.remarks_general}</p>
                  )}
                </div>
              </div>
              <button onClick={() => claim(m.id)} disabled={busyId === m.id}
                className="w-full py-3 bg-brand hover:bg-brand-hover disabled:opacity-50 text-white font-bold rounded-xl text-sm">
                {busyId === m.id ? t('self_service.assigning') : t('self_service.take')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
