// Carte d'une mission dans « Mes missions », espace chauffeur revu (Olivier 29/11/2026, chantier « Vice »).
// Réservée aux pilotes de la préversion `chauffeur_v2` (Franck, Olivier Herman, Mobi) ; les autres gardent l'ancienne carte.
// Règles :
//  - rien de ce que montrait l'ancienne carte ne disparaît (numéro, statut, client, marque, modèle, plaque, adresse, pause) ;
//  - en plus : type de mission, assistance avec sa couleur, panne, avancement en 4 crans ;
//  - une mission pas encore acceptée reste verrouillée comme aujourd'hui (Olivier 14/10/2026 et 29/11/2026) :
//    type, assistance et commune seulement, sans client, adresse, véhicule ni panne ;
//  - ce qui est écrit POUR le chauffeur se voit dès la liste (Olivier 29/11/2026) : instructions du dispatch
//    pas encore lues, message laissé par le chauffeur précédent.
import Link from 'next/link'
import { T } from '@/lib/i18n/T'
import DriverPauseTag from '@/components/missions/DriverPauseTag'

export type MissionCarte = {
  id: string
  mission_number: number | null
  dossier_number: string | null
  external_id: string | null
  source: string | null
  mission_type: string | null
  incident_type: string | null
  incident_description: string | null
  parent_mission_id: string | null
  status: string
  client_name: string | null
  vehicle_plate: string | null
  vehicle_brand: string | null
  vehicle_model: string | null
  incident_address: string | null
  incident_city: string | null
  paused_at: string | null
  pause_until: string | null
  hors_rayon_km?: number
}

// Même lecture que la fiche (DriverClient : isREM / isRELMission).
const AUTRES = ['remorquage', 'rem', 'depannage', 'dsp', 'reparation_place', 'transport', 'trajet_vide', 'rem+rel']
export function typeMission(m: Pick<MissionCarte, 'mission_type' | 'incident_type' | 'parent_mission_id'>): 'rel' | 'rem' | 'dsp' | 'autre' {
  const mt = (m.mission_type || '').toLowerCase().trim()
  if (mt === 'relivraison' || mt === 'rel' || m.incident_type === 'relivraison' || (!!m.parent_mission_id && !AUTRES.includes(mt))) return 'rel'
  if (['rem', 'remorquage', 'transport'].includes(mt)) return 'rem'
  if (['dsp', 'depannage', 'reparation_place'].includes(mt)) return 'dsp'
  return 'autre'
}

// Panne lisible : les assistances envoient « retroviseurs//U2//P1//0000 0444//Incident//vandalisme ».
// Affichage seulement, la donnée ne change pas (même règle que le Dispatch).
export function panneLisible(t?: string | null): string {
  if (!t) return ''
  if (/^Relivraison après mise en parc/i.test(t)) return ''
  if (!t.includes('//')) return t.trim()
  const vus = new Set<string>(), morceaux: string[] = []
  for (const brut of t.split('//')) {
    const x = brut.trim()
    if (!x || /^[A-Z]{1,2}\d{1,2}$/.test(x) || /^[\d\s.\-/]+$/.test(x)) continue
    const k = x.toLowerCase()
    if (vus.has(k)) continue
    vus.add(k); morceaux.push(morceaux.length ? x.toLowerCase() : x.charAt(0).toUpperCase() + x.slice(1).toLowerCase())
  }
  return morceaux.join(' · ') || t.trim()
}

// Avancement en 4 crans d'après le statut de la fiche.
const CRAN: Record<string, number> = { assigned: 0, accepted: 1, in_progress: 2, delivering: 3, parked: 3 }
const STATUT_CLE: Record<string, string> = {
  assigned: 'driver_list.st_assigned', accepted: 'driver_list.st_accepted', in_progress: 'driver_list.st_in_progress',
  delivering: 'driver_list.st_delivering', parked: 'driver_list.st_parked',
}
const STATUT_TON: Record<string, string> = {
  assigned: 'bg-critical-soft text-critical', accepted: 'bg-info-soft text-info', in_progress: 'bg-warning-soft text-warning',
  delivering: 'bg-success-soft text-success', parked: 'bg-purple-soft text-purple',
}
const TYPE_CLE = { rel: 'mission_detail.lock_type_rel', rem: 'mission_detail.lock_type_rem', dsp: 'mission_detail.lock_type_dsp', autre: 'mission_detail.lock_type_other' } as const

