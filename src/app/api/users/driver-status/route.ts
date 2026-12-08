// src/app/api/users/driver-status/route.ts
//
// Retourne le statut de chaque chauffeur (filtre par towsoft_name renseigné) :
//   - en_mission : a au moins une mission active assignée
//   - en_service : forcé par planning de garde (schedule_day/night) ou ping GPS récent (<30min)
//   - hors_service : aucun des deux (chauffeur déconnecté ou hors planning)
// Permet au panel dispatcher d'avoir une vue d'ensemble live.

import { NextResponse }      from 'next/server'
import { getServerSession }  from 'next-auth'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import { isInDaySchedule, isInNightSchedule } from '@/lib/schedule'
import { ensureScheduleLoaded }                from '@/lib/schedule-server'

const FRESH_PING_MIN = 30

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  await ensureScheduleLoaded()

  const supabase = createAdminClient()

  // Chauffeurs = users actifs avec un towsoft_name (= flag canonique).
  // Tri principal = priority_order custom (drag&drop dispatcher), NULL en fin
  // (= chauffeurs non classes), puis fallback alphabetique.
  const { data: drivers, error } = await supabase
    .from('users')
    .select('id, name, schedule_day, schedule_night, location_updated_at, last_location_lat, last_location_lng, priority_order, manual_offline')
    .eq('active', true)
    .not('towsoft_name', 'is', null)
    .neq('towsoft_name', '')
    .order('priority_order', { ascending: true, nullsFirst: false })
    .order('name')

  if (error) {
    console.error('[DriverStatus] query error:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  if (!drivers || drivers.length === 0) return NextResponse.json({ drivers: [] })

  // Missions actives par chauffeur
  // 'delivering' = veh chargé sur le camion -> chauffeur en route vers destination,
  // donc TOUJOURS occupe (bug fix 2026-06-05 : sans ca le panel le marquait vert).
  const { data: activeMissions } = await supabase
    .from('incoming_missions')
    .select('id, assigned_to, client_name, mission_type, status')
    .in('status', ['assigned', 'accepted', 'in_progress', 'delivering'])
    .in('assigned_to', drivers.map(d => d.id))
    // Mission en pause : le chauffeur redevient libre pour le dispatch (Olivier 18/10/2026).
    .is('paused_at', null)

  const STATUS_WEIGHT: Record<string, number> = { delivering: 4, in_progress: 3, accepted: 2, assigned: 1 }
  const missionByDriver = new Map<string, NonNullable<typeof activeMissions>[number]>()
  for (const m of activeMissions ?? []) {
    if (!m.assigned_to) continue
    const existing = missionByDriver.get(m.assigned_to)
    if (!existing || (STATUS_WEIGHT[m.status] ?? 0) > (STATUS_WEIGHT[existing.status] ?? 0)) {
      missionByDriver.set(m.assigned_to, m)
    }
  }

  // Appel police envoyé ou accepté (pas encore de fiche) : le chauffeur est en mission (Olivier 03/12/2026, Matthieu
  // affiché libre pendant l'appel de Dison).
  const { data: appels } = await supabase.from('appels_police').select('id, driver_id, address, status')
    .in('status', ['envoye', 'accepte']).in('driver_id', drivers.map(d => d.id))
  for (const a of (appels || []) as any[]) {
    if (!a.driver_id || missionByDriver.has(a.driver_id)) continue
    missionByDriver.set(a.driver_id, { id: null, assigned_to: a.driver_id, client_name: `Appel police — ${String(a.address || '').trim()}`, mission_type: 'appel_police', status: a.status === 'accepte' ? 'accepted' : 'assigned' } as any)
  }

  const now = new Date()

  // Congés APPROUVÉS couvrant aujourd'hui (date belge) → le chauffeur est
  // HORS SERVICE par défaut, même s'il a la garde ou un ping GPS récent (appli
  // ouverte). Un chauffeur en congé ne doit pas apparaître « en ligne » au
  // dispatch. Olivier 2026-08-09.
  const todayBxl = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now)
  const onLeave = new Set<string>()
  const { data: leaves } = await supabase
    .from('conge_requests')
    .select('user_id')
    .eq('status', 'approved')
    .lte('start_date', todayBxl)
    .gte('end_date', todayBxl)
    .in('user_id', drivers.map(d => d.id))
  for (const l of (leaves || [])) if (l.user_id) onLeave.add(l.user_id as string)
  const result = drivers.map(d => {
    const onConge      = onLeave.has(d.id)
    // Statut MANUEL « Hors ligne » (toggle) → hors service, comme un congé.
    const manualOffline = (d as any).manual_offline === true
    const forceOffline  = onConge || manualOffline
    const m = missionByDriver.get(d.id)
    if (m) {
      return {
        id:             d.id,
        name:           d.name,
        status:         'en_mission' as const,
        mission_id:     m.id,
        client_name:    m.client_name ?? undefined,
        mission_type:   m.mission_type ?? undefined,
        mission_status: m.status,
        schedule_day:   d.schedule_day,
        schedule_night: d.schedule_night,
        on_conge:       onConge,
        manual_offline: manualOffline,
        lat:            d.last_location_lat,
        lng:            d.last_location_lng,
      }
    }

    // Pas en mission → on regarde garde/ping. MAIS un congé approuvé OU le statut
    // manuel « hors ligne » force hors_service, quels que soient garde et ping.
    const inDay   = !!d.schedule_day   && isInDaySchedule(now)
    const inNight = !!d.schedule_night && isInNightSchedule(now)
    const onSchedule = inDay || inNight
    const ageSeconds = d.location_updated_at
      ? Math.floor((now.getTime() - new Date(d.location_updated_at).getTime()) / 1000)
      : null
    const freshPing = ageSeconds != null && ageSeconds < FRESH_PING_MIN * 60

    const status: 'en_service' | 'hors_service' =
      (!forceOffline && (onSchedule || freshPing)) ? 'en_service' : 'hors_service'

    return {
      id:             d.id,
      name:           d.name,
      status,
      schedule_day:   d.schedule_day,
      schedule_night: d.schedule_night,
      on_schedule:    onSchedule,
      fresh_ping:     freshPing,
      on_conge:       onConge,
      manual_offline: manualOffline,
      lat:            d.last_location_lat,
      lng:            d.last_location_lng,
    }
  })

  return NextResponse.json({ drivers: result })
}
