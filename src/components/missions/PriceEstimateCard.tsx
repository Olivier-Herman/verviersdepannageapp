'use client'

import { useEffect, useState } from 'react'

interface PriceEstimate {
  ok:            boolean
  reason?:       string
  /** Un trajet n'est pas encore calculé : le bouton « Calculer » le fera. */
  pending?:      boolean
  source:        string
  mission_type:  string
  forfait:       number | null
  km_charged:    number
  km_inclus:     number
  km_extra:      number
  km_extra_eur:  number
  parc_jours:    number
  parc_eur:      number
  subtotal_eur:  number
  surcharge_pct: number
  surcharge_eur: number
  total_eur:     number
  is_autofac:    boolean
  tariff_id:     string
  tariff_doc_path: string | null
  tariff_doc_name: string | null
  special_tarif?: boolean   // Olivier 2026-06-02 PM : true si special_tarif_htva applique
  guaranteed_eur?:      number   // montant garanti (plafond indicatif)
  guaranteed_exceeded?: boolean  // tarif calculé > garanti
  breakdown:     { label: string; amount: number | null; note?: string }[]
}

interface Props {
  missionId: string
  /** Olivier 2026-06-02 : overrides depuis le form en cours d edition cote
   *  dispatch. Permet de voir le tarif live SANS save + refresh. L API
   *  /api/missions/[id]/price-estimate les recoit en query params. */
  overrides?: {
    source?:                string
    mission_type?:          string
    snc_scenario?:          string | null
    snc_requires_balisage?: boolean
    snc_remorque?:          boolean
    snc_supplements?:       string
    incident_lat?:          number | null
    incident_lng?:          number | null
    destination_lat?:       number | null
    destination_lng?:       number | null
    billed_to_id?:          number | null
    billed_to_name?:        string | null
    special_tarif_htva?:    number | null
    parked_at?:             string | null
    delivering_at?:         string | null
    // Transport / rapatriement (Olivier 21/09/2026) : gabarit + prix/km « autre ».
    transport_vehicle_category?:  string | null
    transport_price_per_km_htva?: number | null
  }
}

const TVA_RATE = 0.21
const fmt = (n: number | null | undefined) => n != null ? `${n.toFixed(2)} €` : '—'
const toTvac = (htva: number) => Math.round(htva * (1 + TVA_RATE) * 100) / 100

