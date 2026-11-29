'use client'

/**
 * Espace chauffeur (Olivier 29/11/2026, chantier « Vice »).
 *
 * Pose la classe `espace-chauffeur` sur <html> quand la personne voit l'app comme un chauffeur.
 * En mode sombre, cette classe change les couleurs en style « Vice » (globals.css) ; en mode clair, rien ne change.
 * - chauffeur (chauffeur seul, ou mode Chauffeur) : sur toutes les pages ;
 * - pilote de la préversion `chauffeur_v2` (Franck, Olivier Herman, Mobi) : seulement sur les écrans chauffeur,
 *   pour que le bureau garde son sombre habituel.
 * Le dernier état connu est gardé dans le téléphone (localStorage `vd_espace`) pour que le script d'avant
 * l'affichage (layout.tsx) pose la classe sans clignotement.
 *
 * Hook : `useEspaceChauffeur()` → { chauffeur, pilote, nouveautes } (nouveautes = pilote : écrans en essai).
 */

import { createContext, useContext, useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { majCouleurBarre } from '@/lib/theme/couleur-barre'

const CLE = 'vd_espace'
const ROUTES_CHAUFFEUR = /^\/(mission|missions-dispo|encaissement|caisse|avance-fonds)(\/|$)/

type Espace = { chauffeur: boolean; pilote: boolean; nouveautes: boolean; pret: boolean; bureauVice: boolean }
const Ctx = createContext<Espace>({ chauffeur: false, pilote: false, nouveautes: false, pret: false, bureauVice: false })

function lireCache(): { chauffeur: boolean; pilote: boolean } {
  try {
    const v = localStorage.getItem(CLE)
    return { chauffeur: v === 'chauffeur', pilote: v === 'pilote' || v === 'chauffeur-pilote' }
  } catch { return { chauffeur: false, pilote: false } }
}

export function EspaceChauffeurProvider({ children }: { children: React.ReactNode }) {
  const { status } = useSession()
  const path = usePathname() || ''
  const [etat, setEtat] = useState<{ chauffeur: boolean; pilote: boolean; pret: boolean }>({ chauffeur: false, pilote: false, pret: false })

  const [bureauVice, setBureauVice] = useState(false)
  // Dernier état connu dès le montage, puis réponse du serveur.
  useEffect(() => { setEtat(e => ({ ...e, ...lireCache() })); try { setBureauVice(localStorage.getItem('vd_vice_bureau') === '1') } catch {} }, [])
  useEffect(() => {
    if (status !== 'authenticated') {
      if (status === 'unauthenticated') { try { localStorage.removeItem(CLE); localStorage.removeItem('vd_vice_bureau') } catch {} ; setBureauVice(false); setEtat({ chauffeur: false, pilote: false, pret: true }) }
      return
    }
    let fini = false
    fetch('/api/users/me/espace', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (fini || !j) return
        const chauffeur = !!j.chauffeur, pilote = !!j.pilote
        try { localStorage.setItem('vd_vice_bureau', j.bureauVice ? '1' : '0') } catch {}
        setBureauVice(!!j.bureauVice)
        try { localStorage.setItem(CLE, chauffeur ? (pilote ? 'chauffeur-pilote' : 'chauffeur') : pilote ? 'pilote' : 'bureau') } catch {}
        setEtat({ chauffeur, pilote, pret: true })
      })
      .catch(() => {})
    return () => { fini = true }
  }, [status])

  // La classe suit la personne et la page.
  const actif = etat.chauffeur || (etat.pilote && ROUTES_CHAUFFEUR.test(path))
  // Allure Vice : côté chauffeur, et sur tout le bureau pour les pilotes du bureau revu (29/11/2026).
  const vice = actif || bureauVice
  useEffect(() => {
    document.documentElement.classList.toggle('espace-chauffeur', actif)
    document.documentElement.classList.toggle('vice', vice)
    // Page reconstruite par React (texte différent serveur / navigateur) : on remet les classes perdues.
    const html = document.documentElement
    const obs = new MutationObserver(() => {
      if (html.classList.contains('espace-chauffeur') !== actif) html.classList.toggle('espace-chauffeur', actif)
      if (html.classList.contains('vice') !== vice) html.classList.toggle('vice', vice)
    })
    obs.observe(html, { attributes: true, attributeFilter: ['class'] })
    majCouleurBarre()   // le sombre côté chauffeur (Vice) n'a pas la même couleur que le sombre du bureau
    return () => obs.disconnect()
  }, [actif, vice])

  return <Ctx.Provider value={{ chauffeur: etat.chauffeur, pilote: etat.pilote, nouveautes: etat.pilote, pret: etat.pret, bureauVice }}>{children}</Ctx.Provider>
}

export const useEspaceChauffeur = () => useContext(Ctx)
