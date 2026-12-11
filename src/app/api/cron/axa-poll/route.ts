// src/app/api/cron/axa-poll/route.ts
//
// Cron : poll go&assist (missions « à affecter ») → crée les fiches `new`. Même
// helper runAxaImport que le bouton manuel (/api/axa/import). Cf lib/axa/import.ts.
//
// Kill-switch : DISABLE_AXA_POLL=true sur Vercel pour désactiver sans redeploy
// (convention VAB/Touring). Actif par défaut.

export const dynamic     = 'force-dynamic'
export const maxDuration = 300

import { NextResponse } from 'next/server'
import { runAxaImport } from '@/lib/axa/import'
import { recordAxaPollResult } from '@/lib/axa/health'
import { runAxaRelogin, axaReloginConfigured } from '@/lib/axa/relogin-run'
import { withAiContext } from '@/lib/ai/usage'
import { AXA_PORTAIL_COUPE, AXA_COUPE_MESSAGE } from '@/lib/axa/coupe'

// Jeton refusé (invalid_grant = les 24 h sont passées) → on se reconnecte
// tout de suite avec les identifiants du portail, puis on rejoue le tour.
async function runAxaImportWithRelogin() {
  try {
    return await runAxaImport({ mode: 'send' })
  } catch (e: any) {
    if (!/invalid_grant|re-login requis|aucun refresh_token/i.test(String(e?.message || '')) || !axaReloginConfigured()) throw e
    const r = await runAxaRelogin('poll')
    if (!r.ok) throw new Error(`${e?.message} — reconnexion automatique : ${r.error || 'échec'}`)
    return await runAxaImport({ mode: 'send' })
  }
}

async function handleGET(req: Request) {
  const authHeader = req.headers.get('authorization')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (AXA_PORTAIL_COUPE) return NextResponse.json({ ok: true, disabled: true, reason: AXA_COUPE_MESSAGE })
  if (process.env.DISABLE_AXA_POLL === 'true') {
    return NextResponse.json({ ok: true, disabled: true, reason: 'DISABLE_AXA_POLL=true' })
  }

  try {
    const result = await runAxaImportWithRelogin()
    console.log(`[cron axa-poll] awaiting=${result.awaiting} imported=${result.imported} skipped=${result.skipped} errors=${result.errors.length}`)
    // Santé visible à l'écran (audit 10/09/2026 : un mois d'échecs muets).
    await recordAxaPollResult({ ok: true, awaiting: result.awaiting }).catch(() => {})
    return NextResponse.json(result)
  } catch (e: any) {
    console.error('[cron axa-poll]', e.message)
    await recordAxaPollResult({ ok: false, error: e?.message }).catch(() => {})
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}


// Les appels d'IA de ce passage sont comptés sous « cron:axa-poll » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  return withAiContext({ declencheur: 'cron:axa-poll' }, () => handleGET(...args))
}
