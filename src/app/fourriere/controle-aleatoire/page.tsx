// src/app/fourriere/controle-aleatoire/page.tsx — liste des contrôles aléatoires du parc (Olivier 17/11/2026) :
// mardi et jeudi 10 h–15 h, samedi 10 h–11 h, 15 véhicules ; les véhicules pas trouvés restent à rechercher.
import { getServerSession } from 'next-auth'
import { redirect }         from 'next/navigation'
import { authOptions }      from '@/lib/auth'
import { sessionAccess }    from '@/lib/access'
import { createAdminClient } from '@/lib/supabase'
import AppShell             from '@/components/layout/AppShell'

export const dynamic = 'force-dynamic'
const fr = (iso?: string | null) => iso ? new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
const ETAT: Record<string, string> = { prevu: 'prévu', demande: 'à faire', en_cours: 'en cours', termine: 'terminé', annule: 'annulé' }

export default async function ControlesAleatoiresPage() {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login?callbackUrl=/fourriere/controle-aleatoire')
  const a = sessionAccess(session, { roles: ['admin', 'superadmin', 'dispatcher'], modules: ['fourriere'] })
  if (!a.ok) redirect('/dashboard?error=fourriere_required')
  const u = session.user as any
  const sb = createAdminClient()
  const { data: cs } = await sb.from('parc_controles_aleatoires').select('*').order('jour', { ascending: false }).limit(30)
  const ids = (cs || []).map((c: any) => c.id)
  const { data: its } = ids.length ? await sb.from('parc_aleatoire_items').select('controle_id, resultat, resolu_at').in('controle_id', ids) : { data: [] as any[] }
  const stats = (id: string) => { const l = (its || []).filter((i: any) => i.controle_id === id); return { n: l.length, ok: l.filter((i: any) => i.resultat === 'present' || i.resultat === 'autre_zone').length, abs: l.filter((i: any) => i.resultat === 'absent').length, ouverts: l.filter((i: any) => i.resultat === 'absent' && !i.resolu_at).length } }
  // Pas trouvés à analyser (Olivier 29/11/2026) : tous les véhicules notés « pas trouvé » et pas encore tranchés, tous contrôles
  // confondus. Ils ne sont plus reproposés au tirage tant qu'ils sont dans cette liste.
  const { data: abs } = await sb.from('parc_aleatoire_items').select('id, controle_id, mission_id, zone_attendue, repondu_at').eq('resultat', 'absent').is('resolu_at', null).order('repondu_at', { ascending: false }).limit(100)
  const absIds = Array.from(new Set(((abs || []) as any[]).map(x => x.mission_id)))
  const { data: absM } = absIds.length ? await sb.from('incoming_missions').select('id, mission_number, vehicle_plate, vehicle_brand, vehicle_model').in('id', absIds) : { data: [] as any[] }
  const fiche = (id: string) => ((absM || []) as any[]).find(m => m.id === id)
  return (
    <AppShell title="Contrôle aléatoire du parc" userRole={u.role || ''} userName={u.name || ''} userEmail={u.email || ''} userId={u.id} userModules={u.modules || []}>
      <div className="p-4 max-w-3xl mx-auto space-y-3">
        <p className="text-sm text-ink-secondary">Mardi et jeudi entre 10 h et 15 h, samedi entre 10 h et 11 h : 15 véhicules tirés au sort à scanner. Les véhicules pas trouvés restent ici jusqu’à ce qu’on sache ce qui s’est passé.</p>
        {(abs || []).length > 0 && (
          <div className="rounded-xl border-2 border-red-300 bg-red-50 p-4 space-y-2">
            <p className="font-bold text-red-800">Pas trouvés à analyser · {(abs || []).length}</p>
            <p className="text-sm text-red-900">Ces véhicules ont été notés « pas trouvé ». Ils ne seront plus proposés dans un contrôle tant qu’ils ne sont pas tranchés : retrouvé, restitué, parti au Domaine, épave ou recherche en cours.</p>
            {((abs || []) as any[]).map(x => { const m = fiche(x.mission_id); return (
              <a key={x.id} href={`/fourriere/controle-aleatoire/${x.controle_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 min-h-[44px]">
                <span className="text-slate-900"><b className="font-mono">{m?.vehicle_plate || '—'}</b> {[m?.vehicle_brand, m?.vehicle_model].filter(Boolean).join(' ')} <span className="text-slate-700">· fiche #{m?.mission_number ?? '—'}</span></span>
                <span className="text-sm text-slate-700">attendu en zone {x.zone_attendue || '—'} · {fr(x.repondu_at)} · <b className="text-red-800">Analyser →</b></span>
              </a>) })}
          </div>
        )}
        {!(cs || []).length && <p className="rounded-xl border p-4 text-ink-secondary">Aucun contrôle pour l’instant. Le premier sera proposé mardi, jeudi ou samedi.</p>}
        {(cs || []).map((c: any) => { const s = stats(c.id); return (
          <a key={c.id} href={`/fourriere/controle-aleatoire/${c.id}`} className={`block rounded-xl border p-4 bg-surface ${s.ouverts ? 'border-red-300' : ''}`}>
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-bold text-ink">{fr(c.prevu_at)}</span>
              <span className="text-sm text-ink-secondary">{ETAT[c.status] || c.status}{c.started_by_name ? ` · ${c.started_by_name}` : ''}</span>
            </div>
            {s.n > 0 && <p className="text-sm text-ink-secondary">{s.ok} présent(s) · {s.abs} pas trouvé(s){s.ouverts ? <b className="text-red-700"> · {s.ouverts} à rechercher</b> : ''}</p>}
          </a>) })}
      </div>
    </AppShell>
  )
}
