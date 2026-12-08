// src/app/dashboard/page.tsx
import { getServerSession }  from 'next-auth'
import { redirect }          from 'next/navigation'
import { authOptions }       from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase'
import DashboardClient       from './DashboardClient'
import { readWorkMode }       from '@/lib/work-mode'
import { accesPaiements }     from '@/lib/paiements/acces'
import { isPreviewOn }        from '@/lib/feature-flags'
import AppShell               from '@/components/layout/AppShell'
import TableauChauffeur, { type Tuile } from '@/components/chauffeur/TableauChauffeur'
import { lireTableauChauffeur } from '@/lib/chauffeur/tableau'
import AccueilBureau from '@/components/bureau/AccueilBureau'
import { lireAccueilBureau } from '@/lib/bureau/accueil'
import { chauffeurModules }   from '@/lib/work-mode-view'
import { MAIN_ACTIONS, MODULES, actionVisible } from '@/lib/dashboard/actions'
import { fonctionsMasquees } from '@/lib/dashboard/masquees'

const ROLES_BUREAU = ['admin', 'superadmin', 'dispatcher', 'facturation', 'fourriere']

export const dynamic  = 'force-dynamic'
export const revalidate = 0

export default async function DashboardPage({ searchParams }: { searchParams?: Record<string, string | string[] | undefined> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')

  const supabase = createAdminClient()
  const user = session.user as any

  // Vérifier si le chauffeur a un towsoft_name configuré
  const { data: dbUser } = await supabase
    .from('users')
    .select('towsoft_name')
    .eq('email', user.email!)
    .maybeSingle()

  // Tableau de bord chauffeur en « menu de jeu » (Olivier 29/11/2026) : préversion chauffeur_v2. Pour un chauffeur
  // (ou une personne en mode Chauffeur) ; un pilote du bureau peut l'ouvrir avec /dashboard?vue=chauffeur pour l'essayer.
  // Le renvoi ?redirect= des notifications reste géré par l'ancien tableau de bord.
  const roles: string[] = [user.role, ...(Array.isArray(user.roles) ? user.roles : [])].filter(Boolean)
  const chauffeurSeul = user.role === 'driver' || (roles.includes('driver') && !roles.some(r => ROLES_BUREAU.includes(r)))
  const work = await readWorkMode(user)
  const veutVue = searchParams?.vue === 'chauffeur'
  if (!searchParams?.redirect && (chauffeurSeul || work.mode === 'chauffeur' || veutVue) && await isPreviewOn('chauffeur_v2', user.role, user.id)) {
    const d = await lireTableauChauffeur(user.email!)
    if (d) {
      const mods: string[] = chauffeurSeul || work.mode === 'chauffeur' || veutVue ? chauffeurModules(user.modules || []) : (user.modules || [])
      const a = (m: string) => mods.includes(m)
      const tuiles: Tuile[] = [
        a('driver_missions') && { id: 'missions', href: '/mission', ico: '🚛', cle: 'tableau_ch.t_missions', sousCle: 'tableau_ch.s_missions', sousParams: { a: d.aAccepter, c: d.enCoursNb }, couleur: '#ff2e88', pastille: d.aAccepter ? String(d.aAccepter) : null, grande: true },
        a('encaissement') && { id: 'encaisser', href: '/encaissement', ico: '💳', cle: 'tableau_ch.t_collect', sousCle: 'tableau_ch.s_collect', couleur: '#3dff8a' },
        dbUser?.towsoft_name && { id: 'police', href: '/mission/police', ico: '🚓', cle: 'tableau_ch.t_police', sousCle: 'tableau_ch.s_police', couleur: '#ff4d5e', urgence: true },
        a('driver_missions') && { id: 'market', href: '/missions-dispo', ico: '🛒', cle: 'tableau_ch.t_market', sousCle: 'tableau_ch.s_market', sousParams: { n: d.marche }, couleur: '#ffd23f', pastille: d.marche ? String(d.marche) : null },
        a('check_vehicle') && { id: 'check', href: '/check-vehicule', ico: '🔧', cle: 'tableau_ch.t_check', sousCle: 'tableau_ch.s_check', couleur: '#2de2e6' },
        a('caisse') && { id: 'caisse', href: '/caisse', ico: '💶', cle: 'tableau_ch.t_cash', sousCle: d.especes > 0 ? 'tableau_ch.s_cash_due' : 'tableau_ch.s_cash', sousParams: { m: d.especes.toLocaleString('fr-BE') }, couleur: '#ff8a3d', pastille: d.especes > 0 ? '!' : null },
        a('avance_fonds') && { id: 'avance', href: '/avance-fonds', ico: '⛽', cle: 'tableau_ch.t_advance', sousCle: 'tableau_ch.s_advance', couleur: '#c39bff' },
        { id: 'paie', href: '/ma-paie', ico: '📅', cle: 'tableau_ch.t_pay', sousCle: 'tableau_ch.s_pay', couleur: '#2de2e6' },
        a('tgr') && { id: 'tgr', href: '/services/tgr', ico: '🛡️', cle: 'tableau_ch.t_tgr', sousCle: 'tableau_ch.s_tgr', couleur: '#3dff8a' },
        { id: 'matthieu', href: '/matthieu', ico: '🧰', cle: 'tableau_ch.t_matthieu', sousCle: 'tableau_ch.s_matthieu', couleur: '#ff8a3d' },
        { id: 'aide', href: '/aide', ico: '❓', cle: 'tableau_ch.t_help', sousCle: 'tableau_ch.s_help', couleur: '#8f7eb3' },
      ].filter(Boolean) as Tuile[]
      return (
        <AppShell title="" userRole={String(user.role || '')} userName={String(user.name || '')} userModules={user.modules || []}>
          <TableauChauffeur d={d} tuiles={tuiles} />
        </AppShell>
      )
    }
  }

  // Bureau revu en « menu de jeu » (préversion bureau_v2 : Olivier Herman, Mobi, Jona — 29/11/2026). ?vue=ancien rouvre l'ancien.
  if (!searchParams?.redirect && searchParams?.vue !== 'ancien' && work.mode !== 'chauffeur' && await isPreviewOn('bureau_v2', user.role, user.id)) {
    const d = await lireAccueilBureau()
    // Les fonctions de l'ancien tableau de bord (créer une mission, mes missions, encaisser…), mêmes règles (Olivier 30/11).
    const ctx = { userRole: String(user.role || ''), userModules: user.modules || [], sessionUser: user, hasTowsoft: !!dbUser?.towsoft_name, accesPaiements: (await accesPaiements(session)).lot, enChauffeur: false }
    const masquees = await fonctionsMasquees(user.id)
    const actions = [...MAIN_ACTIONS, ...MODULES.map(m => ({ ...m, subtitle: '' }))].filter(a => actionVisible(a.id, ctx) && !masquees.includes(a.id)).map(a => ({ id: a.id, label: a.label, subtitle: a.subtitle, href: a.href, icon: a.icon }))
    return (
      <AppShell title="" userRole={String(user.role || '')} userName={String(user.name || '')} userEmail={user.email || undefined} userId={user.id} userModules={user.modules || []}>
        <AccueilBureau d={d} prenom={String(user.name || '').split(' ')[0]} actions={actions} />
      </AppShell>
    )
  }

  return (
    <DashboardClient
      session={session}
      hasTowsoft={!!dbUser?.towsoft_name}
      enChauffeur={work.mode === 'chauffeur'}
      accesPaiements={(await accesPaiements(session)).lot}
      masquees={await fonctionsMasquees(user.id)}
    />
  )
}
