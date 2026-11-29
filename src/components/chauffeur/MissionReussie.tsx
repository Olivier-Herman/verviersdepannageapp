'use client'
// Écran « Mission réussie » après « Terminer », espace chauffeur revu (Olivier 29/11/2026, chantier « Vice »).
// N'affiche que ce qui s'est vraiment passé (lu sur le serveur, /api/missions/[id]/bilan-chauffeur) :
//  - clôture chez l'assistance partie, en cours, ou PAS partie (alors : avertissement clair, le dispatch est prévenu) ;
//  - photos arrivées au bureau, et celles encore gardées dans le téléphone faute de réseau ;
//  - montant encaissé auprès du client (jamais le prix facturé à l'assistance) ;
//  - nombre de missions terminées aujourd'hui (sans classement entre chauffeurs).
// Les compléments de l'ancien écran (photos après paiement, adresse à compléter, retour) sont passés en enfants.
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useT } from '@/lib/i18n/I18nProvider'
import { lister } from '@/lib/photos/attente'

type Bilan = { assistance: 'ok' | 'erreur' | 'attente' | null; assistanceNom: string | null; photos: number; encaisse: number | null; mode: string | null; jour: number }

const euros = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'

export default function MissionReussie({ missionId, client, plaque, children }: { missionId: string; client?: string | null; plaque?: string | null; children?: React.ReactNode }) {
  const { t } = useT()
  const router = useRouter()
  const [b, setB] = useState<Bilan | null>(null)
  const [attente, setAttente] = useState(0)
  useEffect(() => {
    let fini = false
    fetch(`/api/missions/${missionId}/bilan-chauffeur`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null)).then(j => { if (!fini && j) setB(j) }).catch(() => {})
    lister(`mission:${missionId}`).then(l => { if (!fini) setAttente(l.length) }).catch(() => {})
    return () => { fini = true }
  }, [missionId])

  const ligne = (ok: 'ok' | 'ko' | 'wait', texte: string) => (
    <li className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[15px] ${ok === 'ko' ? 'border-critical-fill/60 bg-critical-soft' : ok === 'wait' ? 'border-warning-fill/50 bg-warning-soft' : 'border bg-surface'}`}>
      <span className={`mt-0.5 shrink-0 w-6 h-6 rounded-full grid place-items-center text-sm font-bold ${ok === 'ko' ? 'bg-critical-fill text-white' : ok === 'wait' ? 'bg-warning-fill text-white' : 'bg-success-fill text-white'}`}>{ok === 'ko' ? '!' : ok === 'wait' ? '…' : '✓'}</span>
      <span className="text-ink leading-snug">{texte}</span>
    </li>
  )

  return (
    <div className="relative min-h-screen bg-page flex flex-col items-center px-4 pt-14 pb-[calc(2rem+var(--talkie-space,0px))] gap-5 overflow-hidden">
      {/* Photo d'un plateau Verviers Dépannage chargé (vraie photo retouchée), jour ou heure bleue selon le mode. */}
      <div aria-hidden className="absolute inset-x-0 top-0 h-[62vh] pointer-events-none">
        <img src="/chauffeur/reussie-jour.webp" alt="" className="absolute inset-0 w-full h-full object-cover dark:hidden" />
        <img src="/chauffeur/reussie-nuit.webp" alt="" className="absolute inset-0 w-full h-full object-cover hidden dark:block" />
        <div className="absolute inset-0 bg-gradient-to-b from-white/0 via-white/40 to-[#FAF8F6] dark:hidden" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/0 via-[#0D0716]/55 to-[#0D0716] hidden dark:block" />
      </div>
      {/* Fermer : toujours visible en haut à gauche (à droite, le bouton « Sam » le cachait), même si le bouton du bas est sous le pli (Olivier 29/11/2026). */}
      <button type="button" onClick={() => router.push('/mission')} aria-label={t('fiche_v2.close')}
        className="absolute z-10 left-4 top-[max(1rem,env(safe-area-inset-top))] w-12 h-12 rounded-full bg-surface/90 border shadow-card grid place-items-center text-ink text-2xl leading-none backdrop-blur">✕</button>
      <div className="relative w-full max-w-sm text-center space-y-1 pt-[26vh]">
        <div className="mx-auto w-20 h-20 rounded-full bg-success-soft border-2 border-success-fill grid place-items-center text-4xl shadow-[0_0_30px_rgb(var(--brand-rgb)/0.25)]">🏁</div>
        <p className="text-ink-muted text-sm pt-2">{t('fiche_v2.well_done')}</p>
        <h1 className="font-vice text-[34px] leading-none tracking-wide text-ink">{t('fiche_v2.mission_success')}</h1>
        {(client || plaque) && <p className="text-ink-secondary text-sm">{[client, plaque].filter(Boolean).join(' · ')}</p>}
        {b?.encaisse != null && <p className="font-vice text-3xl text-success pt-1">{euros(b.encaisse)}</p>}
      </div>

      <ul className="relative w-full max-w-sm space-y-2">
        {!b && <li className="text-center text-ink-muted text-sm py-2">{t('fiche_v2.loading')}</li>}
        {b?.assistance === 'ok' && ligne('ok', t('fiche_v2.closure_ok', { a: b.assistanceNom || t('fiche_v2.the_assistance') }))}
        {b?.assistance === 'attente' && ligne('wait', t('fiche_v2.closure_wait', { a: b.assistanceNom || t('fiche_v2.the_assistance') }))}
        {b?.assistance === 'erreur' && ligne('ko', t('fiche_v2.closure_ko', { a: b.assistanceNom || t('fiche_v2.the_assistance') }))}
        {b && b.photos > 0 && ligne('ok', b.photos === 1 ? t('fiche_v2.photos_1') : t('fiche_v2.photos_n', { n: b.photos }))}
        {attente > 0 && ligne('wait', t('fiche_v2.photos_waiting', { n: attente }))}
        {b?.encaisse != null && ligne('ok', t('fiche_v2.collected', { m: euros(b.encaisse) }))}
        {b && b.jour > 0 && ligne('ok', b.jour === 1 ? t('fiche_v2.today_1') : t('fiche_v2.today_n', { n: b.jour }))}
      </ul>

      <div className="relative w-full max-w-sm flex flex-col items-center gap-4">{children}</div>
    </div>
  )
}
