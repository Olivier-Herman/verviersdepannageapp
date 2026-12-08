import type { Metadata, Viewport } from 'next'
import { Inter, Plus_Jakarta_Sans, JetBrains_Mono, Anton } from 'next/font/google'
import Providers from '@/components/layout/Providers'
import './globals.css'
import './vice-chauffeur.css'

// Polices chargées et préchargées via next/font/google.
// Variables CSS exposées : --font-body, --font-display, --font-mono
// Référencées dans tailwind.config.ts (fontFamily) et utilisables via les
// classes utilitaires `font-sans` (= body Inter), `font-display`, `font-mono`.
const inter = Inter({
  subsets:  ['latin'],
  weight:   ['400', '500', '600', '700'],
  variable: '--font-body',
  display:  'swap',
})
const jakarta = Plus_Jakarta_Sans({
  subsets:  ['latin'],
  weight:   ['400', '500', '600', '700', '800'],
  variable: '--font-display',
  display:  'swap',
})
// Titres de l'espace chauffeur en mode sombre « Vice » (Olivier 29/11/2026). Pas de préchargement :
// le navigateur ne télécharge la police que là où elle sert.
const anton = Anton({
  subsets:  ['latin'],
  weight:   '400',
  variable: '--font-vice-titre',
  display:  'swap',
  preload:  false,
})

const jetbrains = JetBrains_Mono({
  subsets:  ['latin'],
  weight:   ['500', '600'],
  variable: '--font-mono',
  display:  'swap',
})

export const metadata: Metadata = {
  title: 'VD Soft',
  description: 'VD Soft — application interne Verviers Dépannage',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'VD Soft',
  },
}

export const viewport: Viewport = {
  themeColor: '#E11D2E',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <head>
        {/* Anti-FOUC : pose la classe theme-{light|dark} sur <html> AVANT React.
            Lit localStorage('vd_theme'), fallback = 'light' (décision verrouillée).
            Pose aussi `espace-chauffeur` (style Vice en sombre) d'après le dernier état connu
            (localStorage 'vd_espace', tenu à jour par EspaceChauffeur.tsx). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('vd_theme');if(t!=='light'&&t!=='dark')t='light';document.documentElement.classList.add('theme-'+t);var e=localStorage.getItem('vd_espace');if(e==='chauffeur'||e==='chauffeur-pilote'||(e==='pilote'&&/^\\/(mission|missions-dispo|encaissement|caisse|avance-fonds)(\\/|$)/.test(location.pathname)))document.documentElement.classList.add('espace-chauffeur','vice');if(localStorage.getItem('vd_vice_bureau')==='1')document.documentElement.classList.add('vice');}catch(e){document.documentElement.classList.add('theme-light');}})();`,
          }}
        />
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
        <link rel="icon" type="image/png" href="/favicon.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="mobile-web-app-capable" content="yes" />
      </head>
      <body className={`${inter.variable} ${jakarta.variable} ${jetbrains.variable} ${anton.variable} font-sans`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
