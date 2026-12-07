// Bandeau « Abandon / Épave · CPR ou Axel » (Olivier 07/12/2026) : juste sous le bandeau principal du dossier, qui reste
// intact. Vert sombre une fois le choix fait, orange tant qu'Axel (ou Momo) n'a pas choisi, gris pour un ancien abandon.
import type { MentionEpave } from '@/lib/epaves/mention'

const VICE = { fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }
const jour = (iso: string) => new Date(iso).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric' })
const heure = (iso: string) => new Date(iso).toLocaleTimeString('fr-BE', { timeZone: 'Europe/Brussels', hour: '2-digit', minute: '2-digit' }).replace(':', ' h ')

export default function BandeauEpave({ m }: { m: MentionEpave }) {
  const genre = m.genre === 'abandon' ? 'ABANDON' : 'ÉPAVE'
  const titre = m.libelleChoix ? `${genre} · ${m.libelleChoix.toUpperCase()}` : m.enAttente ? `${genre} · EN ATTENTE DE DÉCISION CPR / AXEL` : genre
  const fond = m.choix ? 'linear-gradient(100deg,#0b4a2e,#11663f)' : m.enAttente ? 'linear-gradient(100deg,#9a4a00,#c26200)' : 'linear-gradient(100deg,#3a3a44,#4a4a56)'
  const details = [
    m.genre === 'abandon' && (m.abandonNom || m.abandonAt) ? `signé${m.abandonNom ? ` par ${m.abandonNom}` : ''}${m.abandonAt ? ` le ${jour(m.abandonAt)}` : ''}` : null,
    m.genre === 'epave' && m.demandeAt ? `mis en épave le ${jour(m.demandeAt)}` : null,
    m.choix && m.decisionAt ? `choisi${m.decisionPar ? ` par ${m.decisionPar}` : ''} le ${jour(m.decisionAt)} à ${heure(m.decisionAt)}` : null,
    m.enAttente && m.demandeAt ? `demande envoyée le ${jour(m.demandeAt)} à ${heure(m.demandeAt)}` : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className="rounded-2xl text-white px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 shadow" style={{ background: fond }}>
      <span className="text-xl" aria-hidden>♻️</span>
      <b className="text-2xl leading-none tracking-wide" style={VICE}>{titre}</b>
      {details && <span className="text-sm opacity-95 min-w-0">{details}</span>}
      {m.enAttente && (
        <a href={`/dispatch/epaves/${m.missionId}`} className="ml-auto inline-flex items-center min-h-[44px] rounded-xl bg-white/20 hover:bg-white/30 px-3 text-sm font-semibold">Voir la demande →</a>
      )}
    </div>
  )
}
