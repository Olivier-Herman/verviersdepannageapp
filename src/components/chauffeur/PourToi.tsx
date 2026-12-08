'use client'
// Encadré « Pour toi » en haut de la fiche chauffeur (Olivier 29/11/2026) : tout ce qui est écrit POUR le chauffeur
// reste visible pendant toute la mission, pas seulement en fenêtre à l'acceptation.
// Contenu : instructions du dispatch (lues ou non) et remarques envoyées par l'assistance.
// Jamais les remarques internes du bureau (Olivier 29/11/2026). Le message du chauffeur précédent garde son grand
// bandeau existant en haut de la fiche.
import { useEffect, useState } from 'react'
import { useT } from '@/lib/i18n/I18nProvider'

type Instr = { id: string; text: string; created_at: string; acknowledged_at: string | null }

export default function PourToi({ missionId, remarqueAssistance, className = '' }: { missionId: string; remarqueAssistance?: string | null; className?: string }) {
  const { t } = useT()
  const [instr, setInstr] = useState<Instr[]>([])
  useEffect(() => {
    let fini = false
    fetch(`/api/missions/${missionId}/driver-instructions`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (!fini && j?.ok) setInstr(j.instructions || []) })
      .catch(() => {})
    return () => { fini = true }
  }, [missionId])
  const rem = String(remarqueAssistance || '').trim()
  if (!instr.length && !rem) return null
  return (
    <section className={`rounded-2xl border-2 border-warning-fill/60 bg-warning-soft px-4 py-3 space-y-2.5 ${className}`}>
      <h2 className="font-vice text-lg tracking-wide text-warning flex items-center gap-2">📝 {t('fiche_v2.for_you')}</h2>
      {instr.map(i => (
        <div key={i.id} className="flex gap-2.5 items-start">
          <span className={`mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${i.acknowledged_at ? 'bg-surface text-ink-muted' : 'bg-warning-fill text-white'}`}>
            {i.acknowledged_at ? t('fiche_v2.read') : t('fiche_v2.new')}
          </span>
          <div className="min-w-0">
            <p className="text-ink text-[15px] font-semibold whitespace-pre-wrap leading-snug">{i.text}</p>
            <p className="text-ink-muted text-[11px]">{t('fiche_v2.from_dispatch')}</p>
          </div>
        </div>
      ))}
      {rem && (
        <div className="min-w-0">
          <p className="text-ink text-[15px] whitespace-pre-wrap leading-snug">{rem}</p>
          <p className="text-ink-muted text-[11px]">{t('fiche_v2.from_assistance')}</p>
        </div>
      )}
    </section>
  )
}
