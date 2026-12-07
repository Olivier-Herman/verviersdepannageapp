// src/app/api/cron/paynovate-releve/route.ts
//
// Relevé Paynovate par un vrai navigateur (Olivier 07/12/2026 : « go »). Le portail est derrière AWS WAF depuis le
// 16/11/2026 : seul un Chrome passe. Avant les passages de Florent (10 h et 14 h) et en fin d'après-midi, on range les
// transactions des 45 derniers jours (src/lib/paynovate-browser.ts) ; le rapprochement Paynovate les lit quand le portail
// refuse l'accès direct. Échec → alerte Telegram à Mobi (un cron en échec doit se voir).

export const dynamic     = 'force-dynamic'
export const maxDuration = 300

import { NextResponse } from 'next/server'
import { withAiContext } from '@/lib/ai/usage'

async function handleGET(req: Request) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const { relevePaynovateNavigateur } = await import('@/lib/paynovate-browser')
    const r = await relevePaynovateNavigateur(45)
    return NextResponse.json({ ok: true, at: r.at, terminaux: r.customers.length, transactions: r.txs.length })
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 300)
    try {
      const { notifierTelegram } = await import('@/lib/notif/heures-mobi')
      const { getBusinessNumber } = await import('@/lib/settings/business')
      await notifierTelegram(await getBusinessNumber('telegram_chat_mobi'), `💳 Relevé Paynovate en échec : ${msg}\nLes versements Paynovate ne se rapprocheront pas tant que le relevé ne passe pas.`, [], 'Paynovate')
    } catch { /* l'alerte ne doit pas masquer l'erreur */ }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}

// Les appels d'IA de ce passage sont comptés sous « cron:paynovate-releve » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  return withAiContext({ declencheur: 'cron:paynovate-releve' }, () => handleGET(...args))
}
