'use client'
// src/components/cloture/CloseScreen.tsx
//
// FLUX 2 — la page de clôture UNIVERSELLE (Olivier 2026-08-11).
//
// Le même écran pour toutes les assistances : motif, dépose, signature, clé,
// localisation du véhicule, châssis + kilométrage, remarque. Ce qui change d'une
// assistance à l'autre vit DERRIÈRE (transformation serveur), pas ici.
//
// Trois règles de terrain :
//   • Les deux branches de motifs sont ÉTANCHES : l'issue choisie sur la page
//     Action fixe la branche, on ne reçoit QUE ses motifs.
//   • Sur un REMORQUAGE, « où est le véhicule » et « où est la clé » ne sont PAS
//     demandés ici : le chauffeur ne peut pas le savoir avant d'avoir déposé.
//     Ces deux questions apparaissent à l'arrivée (écran de fin).
//   • Sans châssis NI kilométrage, on n'envoie rien : on emmène le chauffeur aux
//     photos, d'où l'OCR remplit les deux champs. Guider, pas bloquer.

import { fetchWithRetry } from '@/lib/fetch-with-retry'
import { useEffect, useState } from 'react'
import { useT } from '@/lib/i18n/I18nProvider'
import SigPad from '@/components/mission/SigPad'
import AddressField from '@/components/AddressField'
import { splitAddress } from '@/lib/address-parts'
import DestinationLivraison, { type DestinationSaisie } from './DestinationLivraison'
import type { OutcomeKey } from './ActionScreen'

const GM_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''

// Préselections — « Autre » toujours en dernier, valeur par défaut en tête.
export const VEHICLE_LOCATIONS = ['Parking', 'Devant la maison', 'Dans la rue', 'Devant le garage', "Dans l'atelier", 'Autre']
export const KEY_LOCATIONS_F2  = ['Réception', 'Boîte à clés', 'Boîte aux lettres', 'Remise au client', 'Dans le véhicule', 'Autre']
export const DEFAULT_VEHICLE_LOCATION = 'Parking'
export const DEFAULT_KEY_LOCATION     = 'Réception'

interface MotifItem { key: string; label: string; icon: string; catchAll: boolean }
interface Provider {
  cidPrx: string; nom: string; rue: string; numRue: string
  cp: string; localite: string; distance: number; lat: number; lng: number
}

export interface CloseCommon {
  signature: 'signed' | 'refus' | 'absent' | null
  signaturePng: string | null
  keyRecovered: boolean | null
  keyLocation: string | null
  vehicleLocation: string | null
  vin: string
  km: string
  remark: string
}

const BRANCH_OF: Partial<Record<OutcomeKey, 'mobilite' | 'remorquage'>> = {
  dsp: 'mobilite', rem2dsp: 'mobilite', rem: 'remorquage', rem_vr: 'remorquage', park: 'remorquage',
}

