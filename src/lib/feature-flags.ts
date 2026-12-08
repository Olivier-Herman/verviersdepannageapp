// src/lib/feature-flags.ts
//
// Feature flags / mode preview. Permet à un superadmin d'activer une nouvelle vue
// pour lui seul (mode 'superadmin') avant de la généraliser (mode 'all'), sans
// impacter la prod. Table feature_flags (migration 202607051700).
//
//   'off'        → personne (prod inchangée)
//   'superadmin' → visible uniquement pour les superadmins (preview)
//   'all'        → tout le monde (version finale)

import { createAdminClient } from '@/lib/supabase'

export type FlagMode = 'off' | 'superadmin' | 'all'
export const FLAG_MODES: FlagMode[] = ['off', 'superadmin', 'all']

// Cache léger (les flags changent rarement) — invalidé sur écriture.
let cache: { at: number; map: Record<string, FlagMode> } | null = null
const TTL_MS = 30_000

async function loadFlags(): Promise<Record<string, FlagMode>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.map
  const sb = createAdminClient()
  const { data } = await sb.from('feature_flags').select('key, mode, applies_from, pilot_user_ids')
  const map: Record<string, FlagMode> = {}
  const depuis: Record<string, string | null> = {}
  const pilots: Record<string, string[]> = {}
  for (const f of data || []) {
    map[(f as any).key] = ((f as any).mode as FlagMode) || 'off'
    depuis[(f as any).key] = (f as any).applies_from || null
    pilots[(f as any).key] = Array.isArray((f as any).pilot_user_ids) ? (f as any).pilot_user_ids.map(String) : []
  }
  cache = { at: Date.now(), map }
  cacheDepuis = depuis
  cachePilots = pilots
  return map
}

/** Pilotes nommés (Olivier 07/09/2026) : en mode 'superadmin', ces users voient aussi la préversion. */
let cachePilots: Record<string, string[]> = {}
export async function getFlagPilots(key: string): Promise<string[]> {
  try { await loadFlags(); return cachePilots[key] || [] } catch { return [] }
}

/** Date d'application aux missions (null = pas de gel). */
let cacheDepuis: Record<string, string | null> = {}
export async function getFlagAppliesFrom(key: string): Promise<string | null> {
  try { await loadFlags(); return cacheDepuis[key] || null } catch { return null }
}

export async function getFlagMode(key: string): Promise<FlagMode> {
  try { return (await loadFlags())[key] || 'off' } catch { return 'off' }
}

/** Le user voit-il le preview de ce flag ? (superadmin toujours prioritaire). */
export function previewVisible(mode: FlagMode, role: string | null | undefined, userId?: string | null, pilots?: string[]): boolean {
  if (mode === 'all') return true
  // Pilotes nommés : ils voient la préversion quel que soit le mode — permet un
  // essai « Olivier + Jona seulement » sans ouvrir à tous les superadmins
  // (menu Espaces, 16/09/2026).
  if (!!userId && !!pilots && pilots.includes(String(userId))) return true
  if (mode === 'superadmin') return role === 'superadmin'
  return false
}

/** Ancien affichage choisi sur cet appareil (Olivier 18/11/2026 : trois appuis sur le titre de n'importe quelle page) :
 *  toutes les préversions s'éteignent pour ce poste ; ce qui est ouvert à tous (mode « all ») ne bouge pas. */
async function ancienAffichage(): Promise<boolean> {
  try {
    const { cookies } = await import('next/headers')
    const c = cookies()
    return c.get('vd_ancien')?.value === '1'
  } catch { return false }   // hors requête (tâches planifiées) : pas d'appareil, pas de choix
}

export async function isPreviewOn(key: string, role: string | null | undefined, userId?: string | null): Promise<boolean> {
  let mode = await getFlagMode(key)
  // Ouverture programmée (Olivier 29/11/2026 : « on ouvre à tout le monde demain à 8 h ») : en mode « all » avec une date
  // d'application FUTURE, seuls les pilotes la voient jusqu'à cette date, puis tout le monde, sans autre intervention.
  if (mode === 'all') {
    const depuis = await getFlagAppliesFrom(key)
    if (depuis && Date.now() < Date.parse(depuis)) mode = 'off'
  }
  if (mode !== 'all' && await ancienAffichage()) return false
  return previewVisible(mode, role, userId, userId ? await getFlagPilots(key) : undefined)
}

/**
 * Le drapeau s'applique-t-il à CETTE mission ?
 *
 * « Les missions en cours ne devront pas être prises dans cette mise à jour »
 * (Olivier 2026-08-21). Un chauffeur qui a commencé une intervention sous
 * l'ancien parcours doit la finir sous l'ancien parcours : changer les écrans
 * sous ses doigts, au bord de la route, c'est la meilleure façon de le bloquer.
 *
 * La coupure se fait sur l'ACCEPTATION, pas sur la création : une mission créée
 * hier mais pas encore commencée peut très bien adopter le nouveau parcours.
 * En aperçu (superadmin), aucun gel — c'est fait pour essayer.
 */
export async function flagAppliesToMission(
  key: string,
  role: string | null | undefined,
  mission: { accepted_at?: string | null } | null | undefined,
): Promise<boolean> {
  const mode = await getFlagMode(key)
  if (!previewVisible(mode, role)) return false
  if (mode === 'superadmin') return true
  const depuis = await getFlagAppliesFrom(key)
  if (!depuis) return true
  const acceptee = mission?.accepted_at
  if (!acceptee) return true               // pas encore commencée → nouveau parcours
  return new Date(acceptee).getTime() >= new Date(depuis).getTime()
}

export function invalidateFlagCache() { cache = null }
