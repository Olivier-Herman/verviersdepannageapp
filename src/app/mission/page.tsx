// src/app/mission/page.tsx — Liste des missions du chauffeur connecté
import DriverPauseTag from '@/components/missions/DriverPauseTag'
import { getServerSession }  from 'next-auth'
import { redirect }          from 'next/navigation'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import Link       from 'next/link'
import AppShell   from '@/components/layout/AppShell'
import ParamToast from '@/components/missions/ParamToast'
import { PauseTabs } from './en-pause/EnPauseClient'
import AmbientBackground from '@/components/AmbientBackground'
import NewInterventionButton from '@/components/mission/NewInterventionButton'
import ParcRelivraisonButton from '@/components/mission/ParcRelivraisonButton'
import MissionsDuJourEasterEgg from '@/components/mission/MissionsDuJourEasterEgg'
import { isPreviewOn } from '@/lib/feature-flags'
import LiveActivityCleanup from '@/components/mission/LiveActivityCleanup'
import PointagesAttente from '@/components/missions/PointagesAttente'
import CarteMission, { type MissionCarte } from '@/components/chauffeur/CarteMission'
import { T } from '@/lib/i18n/T'

export const dynamic = 'force-dynamic'

// Début du jour courant (Europe/Brussels) en ISO UTC — pour compter les missions
// « du jour » du chauffeur (easter egg). Robuste été/hiver via l'offset courant.

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  assigned:    { label: 'mission_page.st_assigned',    color: 'text-blue-400'   },
  accepted:    { label: 'mission_page.st_accepted',    color: 'text-indigo-400' },
  in_progress: { label: 'mission_page.st_in_progress', color: 'text-orange-400' },
  delivering:  { label: 'mission_page.st_delivering',  color: 'text-amber-400'  },
  parked:      { label: 'mission_page.st_parked',      color: 'text-purple-400' },
  completed:   { label: 'mission_page.st_completed',   color: 'text-ink-muted'   },
}