export default function CloseScreen({
  missionId, outcome, plate, vehicle, fallbackVin, fallbackKm, photosDone, dprCodes,
  onNeedPhotos, onBack, onDone,
}: {
  missionId: string
  outcome: OutcomeKey
  plate?: string | null
  vehicle?: string | null
  fallbackVin?: string | null
  fallbackKm?: string | number | null
  /** Les 3 photos (véhicule, châssis, compteur) sont-elles prises ? */
  photosDone: boolean
  dprCodes?: { code: string; label: string }[]
  onNeedPhotos: () => void
  onBack: () => void
  /** Transformation réussie → le parent enchaîne sur la clôture VD Soft. */
  onDone: (r: { outcome: OutcomeKey; common: CloseCommon; destination?: { address: string; lat?: number; lng?: number }; queued?: boolean; dprCode?: string | null; dprLabel?: string | null }) => void
}) {
  const { t } = useT()
  // Les libellés de motifs viennent du serveur en français. On traduit depuis la
  // CLÉ, et on retombe sur le libellé serveur quand la traduction manque : un
  // motif ajouté côté serveur s'affiche donc toujours, jamais en clé brute.
  const motifLabel = (m: { key: string; label: string }) => {
    const k = `motif.${m.key}`
    const tr = t(k)
    return tr === k ? m.label : tr
  }
  const branch = BRANCH_OF[outcome] || null
  const isRem  = outcome === 'rem' || outcome === 'rem_vr'
  const isDpr  = outcome === 'dpr'
  const fullOrLast5 = (v: unknown) => { const u = String(v || '').trim().toUpperCase(); return u.length === 17 ? u : u.slice(-5) }
  // Livraison : les codes ont été encodés sur la jambe dépannage, on les reprend
  // côté serveur → aucun motif à re-choisir. Restent signature, véhicule, clé, km.
  const isDelivered = outcome === 'delivered'
  // Où est le véhicule / où est la clé : UNIQUEMENT quand le chauffeur laisse le
  // véhicule quelque part — à la dépose d'un remorquage (issue « livré ») ou en
  // mise en parc. Sur un dépannage réussi, le client repart AVEC son véhicule et
  // sa clé : ces deux questions n'ont aucun sens. Olivier 2026-08-12.
  // Mise en parc : cet écran ne sert plus qu'à la panne (et au km pour l'assistance) ; signature, clé et message pour
  // la relivraison sont sur l'écran de parc qui suit — pas deux fois la même chose (Franck 29/10/2026).
  const isPark = outcome === 'park'
  const askLocKey = outcome === 'delivered'

  // Livraison : y a-t-il des codes à reprendre de la 1re jambe ? Si non (REM natif
  // Touring), on demande le motif ici plutôt que de clôturer en « cause inconnue ».
  const [hasPrefill, setHasPrefill] = useState<boolean | null>(null)
  // Livraison : adresse de la fiche sans rue (« 4910 Theux ») → le chauffeur la complète ici,
  // sinon l'assistance refuse la clôture (2JXX385, Olivier 09/11/2026).
  const [destFiche, setDestFiche] = useState<{ address: string | null; complete: boolean } | null>(null)
  const [destLivr, setDestLivr]   = useState<DestinationSaisie | null>(null)
  const [motifs, setMotifs]       = useState<MotifItem[] | null>(null)
  // Réseau faible (08/12/2026) : délai + « Réessayer » au lieu d'un chargement sans fin.
  const [motifsErr, setMotifsErr] = useState(false)
  const [motifsEssai, setMotifsEssai] = useState(0)
  const [providersErr, setProvidersErr] = useState(false)
  const [providersEssai, setProvidersEssai] = useState(0)
  const [suggested, setSuggested] = useState<string[]>([])
  const [suggestVia, setSuggestVia] = useState<string | null>(null)
  const [motifKey, setMotifKey]   = useState('')
  const [dprCode, setDprCode]     = useState('')

  const [providers, setProviders]   = useState<Provider[] | null>(null)
  const [destMode, setDestMode]     = useState<'list' | 'manual'>('list')
  const [garageCid, setGarageCid]   = useState('')
  const [addrText, setAddrText]     = useState('')
  const [coords, setCoords]         = useState<{ lat: number; lng: number } | null>(null)
  const [manual, setManual]         = useState({ nom: '', rue: '', num: '', cp: '', loc: '' })

  const [sig, setSig]               = useState<'signed' | 'refus' | 'absent' | null>(null)
  const [sigPng, setSigPng]         = useState<string | null>(null)
  const [showPad, setShowPad]       = useState(false)
  const [keyRecovered, setKeyRec]   = useState<boolean>(true)
  const [keyLoc, setKeyLoc]         = useState(DEFAULT_KEY_LOCATION)
  const [keyOther, setKeyOther]     = useState('')
  const [vehLoc, setVehLoc]         = useState(DEFAULT_VEHICLE_LOCATION)
  const [vehOther, setVehOther]     = useState('')
  const [vin, setVin]               = useState('')
  const [km, setKm]                 = useState('')
  const [remark, setRemark]         = useState('')

  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrGot, setOcrGot]   = useState<{ vin: boolean; km: boolean } | null>(null)
  /** Combien de photos l'OCR a réellement examinées (0 = il n'y en avait aucune). */
  const [ocrPhotos, setOcrPhotos] = useState<number | null>(null)
  const [busy, setBusy]   = useState(false)
  const [error, setError] = useState<string | null>(null)
  // La plateforme de l'assistance a refusé/échoué → on propose de continuer sans
  // elle plutôt que de bloquer le chauffeur sur la route.
  const [canSkip, setCanSkip] = useState(false)

  useEffect(() => {
    if (!isDelivered) { setHasPrefill(false); return }
    let alive = true
    fetchWithRetry(`/api/missions/${missionId}/cloture`, { cache: 'no-store', timeoutMs: 20_000, maxAttempts: 2, logPrefix: '[cloture]' })
      .then(r => r.json())
      .then(d => {
        if (!alive) return
        setHasPrefill(!!d.hasPrefill)
        if (d.destination) setDestFiche({ address: d.destination.address ?? null, complete: !!d.destination.complete })
        // Motif déjà donné à l'aller : on le représélectionne au lieu de faire
        // recommencer. Le chauffeur reste libre d'en changer. Olivier 2026-08-12.
        if (!d.hasPrefill && d.priorMotifKey) setMotifKey(k => k || String(d.priorMotifKey))
      })
      .catch(() => alive && setHasPrefill(false))
    return () => { alive = false }
  }, [missionId, isDelivered])

  // ── DPR ATTEINT DIRECTEMENT ─────────────────────────────────────────────────
  // Le déplacement pour rien s'ouvre depuis DEUX endroits : la page « Qu'est-ce
  // qu'on fait ? », et le menu « Autres » — celui-là justement parce qu'il ne
  // passe pas par les photos, qu'un DPR ne peut de toute façon pas fournir : le
  // véhicule n'est pas là. Entré par le menu, l'écran n'a reçu aucun code
  // d'annulation (c'est la page Action qui les charge) : il va les chercher
  // lui-même, sinon il n'y aurait rien à choisir et rien à valider.
  const [dprFetched, setDprFetched] = useState<{ code: string; label: string }[] | null>(null)
  useEffect(() => {
    if (!isDpr || (dprCodes && dprCodes.length)) return
    let alive = true
    fetchWithRetry(`/api/missions/${missionId}/cloture`, { cache: 'no-store', timeoutMs: 20_000, maxAttempts: 2, logPrefix: '[cloture]' })
      .then(r => r.json())
      .then(d => { if (alive) setDprFetched(d.dprCodes || []) })
      .catch(() => alive && setDprFetched([]))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missionId, isDpr])
  const dprList = (dprCodes && dprCodes.length) ? dprCodes : (dprFetched || [])

  // Une livraison sans codes à reprendre demande un motif (branche remorquage).
  const deliveredNeedsMotif = isDelivered && hasPrefill === false
  const motifBranch: 'mobilite' | 'remorquage' | null = branch || (deliveredNeedsMotif ? 'remorquage' : null)

  // Motifs de la branche + priorisation IA (l'IA ne renvoie que des clés du
  // catalogue : impossible de recevoir un code inventé).
  useEffect(() => {
    if (!motifBranch) { setMotifs([]); return }
    let alive = true
    setMotifsErr(false)
    fetchWithRetry(`/api/missions/${missionId}/cloture/motifs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch: motifBranch }), timeoutMs: 20_000, maxAttempts: 2, logPrefix: '[cloture]',
    })
      .then(r => r.json())
      .then(d => { if (!alive) return; setMotifs(d.motifs || []); setSuggested(d.suggested || []); setSuggestVia(d.via || null) })
      .catch(() => alive && setMotifsErr(true))
    return () => { alive = false }
  }, [missionId, motifBranch, motifsEssai])

  // Repli VIN / km depuis la fiche.
  useEffect(() => {
    // Olivier 21/09/2026 : VIN entier quand on l'a (fiche ou photos), 5 derniers sinon.
    if (fallbackVin) setVin(fullOrLast5(fallbackVin))
    if (fallbackKm !== '' && fallbackKm != null) setKm(String(fallbackKm))
  }, [fallbackVin, fallbackKm])

  // OCR des photos : châssis + COMPTEUR (Franck 2026-08-11 — « les km ne se sont
  // pas complétés malgré ma photo »). Non bloquant, et on ne remplit QUE les cases
  // vides : ce que le chauffeur a tapé n'est jamais écrasé.
  useEffect(() => {
    if (isDpr) return
    let alive = true
    setOcrBusy(true)
    fetch(`/api/missions/${missionId}/cloture/ocr`, { method: 'POST' })
      .then(r => r.json())
      .then(d => {
        if (!alive) return
        if (d.vin) setVin(prev => prev || fullOrLast5(d.vin))
        if (d.km != null) setKm(prev => prev || String(d.km))
        setOcrGot(d.read || null)
        setOcrPhotos(typeof d.photos === 'number' ? d.photos : null)
      })
      .catch(() => {})
      .finally(() => { if (alive) setOcrBusy(false) })
    return () => { alive = false }
  }, [missionId, isDpr])

  // Liste des garages Touring dès qu'un motif est choisi (elle dépend des codes).
  useEffect(() => {
    if (!isRem || !motifKey) { setProviders(null); return }
    let alive = true
    setProvidersErr(false)
    // Les garages dépendent des codes du motif → c'est le serveur qui les résout.
    fetchWithRetry(`/api/missions/${missionId}/cloture?garages=1&branch=${branch}&motifKey=${encodeURIComponent(motifKey)}`,
      { cache: 'no-store', timeoutMs: 20_000, maxAttempts: 2, logPrefix: '[cloture]' })
      .then(r => r.json())
      .then(d => { if (alive) { setProviders(d.providers || []); if (d.choisi) setGarageCid(g => g || d.choisi) } })
      .catch(() => alive && setProvidersErr(true))
    return () => { alive = false }
  }, [isRem, motifKey, missionId, branch, providersEssai])

  // Motifs triés : suggestions en tête, « Autre » toujours en dernier.
  const ordered = (motifs || []).slice().sort((a, b) => {
    if (a.catchAll) return 1
    if (b.catchAll) return -1
    const ia = suggested.indexOf(a.key), ib = suggested.indexOf(b.key)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })

  const vinEmpty = !vin.trim(), kmEmpty = !km.trim()
  // 3 photos suffisent — c'est un guide, pas un péage (Olivier 2026-08-11). Vu en
  // test le 12/08 : à la LIVRAISON, les photos étaient déjà prises sur la première
  // jambe mais l'écran les redemandait, parce qu'un châssis et un kilométrage vides
  // suffisaient à déclencher le blocage. On garde le rappel visuel, on ne bloque
  // plus quelqu'un qui a fait le travail.
  const needPhotos = !photosDone
  // Adresse tapée sans choisir de suggestion (#10175451, 05/10/2026) : on la découpe nous-mêmes
  // au lieu de bloquer. Seule une adresse VIDE bloque la clôture (Olivier).
  const typed = addrText.trim()
  const effManual = (manual.rue || manual.cp) ? manual : (() => {
    const p = splitAddress(typed)
    return { ...manual, rue: p.street || typed, num: p.number, cp: p.zip, loc: p.city }
  })()
  // « Autre adresse » = une suggestion CHOISIE, avec rue, code postal et localité (Olivier 09/11/2026, 1WEE625 :
  // « Luxud saint vith » tapé sans choisir → Touring a créé le remorquage en « CHECK ADDRESS »). Le texte libre
  // ne suffit plus : l'assistance reprend ces champs tels quels et ne les accepte plus corrigés après coup.
  const adresseChoisie = !!coords && !!manual.rue && !!manual.cp && !!manual.loc
  const destOk = !isRem || (destMode === 'list' ? !!garageCid : adresseChoisie)
  // Sans numéro de maison : simple vérification au clic, jamais un blocage (établissement connu).
  const [askNoNumber, setAskNoNumber] = useState(false)
  const noHouseNumber = isRem && destMode === 'manual' && destOk && !String(effManual.num || '').trim()
  // Texte tapé sans suggestion choisie, ou suggestion sans rue / code postal (une ville seule) : on le dit.
  const remAddrIncomplete = isRem && destMode === 'manual' && !!typed && !adresseChoisie
  const destLivrManque = isDelivered && !!destFiche && !destFiche.complete && !destLivr
  const canSubmit = isDpr ? !!dprCode
    : isDelivered ? ((hasPrefill !== false || !!motifKey) && !destLivrManque)
    : (!!motifKey && destOk)

  const scrollTo = (id: string) => {
    const el = document.getElementById(id)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function submit(skipAssistance = false) {
    setBusy(true); setError(null)
    const common: CloseCommon = {
      signature: sig, signaturePng: sigPng,
      keyRecovered: askLocKey ? keyRecovered : null,
      keyLocation:  askLocKey ? (keyLoc === 'Autre' ? (keyOther || 'Autre') : keyLoc) : null,
      vehicleLocation: askLocKey ? (vehLoc === 'Autre' ? (vehOther || 'Autre') : vehLoc) : null,
      vin: vin.trim().toUpperCase(), km: km.trim(), remark: remark.trim(),
    }
    const body: any = { outcome, motifKey: motifKey || null, dprCode: dprCode || null, common }
    // Diagnostic du test : qu'a-t-on proposé, dans quel ordre, et qu'a-t-il choisi ?
    // C'est ce qui permettra de dire si « Autre » est un défaut de catalogue ou un
    // réflexe de rapidité — sans avoir à deviner. Olivier 2026-08-11.
    if (suggested.length) body.diag = { suggested, via: suggestVia, rank: suggested.indexOf(motifKey) }
    if (skipAssistance) body.skipAssistance = true
    if (isDelivered && destLivr) {
      body.manualAddress = destLivr.manual
      body.destination = { address: destLivr.address, name: destLivr.name || undefined,
        ...(destLivr.lat != null && destLivr.lng != null ? { lat: destLivr.lat, lng: destLivr.lng } : {}) }
    }

    if (isRem) {
      if (destMode === 'manual') {
        body.manualAddress = effManual
        body.destination = {
          address: (manual.rue || manual.cp) ? `${manual.rue} ${manual.num}, ${manual.cp} ${manual.loc}`.trim() : typed,
          ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
        }
      } else {
        const g = (providers || []).find(p => p.cidPrx === garageCid)
        if (g) {
          body.toCidIntv = g.cidPrx
          body.comment = `// ADRESSE TO REM AUTO : ${g.nom} ${g.numRue} ${g.rue} ${g.cp} ${g.localite} //`
          body.destination = { address: `${g.rue} ${g.numRue}, ${g.cp} ${g.localite}`, lat: g.lat, lng: g.lng }
        }
      }
    }

    try {
      const r = await fetch(`/api/missions/${missionId}/cloture`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const j = await r.json()
      if (!r.ok || !j.ok) {
        setError(j.error || 'Clôture refusée')
        setCanSkip(true)   // → « Continuer sans clôturer »
        setBusy(false); return
      }
      // j.queued = la plateforme de l'assistance était injoignable : c'est
      // enregistré et rejoué automatiquement. Le chauffeur continue, point.
      // ⚠️ Transmettre le motif DPR : le récapitulatif qui suit le redemandait,
      // alors que le chauffeur venait de le choisir ici. Blocage vécu sur
      // BIZH888 le 17/08 (Olivier). Le libellé part avec, pour le dossier.
      onDone({ outcome, common, destination: body.destination, queued: !!j.queued,
               dprCode: dprCode || null,
               dprLabel: dprList.find(d => d.code === dprCode)?.label || null })
    } catch (e: any) {
      setError(e?.message || 'Erreur réseau'); setBusy(false)
    }
  }

  const sectCls = 'text-ink-muted text-[11px] uppercase tracking-widest font-bold pt-1'
  const chip = (label: string, on: boolean, onClick: () => void) => (
    <button key={label} onClick={onClick}
      className={`px-3.5 py-2.5 rounded-full text-xs font-bold border transition ${
        on ? 'border-green-500 bg-green-500/10 text-green-700 dark:text-green-300' : 'border bg-surface-2 text-ink-secondary'
      }`}>{label}</button>
  )

  return (
    <div className="fixed inset-0 bg-surface z-40 flex flex-col">
      <div className="bg-surface border-b border px-4 pt-12 pb-4 flex-shrink-0">
        <div className="flex items-center gap-3">
          <button onClick={onBack} className="w-9 h-9 flex items-center justify-center bg-surface-hover rounded-xl text-ink">←</button>
          <div className="flex-1 min-w-0">
            <p className="text-ink font-semibold truncate">
              {isDpr ? 'Déplacement pour rien' : isPark ? 'Mise en parc · la panne' : isDelivered ? 'Livraison — clôture' : isRem ? 'Clôture · remorquage' : 'Clôture · dépannage réussi'}
            </p>
            <p className="text-ink-muted text-xs truncate">{[vehicle, plate].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {/* ── Déplacement pour rien : pas de code panne, juste le motif ─────── */}
        {isDpr ? (
          <>
            <div className="bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-300 rounded-xl px-3 py-3 text-sm font-medium">
              {t('cloture.dpr_none')}
            </div>
            <div className="bg-surface-2 border border rounded-2xl divide-y divide-[color:var(--border)]">
              {dprList.map(d => (
                <button key={d.code} onClick={() => setDprCode(d.code)}
                  className="w-full flex items-center justify-between px-4 py-3.5 text-left">
                  <span className="text-ink text-sm">{d.label}</span>
                  <span className={`text-sm font-bold ${dprCode === d.code ? 'text-green-500' : 'text-blue-400'}`}>
                    {dprCode === d.code ? '✓' : 'choisir'}
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : isDelivered && !deliveredNeedsMotif ? (
          <div className="bg-green-500/10 border border-green-500/30 text-green-700 dark:text-green-300 rounded-xl px-3 py-3 text-sm font-medium">
            ✅ Véhicule livré. Plus de panne à encoder — il reste la signature, où tu laisses le véhicule et la clé.
          </div>
        ) : (
          <>
            {/* ── Motif (branche fixée par l'issue) ────────────────────────── */}
            <p className={sectCls}>{isRem || isDelivered || isPark ? 'Pourquoi le remorquage ?' : "Qu'est-ce que tu as fait ?"}</p>
            {!motifs && !motifsErr && <p className="text-ink-muted text-sm py-4 text-center">{t('cloture.motifs_loading')}</p>}
            {!motifs && motifsErr && (
              <div className="bg-red-500/10 text-red-500 rounded-xl px-3 py-3 text-sm space-y-3">
                <p>{t('common.slow_network')}</p>
                <button type="button" onClick={() => setMotifsEssai(n => n + 1)}
                  className="w-full min-h-[44px] rounded-xl bg-red-500 text-white font-bold active:scale-[.99]">{t('common.retry')}</button>
              </div>
            )}
            <div className="grid grid-cols-3 gap-2.5">
              {ordered.map(m => {
                const sel = motifKey === m.key
                return (
                  <button key={m.key}
                    onClick={() => { setMotifKey(m.key); scrollTo(isRem ? 'f2-dest' : 'f2-sig') }}
                    className={`rounded-2xl border p-3 flex items-center justify-center gap-1.5 transition relative ${
                      m.catchAll ? 'col-span-3 py-3.5' : 'flex-col min-h-[88px]'
                    } ${sel ? 'border-amber-500 bg-amber-50 dark:bg-amber-500/10 ring-2 ring-amber-400' : 'bg-surface-2 border'}`}>
                    {suggested.includes(m.key) && <span className="absolute top-1.5 right-2 text-[10px]">✨</span>}
                    <span className="text-[26px] leading-none">{m.icon}</span>
                    <span className="text-[11px] font-bold leading-tight text-ink text-center">{motifLabel(m)}</span>
                  </button>
                )
              })}
            </div>
          </>
        )}

        {isDelivered && destFiche && !destFiche.complete && (
          <DestinationLivraison current={destFiche.address} onChange={setDestLivr} />
        )}

        {/* ── Dépose (remorquage) ────────────────────────────────────────── */}
        {isRem && (
          <div id="f2-dest" className="space-y-2 pt-1">
            <p className={sectCls}>{t('cloture.where_drop')}</p>
            <div className="flex gap-2">
              {(['list', 'manual'] as const).map(mode => (
                <button key={mode} onClick={() => setDestMode(mode)}
                  className={`flex-1 py-2.5 rounded-xl text-xs font-bold border ${
                    destMode === mode ? 'border-green-500 bg-green-500/10 text-green-700 dark:text-green-300' : 'border bg-surface-2 text-ink-secondary'
                  }`}>
                  {mode === 'list' ? 'Garage de la liste' : 'Autre adresse'}
                </button>
              ))}
            </div>
            {destMode === 'list' ? (
              providers == null ? (providersErr ? (
              <div className="bg-red-500/10 text-red-500 rounded-xl px-3 py-3 text-sm space-y-3">
                <p>{t('common.slow_network')}</p>
                <button type="button" onClick={() => setProvidersEssai(n => n + 1)}
                  className="w-full min-h-[44px] rounded-xl bg-red-500 text-white font-bold active:scale-[.99]">{t('common.retry')}</button>
              </div>
            ) : <p className="text-ink-muted text-xs py-2">{t('cloture.garages_loading')}</p>)
              : providers.length === 0 ? <p className="text-ink-muted text-xs py-2">{t('cloture.garages_none')}</p>
              : (
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {providers.map(g => (
                    <button key={g.cidPrx} onClick={() => { setGarageCid(g.cidPrx); scrollTo('f2-sig') }}
                      className={`w-full text-left flex items-center gap-2 p-2.5 rounded-xl border ${
                        garageCid === g.cidPrx ? 'border-green-500 bg-green-500/10' : 'bg-surface-2 border'
                      }`}>
                      <span className="min-w-0">
                        <span className="block text-sm font-bold text-ink truncate">{g.nom}</span>
                        <span className="block text-[11px] text-ink-muted truncate">{g.rue} {g.numRue}, {g.cp} {g.localite}</span>
                      </span>
                      <span className="ml-auto text-xs text-ink-muted whitespace-nowrap">{g.distance} km</span>
                    </button>
                  ))}
                </div>
              )
            ) : (
              <div className="space-y-2">
                <input placeholder={t('cloture.addr_name_ph')} value={manual.nom}
                  onChange={e => setManual({ ...manual, nom: e.target.value })}
                  className="w-full border rounded-xl px-3 py-2.5 text-sm bg-surface" />
                <AddressField
                  value={addrText} gmKey={GM_KEY}
                  onChange={v => { setAddrText(v); setCoords(null); setManual(m => ({ ...m, rue: '', num: '', cp: '', loc: '' })) }}
                  placeholder={t('cloture.addr_search_ph')}
                  onSelect={(_a, lat, lng) => setCoords({ lat, lng })}
                  onParts={p => setManual(m => ({ ...m, rue: p.rue, num: p.num, cp: p.cp, loc: p.loc, nom: m.nom || p.name || '' }))}
                />
                {(manual.rue || manual.cp) && (
                  <p className="text-[11px] text-ink-muted bg-surface-2 border rounded-lg px-2 py-1.5">
                    → {[`${manual.rue} ${manual.num}`.trim(), `${manual.cp} ${manual.loc}`.trim()].filter(Boolean).join(', ')}
                  </p>
                )}
                {remAddrIncomplete && (
                  <p className="text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 rounded-lg px-2 py-1.5 dark:text-amber-200 dark:bg-amber-500/10">
                    {t('cloture.dest_pick_suggestion')}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Signature ──────────────────────────────────────────────────── */}
        <div id="f2-sig" className={`space-y-2 pt-1 ${isPark ? 'hidden' : ''}`}>
          <p className={sectCls}>{t('cloture.signature')}</p>
          {sigPng ? (
            <div className="flex items-center gap-2">
              <div className="flex-1 border border-green-500/40 rounded-xl overflow-hidden bg-white">
                <img src={sigPng} alt="Signature" className="w-full max-h-24 object-contain" />
              </div>
              <button onClick={() => { setSigPng(null); setSig(null) }} className="text-ink-muted text-xs">{t('cloture.sign_redo')}</button>
            </div>
          ) : showPad ? (
            <SigPad onSave={d => { setSigPng(d); setSig('signed'); setShowPad(false); scrollTo(askLocKey ? 'f2-veh' : 'f2-releves') }} />
          ) : (
            <button onClick={() => setShowPad(true)}
              className="w-full py-3.5 border border-dashed border rounded-2xl text-ink-secondary text-sm">
              Faire signer le client
            </button>
          )}
          <div className="flex gap-2">
            {chip('Refuse de signer', sig === 'refus',  () => { setSig(sig === 'refus' ? null : 'refus'); setSigPng(null) })}
            {chip('Client absent',    sig === 'absent', () => { setSig(sig === 'absent' ? null : 'absent'); setSigPng(null) })}
          </div>
        </div>

        {/* ── Véhicule + clé : SUR PLACE seulement (à la dépose pour un REM) ── */}
        {askLocKey ? (
          <>
            <div id="f2-veh" className="space-y-2 pt-1">
              <p className={sectCls}>{t('cloture.where_vehicle')}</p>
              <div className="flex flex-wrap gap-2">
                {VEHICLE_LOCATIONS.map(l => chip(l, vehLoc === l, () => { setVehLoc(l); if (l !== 'Autre') scrollTo('f2-key') }))}
              </div>
              {vehLoc === 'Autre' && (
                <input value={vehOther} onChange={e => setVehOther(e.target.value)} placeholder={t('cloture.place_precise_ph')}
                  className="w-full border rounded-xl px-3 py-2.5 text-sm bg-surface" />
              )}
            </div>
            <div id="f2-key" className="space-y-2 pt-1">
              <p className={sectCls}>{t('cloture.key_title')}</p>
              <div className="flex gap-2">
                {chip('Récupérée', keyRecovered === true,  () => setKeyRec(true))}
                {chip('Non',       keyRecovered === false, () => { setKeyRec(false); scrollTo('f2-releves') })}
              </div>
              {keyRecovered && (
                <div className="flex flex-wrap gap-2">
                  {KEY_LOCATIONS_F2.map(l => chip(l, keyLoc === l, () => { setKeyLoc(l); if (l !== 'Autre') scrollTo('f2-releves') }))}
                </div>
              )}
              {keyRecovered && keyLoc === 'Autre' && (
                <input value={keyOther} onChange={e => setKeyOther(e.target.value)} placeholder={t('cloture.key_where')}
                  className="w-full border rounded-xl px-3 py-2.5 text-sm bg-surface" />
              )}
            </div>
          </>
        ) : isRem && (
          <div className="bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-300 rounded-xl px-3 py-3 text-sm font-medium">
            📍 Où tu déposes le véhicule et où tu laisses la clé : on te le demandera à l'arrivée.
          </div>
        )}

        {/* ── Châssis + kilométrage ──────────────────────────────────────── */}
        {!isDpr && (
          <div id="f2-releves" className="space-y-2 pt-1">
            <p className={sectCls}>{t('cloture.vin_km')}</p>
            <div className="grid grid-cols-2 gap-2">
              <input value={vin} onChange={e => setVin(e.target.value.toUpperCase())} placeholder={t('cloture.vin_ph')} maxLength={17}
                className={`w-full border rounded-xl px-3 py-2.5 bg-surface font-mono ${vin.length > 8 ? 'text-xs tracking-normal' : 'text-sm tracking-wider'}`} />
              <input value={km} onChange={e => setKm(e.target.value)} inputMode="numeric" placeholder={t('cloture.km_ph')}
                className="w-full border rounded-xl px-3 py-2.5 text-sm bg-surface font-mono" />
            </div>
            {ocrBusy && <p className="cap">{t('cloture.ocr_reading')}</p>}
            {!ocrBusy && ocrGot && (ocrGot.vin || ocrGot.km) && (
              <p className="cap">
                ✨ <b>Lu sur tes photos</b> : {[ocrGot.vin ? 'le châssis' : null, ocrGot.km ? 'le kilométrage' : null]
                  .filter(Boolean).join(' et ')} — vérifie avant de valider.
              </p>
            )}
            {/* Rappel CIBLÉ sur ce qui manque encore. Vu en test le 12/08 (VAB
                2GHQ619) : le kilométrage était lu, le châssis non, et plus rien
                ne le signalait — la case est restée vide sans que personne ne le
                voie. L'OCR ne devine jamais un VIN : sans photo nette des 17
                caractères, il rend null, à raison. Olivier 2026-08-12. */}
            {/* ⚠️ Ne PAS réclamer une photo à quelqu'un qui en a déjà fait. Franck
                avait cinq photos sur 1UXZ479, l'OCR n'y a rien lu, et l'écran lui
                répondait « prends le châssis en photo » — comme si son travail
                n'existait pas. On dit ce qui s'est passé, et on lui laisse la
                main. Olivier 2026-08-14. */}
            {(vinEmpty || kmEmpty) && !ocrBusy && (
              <div className="bg-amber-500/10 border border-amber-500/40 text-amber-700 dark:text-amber-300 rounded-xl px-3 py-3 text-sm font-medium">
                {ocrPhotos && ocrPhotos > 0 ? (
                  <>
                    Je n'ai pas réussi à lire {vinEmpty && kmEmpty ? 'le châssis ni le compteur' : vinEmpty ? 'le châssis' : 'le compteur'} sur
                    tes {ocrPhotos} photos. Tu peux {vinEmpty && kmEmpty ? 'remplir les cases' : 'remplir la case'} à la main, ou en refaire une de plus près.
                    <span className="block font-normal opacity-90">{t('cloture.ocr_no_block')}</span>
                  </>
                ) : (
                  <>
                    📷 Prends {vinEmpty && kmEmpty ? 'le châssis et le compteur' : vinEmpty ? 'le châssis' : 'le compteur'} en
                    photo — je remplis {vinEmpty && kmEmpty ? 'les deux cases' : 'la case'} pour toi.
                    {vinEmpty && !kmEmpty && <span className="block font-normal opacity-90">{t('cloture.vin_hint')}</span>}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Remarque ──────────────────────────────────────────────────── */}
        <div className={`space-y-2 pt-1 ${isPark ? 'hidden' : ''}`}>
          <p className={sectCls}>Remarque <span className="normal-case tracking-normal font-medium text-ink-faint">— facultatif</span></p>
          <textarea rows={3} value={remark} onChange={e => setRemark(e.target.value)}
            placeholder={t('cloture.remark_ph')}
            className="w-full bg-surface border border rounded-xl px-3 py-3 text-ink text-sm outline-none resize-none" />
        </div>

        {error && (
          <div className="bg-red-500/10 text-red-500 rounded-xl px-3 py-3 text-sm space-y-2">
            <p>{error}</p>
            {canSkip && (
              <p className="text-ink-secondary text-xs">
                Tu peux terminer ta mission quand même : le dispatch s'occupera de la clôture chez l'assistance.
              </p>
            )}
          </div>
        )}
        {canSkip && (
          <button onClick={() => submit(true)} disabled={busy}
            className="w-full py-3.5 bg-surface-2 border border rounded-2xl text-sm font-bold text-ink-secondary">
            {t('cloture.skip_assistance')} →
          </button>
        )}
      </div>

      <div className="px-4 py-4 border-t border space-y-2">
        {needPhotos && !isDpr ? (
          <>
            <button onClick={onNeedPhotos}
              className="w-full py-4 bg-orange-500 text-ink font-bold rounded-2xl text-base">
              {t('cloture.take_photos')}
            </button>
            <button disabled className="w-full py-3 bg-surface-2 border border text-ink-faint rounded-2xl text-sm font-semibold">
              {t('cloture.need_photos')}
            </button>
          </>
        ) : (
          <>
            {!busy && !canSubmit && (
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 rounded-xl px-3 py-2">
                {isDpr || (!motifKey && !destLivrManque) ? t('cloture.pick_motif') : destLivrManque ? t('cloture.dest_incomplete_title') : t('cloture.pick_place')}
              </p>
            )}
            <button onClick={() => (noHouseNumber ? setAskNoNumber(true) : submit())} disabled={busy || !canSubmit}
              className="w-full py-4 bg-green-600 disabled:opacity-40 text-white font-bold rounded-2xl text-base">
              {busy ? t('cloture.submitting') : !canSubmit ? (isDpr || (!motifKey && !destLivrManque) ? t('cloture.pick_motif') : destLivrManque ? t('cloture.dest_complete_btn') : t('cloture.pick_place')) : t('cloture.submit')}
            </button>
          </>
        )}
      </div>

      {askNoNumber && (
        // Vérification, pas un blocage : fermeture par les boutons seulement.
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4">
          <div className="w-full max-w-sm bg-surface rounded-2xl p-4 space-y-3 shadow-xl">
            <p className="text-ink font-bold">{t('cloture.no_number_title')}</p>
            <p className="text-ink-secondary text-sm">
              {[`${effManual.rue} ${effManual.num}`.trim(), `${effManual.cp} ${effManual.loc}`.trim()].filter(Boolean).join(', ') || typed}
            </p>
            <p className="text-ink-secondary text-sm">{t('cloture.no_number_text')}</p>
            <div className="flex flex-col gap-2">
              <button onClick={() => { setAskNoNumber(false); submit() }} className="w-full min-h-[48px] bg-green-600 text-white font-bold rounded-xl">{t('cloture.close_as_is')}</button>
              <button onClick={() => { setAskNoNumber(false); scrollTo('f2-dest') }} className="w-full min-h-[48px] border rounded-xl font-semibold text-ink">{t('cloture.add_number')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
