// src/app/fourriere/page.tsx

import { getServerSession }  from 'next-auth'
import { redirect }          from 'next/navigation'
import { authOptions }       from '@/lib/auth'
// Olivier 2026-06-03 : la home /fourriere est maintenant l ecran de recherche.
// L ancienne vue inventaire (FourriereClient) est sur /fourriere/parc/[id].
import FourriereSearchClient from './FourriereSearchClient'
import ParcClient            from './ParcClient'
import { isPreviewOn }       from '@/lib/feature-flags'
import AppShell              from '@/components/layout/AppShell'
import PrisonParc            from '@/components/bureau/PrisonParc'
import { lireParcPrison }    from '@/lib/parc/prison'
import Link                  from 'next/link'

export const dynamic = 'force-dynamic'

export default async function FourrierePage({ searchParams }: { searchParams?: { vue?: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')

  const user = session.user as any
  const role = user.role || ''
  const modules: string[] = user.modules || []
  const hasAccess =
    ['admin', 'superadmin'].includes(role) ||
    modules.includes('fourriere')
  if (!hasAccess) redirect('/dashboard?error=access_denied')

  // Refonte Fourrière (16/09/2026) : l'écran « Parc » pour les pilotes (flag
  // fourriere_v2) ; les autres gardent la recherche. La recherche reste sur
  // /fourriere/recherche pour tout le monde.
  // Bureau revu (préversion bureau_v2, 29/11/2026) : le parc en « prison » ; ?vue=actions rouvre l'écran d'actions.
  if (searchParams?.vue !== 'actions' && await isPreviewOn('bureau_v2', role, user.id)) {
    const cellules = await lireParcPrison()
    return (
      <AppShell title="" userRole={role} userName={user.name || ''} userEmail={user.email || undefined} userId={user.id} userModules={modules}>
        <div className="max-w-[1500px] mx-auto px-3 lg:px-6 pt-4 flex gap-2">
          <span className="h-11 px-4 rounded-xl bg-ink text-surface font-semibold inline-flex items-center gap-2 whitespace-nowrap">🔒 Prison</span>
          <Link href="/fourriere?vue=actions" className="h-11 px-4 rounded-xl border bg-surface text-ink-secondary hover:text-ink font-semibold inline-flex items-center gap-2 whitespace-nowrap">🧰 Actions</Link>
        </div>
        <PrisonParc cellules={cellules} />
      </AppShell>
    )
  }
  if (await isPreviewOn('fourriere_v2', role, user.id) || await isPreviewOn('bureau_v2', role, user.id)) {
    return <ParcClient userRole={role} userName={user.name || ''} userEmail={user.email} userModules={modules} journee={await isPreviewOn('ma_journee', role, user.id)} />
  }
  return (
    <FourriereSearchClient
      userRole={role}
      userName={user.name || ''}
      userEmail={user.email}
      userModules={modules}
    />
  )
}
