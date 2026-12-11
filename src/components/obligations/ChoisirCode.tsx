'use client'
// src/components/obligations/ChoisirCode.tsx
//
// « Choisis ton code de signature » : 4 chiffres saisis deux fois. Utilisé à l'ouverture de l'app quand le
// compte n'a pas de code (Olivier 11/12/2026) et sur la page /definir-code.

import { useEffect, useState } from 'react'
import { KeyRound, Check, ShieldCheck } from 'lucide-react'
import PinInput from '@/components/ui/PinInput'
import { useI18n } from '@/lib/i18n/I18nProvider'

export default function ChoisirCode({ onFini, changer = false }: { onFini?: () => void; changer?: boolean }) {
  const { t } = useI18n()
  const [step, setStep]   = useState<'choose' | 'confirm' | 'done'>('choose')
  const [pin, setPin]     = useState('')
  const [first, setFirst] = useState('')
  const [err, setErr]     = useState('')
  const [busy, setBusy]   = useState(false)

  const recommencer = (msg: string) => { setErr(msg); setStep('choose'); setFirst(''); setPin('') }

  const submit = async (code: string) => {
    setBusy(true); setErr('')
    try {
      const r = await fetch('/api/admin/pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: code }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { recommencer(j.error || t('common.error')); return }
      setStep('done')
    } catch { recommencer(t('obligations.erreur_reseau')) }
    finally { setBusy(false) }
  }

  // Avance dès que 4 chiffres sont saisis.
  useEffect(() => {
    if (pin.length !== 4 || busy) return
    if (step === 'choose') { setFirst(pin); setStep('confirm'); setPin(''); setErr('') }
    else if (step === 'confirm') { if (pin === first) submit(pin); else recommencer(t('obligations.code_differents')) }
  }, [pin]) // eslint-disable-line react-hooks/exhaustive-deps

  const titre = step === 'confirm' ? t('obligations.code_confirme') : changer ? t('obligations.code_changer') : t('obligations.code_titre')

  return (
    <div className="bg-surface border border-default rounded-3xl p-6 text-center">
      <div className="w-[74px] h-[74px] mx-auto rounded-[22px] bg-gradient-to-br from-brand to-brand-hover flex items-center justify-center shadow-lg shadow-brand/25">
        {step === 'done' ? <Check size={34} className="text-white" /> : <KeyRound size={34} className="text-white" />}
      </div>
      {step === 'done' ? (
        <>
          <h1 className="text-xl font-extrabold text-ink mt-4 mb-1.5">{t('obligations.code_pret')}</h1>
          {onFini && (
            <button type="button" onClick={onFini} className="mt-5 w-full min-h-[48px] rounded-2xl bg-brand text-white font-bold">
              {t('obligations.continuer')}
            </button>
          )}
        </>
      ) : (
        <>
          <h1 className="text-xl font-extrabold text-ink mt-4 mb-1">{titre}</h1>
          <p className="text-ink-secondary text-sm mb-1">{t('obligations.code_sous')}</p>
          <p className="text-ink-muted text-xs mb-5 inline-flex items-center gap-1"><ShieldCheck size={13} /> {t('obligations.code_partage')}</p>
          <PinInput value={pin} onChange={v => { setPin(v); setErr('') }} autoFocus disabled={busy}
            className="w-full bg-surface-hover border border-strong rounded-2xl px-4 py-3.5 text-ink text-2xl min-h-[56px]" />
          {busy && <p className="text-ink-muted text-xs mt-3">{t('obligations.enregistrement')}</p>}
          {err && <p className="text-red-700 dark:text-red-300 text-sm mt-3">{err}</p>}
          <div className="mt-6 text-left rounded-xl border border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-3.5 py-3">
            <p className="text-amber-800 dark:text-amber-300 text-sm font-semibold mb-1.5">{t('obligations.code_aquoi_titre')}</p>
            <p className="text-ink-secondary text-xs leading-relaxed">{t('obligations.code_aquoi')}</p>
          </div>
        </>
      )}
    </div>
  )
}