export default function CarteMission({ m, source, couleur, instructions, messageChauffeur }: {
  m: MissionCarte
  source: string
  couleur: string           // couleur de l'assistance (hex), pour la bande de gauche
  instructions: number      // instructions du dispatch pas encore lues
  messageChauffeur: boolean // le chauffeur précédent (enlèvement) a laissé un message
}) {
  const verrou = m.status === 'assigned'
  const cran = CRAN[m.status] ?? 0
  const type = typeMission(m)
  const panne = panneLisible(m.incident_description)
  const numero = m.mission_number != null ? `#${m.mission_number}` : (m.dossier_number || m.external_id || '')
  const vehicule = [m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ')
  const adresse = [m.incident_address, m.incident_city].filter(Boolean).join(', ')

  return (
    <Link href={`/mission/${m.id}`}
      className={`relative block overflow-hidden rounded-2xl bg-surface shadow-card transition-all active:scale-[0.99] hover:border-brand/50 ${m.paused_at ? 'border-2 border-alert-fill ring-2 ring-alert-fill/40' : verrou ? 'border-2 border-critical-fill/60' : 'border'}`}>
      <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ background: couleur }} />
      <div className="pl-5 pr-4 py-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${STATUT_TON[m.status] || 'bg-surface-hover text-ink-secondary'}`}>
            {verrou && <span aria-hidden className="w-2 h-2 rounded-full bg-critical animate-pulse" />}
            <T k={STATUT_CLE[m.status] || 'driver_list.st_other'} />
          </span>
          {/* Hors du rayon de 100 km du dépôt : petit rappel de la carte tachygraphe, sans texte (Olivier 10/12/2026). */}
          {m.hors_rayon_km ? <span aria-hidden className="mr-auto text-[15px] leading-none opacity-80">🪪</span> : null}
          <span className="text-ink-muted text-xs font-mono">{numero}</span>
        </div>

        <div className="flex items-baseline justify-between gap-3">
          <p className="font-vice text-[22px] leading-tight text-ink tracking-wide"><T k={TYPE_CLE[type]} /></p>
          <span className="shrink-0 text-xs font-bold uppercase tracking-wider" style={{ color: couleur }}>{source}</span>
        </div>

        {verrou ? (
          <>
            <p className="text-ink font-semibold">📍 {m.incident_city || <T k="driver_list.new_mission" />}</p>
            <p className="text-ink-secondary text-sm">🔒 <T k="driver_list.locked" /></p>
          </>
        ) : (
          <>
            <p className="text-ink font-semibold">{m.client_name || <T k="driver_list.unknown_client" />}</p>
            {(vehicule || m.vehicle_plate) && (
              <p className="flex flex-wrap items-center gap-2 text-ink-secondary text-sm">
                {vehicule && <span>{vehicule}</span>}
                {m.vehicle_plate && <span className="font-mono text-[13px] px-1.5 rounded border border-critical/60 text-ink bg-surface-2">{m.vehicle_plate}</span>}
              </p>
            )}
            {panne && <p className="text-ink text-sm">🔧 <span className="text-ink-secondary">{panne}</span></p>}
            {adresse && <p className="text-ink-muted text-xs">{adresse}</p>}
          </>
        )}

        {!verrou && (instructions > 0 || messageChauffeur) && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {instructions > 0 && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-warning-soft text-warning px-2 py-1 text-xs font-bold">
                📝 <T k={instructions > 1 ? 'driver_list.instructions_n' : 'driver_list.instructions_1'} params={{ n: instructions }} />
              </span>
            )}
            {messageChauffeur && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-alert-soft text-alert px-2 py-1 text-xs font-bold">
                ⚠️ <T k="driver_list.previous_driver" />
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-4 gap-1 pt-1" aria-hidden>
          {[0, 1, 2, 3].map(i => (
            <i key={i} className={`h-1.5 rounded-full ${i < cran ? 'bg-success-fill' : i === cran ? 'bg-brand' : 'bg-surface-hover'}`} />
          ))}
        </div>
        {m.paused_at && <DriverPauseTag until={m.pause_until} />}
      </div>
    </Link>
  )
}
