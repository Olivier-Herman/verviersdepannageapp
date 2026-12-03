'use client'

// Ce qui est COMMUN au dossier (tri validé par Olivier le 29/11/2026 à 20 h 33, artefact « Tri du dossier ») : affiché une
// seule fois, au niveau du dossier, en blocs bien visibles (Olivier : « je veux des blocs bien visibles et clairs »).
// Parc (zone en grand, place, entrée et sortie, clé, transfert, étiquette, pas de gardiennage, relivraison en attente),
// police (zone, policier), saisie (réquisitoire, levée, Domaine), contrôle de sortie, visiteurs, contacts et appels,
// documents, abandon et vente, historique de tout le dossier. Les composants sont ceux de la fiche : mêmes boutons,
// mêmes enregistrements. Lecture et écriture comme sur la fiche racine.
import { useEffect, useRef, useState } from 'react'
import OfficerAutocomplete from '@/components/missions/OfficerAutocomplete'
import { useRouter } from 'next/navigation'
import SaisiePanel from '@/components/missions/SaisiePanel'
import VisitorsPanel from '@/components/caisse/VisitorsPanel'
import ExitControlPanel from '@/components/exit-control/ExitControlPanel'
import FicheContactsPanel from '@/components/reception/FicheContactsPanel'
import AppelsFiche from '@/components/appels/AppelsFiche'
import ScanDocumentsCard from '@/components/missions/ScanDocumentsCard'
import AbandonVehiculeButton from '@/components/missions/AbandonVehiculeButton'
import MettreEnVenteButton from '@/components/missions/MettreEnVenteButton'
import { KEY_LOCATIONS } from '@/lib/key-location'
import { PrintLabelButton, TransferParcModal } from '@/app/dispatch/[id]/MissionDetailClient'

const VICE = { fontFamily: 'var(--font-vice-titre), var(--font-display), sans-serif' }
const quand = (d: string) => new Date(d).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const SAISIE = ['police_saisie', 'police_mg', 'police_rodeo', 'police_avp']

function Bloc({ ico, titre, teinte, children, large, id }: { ico: string; titre: string; teinte: string; children: React.ReactNode; large?: boolean; id?: string }) {
  return (
    <section id={id} className={`bg-surface border rounded-2xl overflow-hidden min-w-0 scroll-mt-24 ${large ? 'lg:col-span-2' : ''}`} style={{ borderTop: `4px solid ${teinte}` }}>
      <h3 className="flex items-center gap-2 px-4 pt-3 pb-2 text-lg tracking-wide text-ink" style={VICE}><span aria-hidden>{ico}</span>{titre.toUpperCase()}</h3>
      <div className="px-4 pb-4 min-w-0">{children}</div>
    </section>
  )
}

