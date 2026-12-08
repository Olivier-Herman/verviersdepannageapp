'use client'
// src/components/notifications/NotificationsProvider.tsx
//
// Souscrit a Supabase Realtime sur notifications_log filtre par user_id.
// Chaque INSERT → affiche un bandeau + joue le son. Stack de bandeaux
// si plusieurs notifs arrivent rapprochees.
//
// A monter dans AppShell (englobe toutes les pages connectees).

import { pollWhenVisible } from '@/lib/client/poll'
import { useEffect, useState, useCallback, useRef, createContext, useContext } from 'react'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { playNotificationSound } from '@/lib/notifications/sounds'
import { usePushRegistration } from '@/hooks/usePushRegistration'
import { useClearHandledPushes } from '@/hooks/useClearHandledPushes'
import { useEndFinishedLiveActivities } from '@/hooks/useEndFinishedLiveActivities'
import NotificationBanner from './NotificationBanner'
import BlockingNotificationModal from './BlockingNotificationModal'
import AppelEntrantBandeau from './AppelEntrantBandeau'
import AppelEnCours from './AppelEnCours'
import VetementsSamModal from '@/components/vetements/VetementsSamModal'

interface NotifEvent {
  id:           string
  user_id:      string
  notif_type:   string
  payload:      {
    title:      string
    body:       string
    action_url?: string
    mission_id?: string
    data?:       Record<string, any>
  } | null
  channel:      string
  created_at:   string
  read_at:      string | null
  responded_at: string | null
}

interface NotificationsContextValue {
  dismiss:   (id: string) => void
  markRead:  (id: string) => Promise<void>
  pending:   NotifEvent[]
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null)

export function useNotifications() {
  const ctx = useContext(NotificationsContext)
  if (!ctx) throw new Error('useNotifications doit etre utilise dans NotificationsProvider')
  return ctx
}

