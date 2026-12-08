// En-tête du dossier revu (refonte du bureau, Olivier 29/11/2026 — maquette LBVfTqq1NZH3jJXQGMu99c).
// Réservé aux pilotes du drapeau « bureau_v2 » (Olivier Herman, Mobi, Jona). Lecture seule : les actions restent dessous.
//  - bandeau de verdict rouge « RETENU » / vert « PEUT SORTIR » (règle unique), avec le numéro du dossier ;
//  - encadré orange dès qu'une personne du bureau a écrit une remarque ;
//  - à gauche : le véhicule (photo, fiche d'identité) et « ce qu'il faut pour sortir » ;
//  - à droite : le paiement (tampon, montant à encaisser sans le détail des prix).
import { Fragment } from 'react'
import { KeyTag } from '@/components/missions/KeyInfoCard'
import { PhotoPrincipale, Vignettes } from './PhotosDossier'
import type { EnteteDossierV2 as Donnees } from '@/lib/dossier/entete-v2'
import type { MentionEpave } from '@/lib/epaves/mention'
import BandeauEpave from './BandeauEpave'

const VICE = { fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }
const fmtQuand = (iso: string) => new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

// Une condition bloquante (rouge) ouvre l'outil qui la règle (Olivier 30/11/2026 : « un onglet bloquant ouvre le module
// pour résorber le problème ») : paiement et déblocage police → la restitution (encaissement, demande de déblocage à un
// responsable) ; levée de saisie → le formulaire de levée du bloc Police et saisie ; contrôle de sortie → son bloc ;
// scénario Siabis → l'intervention concernée, dessous.
const RESOUDRE: Record<string, string> = {
  paiement: 'Encaisser', blocage: 'Demander le déblocage', levee: 'Enregistrer la levée', controle_sortie: 'Voir le contrôle', snc: 'Choisir le scénario',
}
function resoudre(id: string, rootId?: string, responsable?: boolean) {
  // Blocage police : un responsable le lève directement dans le bloc Police (Olivier 01/12/2026 : « juste débloquer après
  // un blocage ») ; les autres demandent le déblocage à la restitution (règle du 28/09/2026).
  if (id === 'blocage' && responsable) {
    const el = document.getElementById('bloc-saisie')
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setTimeout(() => (el?.querySelector('[data-action="lever-blocage"]') as HTMLButtonElement | null)?.click(), 450)
    return
  }
  if ((id === 'paiement' || id === 'blocage') && rootId) { window.location.href = `/restitution/${rootId}`; return }
  const cible = id === 'levee' ? 'bloc-saisie' : id === 'controle_sortie' ? 'bloc-controle' : 'actions-dossier'
  const el = document.getElementById(cible)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  el.animate?.([{ boxShadow: '0 0 0 0 rgba(255,77,94,0)' }, { boxShadow: '0 0 0 4px rgba(255,77,94,.8)' }, { boxShadow: '0 0 0 0 rgba(255,77,94,0)' }], { duration: 1400 })
  if (id === 'levee') setTimeout(() => (el.querySelector('[data-action="levee"]') as HTMLButtonElement | null)?.click(), 450)
}

