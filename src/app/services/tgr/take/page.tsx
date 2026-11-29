'use client'

import { Suspense } from 'react'
import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useRouter }       from 'next/navigation'
import AppShell            from '@/components/layout/AppShell'
import AmbientBackground   from '@/components/AmbientBackground'
import { useT }            from '@/lib/i18n/I18nProvider'

function TGRTakeContent() {
  const { t } = useT()
  const params    = useSearchParams()
  const router    = useRouter()
  const missionId = params.get('missionId')
  const token     = params.get('token')
  const [status,  setStatus]  = useState<'confirm' | 'success' | 'taken' | 'error'>('confirm')
  const [message, setMessage] = useState('')
  const [taking,  setTaking]  = useState(false)

  const handleTake = async () => {
    setTaking(true)
    try {
      const res  = await fetch(`/api/tgr/${missionId}/take`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ token }),
      })
      const data = await res.json()
      if (data.alreadyTaken) { setStatus('taken'); return }
      if (!res.ok) throw new Error(data.error)
      setStatus('success')
      setMessage(data.takenBy)
    } catch (err: unknown) {
      setStatus('error')
      setMessage(err instanceof Error ? err.message : t('tgr.unknown_err'))
    } finally {
      setTaking(false)
    }
  }

  if (!missionId || !token) return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <p className="text-critical">{t('tgr.invalid_link')}</p>
    </div>
  )

  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] p-6 max-w-md mx-auto text-center gap-6">
      {status === 'confirm' && (
        <>
          <div className="text-6xl">🤝</div>
          <div>
            <h2 className="text-ink font-bold text-xl mb-2">{t('tgr.take_q')}</h2>
            <p className="text-ink-secondary text-sm">
              {t('tgr.take_text')}
            </p>
          </div>
          <button onClick={handleTake} disabled={taking}
            className="w-full py-4 bg-success-fill hover:opacity-90 text-white rounded-2xl font-bold text-lg disabled:opacity-50">
            {taking ? t('tgr.in_progress') : t('tgr.take_btn')}
          </button>
          <button onClick={() => router.push('/services/tgr')}
            className="w-full py-3 bg-surface border border text-ink-secondary rounded-xl text-sm">
            {t('tgr.cancel')}
          </button>
        </>
      )}
      {status === 'success' && (
        <>
          <div className="text-7xl">✅</div>
          <div>
            <h2 className="text-ink font-bold text-xl mb-2">{t('tgr.taken_ok')}</h2>
            <p className="text-ink-secondary text-sm">{t('tgr.taken_ok_text')}</p>
          </div>
          <button onClick={() => router.push('/services/tgr')}
            className="w-full py-3 bg-brand text-white rounded-xl font-semibold">
            {t('tgr.back_missions')}
          </button>
        </>
      )}
      {status === 'taken' && (
        <>
          <div className="text-7xl">⚠️</div>
          <div>
            <h2 className="text-ink font-bold text-xl mb-2">{t('tgr.already')}</h2>
            <p className="text-ink-secondary text-sm">{t('tgr.already_text')}</p>
          </div>
          <button onClick={() => router.push('/services/tgr')}
            className="w-full py-3 bg-surface border border text-ink-secondary rounded-xl text-sm">
            {t('tgr.back_short')}
          </button>
        </>
      )}
      {status === 'error' && (
        <>
          <div className="text-7xl">❌</div>
          <p className="text-critical text-sm">{message}</p>
          <button onClick={() => router.push('/services/tgr')}
            className="w-full py-3 bg-surface border border text-ink-secondary rounded-xl text-sm">
            {t('tgr.back_short')}
          </button>
        </>
      )}
    </div>
  )
}

export default function TGRTakePage() {
  const { t } = useT()
  return (
    <AppShell title={t('tgr.take_title_page')}>
      <AmbientBackground>
        <Suspense fallback={
          <div className="flex items-center justify-center min-h-[60vh]">
            <p className="text-ink-muted">{t('tgr.loading')}</p>
          </div>
        }>
          <TGRTakeContent />
        </Suspense>
      </AmbientBackground>
    </AppShell>
  )
}
