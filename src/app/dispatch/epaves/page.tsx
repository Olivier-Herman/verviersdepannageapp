// src/app/dispatch/epaves/page.tsx — « Épaves à décider » (Olivier 04/12/2026) : abandons et mises en épave en attente
// de la décision CPR ou Axel, depuis combien de temps, qui a été prévenu ; décisions des 30 derniers jours.
import { getServerSession } from 'next-auth'
import { redirect }         from 'next/navigation'
import { authOptions }      from '@/lib/auth'
import { sessionAccess }    from '@/lib/access'
import { createAdminClient } from '@/lib/supabase'
import AppShell             from '@/components/layout/AppShell'
import { vehiculeTexte, LIBELLE_CHOIX, type ChoixEpave } from '@/lib/epaves/decision'

export const dynamic = 'force-dynamic'
const fr = (iso?: string | null) => iso ? new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
const depuis = (iso: string) => { const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000); return h < 1 ? 'moins d’une heure' : h < 48 ? `${h} h` : `${Math.floor(h / 24)} jours` }
const ORIGINE: Record<string, string> = { abandon: 'abandon volontaire', epave: 'mis en épave au parc', parti: 'déjà parti (relevé ou contrôle)' }

export default async function EpavesPage() {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login?callbackUrl=/dispatch/epaves')
  const a = sessionAccess(session, { roles: ['admin', 'superadmin', 'dispatcher'], modules: ['fourriere'] })
  if (!a.ok) redirect('/dashboard?error=access_denied')
  const u = session.user as any
  const sb = createAdminClient()
  const cols = 'id, mission_number, vehicle_plate, vehicle_brand, vehicle_model, abandon_at, abandon_data, epave_demande_at, epave_origine, epave_decision, epave_decision_at, epave_decision_by, epave_rappel_at, epave_relais_at, epave_alerte_at'
  const [{ data: attente }, { data: decidees }] = await Promise.all([
    sb.from('incoming_missions').select(cols).not('epave_demande_at', 'is', null).is('epave_decision', null).order('epave_demande_at'),
    sb.from('incoming_missions').select(cols).gte('epave_decision_at', new Date(Date.now() - 30 * 86_400_000).toISOString()).order('epave_decision_at', { ascending: false }).limit(100),
  ])
  const ids = Array.from(new Set(((decidees || []) as any[]).map(m => m.epave_decision_by).filter(Boolean)))
  const { data: us } = ids.length ? await sb.from('users').select('id, name').in('id', ids) : { data: [] as any[] }
  const nom = (id: string | null) => (id && ((us || []) as any[]).find(x => x.id === id)?.name) || '—'
  return (
    <AppShell title="Épaves à décider" userRole={u.role || ''} userName={u.name || ''} userEmail={u.email || ''} userId={u.id} userModules={u.modules || []}>
      <div className="p-4 max-w-3xl mx-auto space-y-4">
        <p className="text-sm text-ink-secondary">Chaque abandon volontaire et chaque mise en épave attend ici qu’Axel choisisse CPR ou Axel. L’étiquette sort au parc dès la décision. Sans réponse : rappel à Axel après 24 h, Momo reçoit la même demande après 48 h, alerte à Mobi après 72 h.</p>

        <section className="space-y-2">
          <h2 className="font-bold text-ink">En attente · {(attente || []).length}</h2>
          {!(attente || []).length && <p className="text-sm text-ink-muted rounded-xl border bg-surface px-3 py-3">Aucune épave en attente de décision.</p>}
          {((attente || []) as any[]).map(m => {
            const age = Date.now() - new Date(m.epave_demande_at).getTime()
            const rappelManquant = age > 25 * 3_600_000 && !m.epave_rappel_at
            return (
              <a key={m.id} href={`/dispatch/epaves/${m.id}`} className={`block rounded-xl border-2 px-3 py-3 min-h-[44px] ${age > 48 * 3_600_000 ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-gray-900">{vehiculeTexte(m)}</span>
                  <span className="text-xs font-semibold text-gray-800">attend depuis {depuis(m.epave_demande_at)}</span>
                </div>
                <p className="text-xs text-gray-700 mt-1">Fiche #{m.mission_number} · {ORIGINE[m.epave_origine] || '—'} · demandé {fr(m.epave_demande_at)}</p>
                <p className="text-xs text-gray-700">Prévenus : Axel{m.epave_rappel_at ? ` (rappel ${fr(m.epave_rappel_at)})` : ''}{m.epave_relais_at ? ` · Momo (${fr(m.epave_relais_at)})` : ''}{m.epave_alerte_at ? ` · alerte à Mobi (${fr(m.epave_alerte_at)})` : ''}</p>
                {rappelManquant && <p className="text-xs font-semibold text-red-800 mt-1">⚠ Le rappel de 24 h n’est pas parti : prévenir Mobi.</p>}
              </a>
            )
          })}
        </section>

        <section className="space-y-2">
          <h2 className="font-bold text-ink">Décidées (30 derniers jours) · {(decidees || []).length}</h2>
          {!(decidees || []).length && <p className="text-sm text-ink-muted rounded-xl border bg-surface px-3 py-3">Aucune décision ces 30 derniers jours.</p>}
          {((decidees || []) as any[]).map(m => (
            <a key={m.id} href={`/dispatch/epaves/${m.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-surface px-3 py-2 min-h-[44px]">
              <span className="text-sm text-ink">{vehiculeTexte(m)} <span className="text-ink-muted">· #{m.mission_number}</span></span>
              <span className="text-xs text-ink-secondary"><b className="text-ink">{LIBELLE_CHOIX[m.epave_decision as ChoixEpave]}</b> · {nom(m.epave_decision_by)} · {fr(m.epave_decision_at)}</span>
            </a>
          ))}
        </section>
      </div>
    </AppShell>
  )
}
