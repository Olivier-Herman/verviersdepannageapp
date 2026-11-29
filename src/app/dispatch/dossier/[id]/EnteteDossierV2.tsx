// En-tête du dossier revu (refonte du bureau, Olivier 29/11/2026 — maquette LBVfTqq1NZH3jJXQGMu99c).
// Réservé aux pilotes du drapeau « bureau_v2 » (Olivier Herman, Mobi, Jona). Lecture seule : les actions restent dessous.
import type { EnteteDossierV2 as Donnees } from '@/lib/dossier/entete-v2'

// Caractères de jeu Vice (Anton) sur tout le bureau revu, pas seulement côté chauffeur.
const VICE = { fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }
const fmtQuand = (iso: string) => new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export default function EnteteDossierV2({ d, plaque, vehicule }: { d: Donnees; plaque: string | null; vehicule: string | null }) {
  const retenu = d.etat === 'retenu'
  const fond = !d.auParc ? 'bg-surface border-default' : retenu ? 'bg-red-50 border-red-300' : 'bg-emerald-50 border-emerald-300'
  const titre = !d.auParc ? 'HORS DU PARC' : retenu ? 'RETENU' : 'PEUT SORTIR'
  const couleurTitre = !d.auParc ? 'text-ink-secondary' : retenu ? 'text-red-700' : 'text-emerald-700'
  const tampon: Record<string, string> = {
    assistance: 'border-sky-600 text-sky-700', frais_justice: 'border-violet-600 text-violet-700',
    paye: 'border-emerald-600 text-emerald-700', du: 'border-red-600 text-red-700', rien: 'border-gray-400 text-gray-700',
  }
  return (
    <div className="px-3 lg:px-6 pt-4 space-y-2 min-w-0 max-w-full break-words">
      <div className={`border-2 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto] gap-4 items-start min-w-0 ${fond}`}>
        <div className="min-w-0">
          <p style={VICE} className={`text-4xl tracking-wide leading-none ${couleurTitre}`}>{d.auParc ? (retenu ? '🔒 ' : '🔓 ') : '🚗 '}{titre}</p>
          {(plaque || vehicule) && <p className="text-ink font-semibold mt-1">{plaque && <span className="font-mono">{plaque}</span>}{plaque && vehicule ? ' · ' : ''}{vehicule}</p>}
          {d.auParc && !retenu && <p className="text-sm mt-1 text-emerald-800">{d.raison}</p>}
          {d.auParc && (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Ce qu’il faut pour sortir</p>
              <ul className="mt-1 space-y-1">
                {d.conditions.map(c => (
                  <li key={c.id} className="flex items-start gap-2 text-sm">
                    <span className={`shrink-0 w-5 h-5 rounded-md grid place-items-center text-xs font-bold ${c.ok ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}>{c.ok ? '✓' : '✕'}</span>
                    <span className="text-ink"><b>{c.titre}</b>{c.detail ? <span className="text-ink-secondary"> — {c.detail}</span> : null}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className={`justify-self-start md:justify-self-end border-[3px] rounded-xl px-4 py-2 rotate-[-4deg] text-center max-w-[260px] bg-surface/70 ${tampon[d.paiement.genre]}`}>
          <p style={VICE} className="text-2xl tracking-wider">{d.paiement.titre}</p>
          {d.paiement.montant != null && <p style={VICE} className="text-xl">{d.paiement.montant.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</p>}
          <p className="text-xs text-ink-secondary mt-0.5">{d.paiement.detail}</p>
        </div>
      </div>
      {d.remarques.length > 0 && (
        <div className="border-2 border-orange-400 bg-orange-50 rounded-2xl px-4 py-3">
          <p className="text-orange-800 text-xs font-bold uppercase tracking-wide">⚠ Remarque du bureau</p>
          <ul className="mt-1 space-y-1.5">
            {d.remarques.map((r, i) => (
              <li key={i} className="text-sm text-orange-900">
                <span className="whitespace-pre-line">{r.texte}</span>
                <span className="text-orange-700 text-xs"> — {r.auteur}, {fmtQuand(r.quand)}{r.facturation ? ' · facturation' : ''}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