export default async function MissionListPage() {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')

  const supabase = createAdminClient()

  const { data: user } = await supabase
    .from('users')
    .select('id, role, roles, name, nav_app')
    .eq('email', session.user.email!)
    .single()

  if (!user) redirect('/dashboard')

  // Missions clôturées ou mises en parc il y a moins de 6h → gardées dans la
  // liste pour que le chauffeur voie ce qu'il vient de finir. Le bouton
  // « Modifier une clôture » côté chauffeur a été retiré le 09/08/2026 ; une
  // correction se fait depuis le dispatch.

  const { data: missions } = await supabase
    .from('incoming_missions')
    .select('id, mission_number, external_id, dossier_number, source, mission_type, incident_type, incident_description, parent_mission_id, status, client_name, vehicle_plate, vehicle_brand, vehicle_model, incident_address, incident_city, incident_lat, incident_lng, destination_lat, destination_lng, received_at, assigned_at, completed_at, parked_at, awaiting_payment, amount_to_collect, payment_amount, paused_at, pause_until')
    .eq('assigned_to', user.id)
    // Olivier 2026-06-17 : une mission 'parked' est en parc (fourrière) → elle
    // sort de la liste active du chauffeur. On garde le cas awaiting_payment
    // (mission à encaisser) même si parked.
    // Olivier 09/09/2026 : les missions clôturées et les mises en parc sont
    // MASQUÉES au chauffeur, tout simplement — le résumé de clôture est son
    // double check, la clôture est définitive. (Du 31/08 au 09/09 elles
    // restaient visibles 6 h.) Le compteur du jour continue de les compter.
    // « À encaisser » ne peut retenir qu'une fiche NON clôturée (en parc, en
    // attente de paiement) : un drapeau oublié sur une fiche terminée ramenait
    // une mission de juillet chez Franck (09/09/2026).
    .or('status.in.(assigned,accepted,in_progress,delivering),and(awaiting_payment.eq.true,status.not.in.(completed,to_invoice,invoiced,cancelled,ignored))')
    .order('assigned_at', { ascending: false })
    .limit(20)

  const active    = missions || []
  // Repère 🪪 « hors du rayon de 100 km » (carte tachygraphe), comme au Dispatch (Olivier 10/12/2026).
  await (await import('@/lib/dispatch/rayon-tachygraphe')).marquerHorsRayon(supabase, active as any[])
  const { count: pausedCount } = await supabase.from('incoming_missions').select('id', { count: 'exact', head: true })
    .not('pause_released_at', 'is', null).is('assigned_to', null).eq('status', 'dispatching')
  // Cartes iPhone à fermer : missions de ce chauffeur terminées ou annulées ces 2 derniers jours.
  const { data: finies } = await supabase.from('incoming_missions').select('id')
    .eq('assigned_to', user.id).in('status', ['completed', 'to_invoice', 'invoiced', 'parked', 'cancelled', 'ignored'])
    .gte('updated_at', new Date(Date.now() - 2 * 864e5).toISOString()).limit(30)
  // Assistant vocal (Olivier 20/09/2026) — pilote Franck via le flag voice_assistant.
  const voiceOn = await isPreviewOn('voice_assistant', String((session.user as any).role || ''), user.id)

  // Espace chauffeur revu (Olivier 29/11/2026, chantier « Vice ») : nouvelles cartes pour les pilotes
  // de `chauffeur_v2` (Franck, Olivier Herman, Mobi). Les autres gardent l'ancienne carte.
  const nouveautes = await isPreviewOn('chauffeur_v2', String((session.user as any).role || ''), user.id)
  let sources: { key: string; label: string; display_color_hex: string | null }[] = []
  const instrParMission = new Map<string, number>()
  const parentsAvecMessage = new Set<string>()
  if (nouveautes && active.length) {
    const ids = active.map(m => m.id)
    const parents = Array.from(new Set(active.map(m => (m as any).parent_mission_id).filter(Boolean))) as string[]
    const [cat, instr, par] = await Promise.all([
      supabase.from('mission_source_catalog').select('key, label, display_color_hex'),
      // Instructions du dispatch pas encore lues par le chauffeur.
      supabase.from('mission_driver_instructions').select('mission_id').in('mission_id', ids).is('acknowledged_at', null),
      // Message laissé à la clôture par le chauffeur de l'enlèvement (affiché en grand sur la fiche de relivraison).
      parents.length ? supabase.from('incoming_missions').select('id, closing_notes').in('id', parents) : Promise.resolve({ data: [] as any[] }),
    ])
    sources = (cat.data || []) as any
    for (const r of (instr.data || []) as any[]) instrParMission.set(r.mission_id, (instrParMission.get(r.mission_id) || 0) + 1)
    for (const r of (par.data || []) as any[]) if (String(r.closing_notes || '').trim()) parentsAvecMessage.add(r.id)
  }

  // Easter egg : missions du chauffeur AUJOURD'HUI + RECORD PERSO (meilleure journée).
  // On récupère les dates d'assignation (léger : timestamps only), on groupe par
  // jour belge et on prend le max. Le jour courant est inclus → on distingue le
  // record HORS aujourd'hui pour détecter un nouveau record.
  const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date())
  const { data: hist } = await supabase
    .from('incoming_missions')
    .select('assigned_at')
    .eq('assigned_to', user.id)
    .not('assigned_at', 'is', null)
    .order('assigned_at', { ascending: false })
    .limit(6000)
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' })
  const byDay = new Map<string, number>()
  for (const r of hist || []) {
    const k = dayFmt.format(new Date((r as any).assigned_at))
    byDay.set(k, (byDay.get(k) || 0) + 1)
  }
  const todayCount = byDay.get(todayKey) || 0
  let prevBest = 0
  for (const [k, n] of byDay) if (k !== todayKey && n > prevBest) prevBest = n
  const record    = Math.max(prevBest, todayCount)
  const newRecord = todayCount > prevBest && todayCount > 0

  return (
    <AppShell
      title="Mes Missions"
      userRole={user.role ?? (session.user as any).role ?? ''}
      userName={user.name ?? ''}
      userModules={(session.user as any).modules ?? []}
    >
      <LiveActivityCleanup ids={(finies || []).map((f: any) => f.id)} />
      {/* Pointages faits sans réseau : envoyés aussi depuis la liste (28/10/2026) */}
      <PointagesAttente />
      {/* Wrapper relatif pour positionner le FAB */}
      <AmbientBackground>
        <div className="px-4 lg:px-8 py-6 max-w-2xl mx-auto space-y-6 pb-24 ambient-fade-up">

          {/* Easter egg discret : date du jour → 3 taps = compteur du jour + record perso */}
          {/* Pause remise au dispatch (Olivier 29/10/2026) : onglets « Mes missions / En pause (n) » + confirmation. */}
          <ParamToast param="remise" k="pause_transfer.released_toast" />
          <PauseTabs active="mine" count={pausedCount || 0} />

          <MissionsDuJourEasterEgg count={todayCount} record={record} newRecord={newRecord} firstName={(user.name || '').split(' ')[0]} />
          {voiceOn && (
            <Link href="/mission/vocal" className="block w-full rounded-2xl bg-brand text-white text-center font-bold py-4 shadow-md active:scale-[0.98]"><T k="mission_page.dictate" /></Link>
          )}

          {active.length === 0 && (
            <div className="text-center py-16 text-ink-faint">
              {nouveautes ? (
                // Espace chauffeur revu (Olivier 29/11/2026) : photo d'un plateau Verviers Dépannage au lieu de l'emoji.
                <div aria-hidden className="mx-auto mb-5 w-full max-w-xs aspect-square overflow-hidden rounded-3xl shadow-card border">
                  <img src="/chauffeur/vide-jour.webp" alt="" className="w-full h-full object-cover dark:hidden" />
                  <img src="/chauffeur/vide-nuit.webp" alt="" className="w-full h-full object-cover hidden dark:block" />
                </div>
              ) : <p className="text-4xl mb-4">🚗</p>}
              <p className="font-medium text-ink mb-1"><T k="mission_page.none_title" /></p>
              <p className="text-sm mb-6"><T k="mission_page.none_hint" /></p>
              <NewInterventionButton variant="cta" />
            </div>
          )}

          {active.length > 0 && (
            <div>
              <h2 className="text-ink-muted text-xs font-semibold uppercase tracking-widest mb-3"><T k="driver_list.in_progress" /></h2>
              {nouveautes ? (
                <div className="space-y-3">
                  {active.map(m => {
                    const src = sources.find(x => x.key === m.source)
                    return (
                      <CarteMission key={m.id} m={m as unknown as MissionCarte}
                        source={src?.label || String(m.source || '').replace(/_/g, ' ')}
                        couleur={src?.display_color_hex || 'rgb(var(--brand-rgb))'}
                        instructions={instrParMission.get(m.id) || 0}
                        messageChauffeur={!!(m as any).parent_mission_id && parentsAvecMessage.has((m as any).parent_mission_id)} />
                    )
                  })}
                </div>
              ) : (
              <div className="space-y-2">
                {active.map(m => {
                  const st = STATUS_LABELS[m.status] || { label: '', color: 'text-ink-secondary' }
                  return (
                    <Link key={m.id} href={`/mission/${m.id}`}
                      className={`block bg-surface hover:border-brand/50 rounded-2xl p-4 transition-all ${(m as any).paused_at ? 'border-2 border-orange-500 ring-2 ring-orange-400/60' : 'border'}`}>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-ink-secondary text-xs font-mono">{(m as any).mission_number != null ? `#${(m as any).mission_number}` : (m.dossier_number || m.external_id)}</span>
                        <span className={`text-xs font-semibold ${st.color}`}>{st.label ? <T k={st.label} /> : m.status}</span>
                      </div>
                      {m.status === 'assigned' ? (
                        // Pas encore acceptée = verrouillée : la commune seulement (Olivier 14/10/2026).
                        <>
                          <p className="text-ink font-semibold">{m.incident_city || <T k="mission_page.new_mission" />}</p>
                          <p className="text-ink-secondary text-sm"><T k="mission_page.locked" /></p>
                        </>
                      ) : (
                        <>
                          <p className="text-ink font-semibold">{m.client_name || <T k="mission_page.unknown_client" />}</p>
                          <p className="text-ink-secondary text-sm">{m.vehicle_brand} {m.vehicle_model} — {m.vehicle_plate}</p>
                          <p className="text-ink-muted text-xs mt-1">{m.incident_address}{m.incident_city ? `, ${m.incident_city}` : ''}</p>
                        </>
                      )}
                      {(m as any).paused_at && <DriverPauseTag until={(m as any).pause_until} />}
                    </Link>
                  )
                })}
              </div>
              )}
            </div>
          )}

        </div>

        {/* ── FAB Nouvelle intervention ─────────────────────────────────── */}
        <NewInterventionButton variant="fab" />
        {/* Parc de relivraison : le chauffeur peut sortir lui-même un véhicule du
            parc K sans avoir à scanner un QR qui n'est pas encore collé dessus. */}
        <ParcRelivraisonButton />
      </AmbientBackground>
    </AppShell>
  )
}