function Interrupteur({ missionId, champ, valeur, libelle, aide }: { missionId: string; champ: string; valeur: boolean; libelle: string; aide: string }) {
  const router = useRouter()
  const [v, setV] = useState(valeur)
  useEffect(() => { setV(valeur) }, [valeur])
  const [busy, setBusy] = useState(false)
  const basculer = async () => {
    setBusy(true)
    const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [champ]: !v }) }).catch(() => null)
    if (r?.ok) { setV(!v); router.refresh() }
    setBusy(false)
  }
  return (
    <label className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 cursor-pointer min-h-[44px] ${v ? 'bg-amber-50 border-amber-400 dark:bg-amber-500/10 dark:border-amber-500/50' : 'bg-surface-2'}`}>
      <input type="checkbox" checked={v} disabled={busy} onChange={basculer} className="mt-1 w-5 h-5 accent-[rgb(var(--brand-rgb))]" />
      <span className="min-w-0"><b className="block text-sm text-ink">{libelle}</b><small className="text-ink-muted">{aide}</small></span>
    </label>
  )
}

// Clé non renseignée (véhicule entré sans clôture chauffeur, ex. saisie police créée automatiquement) : le bureau choisit
// l'emplacement ici, enregistré sur la fiche comme depuis la fiche (Olivier 30/11/2026). Une fois choisi, l'info passe
// dans la carte du véhicule, en haut, et ce choix disparaît.
function ChoixCle({ missionId, onSaved }: { missionId: string; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const choisir = async (v: string) => {
    setBusy(true); setErr('')
    const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key_location: v }) }).catch(() => null)
    setBusy(false)
    if (r?.ok) onSaved(); else setErr("Pas enregistré, réessaie.")
  }
  return (
    <div className="mt-3 rounded-xl border border-orange-300 bg-orange-50 dark:bg-orange-500/10 dark:border-orange-500/40 p-3">
      <b className="block text-sm text-orange-900 dark:text-orange-100 mb-2">🔑 Où est la clé ?</b>
      <div className="grid grid-cols-2 gap-2">
        {KEY_LOCATIONS.map(k => (
          <button key={k.value} type="button" disabled={busy} onClick={() => choisir(k.value)}
            className="min-h-[44px] flex items-center gap-2 px-3 rounded-xl border bg-surface text-ink text-sm text-left disabled:opacity-50 hover:border-amber-500/60">
            <span aria-hidden>{k.icon}</span>{k.label}
          </button>
        ))}
      </div>
      {err && <p className="text-sm text-red-700 dark:text-red-300 mt-2">{err}</p>}
    </div>
  )
}

// Police : MÊMES champs que la fiche (liste des zones, recherche du policier dans les contacts de la zone, policier relié
// à la fiche) ; chaque changement s'enregistre sur la fiche racine puis la page se relit (Olivier 29/11 : « les champs
// doivent réagir comme ceux de la fiche, agir sur la fiche, se synchroniser »).
function BlocPoliceChamps({ missionId, zone, policier, pv, onSaved }: { missionId: string; zone: string; policier: string; pv: string; onSaved: () => void }) {
  const [numPv, setNumPv] = useState(pv)
  const minuteurPv = useRef<any>(null)
  useEffect(() => { setNumPv(pv) }, [pv])
  const [zones, setZones] = useState<{ name: string; odoo_company_id: number | null }[]>([])
  const [z, setZ] = useState(zone)
  const [nom, setNom] = useState(policier)
  const [etat, setEtat] = useState('')
  const minuteur = useRef<any>(null)
  const nomRef = useRef(policier)
  useEffect(() => { fetch('/api/police-zones').then(r => r.json()).then(d => setZones(Array.isArray(d?.zones) ? d.zones : [])).catch(() => {}) }, [])
  useEffect(() => { setZ(zone) }, [zone])
  useEffect(() => { setNom(policier) }, [policier])
  const patch = async (champs: Record<string, any>) => {
    setEtat('Enregistrement…')
    const r = await fetch(`/api/missions/${missionId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(champs) }).catch(() => null)
    setEtat(r?.ok ? 'Enregistré' : 'Non enregistré, réessaie')
    if (r?.ok) onSaved()
  }
  const companyId = zones.find(x => x.name === z)?.odoo_company_id ?? null
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div>
        <label className="block text-ink-secondary text-xs font-medium mb-1" htmlFor={`pz-${missionId}`}>Zone de police</label>
        <select id={`pz-${missionId}`} value={z} onChange={e => { setZ(e.target.value); patch({ police_zone: e.target.value || null, officer_partner_id: null }) }}
          className="w-full h-11 bg-surface border border-strong rounded-xl px-3 text-ink text-sm outline-none focus:border-brand">
          <option value="">— Choisir —</option>
          {zones.map(x => <option key={x.name} value={x.name}>{x.name}</option>)}
          {z && !zones.some(x => x.name === z) && <option value={z}>{z}</option>}
        </select>
      </div>
      <OfficerAutocomplete label="Nom du policier" value={nom} companyId={companyId}
        onChange={v => { setNom(v); nomRef.current = v; clearTimeout(minuteur.current); minuteur.current = setTimeout(() => patch({ officer_name: v.trim() || null }), 900) }}
        onPickPartner={id => { clearTimeout(minuteur.current); patch({ officer_partner_id: id, officer_name: nomRef.current.trim() || null }) }} />
      <div className="sm:col-span-2">
        <label className="block text-ink-secondary text-xs font-medium mb-1" htmlFor={`pv-${missionId}`}>N° de PV</label>
        <input id={`pv-${missionId}`} value={numPv} placeholder="ex. LI.12.L3.012345/2026"
          onChange={e => { const v = e.target.value; setNumPv(v); clearTimeout(minuteurPv.current); minuteurPv.current = setTimeout(() => patch({ police_pv_number: v.trim() || null }), 900) }}
          className="w-full h-11 bg-surface border border-strong rounded-xl px-3 text-ink text-sm outline-none focus:border-brand font-mono" />
      </div>
      {etat && <p className="sm:col-span-2 text-xs text-ink-muted">{etat}</p>}
    </div>
  )
}