export default function PriceEstimateCard({ missionId, overrides }: Props) {
  const [data, setData] = useState<PriceEstimate | null>(null)
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState(false)

  // Serialize overrides en query string (stable, debounced via useEffect dep)
  const qs = (() => {
    if (!overrides) return ''
    const p = new URLSearchParams()
    Object.entries(overrides).forEach(([k, v]) => {
      if (v == null || v === '') return
      if (typeof v === 'boolean') p.set(k, v ? '1' : '0')
      else p.set(k, String(v))
    })
    const s = p.toString()
    return s ? `?${s}` : ''
  })()

  // ── CE QUI EST DÉJÀ FACTURÉ SE VOIT ICI AUSSI ─────────────────────────────
  // « Ils doivent apparaître barrés dans l'aperçu » (Olivier 2026-09-02). Cette
  // carte annonçait le tarif COMPLET, y compris des postes déjà réglés sur une
  // facture partielle — on ne pouvait pas savoir, en la lisant, ce qui restait
  // réellement à facturer. Sur 2GAN408 : prise en charge et kilomètres déjà
  // payés, et affichés comme s'ils étaient dus.
  const [dejaFactures, setDejaFactures] = useState<Set<string>>(new Set())
  const [montantFacture, setMontantFacture] = useState(0)
  useEffect(() => {
    let vivant = true
    fetch(`/api/missions/${missionId}/billed-items`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        if (!vivant) return
        const items: any[] = d?.items || []
        setDejaFactures(new Set(items.map(i => String(i.label || '').trim().toLowerCase()).filter(Boolean)))
        setMontantFacture(items.reduce((t, i) => t + Number(i.amount_htva || 0), 0))
      })
      .catch(() => {})
    return () => { vivant = false }
  }, [missionId])

  /** Un libellé déjà facturé ? On compare sur le début du libellé : le devis
   *  précise parfois une période que l'estimation n'a pas. */
  const estFacture = (label: string) => {
    const l = String(label || '').trim().toLowerCase()
    if (!l) return false
    for (const f of dejaFactures) if (f === l || f.startsWith(l) || l.startsWith(f)) return true
    return false
  }

  // Calcul à la demande (02/10/2026) : ouvrir ou modifier la fiche ne lance
  // plus de calcul d'itinéraire. Le tarif s'affiche si les trajets sont déjà
  // connus ; sinon le bouton « Calculer » fait le calcul, pour CES valeurs-là
  // de la fiche (une adresse modifiée redemande un calcul).
  const [calcFor, setCalcFor] = useState<string | null>(null)
  const calcul = calcFor === qs ? 'oui' : 'memoire'

  useEffect(() => {
    setLoading(true)
    const ctrl = new AbortController()
    const params = new URLSearchParams(qs.replace(/^\?/, ''))
    params.set('calcul', calcul)
    const handler = setTimeout(() => {
      fetch(`/api/missions/${missionId}/price-estimate?${params.toString()}`, { signal: ctrl.signal })
        .then(r => r.json())
        .then(setData)
        .catch(e => { if (e.name !== 'AbortError') setData(null) })
        .finally(() => setLoading(false))
    }, 400)  // debounce : evite de spammer pendant la saisie
    return () => { clearTimeout(handler); ctrl.abort() }
  }, [missionId, qs, calcul])

  if (loading) {
    return (
      <div className="bg-surface border rounded-xl p-4 text-sm text-ink-faint">
        💰 Calcul estimation tarif…
      </div>
    )
  }

  if (data && !data.ok && data.pending) {
    return (
      <div className="bg-surface border rounded-xl p-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="font-semibold flex items-center gap-2">
            💰 <span>Estimation tarif</span>
          </span>
          <button
            type="button"
            onClick={() => setCalcFor(qs)}
            className="min-h-[44px] px-4 rounded-lg bg-brand text-white font-semibold text-sm hover:opacity-90"
          >
            Calculer
          </button>
        </div>
        <p className="text-xs text-ink-faint mt-1">
          Le tarif n’est pas encore calculé pour ce trajet. Il se calcule aussi tout seul au moment de facturer ou de restituer.
        </p>
      </div>
    )
  }

  if (!data || !data.ok) {
    return (
      <div className="bg-surface border rounded-xl p-4 text-sm">
        <div className="flex items-center justify-between">
          <span className="font-semibold flex items-center gap-2">
            💰 <span>Estimation tarif</span>
          </span>
          <span className="text-ink-faint text-xs">Indisponible</span>
        </div>
        <p className="text-xs text-ink-faint mt-1">
          {data?.reason || 'Aucun tarif configuré pour cette mission.'}
          {' '}
          <a href="/admin/tarifs" className="underline text-brand">Configurer →</a>
        </p>
      </div>
    )
  }

  return (
    <div className={`border rounded-xl p-4 text-sm ${
      data.special_tarif
        ? 'bg-amber-50 border-2 border-amber-500 dark:bg-amber-500/10'
        : 'bg-surface border'
    }`}>
      {data.special_tarif && (
        <div className="mb-3 -mt-1 -mx-1 px-3 py-2 bg-amber-100 border-l-4 border-amber-600 rounded-r text-amber-900 dark:bg-amber-500/20 dark:text-amber-100 text-xs font-semibold flex items-center gap-2">
          <span className="text-base">⚡</span>
          <span>Tarif spécial appliqué — calcul automatique ignoré</span>
        </div>
      )}
      <button
        onClick={() => setExpanded(e => !e)}
        className="w-full flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-3">
          <span className="text-xl">{data.special_tarif ? '⚡' : '💰'}</span>
          <div className="text-left">
            <div className={`text-xs uppercase tracking-wider ${data.special_tarif ? 'text-amber-700 dark:text-amber-300 font-semibold' : 'text-ink-faint'}`}>
              {data.special_tarif ? 'Tarif spécial (prix convenu)' : 'Estimation tarif'}
            </div>
            <div className={`text-xl font-display font-bold ${data.special_tarif ? 'text-amber-950 dark:text-ink' : ''}`}>{fmt(data.total_eur)} <span className="text-xs text-ink-faint font-normal">HTVA</span></div>
            <div className="text-xs text-ink-muted">{fmt(toTvac(data.total_eur))} TVAC</div>
            {data.guaranteed_exceeded && data.guaranteed_eur ? (
              <div className="text-[11px] text-amber-700 dark:text-amber-300 font-semibold mt-0.5">⚠ Dépasse le montant garanti ({fmt(data.guaranteed_eur)} HTVA, plafond indicatif)</div>
            ) : data.guaranteed_eur ? (
              <div className="text-[11px] text-ink-faint mt-0.5">Montant garanti (plafond) : {fmt(data.guaranteed_eur)} HTVA</div>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {data.is_autofac && (
            <span className="px-2 py-0.5 bg-amber-500/15 text-amber-500 rounded text-[10px] font-medium uppercase tracking-wider">
              Autofac
            </span>
          )}
          <span className="text-ink-faint text-xs">{expanded ? '▲' : '▼'}</span>
        </div>
      </button>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-surface-hover space-y-3">
          {(() => {
            // Olivier 2026-05-28 : 2 sections distinctes (Depannage / Gardiennage)
            // + sous-totaux + total general. Classification par label (Parc /
            // Gardiennage / SERV-PARC).
            const isGardiennage = (label: string) =>
              /\b(parc|gardiennage|serv-parc)\b/i.test(label)
            // Olivier 2026-06-22 (fix double majoration) : la ligne "Majoration
            // horaire" du breakdown est déjà ré-affichée + recomptée plus bas
            // (bloc explicite + surcharge_eur). On l'exclut ici pour éviter le
            // double comptage (affichage ET sous-total).
            const isSurcharge = (label: string) => /majoration/i.test(label)
            const depannageLines  = data.breakdown.filter(l => !isGardiennage(l.label) && !isSurcharge(l.label))
            const gardiennageLines = data.breakdown.filter(l =>  isGardiennage(l.label))

            // La majoration s applique au depannage (pas au gardiennage)
            const depannageBase = depannageLines.reduce((s, l) => s + (l.amount || 0), 0)
            const depannageSubtotal = depannageBase + (data.surcharge_eur || 0)
            const gardiennageSubtotal = gardiennageLines.reduce((s, l) => s + (l.amount || 0), 0)

            return (
              <>
                {/* SECTION DEPANNAGE */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-base">🚛</span>
                    <span className="text-xs font-bold uppercase tracking-wider text-ink-secondary">Tarif dépannage</span>
                  </div>
                  {depannageLines.length === 0 && (
                    <p className="text-xs text-ink-faint italic">Aucune ligne dépannage</p>
                  )}
                  {depannageLines.map((line, i) => {
                    const paye = estFacture(line.label)
                    return (
                    <div key={i} className={`flex items-baseline justify-between gap-2 text-xs ${paye ? 'opacity-55' : ''}`}
                         title={paye ? 'Déjà facturé — ne sera pas repris' : undefined}>
                      <div className="flex-1">
                        {paye && <span className="text-emerald-600 mr-1">✓</span>}
                        <span className={`text-ink-secondary ${paye ? 'line-through' : ''}`}>{line.label}</span>
                        {line.note && <span className="text-ink-faint ml-2">— {line.note}</span>}
                      </div>
                      <span className={`${paye ? 'line-through text-ink-faint' : (line.amount && line.amount > 0 ? 'font-medium' : 'text-ink-faint')}`}>
                        {line.amount != null ? fmt(line.amount) : '—'}
                      </span>
                    </div>
                  )})}
                  {data.surcharge_pct > 0 && (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-ink-faint">Majoration ({data.surcharge_pct}%)</span>
                      <span className="font-medium">+{fmt(data.surcharge_eur)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-surface-hover">
                    <span className="text-ink-secondary text-xs font-semibold">Sous-total dépannage HT</span>
                    <span className="font-medium text-sm">{fmt(depannageSubtotal)}</span>
                  </div>
                </div>

                {/* SECTION GARDIENNAGE */}
                <div className="space-y-2 pt-2 border-t border-surface-hover">
                  <div className="flex items-center gap-2">
                    <span className="text-base">🅿️</span>
                    <span className="text-xs font-bold uppercase tracking-wider text-ink-secondary">Tarif gardiennage</span>
                  </div>
                  {gardiennageLines.length === 0 && (
                    <p className="text-xs text-ink-faint italic">
                      Pas de gardiennage (véhicule pas en parc ou tarif non configuré)
                    </p>
                  )}
                  {gardiennageLines.map((line, i) => (
                    <div key={i} className="flex items-baseline justify-between gap-2 text-xs">
                      <div className="flex-1">
                        <span className="text-ink-secondary">{line.label}</span>
                        {line.note && <span className="text-ink-faint ml-2">— {line.note}</span>}
                      </div>
                      <span className={line.amount && line.amount > 0 ? 'font-medium' : 'text-ink-faint'}>
                        {line.amount != null ? fmt(line.amount) : '—'}
                      </span>
                    </div>
                  ))}
                  {gardiennageLines.length > 0 && (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-surface-hover">
                      <span className="text-ink-secondary text-xs font-semibold">Sous-total gardiennage HT</span>
                      <span className="font-medium text-sm">{fmt(gardiennageSubtotal)}</span>
                    </div>
                  )}
                </div>

                {/* TOTAL GENERAL */}
                <div className="pt-2 border-t-2 border-ink/20 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">Total général HTVA</span>
                    <span className="font-display font-bold text-base">{fmt(data.total_eur)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-ink-muted">Total TVAC ({Math.round(TVA_RATE * 100)}%)</span>
                    <span className="font-medium text-ink-muted">{fmt(toTvac(data.total_eur))}</span>
                  </div>
                  {montantFacture > 0 && (
                    <div className="mt-2 pt-2 border-t border-surface-hover space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-ink-muted">Déjà facturé</span>
                        <span className="font-medium text-ink-muted">− {fmt(montantFacture)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-sm">Reste à facturer HTVA</span>
                        <span className="font-display font-bold text-base">
                          {fmt(Math.max(0, Math.round((data.total_eur - montantFacture) * 100) / 100))}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-ink-muted">Reste TVAC</span>
                        <span className="font-medium text-ink-muted">
                          {fmt(toTvac(Math.max(0, data.total_eur - montantFacture)))}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )
          })()}

          <div className="text-[10px] text-ink-faint pt-2 border-t border-surface-hover">
            Tarif source {data.source.toUpperCase()} / {data.mission_type}
            {data.tariff_doc_name && (
              <>
                {' '}—{' '}
                <a
                  href={data.tariff_doc_path ? `/api/admin/tarifs/document?path=${encodeURIComponent(data.tariff_doc_path)}` : '#'}
                  target="_blank"
                  rel="noopener"
                  className="underline"
                >
                  {data.tariff_doc_name}
                </a>
              </>
            )}
          </div>
          <p className="text-[10px] text-ink-faint italic">
            ⚠️ Estimation indicative. Le montant facturé final peut différer (négociation, conditions spéciales, etc.).
          </p>
        </div>
      )}
    </div>
  )
}
