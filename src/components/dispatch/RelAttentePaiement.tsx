'use client'
// Relivraisons en attente du paiement du client (Olivier 08/12/2026, 1VJF340) : créées, donc facturables avec le
// dossier, mais rien à attribuer tant que le client n'a pas payé. Elles repartent seules dans « à attribuer » quand la
// facture est soldée ; « Paiement reçu » le fait tout de suite (virement vu, espèces au bureau).
import { useState } from 'react'
import { useRouter } from 'next/navigation'

export interface RelEnAttente {
  id: string
  mission_number?: number | null
  vehicle_plate?: string | null
  vehicle_brand?: string | null
  vehicle_model?: string | null
  destination_address?: string | null
  destination_name?: string | null
  client_name?: string | null
  attente_paiement_at?: string | null
}

const depuis = (iso?: string | null) => iso
  ? new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(':', ' h ')
  : ''

export async function basculerAttentePaiement(id: string, attendre: boolean): Promise<string | null> {
  try {
    const r = await fetch(`/api/missions/${id}/attente-paiement`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attendre }) })
    const j = await r.json().catch(() => ({}))
    return r.ok ? null : (j.error || `Erreur ${r.status}`)
  } catch (e: any) { return e?.message || 'Erreur réseau' }
}

function Ligne({ m, onDone }: { m: RelEnAttente; onDone: () => void }) {
  const [confirme, setConfirme] = useState(false)
  const [occupe, setOccupe] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const recu = async () => {
    setOccupe(true); setErr(null)
    const e = await basculerAttentePaiement(m.id, false)
    setOccupe(false)
    if (e) { setErr(e); return }
    onDone()
  }
  const vehicule = [m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ')
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 border-t first:border-t-0 border-amber-300/60">
      <a href={`/dispatch/${m.id}`} className="min-w-0 flex-1 basis-60">
        <p className="text-amber-950 dark:text-amber-100 text-sm font-bold truncate">
          {m.vehicle_plate || '—'}{vehicule ? <span className="font-normal"> · {vehicule}</span> : null}
          {m.mission_number != null && <span className="font-mono font-normal text-xs opacity-80"> · #{m.mission_number}</span>}
        </p>
        <p className="text-amber-900 dark:text-amber-200 text-xs truncate">
          Livrer à {m.destination_address || m.destination_name || '—'}{m.client_name ? ` · ${m.client_name}` : ''}{m.attente_paiement_at ? ` · en attente depuis le ${depuis(m.attente_paiement_at)}` : ''}
        </p>
      </a>
      {!confirme ? (
        <button type="button" onClick={() => setConfirme(true)}
          className="min-h-[44px] px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold">💶 Paiement reçu</button>
      ) : (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="text-amber-950 dark:text-amber-100 text-xs font-semibold">Le client a bien payé ?</span>
          <button type="button" disabled={occupe} onClick={recu}
            className="min-h-[44px] px-3 rounded-xl bg-emerald-700 text-white text-sm font-bold disabled:opacity-50">{occupe ? '…' : 'Oui, à attribuer'}</button>
          <button type="button" disabled={occupe} onClick={() => setConfirme(false)}
            className="min-h-[44px] px-3 rounded-xl border border-amber-400 bg-white/70 text-amber-900 text-sm font-semibold">Annuler</button>
        </span>
      )}
      {err && <p className="basis-full text-red-700 text-xs font-semibold">{err}</p>}
    </div>
  )
}

export default function RelAttentePaiement({ items, onDone }: { items: RelEnAttente[]; onDone: () => void }) {
  if (!items.length) return null
  return (
    <section className="mb-3 rounded-2xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-500/10 overflow-hidden">
      <header className="px-3 py-2 bg-amber-100 dark:bg-amber-500/20 border-b border-amber-300/60">
        <p className="text-amber-950 dark:text-amber-100 text-sm font-bold">💶 Relivraisons en attente du paiement du client <span className="opacity-70">({items.length})</span></p>
        <p className="text-amber-900 dark:text-amber-200 text-xs">Ne pas attribuer. Elles reviennent seules dans « à attribuer » quand la facture est payée.</p>
      </header>
      {items.map(m => <Ligne key={m.id} m={m} onDone={onDone} />)}
    </section>
  )
}

/** Encadré de la fiche dispatch d'une relivraison à attribuer : attente du paiement du client, ou bouton pour l'y mettre. */
export function AttentePaiementFiche({ missionId, depuisIso, estRel, onDone }: { missionId: string; depuisIso: string | null; estRel: boolean; onDone: () => void }) {
  const [confirme, setConfirme] = useState(false)
  const [occupe, setOccupe] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const go = async (attendre: boolean) => {
    setOccupe(true); setErr(null)
    const e = await basculerAttentePaiement(missionId, attendre)
    setOccupe(false); setConfirme(false)
    if (e) { setErr(e); return }
    onDone()
  }
  if (!depuisIso) {
    if (!estRel) return null
    return (
      <div className="space-y-1">
        <button type="button" disabled={occupe} onClick={() => go(true)}
          className="w-full min-h-[44px] rounded-xl border-2 border-amber-500 bg-amber-50 text-amber-900 text-sm font-bold disabled:opacity-50">
          {occupe ? '…' : '💶 Attendre le paiement du client'}
        </button>
        <p className="text-ink-muted text-xs text-center">Retire la relivraison de « à attribuer » jusqu’au paiement de la facture.</p>
        {err && <p className="text-red-700 text-xs font-semibold">{err}</p>}
      </div>
    )
  }
  return (
    <div className="rounded-xl border-2 border-amber-500 bg-amber-50 px-3 py-3 space-y-2">
      <p className="text-amber-950 text-sm font-bold">💶 En attente du paiement du client</p>
      <p className="text-amber-900 text-xs">Depuis le {depuis(depuisIso)}. Ne pas attribuer : la relivraison passe dans « à attribuer » dès que la facture est payée.</p>
      {!confirme ? (
        <button type="button" onClick={() => setConfirme(true)}
          className="w-full min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold">💶 Paiement reçu</button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-amber-950 text-xs font-semibold basis-full">Le client a bien payé ?</span>
          <button type="button" disabled={occupe} onClick={() => go(false)}
            className="flex-1 min-h-[44px] rounded-xl bg-emerald-700 text-white text-sm font-bold disabled:opacity-50">{occupe ? '…' : 'Oui, à attribuer'}</button>
          <button type="button" disabled={occupe} onClick={() => setConfirme(false)}
            className="flex-1 min-h-[44px] rounded-xl border border-amber-400 bg-white text-amber-900 text-sm font-semibold">Annuler</button>
        </div>
      )}
      {err && <p className="text-red-700 text-xs font-semibold">{err}</p>}
    </div>
  )
}

/** Vue dossier (Olivier 08/12/2026 : « il est où le bouton paiement reçu ? ») : même encadré, rafraîchit la page seul. */
export function AttentePaiementDossier({ missionId, lettre, depuisIso }: { missionId: string; lettre: string; depuisIso: string | null }) {
  const router = useRouter()
  return (
    <div className="rounded-2xl">
      <p className="text-ink-secondary text-xs font-semibold mb-1">Relivraison {lettre}</p>
      <AttentePaiementFiche missionId={missionId} depuisIso={depuisIso} estRel onDone={() => router.refresh()} />
    </div>
  )
}
