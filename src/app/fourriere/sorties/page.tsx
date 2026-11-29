// src/app/fourriere/sorties/page.tsx
//
// Écran « Sorties » (refonte Fourrière, temps 3, 16/09/2026) : AVP & destruction,
// dossiers de destruction, Domaine, Ventes — un seul écran à onglets. Les écrans
// d'origine restent à leur adresse. Accès : module fourrière ; Domaine réservé
// au superadmin (comme avant), Ventes selon le droit ventes/facturation.

import { getServerSession }  from 'next-auth'
import { redirect }          from 'next/navigation'
import { authOptions }       from '@/lib/auth'
import { sessionAccess }     from '@/lib/access'
import { createAdminClient } from '@/lib/supabase'
import { loadVentesAdminData } from '@/lib/ventes/admin-data'
import SortiesClient         from './SortiesClient'
import { isPreviewOn } from '@/lib/feature-flags'

export const dynamic = 'force-dynamic'

export default async function SortiesPage({ searchParams }: { searchParams?: { onglet?: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login?callbackUrl=/fourriere/sorties')
  const user = session.user as any
  const role: string = user.role || ''
  const modules: string[] = user.modules || []
  if (!(['admin', 'superadmin'].includes(role) || modules.includes('fourriere'))) redirect('/dashboard?error=fourriere_required')
  // Accès « Domaine et ventes » (module domaine, Olivier 29/11/2026 : Jona peut ouvrir le Domaine et la mise en vente).
  const canDomaine = role === 'superadmin' || modules.includes('domaine')
  const canVentes  = sessionAccess(session, { roles: ['admin', 'superadmin'], modules: ['ventes', 'facturation', 'domaine'] }).ok

  const sb = createAdminClient()
  const since60 = new Date(Date.now() - 60 * 86400000).toISOString()
  const habille = await isPreviewOn('ma_journee', role, user.id)
  const [ventes, avp, dossiers, domaine] = await Promise.all([
    canVentes ? loadVentesAdminData(sb) : Promise.resolve({ sales: [], abandons: [] }),
    // Préversion (relevé commune, 11/11/2026) : abandon signé par le client et bloqué police exclus, comme la liste.
    habille
      ? sb.from('incoming_missions').select('id', { count: 'exact', head: true }).eq('source', 'police_avp').eq('status', 'parked').eq('dossier_leg', false).lte('parked_at', since60).is('abandon_at', null).eq('police_blocked', false)
      : sb.from('incoming_missions').select('id', { count: 'exact', head: true }).eq('source', 'police_avp').eq('status', 'parked').eq('dossier_leg', false).lte('parked_at', since60),
    sb.from('destruction_dossiers').select('id', { count: 'exact', head: true }),
    sb.from('incoming_missions').select('id', { count: 'exact', head: true }).eq('status', 'parked').eq('dossier_leg', false).not('domaine_remise_date', 'is', null),
  ])
  return (
    <SortiesClient ongletInitial={searchParams?.onglet} userRole={role} userName={user.name || ''} userEmail={user.email || ''} userModules={modules}
      sales={ventes.sales} abandons={ventes.abandons} canDomaine={canDomaine} canVentes={canVentes}
      counts={{ avp: avp.count || 0, dossiers: dossiers.count || 0, domaine: domaine.count || 0, ventes: ventes.sales.length }}
      habille={habille} />
  )
}
