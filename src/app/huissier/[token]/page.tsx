// Portail PUBLIC des saisies d'huissier (le jeton du lien = autorisation). Hors matcher middleware → pas de login.
// Olivier 09/12/2026 : Axel suit la liste et attribue les chauffeurs depuis un lien direct, sans l'app.
import HuissierPortalClient from './HuissierPortalClient'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Saisies huissier — Verviers Dépannage', robots: { index: false, follow: false } }

export default function HuissierPortalPage({ params }: { params: { token: string } }) {
  return <HuissierPortalClient token={params.token} />
}