// Blocage police (Olivier 01/12/2026 : « je ne retrouve pas le déblocage sur une fiche ») : même enregistrement que la
// fiche (bandeau « Bloquée par la police »). Lever = responsables seulement (règle du 28/09/2026) ; les autres demandent
// le déblocage à la restitution. Ajouter un blocage reste ouvert au module fourrière. Motif facultatif, noté à l'historique.
function BlocagePolice({ missionId, bloque, responsable, onSaved }: { missionId: string; bloque: boolean; responsable: boolean; onSaved: () => void }) {
  const [ouvert, setOuvert] = useState(false)
  const [motif, setMotif] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const valider = async () => {
    setBusy(true); setErr('')
    const r = await fetch(`/api/missions/${missionId}/toggle-police-blocked`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blocked: !bloque, reason: motif.trim() || undefined }) }).catch(() => null)
    const j = r ? await r.json().catch(() => ({})) : {}
    setBusy(false)
    if (r?.ok) { setOuvert(false); setMotif(''); onSaved() } else setErr(j?.error || 'Pas enregistré, réessaie.')
  }
  return (
    <div className={`mt-4 rounded-xl border p-3 ${bloque ? 'bg-amber-50 border-amber-400 dark:bg-amber-500/10 dark:border-amber-500/50' : 'bg-surface-2'}`}>
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <b className={`block text-sm ${bloque ? 'text-amber-900 dark:text-amber-100' : 'text-ink'}`}>{bloque ? '🚫 Bloqué par la police' : 'Pas de blocage police'}</b>
          <small className={bloque ? 'text-amber-800 dark:text-amber-200' : 'text-ink-muted'}>
            {bloque ? 'Le propriétaire doit passer au commissariat avant la restitution.' : 'Si la police demande un blocage après coup, ajoute-le ici.'}
          </small>
        </div>
        {!ouvert && (bloque
          ? (responsable
              ? <button type="button" data-action="lever-blocage" onClick={() => setOuvert(true)} className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold">Lever le blocage</button>
              : <a href={`/restitution/${missionId}`} className="min-h-[44px] px-4 rounded-xl border text-ink text-sm font-semibold inline-flex items-center">Demander le déblocage ›</a>)
          : <button type="button" onClick={() => setOuvert(true)} className="min-h-[44px] px-4 rounded-xl border text-ink text-sm font-semibold">Ajouter un blocage</button>)}
      </div>
      {ouvert && (
        <div className="mt-3 space-y-2">
          <input value={motif} onChange={e => setMotif(e.target.value)} autoFocus placeholder={bloque ? 'Motif de la levée (facultatif) : ex. passé au commissariat' : 'Motif du blocage (facultatif)'}
            className="w-full h-11 bg-surface border border-strong rounded-xl px-3 text-ink text-sm outline-none focus:border-brand" />
          {bloque && <p className="text-xs text-ink-muted">Le véhicule pourra être restitué sans vérification au commissariat.</p>}
          <div className="flex gap-2 flex-wrap">
            <button type="button" disabled={busy} onClick={valider} className={`min-h-[44px] px-4 rounded-xl text-white text-sm font-semibold disabled:opacity-50 ${bloque ? 'bg-emerald-600' : 'bg-[#c0182b]'}`}>
              {busy ? 'Enregistrement…' : bloque ? 'Confirmer la levée' : 'Confirmer le blocage'}
            </button>
            <button type="button" disabled={busy} onClick={() => { setOuvert(false); setErr('') }} className="min-h-[44px] px-4 rounded-xl border text-ink text-sm font-semibold">Annuler</button>
          </div>
          {err && <p className="text-sm text-red-700 dark:text-red-300">{err}</p>}
        </div>
      )}
    </div>
  )
}

