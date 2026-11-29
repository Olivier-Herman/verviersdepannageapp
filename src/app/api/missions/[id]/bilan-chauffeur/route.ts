// GET /api/missions/[id]/bilan-chauffeur — ce que montre l'écran « Mission réussie » au chauffeur
// (Olivier 29/11/2026, chantier « Vice ») : clôture chez l'assistance partie ou non, photos arrivées au bureau,
// montant encaissé auprès du client (jamais le prix facturé à l'assistance), nombre de missions finies aujourd'hui.
// Lecture seule. Réservé au chauffeur de la mission ou au personnel du bureau.
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

const BUREAU = ['admin', 'superadmin', 'dispatcher', 'facturation', 'fourriere']
// Traces de l'historique qui disent qu'une clôture part automatiquement chez l'assistance.
const CLOTURE_OK = ['touring_closed', 'vab_closed']
const CLOTURE_KO = ['assistance_close_error']
const CLOTURE_ATTENDUE = /^(touring|vab)_/

function debutJourBruxelles(): string {
  // Minuit à Bruxelles en heure universelle, quel que soit le fuseau du serveur :
  // date du jour à Bruxelles, moins l'écart entre l'heure de Bruxelles et l'heure universelle (1 h l'hiver, 2 h l'été).
  const now = new Date()
  const jour = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now)
  const ecart = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Brussels' })).getTime()
              - new Date(now.toLocaleString('en-US', { timeZone: 'UTC' })).getTime()
  return new Date(Date.parse(`${jour}T00:00:00Z`) - ecart).toISOString()
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  const u = session?.user as any
  if (!u?.email) return NextResponse.json({ error: 'Non connecté' }, { status: 401 })
  const sb = createAdminClient()
  const { data: moi } = await sb.from('users').select('id, role, roles').eq('email', u.email).maybeSingle()
  const { data: m } = await sb.from('incoming_missions')
    .select('id, assigned_to, source, driver_photos, payment_amount, payment_mode, payment_collected_at')
    .eq('id', params.id).maybeSingle()
  if (!moi || !m) return NextResponse.json({ error: 'Introuvable' }, { status: 404 })
  const roles: string[] = [moi.role, ...((moi as any).roles || [])].filter(Boolean)
  if (m.assigned_to !== moi.id && !roles.some(r => BUREAU.includes(r))) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 })

  const [logs, cat, jour] = await Promise.all([
    sb.from('mission_logs').select('action, created_at').eq('mission_id', m.id).order('created_at', { ascending: false }).limit(200),
    m.source ? sb.from('mission_source_catalog').select('label').eq('key', m.source).maybeSingle() : Promise.resolve({ data: null as any }),
    sb.from('incoming_missions').select('id', { count: 'exact', head: true })
      .eq('assigned_to', m.assigned_to).in('status', ['completed', 'to_invoice', 'invoiced', 'parked'])
      .gte('completed_at', debutJourBruxelles()),
  ])
  const actions = ((logs.data || []) as any[]).map(l => String(l.action))
  // La plus récente des deux l'emporte (une reprise réussie après une erreur).
  const dernier = actions.find(a => CLOTURE_OK.includes(a) || CLOTURE_KO.includes(a))
  const attendue = actions.some(a => CLOTURE_ATTENDUE.test(a))
  const assistance = dernier ? (CLOTURE_OK.includes(dernier) ? 'ok' : 'erreur') : attendue ? 'attente' : null

  const encaisse = Number(m.payment_amount || 0)
  return NextResponse.json({
    assistance, assistanceNom: (cat.data as any)?.label || null,
    photos: Array.isArray(m.driver_photos) ? m.driver_photos.length : 0,
    encaisse: encaisse > 0 && m.payment_collected_at ? encaisse : null,
    mode: m.payment_mode || null,
    jour: jour.count || 0,
  })
}
