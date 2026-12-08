// src/app/api/dispatch/releve/route.ts — « Relever les assistances maintenant » (nouveau Dispatch).
//
// Olivier 03/12/2026 : le nouveau Dispatch n'a plus les boutons d'import manuel (VAB, AXA, Touring) ; attendre le
// passage automatique est parfois long. Un seul geste relève tout d'un coup : VAB, AXA go&assist, Touring COMEX,
// Allianz (nouvelles missions) et les boîtes mail des missions (IMA/Kaze, Mondial…). Mêmes fonctions que les tâches
// automatiques et les anciens boutons : une mission déjà importée n'est jamais recréée.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { withAiContext } from '@/lib/ai/usage'

type Bilan = { source: string; ok: boolean; nouvelles: number; detail?: string }

const avecDelai = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('trop long, la relève automatique prendra le relais')), ms))])

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Non connecté' }, { status: 401 })
  const u = session.user as any
  const roles: string[] = Array.isArray(u.roles) ? u.roles : [u.role].filter(Boolean)
  if (!['admin', 'superadmin', 'dispatcher'].some(r => u.role === r || roles.includes(r))) return NextResponse.json({ error: 'Réservé au dispatch' }, { status: 403 })

  const origin = new URL(req.url).origin
  const run = async (source: string, f: () => Promise<{ nouvelles: number; detail?: string }>): Promise<Bilan> => {
    try { const r = await avecDelai(f(), 50_000); return { source, ok: true, ...r } }
    catch (e: any) { return { source, ok: false, nouvelles: 0, detail: String(e?.message || e).slice(0, 160) } }
  }

  const bilans = await withAiContext({ declencheur: 'dispatch:releve-manuelle' }, () => Promise.all([
    run('VAB', async () => {
      const { runVabImport } = await import('@/lib/vab/import')
      const r: any = await runVabImport({ mode: 'send' })
      return { nouvelles: Number(r?.success || 0), detail: r?.failed ? `${r.failed} en erreur` : undefined }
    }),
    run('AXA', async () => {
      const { runAxaImport } = await import('@/lib/axa/import')
      const r: any = await runAxaImport({ mode: 'send' })
      return { nouvelles: Number(r?.imported || 0), detail: r?.errors?.length ? r.errors.slice(0, 2).join(' · ') : undefined }
    }),
    run('Touring', async () => {
      const { runTouringImport } = await import('@/lib/touring/import')
      const r: any = await runTouringImport({ mode: 'send' })
      return { nouvelles: Number(r?.created || 0), detail: r?.failed ? `${r.failed} en erreur` : undefined }
    }),
    run('Allianz', async () => {
      const { pollAllianzNouvelles } = await import('@/lib/allianz/poll-nouvelles')
      const r: any = await pollAllianzNouvelles()
      if (!r?.ok) throw new Error(r?.erreur || 'Hexalite indisponible')
      return { nouvelles: Number(r?.creees?.length || 0) }
    }),
    run('Mails', async () => {
      // Les boîtes mail des missions : même passage que la tâche de 5 minutes (appel interne avec son secret).
      const r = await fetch(`${origin}/api/cron/poll-missions`, { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }, cache: 'no-store' })
      const d: any = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`)
      return { nouvelles: Number(d?.new ?? d?.inserted ?? 0) }
    }),
  ]))

  const total = bilans.reduce((s, b) => s + b.nouvelles, 0)
  return NextResponse.json({ ok: true, total, bilans })
}