export default function CommunDossier({ fiche, logs, userModules, userRole, entree, cleManque, dansLeParc, idsDossier, responsable = false, gardCible }: {
  /** Fiche qui porte le gardiennage (volet gardiennage en cours, sinon la racine) : c'est elle que la facturation lit.
   *  Olivier 03/12/2026 (2DXV402) : la case lisait la racine, « Pas de gardiennage » coché sur le volet restait invisible. */
  gardCible?: { id: string; waived: boolean }
  fiche: any                     // { mission, parcZoneType } de la fiche racine (load-fiche-props)
  logs: any[]                    // historique de TOUTES les fiches du dossier
  userModules: string[]
  userRole: string
  /** Entrée au parc si la fiche racine ne la porte pas (début du gardiennage). */
  entree?: string | null
  /** Aucune fiche du dossier ne dit où est la clé. */
  cleManque?: boolean
  /** Verdict de l'en-tête : le véhicule est au parc et pas encore sorti. */
  dansLeParc?: boolean
  /** Toutes les fiches du dossier (contacts et mails rattachés à n'importe laquelle). */
  idsDossier?: string[]
  /** Peut lever un blocage police (responsable de restitution). */
  responsable?: boolean
}) {
  const router = useRouter()
  const m = fiche?.mission
  const [transfert, setTransfert] = useState(false)
  if (!m) return null
  // Au parc = verdict de l'en-tête (au parc et pas sorti). La zone seule ne suffit pas : elle reste notée sur la fiche
  // après la sortie (Olivier 30/11, 1SVC136 « hors du parc » avec transfert et étiquette actifs).
  const auParc = dansLeParc ?? m.status === 'parked'
  const fourriere = userModules.includes('fourriere') || ['admin', 'superadmin'].includes(userRole)
  const saisie = SAISIE.includes(String(m.source || '')) || fiche.parcZoneType === 'saisie'
  // Police : source police, mais aussi toute saisie (fiche reprise d'Odoo rangée en zone de saisie…) ou dès qu'une zone,
  // un policier ou un PV est renseigné (Olivier 30/11/2026 : « mon policier et numéro de PV ne sont plus là »).
  const police = String(m.source || '').startsWith('police_') || saisie || !!(m.police_zone || m.officer_name || m.police_pv_number || m.police_blocked)
  const place = [m.parc_row_number != null ? `rangée ${m.parc_row_number}` : null, m.parc_slot_index != null ? `place ${m.parc_slot_index}` : null].filter(Boolean).join(' · ')
  const refresh = () => router.refresh()

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {auParc && (
        <Bloc ico="🅿️" titre="Au parc" teinte="#ffb347">
          {/* Zone, entrée, sortie et clé sont dans la carte du véhicule, en haut (Olivier 29-30/11 : ne pas doubler l'info).
              Ligne 1 : les deux boutons, même hauteur ; ligne 2 : les deux cases, enregistrées sur la fiche. */}
          {fourriere && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button type="button" onClick={() => setTransfert(true)} className="h-12 px-4 rounded-xl border bg-surface-2 text-ink text-sm font-semibold">🔄 Transférer de zone</button>
              <PrintLabelButton missionId={m.id} compact />
            </div>
          )}
          {cleManque && <ChoixCle missionId={m.id} onSaved={refresh} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
            <Interrupteur missionId={gardCible?.id || m.id} champ="storage_waived" valeur={gardCible ? gardCible.waived : !!m.storage_waived} libelle="Pas de gardiennage" aide="Aucune nuit ne sera facturée pour ce véhicule." />
            <Interrupteur missionId={m.id} champ="redelivery_wait" valeur={!!m.redelivery_wait} libelle="Relivraison en attente" aide="Adresse connue, mais on nous demande d’attendre : le gardiennage continue." />
          </div>
          {transfert && (
            <TransferParcModal missionId={m.id} currentZoneKey={m.parc_zone_key || null}
              onClose={() => setTransfert(false)} onSuccess={() => { setTransfert(false); refresh() }} />
          )}
        </Bloc>
      )}

      {/* Police : zone, policier, n° de PV, puis la saisie (réquisitoire, levée, Domaine) dans le même bloc (Olivier 30/11). */}
      {police && (
        <Bloc id="bloc-saisie" ico="🚓" titre={saisie ? 'Police et saisie' : 'Police'} teinte="#ff4d5e">
          <BlocPoliceChamps missionId={m.id} zone={m.police_zone || ''} policier={m.officer_name || ''} pv={m.police_pv_number || ''} onSaved={refresh} />
          {fourriere && (auParc || m.police_blocked) && <BlocagePolice missionId={m.id} bloque={!!m.police_blocked} responsable={responsable} onSaved={refresh} />}
          {saisie && (
            <div className="mt-4 pt-3 border-t">
              <p className="text-xs font-bold uppercase tracking-wider text-ink-muted mb-2">⚖️ Réquisitoire, levée, Domaine</p>
              <SaisiePanel mission={m} forceSaisie={fiche.parcZoneType === 'saisie' && !SAISIE.includes(String(m.source || ''))} onChanged={refresh} />
            </div>
          )}
        </Bloc>
      )}

      {saisie && !police && (
        <Bloc id="bloc-saisie" ico="⚖️" titre="Saisie : réquisitoire, levée, Domaine" teinte="#c39bff">
          <SaisiePanel mission={m} forceSaisie={fiche.parcZoneType === 'saisie' && !SAISIE.includes(String(m.source || ''))} onChanged={refresh} />
        </Bloc>
      )}

      {m.source === 'police_accident' && (
        <Bloc id="bloc-controle" ico="🧾" titre="Contrôle de sortie" teinte="#2de2e6">
          <ExitControlPanel missionId={m.id} status={m.status} refreshKey={0} onChanged={() => {}} />
        </Bloc>
      )}

      {/* Visiteurs : seulement pour un véhicule au parc (Olivier 30/11 : « n'a pas lieu d'être si le véhicule n'est pas en parc »). */}
      {auParc && (
        <Bloc ico="🧑‍💼" titre="Visiteurs" teinte="#2de2e6">
          <VisitorsPanel missionId={m.id} plate={m.vehicle_plate} screenKey="facturation" canManage={m.status === 'parked'} />
        </Bloc>
      )}

      {/* Contacts, interactions et appels réunis (Olivier 30/11). */}
      <Bloc ico="📇" titre="Contacts, appels et interactions" teinte="#3dff8a">
        <FicheContactsPanel missionId={m.id} autresIds={idsDossier} onNote={refresh} />
        <div className="mt-4 pt-3 border-t">
          <p className="text-xs font-bold uppercase tracking-wider text-ink-muted mb-2">📞 Appels</p>
          <AppelsFiche missionId={m.id} />
        </div>
      </Bloc>

      <Bloc ico="🗂️" titre="Documents" teinte="#6fb0ff">
        <ScanDocumentsCard missionId={m.id} />
      </Bloc>

      {/* Abandon et vente : seulement pour un véhicule au parc (Olivier 30/11 : « si hors du parc, pas d'abandon et vente
          possible ») ; un abandon déjà fait reste visible. */}
      {!['cancelled', 'ignored'].includes(String(m.status)) && (auParc || !!m.abandon_at) && (
        <Bloc ico="📝" titre="Abandon et vente" teinte="#6fb0ff">
          <div className="flex flex-col gap-2">
            <AbandonVehiculeButton missionId={m.id} source={m.source} plate={m.vehicle_plate} brand={m.vehicle_brand} model={m.vehicle_model} vin={m.vehicle_vin}
              abandonAt={m.abandon_at ?? null} abandonData={m.abandon_data ?? null} />
            <MettreEnVenteButton missionId={m.id} abandonAt={m.abandon_at ?? null} source={m.source} />
          </div>
        </Bloc>
      )}

      <Bloc ico="🕓" titre={`Historique du dossier (${logs.length})`} teinte="#8f7eb3" large>
        {logs.length === 0 ? <p className="text-sm text-ink-muted">Aucun événement.</p> : (
          <ol className="space-y-2 max-h-[26rem] overflow-y-auto pr-1">
            {logs.map((l: any) => (
              <li key={l.id} className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 text-sm">
                <span className="text-ink-muted tabular-nums">{quand(l.created_at)}</span>
                <span className="text-ink-secondary min-w-0 break-words">{l.notes || l.action}{l.actor?.name ? <span className="text-ink-muted"> · {l.actor.name}</span> : null}{l._lettre ? <span className="ml-1 text-xs font-bold rounded px-1.5 bg-surface-2 border text-ink">{l._lettre}</span> : null}</span>
              </li>
            ))}
          </ol>
        )}
      </Bloc>
    </div>
  )
}
