'use client'

import { useState, useEffect, useRef } from 'react'
import { useSession } from 'next-auth/react'
import { signOutCascade as signOut } from '@/lib/auth-signout'
import AppShell      from '@/components/layout/AppShell'
import NavOrderEditor from '@/components/profil/NavOrderEditor'
import AuthProvidersSection from '@/components/profile/AuthProvidersSection'
import TelegramLinkCard from '@/components/profile/TelegramLinkCard'
import SamConversations from '@/components/sam/SamConversations'
import { LanguageSelector } from '@/components/profile/LanguageSelector'
import { filterNavItems } from '@/components/layout/nav-items'
import PinInput from '@/components/ui/PinInput'
import { useT } from '@/lib/i18n/I18nProvider'

// ── Types documents ────────────────────────────────────────
const DOC_TYPES = [
  { value: 'id_card',         label: 'profil.doc_id_card',         icon: '🪪' },
  { value: 'driving_license', label: 'profil.doc_driving_license', icon: '🚗' },
  { value: 'driver_card',     label: 'profil.doc_driver_card',     icon: '💳' },
  { value: 'medical',         label: 'profil.doc_medical',         icon: '🏥' },
]

interface DriverDocument {
  id:         string
  doc_type:   string
  expires_at: string
  file_url:   string
  notes?:     string
  updated_at: string
}

function daysUntilExpiry(expiresAt: string): number {
  const exp = new Date(expiresAt); const now = new Date()
  exp.setHours(0,0,0,0); now.setHours(0,0,0,0)
  return Math.ceil((exp.getTime() - now.getTime()) / 86400000)
}

function expiryStatus(days: number) {
  if (days < 0)    return { color: 'text-critical', bg: 'bg-critical-soft border-critical', label: 'profil.exp_expired'   }
  if (days <= 30)  return { color: 'text-critical', bg: 'bg-critical-soft border-critical', label: 'profil.exp_1m' }
  if (days <= 90)  return { color: 'text-alert',    bg: 'bg-alert-soft border-alert',       label: 'profil.exp_3m' }
  if (days <= 180) return { color: 'text-warning',  bg: 'bg-warning-soft border-warning',   label: 'profil.exp_6m' }
  return              { color: 'text-success', bg: 'bg-success-soft border-success',   label: 'profil.exp_valid'   }
}

