'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import AddressField from '@/components/AddressField'
import { useSourceCatalog, sourceHasTagClient } from '@/lib/missions/source-tags-client'

/**
 * Bouton « 🔁 Relivraison » + modal : adresse de relivraison pré-remplie
 * (modifiable, autocomplete Google) avec 2 actions :
 *   - « Enregistrer les modifications » → PATCH l'adresse uniquement
 *   - « Relivrer maintenant »           → enregistre l'adresse PUIS crée la
 *                                          fiche REL prête à assigner
 * Utilisé sur la fiche dispatch (et alignable avec le module Relivraison).
 */
// Familles de sources lues dans le catalogue (tags « siabis », « rel_reprise », « assistance ») — lot B, 09/09/2026.

export default function RelivraisonModalButton({
  missionId,
  currentAddress = '',
  currentLat = null,
  currentLng = null,
  gmKey,
  onDone,
  saisieWarning = false,
  parentSource = '',
  currentReprise = null,
  currentConsignes = null,
  currentTarifHtva = null,
  compact = false,
}: {
  missionId:      string
  currentAddress?: string
  currentLat?:    number | null
  currentLng?:    number | null
  gmKey:          string
  onDone:         () => void
  /** Véhicule saisi sans levée de saisie confirmée → avertissement. */
  saisieWarning?: boolean
  /** Source de la mission parente (pour la bascule de source REL). */
  parentSource?:  string
  /** Reprise déjà choisie avec l'adresse (Olivier 18/11/2026). */
  currentReprise?: string | null
  /** Instructions et tarif imposé déjà enregistrés avec l'adresse (Olivier 18/11/2026). */
  currentConsignes?: string | null
  currentTarifHtva?: number | null
  /** Vue dossier (audit B7, 08/09/2026) : juste le bouton « Relivrer », l'adresse vit à côté. */
  compact?:       boolean
}) {
  const router = useRouter()
  const ps = (parentSource || '').toLowerCase()
  const catalog = useSourceCatalog()
  const requiresSource = sourceHasTagClient(catalog, ps, 'siabis')       // SIABIS → assistance obligatoire
  const allowsSource   = sourceHasTagClient(catalog, ps, 'rel_reprise')  // affiche le sélecteur
  const [open, setOpen] = useState(false)
  const [addr, setAddr] = useState(currentAddress || '')
  const [lat,  setLat]  = useState<number | null>(currentLat)
  const [lng,  setLng]  = useState<number | null>(currentLng)
  const [busy, setBusy] = useState<'save' | 'relivrer' | null>(null)
  const [err,  setErr]  = useState('')
  const [printing, setPrinting] = useState(false)
  const [printMsg, setPrintMsg] = useState('')
  const [sourceOverride, setSourceOverride] = useState(currentReprise || '')
  // Instructions chauffeur (une par ligne) → pop-up à l'acceptation de la REL.
  const [driverComments, setDriverComments] = useState(currentConsignes || '')
  // Relivraison créée (donc facturable avec le dossier) mais pas à attribuer avant le paiement du client (08/12/2026).
  const [attentePaiement, setAttentePaiement] = useState(false)
  // Tarif imposé sur la relivraison — facultatif. Vide = le calcul habituel
  // s'applique (Olivier 2026-08-31). On stocke en HTVA ; le dispatcher peut
  // saisir l'un ou l'autre, c'est TVAC qu'on annonce le plus souvent au client.
  const [tarif, setTarif]   = useState(currentTarifHtva && Number(currentTarifHtva) > 0 ? String(currentTarifHtva).replace('.', ',') : '')
  const [tarifTvac, setTarifTvac] = useState(false)
  const tarifNum   = Number(String(tarif).replace(',', '.'))
  const htvaImposé = tarif.trim() && tarifNum > 0
    ? Math.round((tarifTvac ? tarifNum / 1.21 : tarifNum) * 100) / 100
    : null
  const [sourcesList, setSourcesList] = useState<Array<{ key: string; label: string }>>([])

  // Charge la liste des assistances pour le sélecteur (sources actives, hors
  // police/siabis/inconnu et hors source parente).
  useEffect(() => {
    if (!open || !allowsSource) return
    fetch('/api/missions/sources')
      .then(r => r.json())
      .then(d => {
        if (!Array.isArray(d?.sources)) return
        // Olivier 23/09/2026 : la reprise peut aussi être un Privé ou un garage
        // (le client ou son garage paie la relivraison). Assistances d'abord,
        // puis Privé, puis les garages.
        const rank = (s: any) => { const k = (s.key || '').toLowerCase(); return Array.isArray(s.tags) && s.tags.includes('assistance') ? 0 : k === 'prive' ? 1 : k === 'garage' ? 2 : 3 }
        setSourcesList(
          d.sources
            .filter((s: any) => { const k = (s.key || '').toLowerCase(); return k && k !== ps && ((Array.isArray(s.tags) && s.tags.includes('assistance')) || k === 'prive' || k.startsWith('garage')) })
            .sort((a: any, b: any) => rank(a) - rank(b) || String(a.label || a.key).localeCompare(String(b.label || b.key)))
            .map((s: any) => ({ key: s.key, label: s.label || s.key })),
        )
      })
      .catch(() => {})
  }, [open, allowsSource, ps])

  async function printLabel() {
    setPrinting(true); setPrintMsg('')
    try {
      const r = await fetch(`/api/missions/${missionId}/reprint-label`, { method: 'POST' })
      const j = await r.json().catch(() => ({}))
      setPrintMsg(r.ok ? '✅ Étiquette envoyée' : (j.error || 'Échec impression'))
    } catch { setPrintMsg('Erreur réseau') }
    finally { setPrinting(false); setTimeout(() => setPrintMsg(''), 4000) }
  }

  function openModal() {
    setAddr(currentAddress || '')
    setLat(currentLat)
    setLng(currentLng)
    setErr('')
    setOpen(true)
  }

  async function saveAddress(): Promise<boolean> {
    const body: any = { redelivery_address: addr.trim() }
    // La reprise choisie est gardée avec l'adresse (Olivier 18/11/2026, 1YAT978).
    if (allowsSource || requiresSource) body.redelivery_source = sourceOverride || null
    body.redelivery_driver_comments = driverComments.trim() || null
    body.redelivery_imposed_htva = htvaImposé
    if (lat != null) body.redelivery_lat = lat
    if (lng != null) body.redelivery_lng = lng
    const res = await fetch(`/api/missions/${missionId}`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    })
    return res.ok
  }

  async function onSaveOnly() {
    if (!addr.trim()) { setErr('Adresse de relivraison requise.'); return }
    setBusy('save'); setErr('')
    try {
      if (!(await saveAddress())) { setErr('Échec de l\'enregistrement.'); return }
      setOpen(false)
      onDone()
    } catch { setErr('Erreur réseau.') }
    finally { setBusy(null) }
  }

  async function onRelivrerNow() {
    if (!addr.trim()) { setErr('Adresse de relivraison requise.'); return }
    // SIABIS : la REL ne peut pas rester SIABIS → l'assistance qui reprend est
    // obligatoire (la REM garde sa source, la REL est facturée à l'assistance).
    if (requiresSource && !sourceOverride) { setErr('Choisis l\'assistance qui reprend la relivraison.'); return }
    if (tarif.trim() && !(Number(tarif.replace(',', '.')) > 0)) { setErr('Tarif invalide — laisse vide pour le calcul automatique.'); return }
    setBusy('relivrer'); setErr('')
    try {
      if (!(await saveAddress())) { setErr('Échec de l\'enregistrement de l\'adresse.'); return }
      const res = await fetch(`/api/missions/${missionId}/relivrer`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          source_override: sourceOverride || null,
          driver_comments: driverComments || undefined,
          imposed_htva:    htvaImposé,
          attente_paiement: attentePaiement || undefined,
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setErr(j.error || 'Création de la relivraison échouée.'); return }
      setOpen(false)
      // « Maintenant » = intention immédiate : on ouvre direct la fiche REL avec
      // le sélecteur de chauffeur (?assign=1) pour assigner dans la foulée,
      // au lieu de rester sur la fiche REM+REL parente.
      if (j.mission_id) {
        // En attente du paiement : rien à attribuer, on ouvre la fiche sans le choix du chauffeur.
        router.push(j.attente_paiement ? `/dispatch/${j.mission_id}` : `/dispatch/${j.mission_id}?assign=1`)
        return   // on garde busy pour éviter un double clic pendant la navigation
      }
      onDone()
    } catch { setErr('Erreur réseau.') }
    finally { setBusy(null) }
  }

  return (
    <>
      {compact ? (
        <button type="button" onClick={openModal} title={currentAddress ? 'Relivrer : assistance qui reprend, instructions, tarif' : 'Adresse de relivraison manquante'}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${currentAddress ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700' : 'bg-surface border-amber-500/50 text-amber-700'}`}>
          🚚 Relivrer
        </button>
      ) : (
      <div className="bg-blue-50 border-2 border-blue-200 rounded-2xl p-4 md-card-enter">
        <button
          type="button"
          onClick={openModal}
          className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-bold transition flex items-center justify-center gap-2"
        >
          🔁 Relivraison
        </button>
        <p className="text-blue-800 text-xs mt-2 text-center">
          {currentAddress
            ? <>📍 {currentAddress}</>
            : <span className="text-amber-600 font-medium">⏳ En attente d&apos;adresse de relivraison</span>}
        </p>
        <button
          type="button"
          onClick={printLabel}
          disabled={printing}
          className="w-full mt-2 py-2 bg-white border border-blue-300 text-blue-700 hover:bg-blue-50 rounded-xl text-xs font-semibold transition disabled:opacity-50"
        >
          {printing ? '⏳ Impression…' : '🖨️ Imprimer l\'étiquette'}
        </button>
        {printMsg && <p className="text-blue-800 text-xs mt-1 text-center">{printMsg}</p>}
      </div>
      )}

      {open && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex items-center justify-center p-4">
          <div className="bg-surface w-full max-w-md rounded-2xl p-5 space-y-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-ink font-bold text-lg">🔁 Relivraison</h3>

            {saisieWarning && (
              <div className="bg-amber-100 border-2 border-amber-400 rounded-xl px-3 py-2.5">
                <p className="text-amber-900 text-sm font-bold">⚠ Véhicule saisi</p>
                <p className="text-amber-800 text-xs mt-0.5">
                  A-t-on bien une <strong>levée de saisie</strong> (documents Parquet/Police) ? Ne pas relivrer sans levée confirmée.
                </p>
              </div>
            )}

            <div>
              <label className="block text-ink-secondary text-xs font-semibold mb-1.5">
                Adresse de relivraison {currentAddress ? '— confirme ou modifie' : '— à saisir'}
              </label>
              <AddressField
                value={addr}
                onChange={setAddr}
                onSelect={(a, la, ln) => { setAddr(a); setLat(la); setLng(ln) }}
                gmKey={gmKey}
                placeholder="Adresse où relivrer le véhicule"
              />
            </div>

            {/* Bascule de source REL : une relivraison ne reste jamais en SIABIS →
                elle est facturée à l'assistance qui reprend. Obligatoire pour SIABIS. */}
            {allowsSource && (
              <div>
                <label className="block text-ink-secondary text-xs font-semibold mb-1.5">
                  Qui reprend la relivraison (assistance, privé ou garage) {requiresSource ? <span className="text-red-500">*</span> : <span className="text-ink-faint font-normal">(optionnel)</span>}
                </label>
                <select
                  value={sourceOverride}
                  onChange={e => setSourceOverride(e.target.value)}
                  className={`w-full px-3 py-2.5 bg-surface border rounded-xl text-sm text-ink ${requiresSource && !sourceOverride ? 'border-red-400' : ''}`}
                >
                  <option value="">{requiresSource ? '— Choisir qui reprend —' : '— Garder la source d\'origine —'}</option>
                  {sourcesList.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
                <p className="text-ink-faint text-xs mt-1">
                  La REM garde sa source d&apos;origine ; seule la relivraison (REL) est facturée à cette assistance.
                </p>
              </div>
            )}

            {/* ── TARIF IMPOSÉ (facultatif) ──────────────────────────────────
                « Pour que quand la fiche se crée, le montant soit déjà imposé.
                Pas en obligatoire. Si pas défini, le calcul normal se fait »
                (Olivier 2026-08-31). Le champ est stocké en HTVA — c'est ce que
                lit la facturation — mais on annonce le plus souvent un TVAC au
                client, donc on laisse choisir et on convertit. */}
            <div>
              <label className="block text-ink-secondary text-xs font-semibold mb-1.5">
                💶 Tarif de la relivraison <span className="text-ink-faint font-normal">(optionnel — vide = calcul automatique)</span>
              </label>
              <div className="flex gap-2">
                <input
                  type="text" inputMode="decimal" value={tarif}
                  onChange={e => setTarif(e.target.value)}
                  placeholder="Ex : 125"
                  className="flex-1 px-3 py-2.5 bg-surface border rounded-xl text-sm text-ink outline-none placeholder:text-ink-faint/50"
                />
                <div className="flex rounded-xl border overflow-hidden">
                  {([false, true] as const).map(t => (
                    <button key={String(t)} type="button" onClick={() => setTarifTvac(t)}
                      className={`px-3 py-2.5 text-sm font-semibold ${tarifTvac === t ? 'bg-blue-600 text-white' : 'bg-surface text-ink-secondary'}`}>
                      {t ? 'TVAC' : 'HTVA'}
                    </button>
                  ))}
                </div>
              </div>
              {htvaImposé != null && (
                <p className="text-ink-faint text-xs mt-1">
                  Enregistré : <b>{htvaImposé.toFixed(2)} € HTVA</b> — soit {(htvaImposé * 1.21).toFixed(2)} € TVAC.
                  Ce montant remplace le calcul pour cette relivraison.
                </p>
              )}
            </div>

            {/* Instructions chauffeur : s'afficheront en pop-up quand le chauffeur
                acceptera la mission REL (une par ligne). Olivier 2026-07-10. */}
            <div>
              <label className="block text-ink-secondary text-xs font-semibold mb-1.5">
                📋 Instructions chauffeur <span className="text-ink-faint font-normal">(optionnel — une par ligne)</span>
              </label>
              <textarea
                value={driverComments}
                onChange={e => setDriverComments(e.target.value)}
                rows={2}
                placeholder="Ex : appeler le client 10 min avant · vérifier immatriculation + VIN"
                className="w-full px-3 py-2.5 bg-surface border rounded-xl text-sm text-ink outline-none resize-none placeholder:text-ink-faint/50"
              />
              <p className="text-ink-faint text-xs mt-1">S&apos;affichera en pop-up à l&apos;acceptation de la relivraison.</p>
            </div>

            {/* Attente du paiement du client (Olivier 08/12/2026) : la relivraison existe et se facture avec le
                dossier, mais ne part pas dans « à attribuer » avant le paiement. */}
            <label className={`flex items-start gap-3 rounded-xl border-2 px-3 py-2.5 cursor-pointer min-h-[44px] ${attentePaiement ? 'border-amber-500 bg-amber-50' : 'border-transparent bg-surface-2'}`}>
              <input type="checkbox" checked={attentePaiement} onChange={e => setAttentePaiement(e.target.checked)} className="mt-1 w-5 h-5 accent-amber-600 flex-shrink-0" />
              <span className="text-sm">
                <b className={attentePaiement ? 'text-amber-900' : 'text-ink'}>💶 Attendre le paiement du client avant de relivrer</b>
                <span className={`block text-xs mt-0.5 ${attentePaiement ? 'text-amber-800' : 'text-ink-muted'}`}>La relivraison est créée et peut être facturée tout de suite, mais personne ne peut l&apos;attribuer. Elle passe dans « à attribuer » dès que la facture est payée, ou avec le bouton « Paiement reçu ».</span>
              </span>
            </label>

            {err && <p className="text-red-400 text-sm">⚠ {err}</p>}

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={onRelivrerNow}
                disabled={!!busy || !addr.trim() || (requiresSource && !sourceOverride)}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-bold transition disabled:opacity-50"
              >
                {busy === 'relivrer' ? 'Création…' : attentePaiement ? '💶 Créer la relivraison (attente du paiement)' : '🚚 Relivrer maintenant'}
              </button>
              <button
                type="button"
                onClick={onSaveOnly}
                disabled={!!busy || !addr.trim()}
                className="w-full py-2.5 bg-surface-2 border text-ink rounded-xl text-sm font-semibold transition disabled:opacity-50"
              >
                {busy === 'save' ? 'Enregistrement…' : '🕒 Relivrer plus tard'}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={!!busy}
                className="w-full py-2 text-ink-muted text-sm disabled:opacity-50"
              >
                Annuler
              </button>
            </div>

            <p className="text-ink-faint text-xs">
              « Relivrer maintenant » enregistre l&apos;adresse <strong>et</strong> crée la fiche de relivraison prête à assigner. « Relivrer plus tard » enregistre seulement l&apos;adresse (le véhicule reste dans la file).
            </p>
          </div>
        </div>
      )}
    </>
  )
}
