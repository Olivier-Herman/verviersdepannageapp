// src/app/dispatch/epaves/[id]/page.tsx — décision « Épave à décider » : photos, dossier, CPR ou Axel (Olivier 04/12/2026).
import { getServerSession } from 'next-auth'
import { redirect }         from 'next/navigation'
import { authOptions }      from '@/lib/auth'
import { sessionAccess }    from '@/lib/access'
import AppShell             from '@/components/layout/AppShell'
import EpaveDecisionClient  from './EpaveDecisionClient'

export const dynamic = 'force-dynamic'

export default async function EpaveDecisionPage({ params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect(`/login?callbackUrl=/dispatch/epaves/${params.id}`)
  const a = sessionAccess(session, { roles: ['admin', 'superadmin', 'dispatcher'], modules: ['fourriere'] })
  if (!a.ok) redirect('/dashboard?error=access_denied')
  const u = session.user as any
  return (
    <AppShell title="Épave à décider" userRole={u.role || ''} userName={u.name || ''} userEmail={u.email || ''} userId={u.id} userModules={u.modules || []}>
      <EpaveDecisionClient id={params.id} />
    </AppShell>
  )
}
