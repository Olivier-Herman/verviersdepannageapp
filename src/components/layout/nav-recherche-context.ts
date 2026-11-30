'use client'
// Le menu visible de l'utilisateur, transmis à la page Recherche pour y proposer aussi les écrans (le module unique de
// recherche remplace la palette « Aller à », Olivier 30/11/2026). Mêmes permissions que le menu.
import { createContext, useContext } from 'react'
import type { NavItem } from './nav-items'

export interface NavRecherche { items: NavItem[]; userRole: string; userModules: string[]; espaces: boolean; flags: Record<string, boolean> }
export const NavRechercheContext = createContext<NavRecherche | null>(null)
export const useNavRecherche = () => useContext(NavRechercheContext)
