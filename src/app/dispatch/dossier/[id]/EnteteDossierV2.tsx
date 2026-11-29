// En-tête du dossier revu (refonte du bureau, Olivier 29/11/2026 — maquette LBVfTqq1NZH3jJXQGMu99c).
// Réservé aux pilotes du drapeau « bureau_v2 » (Olivier Herman, Mobi, Jona). Lecture seule : les actions restent dessous.
//  - bandeau de verdict rouge « RETENU » / vert « PEUT SORTIR » (règle unique), avec le numéro du dossier ;
//  - encadré orange dès qu'une personne du bureau a écrit une remarque ;
//  - à gauche : le véhicule (photo, fiche d'identité) et « ce qu'il faut pour sortir » ;
//  - à droite : le paiement (tampon, montant à encaisser sans le détail des prix).
import { Fragment } from 'react'
import type { EnteteDossierV2 as Donnees } from '@/lib/dossier/entete-v2'

const VICE = { fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }
const fmtQuand = (iso: string) => new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

export default function EnteteDossierV2({ d, plaque, vehicule, reference }: { d: Donnees; plaque: string | null; vehicule: string | null; reference?: string | null }) {
  const retenu = d.etat === 'retenu'
  const verdict = !d.auParc
    ? { titre: 'HORS DU PARC', fond: 'linear-gradient(100deg,#2b2440,#3d3558)', ico: '🚗', texte: 'Le véhicule n’est pas au parc.' }
    : retenu
      ? { titre: 'RETENU', fond: 'linear-gradient(100deg,#8f0f1e,#c0182b)', ico: '🔒', texte: d.raison }
      : { titre: 'PEUT SORTIR', fond: 'linear-gradient(100deg,#0b5a2e,#11793f)', ico: '🔓', texte: d.raison }
  const tampon: Record<string, string> = {
    assistance: 'border-sky-500 text-sky-700 bg-sky-50', frais_justice: 'border-violet-500 text-violet-700 bg-violet-50',
    paye: 'border-emerald-500 text-emerald-700 bg-emerald-50', du: 'border-red-500 text-red-700 bg-red-50', rien: 'border-gray-300 text-gray-700 bg-gray-50',
  }
  return (
    <div className="px-3 lg:px-6 pt-4 space-y-3 min-w-0 max-w-full break-words">
      <div className="rounded-2xl text-white px-4 py-4 lg:px-5 grid grid-cols-[auto_minmax(0,1fr)] md:grid-cols-[auto_minmax(0,1fr)_auto] gap-4 items-center shadow-lg" style={{ background: verdict.fond }}>
        <span className="w-14 h-14 rounded-full bg-white/15 grid place-items-center text-2xl" aria-hidden>{verdict.ico}</span>
        <div className="min-w-0">
          <p className="text-4xl lg:text-5xl leading-none tracking-wide" style={VICE}>{verdict.titre}</p>
          <p className="mt-1 opacity-95">{verdict.texte}</p>
        </div>
        {(reference || plaque) && (
          <div className="col-span-2 md:col-span-1 md:text-right font-mono text-sm opacity-90">
            {reference && <b className="block text-2xl tracking-wide" style={VICE}>{reference}</b>}
            {plaque}{plaque && vehicule ? ' · ' : ''}{vehicule}
          </div>
        )}
      </div>

      {d.remarques.length > 0 && (
        <div className="flex gap-3 items-start rounded-2xl border-2 border-orange-400 bg-orange-50 px-4 py-3">
          <span className="text-2xl" aria-hidden>⚠️</span>
          <div className="min-w-0">
            <b className="block text-orange-700 text-lg tracking-wide" style={VICE}>REMARQUE DU BUREAU</b>
            <ul className="space-y-1.5">
              {d.remarques.map((r, i) => (
                <li key={i} className="text-sm text-orange-900">
                  <span className="whitespace-pre-line">{r.texte}</span>
                  <span className="text-orange-700 text-xs"> — {r.auteur}, {fmtQuand(r.quand)}{r.facturation ? ' · facturation' : ''}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-3">
        <section className="rounded-2xl border bg-surface p-4 min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)] gap-4">
            {d.photos[0]
              ? <a href={d.photos[0]} target="_blank" rel="noopener noreferrer" className="block rounded-xl h-44 sm:h-auto sm:aspect-[4/3] bg-surface-2 bg-cover bg-center relative" style={{ backgroundImage: `url("${d.photos[0]}")` }} aria-label="Ouvrir la photo">
                  <span className="absolute right-2 bottom-2 rounded-lg bg-black/70 text-white text-xs px-2 py-0.5">{d.photos.length} photo{d.photos.length > 1 ? 's' : ''}</span>
                </a>
              : <div className="rounded-xl h-28 sm:h-auto sm:aspect-[4/3] bg-surface-2 grid place-items-center text-4xl text-ink-muted" aria-hidden>🚗</div>}
            <div className="min-w-0">
              <h3 className="text-3xl leading-none tracking-wide text-ink" style={VICE}>{vehicule || 'Véhicule'}</h3>
              {plaque && <span className="inline-block mt-2 font-mono text-sm font-bold border-2 border-gray-900 rounded-md px-1.5 bg-white text-black">{plaque}</span>}
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm mt-3">
                {d.fiche.map(l => <Fragment key={l.libelle}><dt className="text-ink-muted">{l.libelle}</dt><dd className="text-ink font-medium truncate">{l.valeur}</dd></Fragment>)}
              </dl>
              {d.photos.length > 1 && (
                <div className="flex gap-2 mt-3 flex-wrap">
                  {d.photos.slice(1).map(p => <a key={p} href={p} target="_blank" rel="noopener noreferrer" className="w-16 aspect-[4/3] rounded-lg border bg-cover bg-center" style={{ backgroundImage: `url("${p}")` }} aria-label="Ouvrir la photo" />)}
                </div>
              )}
            </div>
          </div>
          {d.auParc && (
            <div className="mt-4">
              <p className="text-lg tracking-wide text-ink mb-2" style={VICE}>CE QU’IL FAUT POUR SORTIR</p>
              <div className="space-y-2">
                {d.conditions.map(c => (
                  <div key={c.id} className={`grid grid-cols-[34px_minmax(0,1fr)] gap-3 items-center rounded-xl border px-3 py-2.5 ${c.ok ? 'bg-surface-2' : 'bg-red-50 border-red-300'}`}>
                    <span className={`w-[34px] h-[34px] rounded-full grid place-items-center text-white font-extrabold ${c.ok ? 'bg-[#11793f]' : 'bg-[#c0182b]'}`}>{c.ok ? '✓' : '✕'}</span>
                    <span className="min-w-0"><b className={`block ${c.ok ? 'text-ink' : 'text-red-900'}`}>{c.titre}</b>{c.detail && <small className={`${c.ok ? 'text-ink-secondary' : 'text-red-800'} text-[13.5px]`}>{c.detail}</small>}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className={`rounded-2xl border-2 p-4 grid grid-cols-[auto_minmax(0,1fr)] gap-4 items-center self-start ${tampon[d.paiement.genre]}`}>
          <span className="border-[3px] rounded-xl px-3 py-1 rotate-[-5deg] text-center text-2xl leading-tight tracking-wider" style={VICE}>{d.paiement.titre}</span>
          <div className="min-w-0">
            {d.paiement.montant != null && <p className="text-3xl leading-none" style={VICE}>{d.paiement.montant.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</p>}
            <p className="text-sm text-ink-secondary mt-1">{d.paiement.detail}</p>
          </div>
        </section>
      </div>
    </div>
  )
}