export default function NotificationsProvider({
  userId,
  children,
}: {
  userId: string | null
  children: React.ReactNode
}) {
  const [pending, setPending] = useState<NotifEvent[]>([])
  const pendingRef = useRef<NotifEvent[]>([]); pendingRef.current = pending

  // Ids déjà affichés (fermés/lus) — garde-fou local : empêche le poll 15 s ou
  // Realtime de ré-afficher un bandeau déjà traité, même avant que read_at soit
  // committé en base (sinon re-toast en boucle toutes les 15 s pendant 30 min).
  const seen = useRef<Set<string>>(new Set())

  // Register le push natif (no-op si pas dans Capacitor)
  usePushRegistration(userId)
  // Retire de l'écran du téléphone les notifs devenues sans objet (Olivier 04/10/2026)
  useClearHandledPushes(userId)
  useEndFinishedLiveActivities(userId)   // Live Activity des missions terminées (05/10/2026)

  // Marque la notif comme lue en base (idempotent côté API). Utilisé aussi bien
  // à la fermeture (auto-dismiss / ✕) qu'au clic « Voir » : une notif in_app ne
  // sert qu'au toast, une fois affichée elle ne doit plus revenir.
  const persistRead = (id: string) => {
    fetch(`/api/notifications/${id}/read`, { method: 'POST' }).catch(() => {})
  }

  // Question à l'équipe (payload.data.question) : fermer ne « lit » pas — le
  // bandeau revient 10 min plus tard tant qu'il n'y a pas de réponse (Olivier 20/09).
  const QUESTION_SNOOZE_MS = 10 * 60_000
  const dismiss = useCallback((id: string) => {
    const q = pendingRef.current.find(n => n.id === id)?.payload?.data?.question
    seen.current.add(id)
    setPending(prev => prev.filter(n => n.id !== id))
    if (q) { setTimeout(() => seen.current.delete(id), QUESTION_SNOOZE_MS); return }
    persistRead(id)
  }, [])

  const markRead = useCallback(async (id: string) => {
    seen.current.add(id)
    setPending(prev => prev.filter(n => n.id !== id))
    persistRead(id)
  }, [])

  useEffect(() => {
    if (!userId) return

    const sb = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    )

    const handleNewNotif = (row: NotifEvent) => {
      if (row.channel && row.channel !== 'in_app') return
      // Popup bloquant : reste tant qu'il n'y a pas de RÉPONSE (même si « lu »).
      const blocking = !!row.payload?.data?.modal || !!row.payload?.data?.question
      if (blocking ? row.responded_at : row.read_at) return   // déjà traitée en base
      if (seen.current.has(row.id)) return       // déjà affichée/fermée cette session
      let added = false
      setPending(prev => {
        if (prev.some(n => n.id === row.id)) return prev
        added = true
        return [...prev, row]
      })
      if (added) playNotificationSound(row.notif_type)
    }

    const channel = sb
      .channel(`notif-${userId}`)
      .on('postgres_changes', {
        event:  'INSERT',
        schema: 'public',
        table:  'notifications_log',
        filter: `user_id=eq.${userId}`,
      }, (payload) => handleNewNotif(payload.new as NotifEvent))
      .subscribe()

    // Polling fallback 15s : recupere les notifs in_app non lues recentes.
    // Si Realtime fire, l anti-duplicate (par id) evite les doublons. Si
    // Realtime echoue, le toast apparait quand meme en max 15s.
    let cancelled = false
    const pollUnread = async () => {
      try {
        const r = await fetch('/api/notifications/unread')
        if (!r.ok) return
        const j = await r.json()
        if (cancelled) return
        for (const n of (j.notifications || []) as NotifEvent[]) {
          handleNewNotif(n)
        }
        // Popup bloquant répondu AILLEURS (premier qui répond) : il n'est plus
        // dans la liste des non-répondus → on le retire ici aussi. 2026-09-05.
        const stillOpen = new Set(((j.notifications || []) as NotifEvent[]).map(n => n.id))
        setPending(prev => prev.filter(n => !(n.payload?.data?.modal || n.payload?.data?.question) || stillOpen.has(n.id)))
        // Appel entrant pris par quelqu'un d'autre (ou vieux de plus de 30 min) : son grand bandeau se retire ici aussi.
        // Marge de 20 s : un appel tout juste arrivé peut manquer dans un relevé parti avant lui (Olivier 25/11/2026).
        setPending(prev => prev.filter(n => n.notif_type !== 'appel_entrant' || stillOpen.has(n.id) || Date.now() - +new Date(n.created_at) < 20_000))
      } catch {}
    }
    pollUnread()  // tick immediat
    const stopPoll = pollWhenVisible(pollUnread, 15_000, { immediate: false })
    // Tant qu'un popup bloquant est affiché : 4 s (pour le fermer vite quand
    // quelqu'un d'autre a répondu).
    const fastId = setInterval(() => { if (pendingRef.current.some(n => n.payload?.data?.modal || n.notif_type === 'appel_entrant')) pollUnread() }, 4_000)

    return () => {
      clearInterval(fastId)
      cancelled = true
      stopPoll()
      sb.removeChannel(channel)
    }
  }, [userId])

  // Popup bloquant en attente alors que l'onglet n'est pas au premier plan
  // (Jona travaille sur PC, onglet VD Soft parfois derrière autre chose) :
  // titre d'onglet qui clignote + notification système du navigateur (si
  // l'utilisateur l'a autorisée dans Mon Profil), clic = retour sur l'onglet.
  // Olivier 2026-09-07.
  // Alarme NON bloquante (data.non_blocking, ex. levée de saisie à vérifier) : encadré
  // en bas d'écran, « Me rappeler dans 15 min » la cache sur ce poste jusque-là.
  // Olivier 06/10/2026 : un popup bloquant dérange quand on est dans une facture ou un dossier.
  const [, setSnoozeTick] = useState(0)
  useEffect(() => { const t = setInterval(() => setSnoozeTick(x => x + 1), 30_000); return () => clearInterval(t) }, [])
  const snoozedUntil = (id: string) => { try { return Number(window.localStorage.getItem(`vd_snooze_${id}`) || 0) } catch { return 0 } }
  // Le contrôle aléatoire du parc se repousse de 15 min (Olivier 17/11) : il se cache comme une fenêtre non bloquante.
  const reportable = (n: NotifEvent) => !!n.payload?.data?.non_blocking || n.payload?.data?.kind === 'controle_parc'
  const isShown = (n: NotifEvent) => !!n.payload?.data?.modal && !(reportable(n) && snoozedUntil(n.id) > Date.now())
  const unsnooze = (id: string) => { try { window.localStorage.removeItem(`vd_snooze_${id}`) } catch {} setSnoozeTick(x => x + 1) }
  const snooze = (id: string, minutes: number) => { try { window.localStorage.setItem(`vd_snooze_${id}`, String(Date.now() + minutes * 60_000)) } catch {} setSnoozeTick(x => x + 1) }
  const blockingPending = pending.find(isShown)
  const blockingId = blockingPending?.id || null
  const blockingTitle = blockingPending?.payload?.title || ''
  const blockingBody = blockingPending?.payload?.body || ''
  useEffect(() => {
    if (!blockingId || typeof document === 'undefined') return
    const base = document.title
    let on = false
    const blink = setInterval(() => {
      on = !on
      document.title = on ? `🔔 À TRAITER — ${blockingTitle || 'VD Soft'}` : base
    }, 1200)
    let sysNotif: Notification | null = null
    try {
      if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        sysNotif = new Notification(blockingTitle || 'VD Soft — réponse attendue', {
          body: blockingBody || 'Un popup attend ta réponse dans VD Soft.',
          tag: `vd-blocking-${blockingId}`, requireInteraction: true, icon: '/icons/apple-touch-icon.png',
        })
        sysNotif.onclick = () => { try { window.focus() } catch {} sysNotif?.close() }
      }
    } catch { /* navigateur sans Notification API */ }
    return () => { clearInterval(blink); document.title = base; try { sysNotif?.close() } catch {} }
  }, [blockingId, blockingTitle, blockingBody])

  return (
    <NotificationsContext.Provider value={{ dismiss, markRead, pending }}>
      {children}
      {/* Commande vêtements : Sam demande les tailles (module temporaire, 09/10/2026) */}
      <VetementsSamModal />
      {/* Popup BLOQUANT (réponse obligatoire) : un à la fois, au-dessus de tout */}
      {(() => {
        const blocking = pending.find(isShown)
        return blocking ? <BlockingNotificationModal notif={blocking} onDone={() => markRead(blocking.id)} onSnooze={(min: number) => snooze(blocking.id, min)} /> : null
      })()}
      {/* Contrôle du parc repoussé (idée de Jona, Olivier 18/11/2026) : un bandeau en haut pendant les 15 min ; « Reprendre
          maintenant » lance le contrôle (notification sur le téléphone) et rouvre la fenêtre. */}
      {(() => {
        const rep = pending.find(n => n.payload?.data?.kind === 'controle_parc' && n.payload?.data?.modal && snoozedUntil(n.id) > Date.now())
        if (!rep || pending.some(isShown)) return null
        const id = String(rep.payload?.data?.controle_id || '')
        return (
          <div className="fixed top-0 inset-x-0 z-[350] flex justify-center px-4 pt-[max(8px,env(safe-area-inset-top,0px))] pointer-events-none">
            <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl border-2 border-sky-600 bg-sky-50 text-sky-900 shadow-lg px-4 py-2">
              <span className="font-semibold">🔍 Contrôle du parc reporté</span>
              <button type="button" className="min-h-[44px] rounded-xl bg-sky-700 text-white font-bold px-4"
                onClick={async () => {
                  try { await fetch(`/api/parc/controle-aleatoire/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start' }) }) } catch {}
                  unsnooze(rep.id)
                }}>Reprendre maintenant</button>
            </div>
          </div>
        )
      })()}
      {/* Appel entrant d'un service : grand bandeau qui reste jusqu'à ce qu'on le traite (Olivier 25/11/2026) */}
      <AppelEntrantBandeau appels={pending.filter(n => n.notif_type === 'appel_entrant').slice().reverse()} onDone={markRead} />
      <AppelEnCours />
      {/* Stack de bandeaux : top-right, plus recente en haut */}
      {pending.some(n => !n.payload?.data?.modal && n.notif_type !== 'appel_entrant') && (
        <div className="fixed top-4 right-4 z-[300] flex flex-col gap-2 pointer-events-none max-w-sm w-full sm:max-w-md">
          {pending.filter(n => !n.payload?.data?.modal && n.notif_type !== 'appel_entrant').slice(-5).reverse().map(n => (
            <div key={n.id} className="pointer-events-auto">
              <NotificationBanner
                notif={n}
                onDismiss={() => dismiss(n.id)}
                onMarkRead={() => markRead(n.id)}
              />
            </div>
          ))}
        </div>
      )}
    </NotificationsContext.Provider>
  )
}