export default function EnteteDossierV2({ d, plaque, vehicule, reference, commun, rootId, epave }: { d: Donnees; plaque: string | null; vehicule: string | null; reference?: string | null
  rootId?: string
  /** Abandon ou épave : bandeau à part sous le verdict, qui reste intact (Olivier 07/12/2026). */
  epave?: MentionEpave | null
  /** Champs communs modifiables (véhicule, lieu, destination, assisté, relivraison) dans la carte du véhicule (Olivier 29/11). */
  commun?: React.ReactNode }) {
  const retenu = d.etat === 'retenu'
  // Intervention en cours hors du parc : l'étape du chauffeur remplace « HORS DU PARC » (Olivier 03/12/2026). Au parc,
  // le verdict RETENU / PEUT SORTIR garde la main et l'étape (une relivraison qui part) s'ajoute en dessous.
  const ICO_ETAPE: Record<string, string> = { a_attribuer: '📋', attente_paiement: '💶', attribuee: '👤', acceptee: '🤝', en_route: '🚚', sur_place: '📍', charge: '⬆️' }
  const enCours = d.enCours || null
  const verdict = d.sorti
    ? { titre: 'SORTI DU PARC', fond: 'linear-gradient(100deg,#2b2440,#3d3558)', ico: '🚗', texte: d.auParc ? 'Sortie ou restitution faite, mais le véhicule est encore noté au parc : à sortir du parc.' : 'Sortie ou restitution faite.' }
    : !d.auParc && enCours
    ? { titre: enCours.titre, fond: enCours.etape === 'attente_paiement' ? 'linear-gradient(100deg,#9a4a00,#c26200)' : 'linear-gradient(100deg,#0b3d91,#1565c0)', ico: ICO_ETAPE[enCours.etape] || '🚚', texte: enCours.texte }
    : !d.auParc
    ? { titre: 'HORS DU PARC', fond: 'linear-gradient(100deg,#2b2440,#3d3558)', ico: '🚗', texte: 'Le véhicule n’est pas au parc.' }
    : retenu
      ? { titre: 'RETENU', fond: 'linear-gradient(100deg,#8f0f1e,#c0182b)', ico: '🔒', texte: d.raison }
      : { titre: 'PEUT SORTIR', fond: 'linear-gradient(100deg,#0b5a2e,#11793f)', ico: '🔓', texte: d.raison }
  const etapeDessous = d.auParc && !d.sorti && enCours ? `${enCours.titre.charAt(0)}${enCours.titre.slice(1).toLowerCase()} : ${enCours.texte}` : null
  const tampon: Record<string, string> = {
    assistance: 'border-sky-500 text-sky-700 bg-sky-50 dark:bg-sky-500/10 dark:text-sky-300', frais_justice: 'border-violet-500 text-violet-700 bg-violet-50 dark:bg-violet-500/10 dark:text-violet-300',
    parquet: 'border-indigo-500 text-indigo-700 bg-indigo-50 dark:bg-indigo-500/10 dark:text-indigo-300',
    paye: 'border-emerald-500 text-emerald-700 bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-300', du: 'border-red-500 text-red-700 bg-red-50 dark:bg-red-500/10 dark:text-red-300', a_facturer: 'border-amber-500 text-amber-800 bg-amber-50 dark:bg-amber-500/10 dark:text-amber-200', rien: 'border-gray-300 text-gray-700 bg-gray-50 dark:bg-surface-2 dark:text-ink-secondary',
  }
  return (
    <div className="px-3 lg:px-6 pt-4 space-y-3 min-w-0 max-w-full break-words">
      <div className="rounded-2xl text-white px-4 py-4 lg:px-5 grid grid-cols-[auto_minmax(0,1fr)] md:grid-cols-[auto_minmax(0,1fr)_auto] gap-4 items-center shadow-lg" style={{ background: verdict.fond }}>
        <span className="w-14 h-14 rounded-full bg-white/15 grid place-items-center text-2xl" aria-hidden>{verdict.ico}</span>
        <div className="min-w-0">
          <p className="text-4xl lg:text-5xl leading-none tracking-wide" style={VICE}>{verdict.titre}</p>
          <p className="mt-1 opacity-95">{verdict.texte}</p>
          {etapeDessous && <p className="mt-1.5 inline-block rounded-lg bg-white/15 px-2 py-0.5 text-sm font-semibold">🚚 {etapeDessous}</p>}
        </div>
        {(reference || plaque) && (
          <div className="col-span-2 md:col-span-1 md:text-right font-mono text-sm opacity-90">
            {reference && <b className="block text-2xl tracking-wide" style={VICE}>{reference}</b>}
            {plaque}{plaque && vehicule ? ' · ' : ''}{vehicule}
          </div>
        )}
      </div>
      {epave && <BandeauEpave m={epave} />}

      {d.remarques.length > 0 && (
        <div className="flex gap-3 items-start rounded-2xl border-2 border-orange-400 bg-orange-50 dark:bg-orange-500/10 px-4 py-3">
          <span className="text-2xl" aria-hidden>⚠️</span>
          <div className="min-w-0">
            <b className="block text-orange-700 dark:text-orange-300 text-lg tracking-wide" style={VICE}>REMARQUE DU BUREAU</b>
            <ul className="space-y-1.5">
              {d.remarques.map((r, i) => (
                <li key={i} className="text-sm text-orange-900 dark:text-orange-100">
                  <span className="whitespace-pre-line">{r.texte}</span>
                  <span className="text-orange-700 dark:text-orange-300 text-xs"> — {r.auteur}, {fmtQuand(r.quand)}{r.facturation ? ' · facturation' : ''}</span>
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
              ? <PhotoPrincipale photos={d.photos} />
              : <div className="rounded-xl h-28 sm:h-auto sm:aspect-[4/3] bg-surface-2 grid place-items-center text-4xl text-ink-muted" aria-hidden>🚗</div>}
            <div className="min-w-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-3xl leading-none tracking-wide text-ink" style={VICE}>{vehicule || 'Véhicule'}</h3>
                  {plaque && <span className="inline-block mt-2 font-mono text-sm font-bold border-2 border-gray-900 rounded-md px-1.5 bg-white text-black">{plaque}</span>}
                </div>
                {/* Étiquette du parc en haut à droite, repères alignés à droite dessous (Olivier 29/11). */}
                {(d.reperes.zone || d.reperes.policeZone || d.reperes.policier || d.reperes.cle || d.reperes.cleManque || d.reperes.entree) && (
                  <div className="shrink-0 flex flex-col items-end gap-1 text-right">
                    {(d.reperes.zone || d.reperes.cleCode) && <div className="flex items-start gap-2">
                    {d.reperes.cleCode && <KeyTag keyLocation={d.reperes.cleCode.loc} hook={d.reperes.cleCode.hook} />}
                    {d.reperes.zone && (
                      <div className="rounded-xl bg-amber-400 text-gray-900 px-3 py-1 text-center min-w-[64px]">
                        <span className="block text-[10px] font-bold uppercase tracking-wider">Zone</span>
                        <b className="block text-3xl leading-none" style={VICE}>{d.reperes.zone}</b>
                        {d.reperes.place && <span className="block text-[10px] font-semibold">{d.reperes.place}</span>}
                      </div>
                    )}
                    </div>}
                    {d.reperes.policeZone && <span className="text-sm font-semibold text-ink">{d.reperes.policeZone}</span>}
                    {d.reperes.policier && <span className="text-sm text-ink-secondary">👮 {d.reperes.policier}</span>}
                    {d.reperes.entree && <span className="text-xs text-ink-muted">{d.reperes.sortie || d.sorti ? 'entré au parc le' : 'au parc depuis le'} {d.reperes.entree}{d.reperes.nuits != null ? ` · ${d.reperes.nuits} nuit${d.reperes.nuits > 1 ? 's' : ''}` : ''}</span>}
                    {d.reperes.sortie && <span className="text-xs font-semibold text-ink">sorti du parc le {d.reperes.sortie}</span>}
                    {d.reperes.cle && <span className="text-sm font-semibold text-ink">{d.reperes.cle}</span>}
                    {d.reperes.cleManque && <span className="text-sm font-bold rounded-lg px-2 py-0.5 bg-orange-100 text-orange-900 border border-orange-300 dark:bg-orange-500/15 dark:text-orange-100 dark:border-orange-500/40">🔑 Clé non renseignée</span>}
                  </div>
                )}
              </div>
              {commun ? <div className="mt-3 text-sm">{d.fiche.filter(l => l.libelle === 'Source').map(l => <p key={l.libelle} className="text-ink-muted mb-1">Source : <span className="text-ink font-medium">{l.valeur}</span></p>)}{commun}</div> : <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm mt-3">
                {d.fiche.map(l => <Fragment key={l.libelle}><dt className="text-ink-muted">{l.libelle}</dt><dd className="text-ink font-medium truncate">{l.valeur}</dd></Fragment>)}
              </dl>}
              <Vignettes photos={d.photos} />
            </div>
          </div>
        </section>

        <div className="flex flex-col gap-3 min-w-0">
                  <section className={`rounded-2xl border-2 p-4 grid grid-cols-[auto_minmax(0,1fr)] gap-4 items-center ${tampon[d.paiement.genre]}`}>
          <span className="border-[3px] rounded-xl px-3 py-1 rotate-[-5deg] text-center text-2xl leading-tight tracking-wider" style={VICE}>{d.paiement.titre}</span>
          <div className="min-w-0">
            {d.paiement.montant != null && <p className="text-3xl leading-none" style={VICE}>{d.paiement.montant.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</p>}
            <p className="text-sm text-gray-700 dark:text-ink-secondary mt-1">{d.paiement.detail}</p>
          </div>
        </section>
          {d.paiement.assistance && <TuilePriseEnCharge p={d.paiement.assistance} />}
          {(d.factures || []).map(f => <TuileFacture key={f.id} f={f} />)}
          {d.auParc && !d.sorti && (
            <section className="rounded-2xl border bg-surface p-4">
              <p className="text-lg tracking-wide text-ink mb-2" style={VICE}>CE QU’IL FAUT POUR SORTIR</p>
              <div className="space-y-2">
                {d.conditions.map(c => {
                  const contenu = <>
                    <span className={`w-[34px] h-[34px] rounded-full grid place-items-center text-white font-extrabold ${c.ok ? 'bg-[#11793f]' : 'bg-[#c0182b]'}`}>{c.ok ? '✓' : '✕'}</span>
                    <span className="min-w-0"><b className={`block ${c.ok ? 'text-ink' : 'text-red-900 dark:text-red-200'}`}>{c.titre}</b>{c.detail && <small className={`${c.ok ? 'text-ink-secondary' : 'text-red-800 dark:text-red-300'} text-[13.5px]`}>{c.detail}</small>}</span>
                  </>
                  if (c.ok) return <div key={c.id} className="grid grid-cols-[34px_minmax(0,1fr)] gap-3 items-center rounded-xl border px-3 py-2.5 bg-surface-2">{contenu}</div>
                  return (
                    <button key={c.id} type="button" onClick={() => resoudre(c.id, rootId, d.responsable)}
                      className="w-full text-left grid grid-cols-[34px_minmax(0,1fr)_auto] gap-3 items-center rounded-xl border px-3 py-2.5 min-h-[44px] bg-red-50 border-red-300 dark:bg-red-500/10 dark:border-red-500/50 hover:border-red-500 dark:hover:border-red-400 transition-colors">
                      {contenu}
                      <span className="text-sm font-bold rounded-lg px-3 py-1.5 bg-[#c0182b] text-white whitespace-nowrap">{c.id === 'blocage' && d.responsable ? 'Lever le blocage' : RESOUDRE[c.id] || 'Régler'} ›</span>
                    </button>
                  )
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

// Tuile « Facture » sous le paiement (Olivier 30/11/2026 : « une tuile avec le numéro et les lignes de facture »).
const eur2 = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
// Prise en charge par l'assistance (Olivier 01/12/2026, 10225900) : le contrat, ses références, le plafond, et qui paie
// chaque groupe du dossier (A, B, C…). Un dépassement du plafond se voit en rouge.
function TuilePriseEnCharge({ p }: { p: NonNullable<Donnees['paiement']['assistance']> }) {
  return (
    <section className="rounded-2xl border bg-surface p-4 min-w-0">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <p className="text-lg tracking-wide text-ink leading-tight" style={VICE}>PRISE EN CHARGE</p>
          <p className="text-sm text-ink font-semibold mt-0.5">{p.contrat || p.payeur}</p>
          {p.refs.length > 0 && <p className="text-xs text-ink-muted font-mono mt-0.5 break-all">{p.refs.join(' · ')}</p>}
        </div>
        {p.couvert != null && (
          <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${p.couvert ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300'}`}>
            {p.couvert ? 'Couvert' : 'Non couvert'}
          </span>
        )}
      </div>
      {p.parts.length > 0 && (
        <table className="w-full text-sm mt-3">
          <tbody>
            {p.parts.map(x => (
              <tr key={x.libelle + x.qui} className="border-t">
                <td className="py-1.5 pr-2 align-top whitespace-nowrap">
                  {x.lettres.map(l => <span key={l} className="inline-grid place-items-center w-6 h-6 mr-1 rounded-md bg-surface-2 border text-xs font-bold text-ink">{l}</span>)}
                </td>
                <td className="py-1.5 pr-2 min-w-0">
                  <span className="text-ink">{x.libelle}</span>
                  <span className={`block text-xs font-semibold ${x.assistance ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-300'}`}>
                    {x.assistance ? 'Pris en charge par l’assistance' : `À charge de ${x.qui}`}
                  </span>
                </td>
                <td className="py-1.5 text-right tabular-nums text-ink-secondary whitespace-nowrap align-top">{eur2(x.ttc)} <span className="text-[11px]">TVAC</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(p.plafondTtc != null || p.preautoriseTtc != null) && (
        <p className="border-t mt-1 pt-2 text-sm text-ink-secondary">
          {p.plafondTtc != null && <>Plafond <b className="text-ink">{eur2(p.plafondTtc)}</b> TVAC</>}
          {p.plafondTtc != null && p.preautoriseTtc != null && ' · '}
          {p.preautoriseTtc != null && <>pré-autorisé <b className="text-ink">{eur2(p.preautoriseTtc)}</b></>}
        </p>
      )}
      {p.depassement != null && (p.sansAccord ? (
        <p className="mt-2 rounded-xl px-3 py-2 text-sm bg-amber-50 text-amber-900 border border-amber-300 dark:bg-amber-500/10 dark:text-amber-200 dark:border-amber-500/40">
          Estimation au-dessus du plafond de {eur2(p.depassement)} TVAC : on facture quand même à l’assistance, sans demander d’accord.
        </p>
      ) : (
        <p className="mt-2 rounded-xl px-3 py-2 text-sm font-semibold bg-red-50 text-red-800 border border-red-300 dark:bg-red-500/10 dark:text-red-200 dark:border-red-500/40">
          Estimation au-dessus du plafond de {eur2(p.depassement)} TVAC : accord de l’assistance à demander avant de facturer.
        </p>
      ))}
      {p.consignes.filter(c => !/^Plafond /i.test(c)).map((c, i) => <p key={i} className="text-xs text-ink-muted mt-1.5">{c}</p>)}
    </section>
  )
}

function TuileFacture({ f }: { f: Donnees['factures'][number] }) {
  const jour = f.date ? new Date(f.date + 'T12:00:00').toLocaleDateString('fr-BE') : null
  return (
    <section className="rounded-2xl border bg-surface p-4 min-w-0">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <p className="text-lg tracking-wide text-ink leading-tight" style={VICE}>FACTURE <span className="font-mono">{f.numero}</span></p>
          <p className="text-xs text-ink-muted mt-0.5 truncate">{[jour && `du ${jour}`, f.client].filter(Boolean).join(' · ')}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${f.payee ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'}`}>
          {f.payee ? 'Payée' : `Reste ${eur2(f.reste)}`}
        </span>
      </div>
      {f.lignes.length > 0 ? (
        <table className="w-full text-sm mt-3">
          <tbody>
            {f.lignes.map((l, i) => (
              <tr key={i} className="border-t">
                <td className="py-1.5 pr-2 text-ink min-w-0">{l.libelle}{Math.abs(l.qte - 1) > 0.001 && <span className="text-ink-muted"> × {l.qte.toLocaleString('fr-BE')}</span>}</td>
                <td className="py-1.5 text-right tabular-nums text-ink-secondary whitespace-nowrap">{eur2(l.htva)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="text-sm text-ink-muted mt-3">Lignes de la facture illisibles pour l’instant.</p>}
      <div className="border-t mt-1 pt-2 flex items-end justify-between gap-3 flex-wrap">
        <p className="text-sm text-ink-secondary tabular-nums">Total <b className="text-ink">{eur2(f.htva)}</b> HTVA · <b className="text-ink">{eur2(f.total)}</b> TVAC</p>
        {f.url && <a href={f.url} target="_blank" rel="noreferrer" className="min-h-[44px] px-3 rounded-xl border text-sm font-semibold text-ink inline-flex items-center hover:bg-surface-2">Ouvrir dans Odoo</a>}
      </div>
    </section>
  )
}
