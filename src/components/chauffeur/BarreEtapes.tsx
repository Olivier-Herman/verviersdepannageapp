'use client'
// Barre d'étapes de la fiche chauffeur, espace revu (Olivier 29/11/2026, chantier « Vice »).
// Mêmes étapes et même calcul que l'ancienne barre (DriverClient, Stepper) ; en plus : textes traduits,
// étape en cours mise en avant et nommée en clair, couleurs du thème (lisibles en clair comme en Vice).
import { useT } from '@/lib/i18n/I18nProvider'

export function etapeCourante({ status, onSite, loaded, isRem, isRel }: { status: string; onSite: boolean; loaded: boolean; isRem: boolean; isRel?: boolean }): number {
  const done = status === 'completed' || status === 'to_invoice'
  if (isRel) return status === 'assigned' ? 0 : status === 'accepted' ? 1 : (status === 'in_progress' && !loaded) ? 2 : (loaded && !done && status !== 'parked') ? 3 : (done || status === 'parked') ? 4 : 0
  if (isRem) return status === 'assigned' ? 0 : status === 'accepted' ? 1 : (status === 'in_progress' && !onSite) ? 2 : (onSite && !loaded && status !== 'delivering') ? 3 : (status === 'delivering' || (loaded && !done && status !== 'parked')) ? 4 : (done || status === 'parked') ? 5 : 0
  return status === 'assigned' ? 0 : status === 'accepted' ? 1 : (status === 'in_progress' && !onSite) ? 2 : onSite ? 3 : done ? 4 : 0
}

export default function BarreEtapes(p: { status: string; onSite: boolean; loaded: boolean; isRem: boolean; isRel?: boolean }) {
  const { t } = useT()
  const cles = p.isRel
    ? ['accept', 'on_way', 'loaded', 'destination', 'close']
    : p.isRem ? ['accept', 'on_way', 'on_site', 'loaded', 'destination', 'close'] : ['accept', 'on_way', 'on_site', 'close']
  const step = etapeCourante(p)
  const fini = step >= cles.length
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <p className="text-[11px] font-bold uppercase tracking-widest text-ink-muted">
          {t('fiche_v2.step_of', { n: Math.min(step + 1, cles.length), total: cles.length })}
        </p>
        <p className="font-vice text-base tracking-wide text-brand">{fini ? t('fiche_v2.step_done') : t(`fiche_v2.step_${cles[step]}`)}</p>
      </div>
      <div className="flex gap-1" role="list" aria-label={t('fiche_v2.steps_label')}>
        {cles.map((k, i) => (
          <div key={k} role="listitem" className="flex-1 min-w-0" aria-current={i === step ? 'step' : undefined}>
            <div className={`h-2 rounded-full ${i < step ? 'bg-success-fill' : i === step ? 'bg-brand animate-pulse shadow-[0_0_10px_rgb(var(--brand-rgb)/0.6)]' : 'bg-surface-hover'}`} />
            <p className={`mt-1 text-[9.5px] leading-tight text-center truncate ${i === step ? 'text-ink font-bold' : i < step ? 'text-success' : 'text-ink-faint'}`}>{t(`fiche_v2.step_${k}`)}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