export default function ProfileClient({ user }: { user: any }) {
  const { t } = useT()
  const userRole    = user?.role ?? 'driver'
  const userName    = user?.name ?? ''
  const userModules = (user?.modules ?? []) as string[]
  const [navApp,        setNavApp]        = useState<'gmaps' | 'waze' | 'apple'>((user?.nav_app as any) || 'gmaps')
  const [navAppLoading, setNavAppLoading] = useState(false)
  const { data: session } = useSession()
  const userNavOrder = (session?.user as any)?.navOrder as string[] | null | undefined
  const visibleNav = filterNavItems({ userModules, userRole, userNavOrder, userRoles: (session?.user as any)?.roles })

  // ── PIN ──────────────────────────────────────────────────
  const [pin1,       setPin1]       = useState('')
  const [pin2,       setPin2]       = useState('')
  const [pinLoading, setPinLoading] = useState(false)
  const [pinSuccess, setPinSuccess] = useState('')
  const [pinError,   setPinError]   = useState('')
  const hasPin = !!user?.verify_pin_hash

  // ── Push ─────────────────────────────────────────────────
  const [pushSupported,  setPushSupported]  = useState(false)
  const [pushSubscribed, setPushSubscribed] = useState(false)
  const [pushLoading,    setPushLoading]    = useState(false)
  const [pushStatus,     setPushStatus]     = useState('')

  // ── Preferences notif (categories) ───────────────────────
  const [notifPrefs, setNotifPrefs]         = useState<Record<string, boolean>>({})
  const [notifProfile, setNotifProfile]     = useState<{ isDispatcher: boolean; isDriver: boolean; isFinance: boolean } | null>(null)
  const [notifPrefsLoading, setNotifPrefsLoading] = useState(true)
  const [notifSavingKey, setNotifSavingKey] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/users/me/notif-preferences')
      .then(r => r.json())
      .then(j => {
        if (j.ok) {
          setNotifPrefs(j.preferences || {})
          setNotifProfile(j.profile || null)
        }
      })
      .catch(() => {})
      .finally(() => setNotifPrefsLoading(false))
  }, [])

  async function toggleNotifPref(key: string) {
    const newVal = notifPrefs[key] === false ? true : false  // default true, on toggle vers false
    // En realite : default = true (absent → active). Donc :
    //   absent ou true → on met false
    //   false         → on met true
    setNotifSavingKey(key)
    setNotifPrefs(p => ({ ...p, [key]: newVal }))
    try {
      const res = await fetch('/api/users/me/notif-preferences', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ [key]: newVal }),
      })
      const j = await res.json()
      if (!res.ok) {
        // rollback
        setNotifPrefs(p => ({ ...p, [key]: !newVal }))
        alert(j.error || t('profil.err_save'))
      } else {
        setNotifPrefs(j.preferences || {})
      }
    } finally {
      setNotifSavingKey(null)
    }
  }

  // ── Mode audio (assistance lecture) ──────────────────────
  const [audioMode,        setAudioMode]        = useState<boolean>(!!user?.audio_mode)
  const [audioModeLoading, setAudioModeLoading] = useState(false)

  async function toggleAudioMode() {
    const newVal = !audioMode
    setAudioModeLoading(true)
    setAudioMode(newVal)
    try {
      const res = await fetch('/api/users/me/audio-mode', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ audio_mode: newVal }),
      })
      const j = await res.json()
      if (!res.ok) {
        setAudioMode(!newVal)
        alert(j.error || t('profil.err_save'))
      }
    } catch (e: any) {
      setAudioMode(!newVal)
      alert(e.message || t('profil.err_save'))
    } finally {
      setAudioModeLoading(false)
    }
  }

  // ── Documents ────────────────────────────────────────────
  const [documents,   setDocuments]   = useState<DriverDocument[]>([])
  const [docsLoading, setDocsLoading] = useState(true)
  const [editDoc,     setEditDoc]     = useState<string | null>(null)
  const [viewDoc,     setViewDoc]     = useState<DriverDocument | null>(null)
  const [uploading,   setUploading]   = useState(false)
  const [docError,    setDocError]    = useState<string | null>(null)
  const [docSuccess,  setDocSuccess]  = useState<string | null>(null)
  const [formExpiry,  setFormExpiry]  = useState('')
  const [formNotes,   setFormNotes]   = useState('')
  const [formFile,    setFormFile]    = useState<File | null>(null)
  const [formPreview, setFormPreview] = useState<string | null>(null)
  const fileRef   = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)

  // ── Init push ────────────────────────────────────────────
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return
    setPushSupported(true)
    navigator.serviceWorker.getRegistrations().then(regs => {
      const reg = regs.find((r: any) => r.active?.scriptURL?.includes('sw-custom'))
      if (!reg) return Promise.resolve(null)
      return (reg as ServiceWorkerRegistration).pushManager.getSubscription()
    }).then(sub => {
      setPushSubscribed(!!sub)
    }).catch(() => {
      fetch('/api/push').then(r => r.json()).then(d => setPushSubscribed(d.subscribed ?? false))
    })
  }, [])

  // ── Init documents ───────────────────────────────────────
  const loadDocuments = () => {
    setDocsLoading(true)
    fetch('/api/documents')
      .then(r => r.json())
      .then(data => { setDocuments(data || []); setDocsLoading(false) })
  }
  useEffect(() => { loadDocuments() }, [])

  const getDoc = (type: string) => documents.find(d => d.doc_type === type)

  const openEdit = (type: string) => {
    const existing = getDoc(type)
    setFormExpiry(normalizeDate(existing?.expires_at ?? ''))
    setFormNotes(existing?.notes ?? '')
    setFormFile(null); setFormPreview(null); setDocError(null)
    setEditDoc(type)
  }

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setFormFile(file)
    setFormPreview(URL.createObjectURL(file))
  }

  const uploadFile = async (file: File, docType: string): Promise<string> => {
    const jpegBase64 = await new Promise<string>((resolve, reject) => {
      const img = new window.Image()
      const url = URL.createObjectURL(file)
      img.onload = () => {
        URL.revokeObjectURL(url)
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight
        canvas.getContext('2d')!.drawImage(img, 0, 0)
        resolve(canvas.toDataURL('image/jpeg', 0.88).split(',')[1])
      }
      img.onerror = () => {
        URL.revokeObjectURL(url)
        const reader = new FileReader()
        reader.onload  = () => resolve((reader.result as string).split(',')[1])
        reader.onerror = reject
        reader.readAsDataURL(file)
      }
      img.src = url
    })
    const res  = await fetch(`/api/documents/upload?docType=${docType}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64: jpegBase64, mimeType: 'image/jpeg', filename: 'doc.jpg' }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error ?? t('profil.err_upload'))
    return data.url
  }

  // Normalise n'importe quel format de date vers YYYY-MM-DD
  const normalizeDate = (raw: string): string => {
    if (!raw) return ''
    // Déjà YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
    // ISO avec T (ex: 2027-05-03T00:00:00)
    if (raw.includes('T')) return raw.split('T')[0]
    // Reconstruction manuelle pour formats iOS localisés
    try {
      const d = new Date(raw)
      if (!isNaN(d.getTime())) {
        const y   = d.getFullYear()
        const m   = String(d.getMonth() + 1).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        return `${y}-${m}-${day}`
      }
    } catch {}
    return raw
  }

  const handleSave = async () => {
    if (!editDoc)    return
    if (!formExpiry) { setDocError(t('profil.need_expiry')); return }
    if (!formFile && !getDoc(editDoc)?.file_url) { setDocError(t('profil.need_photo')); return }
    setUploading(true); setDocError(null)
    try {
      let fileUrl = getDoc(editDoc)?.file_url ?? ''
      if (formFile) fileUrl = await uploadFile(formFile, editDoc)
      const res = await fetch('/api/documents', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docType: editDoc, expiresAt: normalizeDate(formExpiry), fileUrl, notes: formNotes || undefined }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      setDocSuccess(t('profil.doc_saved'))
      setEditDoc(null); setFormFile(null); setFormPreview(null); setFormExpiry(''); setFormNotes('')
      loadDocuments()
      setTimeout(() => setDocSuccess(null), 3000)
    } catch (err: unknown) {
      setDocError(err instanceof Error ? err.message : t('profil.err_unknown'))
    } finally {
      setUploading(false)
    }
  }

  // ── Push helpers ─────────────────────────────────────────
  const getSWReg = async (): Promise<ServiceWorkerRegistration> => {
    const regs = await navigator.serviceWorker.getRegistrations()
    let reg = regs.find((r: any) => r.active?.scriptURL?.includes('sw-custom')) as ServiceWorkerRegistration | undefined
    if (!reg) {
      reg = await navigator.serviceWorker.register('/sw-custom.js', { scope: '/' })
      await new Promise<void>((resolve, reject) => {
        if (reg!.active) { resolve(); return }
        const sw = reg!.installing || reg!.waiting
        if (sw) {
          sw.addEventListener('statechange', (e: any) => {
            if (e.target.state === 'activated') resolve()
            if (e.target.state === 'redundant')  reject(new Error('SW redundant'))
          })
        }
        setTimeout(() => reject(new Error('SW activation timeout')), 10000)
      })
    }
    return reg!
  }

  const handlePushToggle = async () => {
    setPushLoading(true); setPushStatus('')
    try {
      if (pushSubscribed) {
        const regs = await navigator.serviceWorker.getRegistrations()
        const reg  = regs.find((r: any) => r.active?.scriptURL?.includes('sw-custom')) as ServiceWorkerRegistration | undefined
        if (reg) {
          const sub = await reg.pushManager.getSubscription()
          if (sub) {
            await sub.unsubscribe()
            await fetch('/api/push', {
              method: 'DELETE', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: sub.endpoint }),
            })
          }
        }
        setPushSubscribed(false); setPushStatus(t('profil.push_off'))
      } else {
        const permission = await Notification.requestPermission()
        if (permission !== 'granted') { setPushStatus(t('profil.push_denied')); return }
        setPushStatus(t('profil.push_sw'))
        const reg = await getSWReg()
        setPushStatus(t('profil.push_sub'))
        const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!
        const padding  = '='.repeat((4 - vapidKey.length % 4) % 4)
        const rawKey   = Uint8Array.from(atob((vapidKey + padding).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: rawKey })
        setPushStatus(t('profil.push_reg'))
        const toBase64 = (buf: ArrayBuffer) => {
          const bytes = new Uint8Array(buf); let str = ''
          bytes.forEach(b => { str += String.fromCharCode(b) })
          return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        }
        const res = await fetch('/api/push', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: toBase64(sub.getKey('p256dh')!), auth: toBase64(sub.getKey('auth')!) }, userAgent: navigator.userAgent }),
        })
        if (!res.ok) { const e = await res.json(); throw new Error(e.error ?? t('profil.err_server')) }
        setPushSubscribed(true); setPushStatus(t('profil.push_on'))
      }
    } catch (err: unknown) {
      setPushStatus(err instanceof Error ? err.message : t('profil.err_unknown'))
    } finally {
      setPushLoading(false)
    }
  }

  const handleSetPin = async () => {
    if (!pin1 || !/^\d{4}$/.test(pin1)) { setPinError(t('profil.pin_4')); return }
    if (pin1 !== pin2) { setPinError(t('profil.pin_mismatch')); return }
    setPinLoading(true); setPinError(''); setPinSuccess('')
    try {
      const res  = await fetch('/api/admin/pin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin1 }),
      })
      const data = await res.json()
      if (!res.ok) { setPinError(data.error); return }
      setPinSuccess(t('profil.pin_ok'))
      setPin1(''); setPin2('')
    } finally {
      setPinLoading(false)
    }
  }

  return (
    <AppShell title={t('profil.title')} userRole={userRole} userName={userName} userModules={userModules}>
      <div className="px-4 lg:px-8 py-6 max-w-lg mx-auto lg:mx-0 flex flex-col gap-4">

        {/* Infos */}
        <div className="bg-surface border border rounded-2xl p-5">
          <div className="w-16 h-16 rounded-full bg-brand flex items-center justify-center text-white text-2xl font-bold mb-4 mx-auto lg:mx-0">
            {user?.name?.[0]?.toUpperCase() || '?'}
          </div>
          <p className="text-ink font-bold text-lg text-center lg:text-left">{user?.name}</p>
          <p className="text-ink-muted text-sm text-center lg:text-left">{user?.email}</p>
          <div className="flex justify-center lg:justify-start mt-2">
            <span className="text-xs bg-brand/20 text-brand px-3 py-1 rounded-full font-medium capitalize">
              {user?.role}
            </span>
          </div>
        </div>

        {/* Méthodes de connexion (multi-provider linking) */}
        <AuthProvidersSection />

        {/* Aide de Sam sur Telegram (Olivier 03/10/2026) : chauffeurs. */}
        {(user?.role === 'driver' || (Array.isArray(user?.roles) && user.roles.includes('driver')))
          ? <TelegramLinkCard />
          : (user?.role === 'superadmin' || (Array.isArray(user?.roles) && user.roles.includes('superadmin'))) && <TelegramLinkCard bureau />}
        {/* Onglet « Aide » : mes échanges avec Sam / Sonic (Olivier 03/10/2026). */}
        {(user?.role === 'driver' || (Array.isArray(user?.roles) && user.roles.includes('driver'))) && <SamConversations mine />}

        {/* Personnalisation menu (drag & drop) */}
        {visibleNav.length > 1 && (
          <div className="bg-surface border rounded-2xl p-5">
            <h2 className="text-ink font-bold mb-1">{t('profil.menu_order')}</h2>
            <NavOrderEditor
              initialItems={visibleNav}
              hasCustomOrder={Array.isArray(userNavOrder) && userNavOrder.length > 0}
            />
          </div>
        )}

        {/* App de navigation préférée */}
        <div className="bg-surface border rounded-2xl p-5">
          <h2 className="text-ink font-bold mb-1">{t('profil.nav_title')}</h2>
          <p className="text-ink-muted text-xs mb-3">
            {t('profil.nav_text')}
          </p>
          <div className="grid grid-cols-3 gap-2">
            {([['gmaps', '🗺️', 'Google Maps'], ['waze', '🧭', 'Waze'], ['apple', '📍', t('profil.nav_maps')]] as const).map(([id, ic, lb]) => {
              const active = navApp === id
              return (
                <button
                  key={id}
                  type="button"
                  disabled={navAppLoading}
                  onClick={async () => {
                    if (id === navApp) return
                    setNavAppLoading(true)
                    const prev = navApp
                    setNavApp(id)
                    try {
                      const r = await fetch('/api/users/nav-preference', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ nav_app: id }),
                      })
                      if (!r.ok) setNavApp(prev)
                    } catch { setNavApp(prev) }
                    finally { setNavAppLoading(false) }
                  }}
                  className={`flex flex-col items-center gap-1 py-3 rounded-2xl border transition active:scale-95 disabled:opacity-50 ${
                    active
                      ? 'bg-brand-soft border-brand text-brand'
                      : 'bg-surface-2 hover:bg-surface-hover border text-ink'
                  }`}
                >
                  <span className="text-2xl">{ic}</span>
                  <span className="text-xs font-medium">{lb}</span>
                  {active && <span className="text-[10px] uppercase tracking-wider">{t('profil.active')}</span>}
                </button>
              )
            })}
          </div>
        </div>

        {/* PIN */}
        <div id="pin" className="scroll-mt-24">
          <div className="bg-surface border border rounded-2xl p-5">
            <h2 className="text-ink font-bold mb-1">{t('profil.pin_h')}</h2>
            <p className="text-ink-muted text-xs mb-3">
              {hasPin ? t('profil.pin_has')
                      : t('profil.pin_none')}
            </p>
            {/* À quoi sert ce code — explication toujours visible */}
            <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-3">
              <p className="flex items-center gap-2 text-amber-700 dark:text-amber-300 text-sm font-semibold mb-2">
                <span aria-hidden="true">💡</span> {t('profil.pin_why')}
              </p>
              <div className="text-ink-secondary text-xs space-y-2 leading-relaxed">
                <p>{t('profil.pin_why1_a')}<strong className="text-ink">{t('profil.pin_why1_b')}</strong>{t('profil.pin_why1_c')}</p>
                <p>{t('profil.pin_why2_a')}<strong className="text-ink">{t('profil.pin_why2_b')}</strong>{t('profil.pin_why2_c')}<strong className="text-ink">{t('profil.pin_why2_d')}</strong>.</p>
                <p className="text-ink-muted">{t('profil.pin_why3')}</p>
              </div>
            </div>
            {pinSuccess && <div className="bg-green-500/10 border border-green-500/30 text-green-400 text-sm rounded-xl px-4 py-3 mb-4">{pinSuccess}</div>}
            {pinError   && <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3 mb-4">{pinError}</div>}
            <div className="flex flex-col gap-3">
              <div>
                <label className="text-ink-secondary text-xs mb-1.5 block">{hasPin ? t('profil.pin_new') : t('profil.pin_label')}</label>
                <PinInput value={pin1} onChange={v => { setPin1(v); setPinError('') }} className="w-full bg-surface border border-strong rounded-xl px-4 py-3 text-ink text-2xl" />
              </div>
              <div>
                <label className="text-ink-secondary text-xs mb-1.5 block">{t('profil.pin_confirm')}</label>
                <PinInput value={pin2} onChange={v => { setPin2(v); setPinError('') }} className="w-full bg-surface border border-strong rounded-xl px-4 py-3 text-ink text-2xl" />
              </div>
              <button onClick={handleSetPin} disabled={pinLoading || pin1.length !== 4 || pin2.length !== 4}
                className="w-full bg-brand text-white font-bold rounded-xl py-3 disabled:opacity-40 transition-all">
                {pinLoading ? '…' : hasPin ? t('profil.pin_change') : t('profil.pin_set')}
              </button>
            </div>
          </div>
        </div>

        {/* Push */}
        {pushSupported && (
          <div className="bg-surface border border rounded-2xl p-5">
            <h2 className="text-ink font-bold mb-1">{t('profil.push_h')}</h2>
            <p className="text-ink-muted text-xs mb-4">
              {t('profil.push_text')}
            </p>
            {pushStatus && <p className="text-ink-secondary text-xs mb-3">{pushStatus}</p>}
            <button onClick={handlePushToggle} disabled={pushLoading}
              className={`w-full py-3 rounded-xl font-bold text-sm transition-all disabled:opacity-50 ${
                pushSubscribed ? 'bg-surface-hover text-ink-secondary hover:bg-surface-2' : 'bg-brand text-white hover:bg-brand-hover'
              }`}>
              {pushLoading ? t('profil.busy') : pushSubscribed ? t('profil.push_disable') : t('profil.push_enable')}
            </button>
          </div>
        )}

        {/* Preferences notification — toggles par role (Olivier 2026-06-02).
            Un user multi-roles peut couper d un coup toutes les notifs d un
            role quand il bosse dans un autre. Le systeme est concu pour que
            les notifs internes a un role soient toujours utiles, pas de
            granularite par categorie. */}
        <div className="bg-surface border rounded-2xl p-5">
          <h2 className="text-ink font-bold mb-1">{t('profil.np_h')}</h2>
          <p className="text-ink-muted text-xs mb-4">
            {t('profil.np_text')}
          </p>
          {notifPrefsLoading ? (
            <p className="text-ink-faint text-sm italic">{t('profil.loading')}</p>
          ) : (
            <div className="space-y-2">
              {notifProfile?.isDriver && (
                <NotifToggle
                  label={t('profil.np_driver')}
                  description={t('profil.np_driver_d')}
                  enabled={notifPrefs.role_driver !== false}
                  saving={notifSavingKey === 'role_driver'}
                  onToggle={() => toggleNotifPref('role_driver')}
                />
              )}
              {notifProfile?.isDispatcher && (
                <NotifToggle
                  label={t('profil.np_disp')}
                  description={t('profil.np_disp_d')}
                  enabled={notifPrefs.role_dispatcher !== false}
                  saving={notifSavingKey === 'role_dispatcher'}
                  onToggle={() => toggleNotifPref('role_dispatcher')}
                />
              )}
              {/* Olivier 2026-06-02 : les notifs finance (transferts de caisse)
                  sont essentielles, pas de toggle pour les desactiver. */}
              <div className="bg-success-soft border border-success/30 rounded-xl px-4 py-3 text-xs text-success">
                💵 <strong>{t('profil.np_fin_a')}</strong>{t('profil.np_fin_b')}
              </div>
            </div>
          )}
        </div>

        {/* Helper component pour les toggles notif */}
        {/* (defini en local ci-dessous, hors render) */}

        {/* Mode audio — assistance lecture (long-press sur tout texte) */}
        <div className="bg-surface border rounded-2xl p-5">
          <h2 className="text-ink font-bold mb-1">{t('profil.audio_h')}</h2>
          <p className="text-ink-muted text-xs mb-4">
            {t('profil.audio_text')}
          </p>
          <button
            type="button"
            onClick={toggleAudioMode}
            disabled={audioModeLoading}
            className={`w-full py-3 rounded-xl font-bold text-sm transition-all disabled:opacity-50 ${
              audioMode ? 'bg-blue-600 text-white hover:bg-blue-700' : 'bg-surface-hover text-ink-secondary hover:bg-surface-2'
            }`}
          >
            {audioModeLoading
              ? t('profil.busy')
              : audioMode
                ? t('profil.audio_on')
                : t('profil.audio_enable')}
          </button>
          {audioMode && (
            <ul className="text-ink-muted text-xs mt-3 space-y-1 list-disc pl-4">
              <li>{t('profil.audio_1')}</li>
              <li>{t('profil.audio_2')}</li>
              <li>{t('profil.audio_3')}</li>
            </ul>
          )}
        </div>

        {/* Langue d affichage (i18n) */}
        <div className="bg-surface border rounded-2xl p-5">
          <h2 className="text-ink font-bold mb-1">{t('profil.lang_h')}</h2>
          <p className="text-ink-muted text-xs mb-4">
            {t('profil.lang_text')}
          </p>
          <LanguageSelector />
        </div>

        {/* Documents */}
        <div className="bg-surface border border rounded-2xl p-5">
          <h2 className="text-ink font-bold mb-1">{t('profil.docs_h')}</h2>
          <p className="text-ink-muted text-xs mb-4">{t('profil.docs_text')}</p>

          {docSuccess && (
            <div className="bg-green-500/10 border border-green-500/30 text-green-400 rounded-xl px-4 py-3 mb-4 text-sm">
              {docSuccess}
            </div>
          )}

          {docsLoading ? (
            <p className="text-ink-muted text-sm text-center py-4">{t('profil.loading')}</p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {DOC_TYPES.map(dt => {
                const doc  = getDoc(dt.value)
                const days = doc ? daysUntilExpiry(doc.expires_at) : null
                const cfg  = days !== null ? expiryStatus(days) : null

                return (
                  <div key={dt.value}
                    className={`rounded-xl border p-3 flex flex-col gap-2 ${
                      cfg ? cfg.bg : 'bg-surface border'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-lg">{dt.icon}</span>
                      <p className="text-ink text-xs font-semibold leading-tight">{t(dt.label)}</p>
                    </div>

                    {doc ? (
                      <>
                        <p className={`text-xs font-medium ${cfg?.color}`}>
                          {cfg && t(cfg.label)} · {new Date(doc.expires_at).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: '2-digit' })}
                        </p>
                        <div className="flex gap-1.5 mt-auto">
                          <button onClick={() => setViewDoc(doc)}
                            className="flex-1 py-1.5 bg-surface-hover text-ink-secondary rounded-lg text-xs font-medium hover:bg-surface-2 transition-colors">
                            {t('profil.view')}
                          </button>
                          <button onClick={() => openEdit(dt.value)}
                            className="flex-1 py-1.5 bg-brand/20 text-brand rounded-lg text-xs font-medium hover:bg-brand/30 transition-colors">
                            {t('profil.edit')}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="text-ink-faint text-xs">{t('profil.not_saved')}</p>
                        <button onClick={() => openEdit(dt.value)}
                          className="w-full py-1.5 bg-brand text-white rounded-lg text-xs font-semibold hover:bg-brand/90 transition-colors mt-auto">
                          {t('profil.add')}
                        </button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Test Live Activity (superadmin) */}
        {user?.role === 'superadmin' && (
          <a href="/dev/live-activity"
            className="block w-full text-center bg-surface border border-strong text-ink-secondary font-medium rounded-2xl py-4 transition-all">
            🧪 Test Live Activity
          </a>
        )}

        {/* Déconnexion */}
        <button onClick={() => signOut({ callbackUrl: '/login' })}
          className="w-full bg-surface border border-strong text-red-400 font-medium rounded-2xl py-4 transition-all">
          {t('profil.logout')}
        </button>

      </div>

      {/* Modal voir document */}
      {viewDoc && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-2xl max-w-lg w-full p-5 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-ink font-bold">{t(DOC_TYPES.find(d => d.value === viewDoc.doc_type)?.label ?? 'profil.d_alt')}</h2>
              <button onClick={() => setViewDoc(null)} className="text-ink-muted text-2xl">×</button>
            </div>
            <img src={viewDoc.file_url} alt={t('profil.d_alt')} className="w-full rounded-xl border border mb-4 object-contain max-h-96 bg-surface" />
            <div className="space-y-2">
              <div className="flex justify-between py-2 border-b border">
                <span className="text-ink-muted text-sm">{t('profil.d_expiry')}</span>
                <span className="text-ink text-sm">{new Date(viewDoc.expires_at).toLocaleDateString('fr-BE', { day: '2-digit', month: 'long', year: 'numeric' })}</span>
              </div>
              {viewDoc.notes && (
                <div className="flex justify-between py-2 border-b border">
                  <span className="text-ink-muted text-sm">{t('profil.d_notes')}</span>
                  <span className="text-ink text-sm text-right max-w-[60%]">{viewDoc.notes}</span>
                </div>
              )}
              <div className="flex justify-between py-2">
                <span className="text-ink-muted text-sm">{t('profil.d_updated')}</span>
                <span className="text-ink-secondary text-sm">{new Date(viewDoc.updated_at).toLocaleDateString('fr-BE')}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal éditer document */}
      {editDoc && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-end lg:items-center lg:justify-center">
          <div className="bg-surface w-full lg:max-w-lg rounded-t-3xl lg:rounded-2xl p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-ink font-bold text-lg">
                {getDoc(editDoc) ? t('profil.e_edit') : t('profil.e_add')} — {t(DOC_TYPES.find(d => d.value === editDoc)?.label ?? 'profil.d_alt')}
              </h2>
              <button onClick={() => setEditDoc(null)} className="text-ink-muted text-2xl">×</button>
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-ink-secondary mb-2">{t('profil.e_photo')} {!getDoc(editDoc) && '*'}</label>
              {formPreview ? (
                <div className="rounded-xl overflow-hidden border border mb-2">
                  <img src={formPreview} alt={t('profil.e_preview')} className="w-full max-h-48 object-contain bg-surface" />
                </div>
              ) : getDoc(editDoc)?.file_url ? (
                <div className="rounded-xl overflow-hidden border border mb-2">
                  <img src={getDoc(editDoc)!.file_url} alt={t('profil.e_current_alt')} className="w-full max-h-48 object-contain bg-surface" />
                  <p className="text-ink-faint text-xs text-center py-1">{t('profil.e_current_alt')}</p>
                </div>
              ) : null}
              <div className="flex gap-2">
                <button onClick={() => cameraRef.current?.click()} className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium hover:bg-surface-2 transition-colors">{t('profil.e_camera')}</button>
                <button onClick={() => fileRef.current?.click()}   className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl text-sm font-medium hover:bg-surface-2 transition-colors">{t('profil.e_gallery')}</button>
              </div>
              <input ref={cameraRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
              <input ref={fileRef}   type="file" accept="image/*,application/pdf"       className="hidden" onChange={handleFile} />
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-ink-secondary mb-1.5">{t('profil.e_expiry')}</label>
              <input type="date" value={formExpiry} onChange={e => setFormExpiry(normalizeDate(e.target.value))}
                className="w-full bg-surface border border rounded-xl px-4 py-3 text-ink focus:outline-none focus:border-brand" />
            </div>

            <div className="mb-5">
              <label className="block text-sm font-medium text-ink-secondary mb-1.5">{t('profil.e_notes')} <span className="text-ink-faint">{t('profil.optional')}</span></label>
              <input type="text" placeholder={t('profil.e_notes_ph')} value={formNotes} onChange={e => setFormNotes(e.target.value)}
                className="w-full bg-surface border border rounded-xl px-4 py-3 text-ink placeholder:text-ink-faint focus:outline-none focus:border-brand" />
            </div>

            {docError && <div className="bg-red-950/50 border border-red-900 text-red-300 rounded-xl p-3 text-sm mb-4">{docError}</div>}

            <div className="flex gap-2">
              <button onClick={() => setEditDoc(null)} className="flex-1 py-3 bg-surface-hover text-ink-secondary rounded-xl font-medium">{t('profil.cancel')}</button>
              <button onClick={handleSave} disabled={uploading} className="flex-1 py-3 bg-brand text-white rounded-xl font-bold disabled:opacity-50">
                {uploading ? t('profil.saving') : t('profil.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  )
}

function NotifToggle({
  label, description, enabled, saving, onToggle,
}: {
  label:       string
  description: string
  enabled:     boolean
  saving:      boolean
  onToggle:    () => void
}) {
  return (
    <button
      onClick={onToggle}
      disabled={saving}
      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 bg-surface-2 hover:bg-surface-hover border rounded-xl text-left transition disabled:opacity-50"
    >
      <div className="flex-1 min-w-0">
        <div className="text-ink text-sm font-medium">{label}</div>
        <div className="text-ink-faint text-xs">{description}</div>
      </div>
      <div className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${enabled ? 'bg-brand' : 'bg-ink-faint/30'}`}>
        <div className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${enabled ? 'translate-x-5' : ''}`} />
      </div>
    </button>
  )
}
