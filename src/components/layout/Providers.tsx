'use client'

import { SessionProvider, useSession } from 'next-auth/react'
import { useEffect }                   from 'react'
import { EspaceChauffeurProvider } from '@/components/theme/EspaceChauffeur'
import { ThemeProvider }               from '@/components/theme/ThemeProvider'
import SheetStackProvider              from '@/components/sheets/SheetStackProvider'
import { AudioModeProvider }           from '@/components/audio/AudioModeProvider'
import { TruckConfirmModal }           from '@/components/trucks/TruckConfirmModal'
import { I18nProvider }                from '@/lib/i18n/I18nProvider'
import type { Lang }                   from '@/lib/i18n/types'
import { PwaNativeGuard }              from '@/components/PwaNativeGuard'
import TalkieProvider                  from '@/components/talkie/TalkieProvider'
import StaleVersionReload              from '@/components/layout/StaleVersionReload'
import FichesHorsLigneSync             from '@/components/layout/FichesHorsLigneSync'
import TalkieOverlay                   from '@/components/talkie/TalkieOverlay'
import { usePathname }                 from 'next/navigation'
import { useState }                    from 'react'
import MaxPastille                     from '@/components/assistant/MaxPastille'
import VeilleAlerte                    from '@/components/assistant/VeilleAlerte'
import AppUpdatePrompt                 from '@/components/layout/AppUpdatePrompt'
import IncomingTransferPrompt          from '@/components/missions/IncomingTransferPrompt'
import ObligationsOuverture            from '@/components/obligations/ObligationsOuverture'

// Max partout (Olivier 14/10/2026 : « ils utilisent tjs les anciens visuels de la version
// bureau ») : monté ici et plus dans AppShell, pour couvrir aussi les pages sans le cadre
// commun (accueil, tableau de bord, boarding…). Seulement pour qui y a accès (nav-badges).
// Écrans d'affichage (boarding, tableau de bord) : ni Max ni talkie (Olivier 14/10/2026).
const MAX_HORS = ['/boarding', '/tableau-bord', '/login', '/site', '/espace', '/assistance', '/garage', '/capture', '/qr', '/v/', '/compta', '/releve', '/verif-parc', '/caisse/ecran', '/assistant-bureau']
function MaxMount() {
  const { data: session, status } = useSession()
  const path = usePathname() || ''
  const [ok, setOk] = useState<'max' | 'alerte' | null>(null)
  const uid = (session?.user as any)?.id
  useEffect(() => {
    if (status !== 'authenticated' || !uid) { setOk(null); return }
    let off = false
    fetch('/api/nav-badges', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => { if (!off) setOk(j?.flags?.max_assistant ? 'max' : j?.flags?.veille_alerte ? 'alerte' : null) }).catch(() => {})
    return () => { off = true }
  }, [status, uid])
  if (!ok || MAX_HORS.some(p => path.startsWith(p))) return null
  // Sans Max : ses questions en alerte au milieu de l'écran (Olivier 22/10/2026).
  if (ok === 'alerte') return <VeilleAlerte />
  return <MaxPastille userName={(session?.user as any)?.name || ''} />
}

function AudioModeMount() {
  const { data: session } = useSession()
  const enabled = !!(session?.user as any)?.audioMode
  return <AudioModeProvider enabled={enabled} />
}

function I18nMount({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession()
  const lang = ((session?.user as any)?.language || 'fr') as Lang
  return <I18nProvider initialLang={lang}>{children}</I18nProvider>
}

export default function Providers({ children }: { children: React.ReactNode }) {

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    // Le site public (/site) n'est pas l'app : pas de service worker chez un
    // visiteur qui vient juste lire une page. Olivier 2026-08-21.
    if (location.pathname.startsWith('/site') || location.pathname.startsWith('/compta') || location.pathname.startsWith('/releve') || location.pathname.startsWith('/verif-parc') || location.pathname.startsWith('/espace')) return

    // Enregistrer notre SW custom minimaliste (push) en plus du SW next-pwa
    navigator.serviceWorker
      .register('/sw-custom.js', { scope: '/' })
      .then(reg => {
        console.log('[SW Custom] Enregistré — state:',
          reg.active?.state ?? reg.installing?.state ?? 'waiting')
      })
      .catch(err => console.error('[SW Custom] Erreur:', err))
  }, [])

  return (
    <ThemeProvider>
      <SessionProvider>
        <EspaceChauffeurProvider>
        <AudioModeMount />
        <StaleVersionReload />
        <FichesHorsLigneSync />
        <TruckConfirmModal />
        <I18nMount>
          <PwaNativeGuard>
            {/* Talkie : écoute sur toutes les pages, sans couper en changeant de page (Olivier 30/09/2026). */}
            <TalkieProvider>
              <SheetStackProvider>{children}</SheetStackProvider>
              <TalkieOverlay />
              <MaxMount />
              <AppUpdatePrompt />
              <IncomingTransferPrompt />
              {/* Code de signature et documents à compléter à l'ouverture (Olivier 11/12/2026). */}
              <ObligationsOuverture />
            </TalkieProvider>
          </PwaNativeGuard>
        </I18nMount>
        </EspaceChauffeurProvider>
      </SessionProvider>
    </ThemeProvider>
  )
}
