// GET /api/cron/epaves-relances — « Épave à décider » sans réponse : rappel au décideur (Axel) après 24 h, même
// demande à Momo après 48 h, alerte Supervision à Mobi après 72 h. Toutes les heures. Olivier 04/12/2026.
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { relancerEpaves } from '@/lib/epaves/decision'

export const dynamic     = 'force-dynamic'
export const maxDuration = 60

export async function GET(req: Request) {
  const auth = req.headers.get('authorization')
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const r = await relancerEpaves(createAdminClient())
    return NextResponse.json({ ok: true, ...r })
  } catch (e: any) {
    console.error('[cron epaves-relances]', e?.message || e)
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
