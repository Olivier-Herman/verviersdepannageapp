// src/app/api/cron/pin-reminder/route.ts
//
// Rappel HEBDOMADAIRE (le lundi, Olivier 11/12/2026 ; quotidien avant) « définis ton code de validation » : tant qu'un utilisateur
// actif n'a pas de code (verify_pin_hash null), on lui renvoie la notif chaque
// jour avec le lien direct vers /profil#pin. Olivier 2026-08-03.

import { NextRequest, NextResponse } from 'next/server'
import { gardeHeureBxl } from '@/lib/cron/heure-bxl'
import { createAdminClient } from '@/lib/supabase'
import { sendNotificationToMany } from '@/lib/notifications/send'
import { withAiContext } from '@/lib/ai/usage'

export const dynamic    = 'force-dynamic'
export const fetchCache  = 'force-no-store'
export const maxDuration = 60

const PAYLOAD = {
  title:      '🔐 Choisis ton code de signature',
  body:       'Il te manque ton code personnel à 4 chiffres (pour confirmer un encaissement inférieur au montant d\'une mission). Tape ici pour le créer en 10 secondes.',
  action_url: '/definir-code',
}

async function handleGET(req: NextRequest) {
  const auth = req.headers.get('authorization')
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const sb = createAdminClient()
  // Hors partenaires externes (garages) : non concernés par le code de validation.
  const EXCLUDED = ['garage', 'partner']
  const { data: users } = await sb.from('users').select('id, role, roles, email').eq('active', true).is('verify_pin_hash', null)
  // Comptes exclus des écrans d'ouverture (compte de test d'Apple…) et comptes d'essai (adresse en .invalid) : pas de rappel.
  const { data: cfg } = await sb.from('app_settings').select('value').eq('key', 'obligations_ouverture').maybeSingle()
  let exclus: string[] = []
  try { exclus = JSON.parse(String(cfg?.value || '{}')).exclus || [] } catch { /* réglage illisible : personne d'exclu */ }
  const ids = (users || [])
    .filter((u: any) => !exclus.includes(u.id) && !/\.invalid$/i.test(u.email || ''))
    .filter((u: any) => { const rs = new Set([u.role || '', ...(Array.isArray(u.roles) ? u.roles : [])]); return !EXCLUDED.some(r => rs.has(r)) })
    .map((u: any) => u.id)
  if (!ids.length) return NextResponse.json({ ok: true, without_pin: 0, sent: 0 })
  const res = await sendNotificationToMany(ids, 'pin_setup_reminder', PAYLOAD)
  return NextResponse.json({ ok: true, without_pin: ids.length, ...res })
}


// Les appels d'IA de ce passage sont comptés sous « cron:pin-reminder » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  // Heure de Bruxelles (11 h) malgré le changement d'heure : planifiée deux fois en UTC (25/10/2026).
  if (args[0].headers.get('authorization') === `Bearer ${process.env.CRON_SECRET}`) { const g = await gardeHeureBxl(args[0], 'pin-reminder', [11]); if (g) return g }
  return withAiContext({ declencheur: 'cron:pin-reminder' }, () => handleGET(...args))
}
