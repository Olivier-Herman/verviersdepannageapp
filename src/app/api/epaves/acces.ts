// Accès « Épave à décider » : dispatch (Axel, Momo), admin, superadmin et module fourrière.
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { sessionAccess } from '@/lib/access'

export async function accesEpaves() {
  const session = await getServerSession(authOptions)
  const a = sessionAccess(session, { roles: ['admin', 'superadmin', 'dispatcher'], modules: ['fourriere'] })
  return { ...a, email: (session?.user as any)?.email as string | undefined, name: (session?.user as any)?.name as string | undefined }
}
