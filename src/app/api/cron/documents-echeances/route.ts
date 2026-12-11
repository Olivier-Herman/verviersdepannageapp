// Tâche quotidienne : alertes d'échéance des documents des chauffeurs (Olivier 11/12/2026).
// Un échec se voit : réponse 500 et trace dans `documents_echeances_last_run`.
import { NextResponse }       from 'next/server'
import { createAdminClient }  from '@/lib/supabase'
import { alertesEcheances }   from '@/lib/documents/echeances'
import { gardeHeureBxl }      from '@/lib/cron/heure-bxl'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

async function trace(v: Record<string, unknown>) {
  try { await createAdminClient().from('app_settings').upsert({ key: 'documents_echeances_last_run', value: JSON.stringify({ at: new Date().toISOString(), ...v }) }, { onConflict: 'key' }) } catch { /* jamais bloquant */ }
}

export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // 8 h à Bruxelles malgré le changement d'heure : planifiée deux fois en temps universel.
  const g = await gardeHeureBxl(req, 'documents-echeances', [8]); if (g) return g
  try {
    const r = await alertesEcheances()
    await trace({ ok: !r.erreurs.length, ...r })
    return NextResponse.json({ ok: !r.erreurs.length, ...r }, { status: r.erreurs.length ? 500 : 200 })
  } catch (e: any) {
    await trace({ ok: false, erreur: e?.message || String(e) })
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
