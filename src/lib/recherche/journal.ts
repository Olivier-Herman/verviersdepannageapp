// src/lib/recherche/journal.ts — historique des recherches de fiches (qui, quoi, quand), lu dans Réglages > Journal.
// Olivier 30/11/2026. La recherche part à chaque frappe : « 1A », « 1AB », « 1ABV »… Tant que la même personne
// continue (ou efface) le même texte dans les 20 secondes, on met à jour SA dernière ligne au lieu d'en créer une.
import { createAdminClient } from '@/lib/supabase'

const SUITE_MS = 20_000

export async function noterRecherche(userId: string | null | undefined, texte: string, categories: string, resultats: number): Promise<void> {
  if (!userId || !texte) return
  try {
    const sb = createAdminClient() as any
    const { data: der } = await sb.from('recherches_log').select('id, texte, updated_at')
      .eq('user_id', userId).order('updated_at', { ascending: false }).limit(1).maybeSingle()
    const now = new Date()
    const a = String(der?.texte || '').toLowerCase(), b = texte.toLowerCase()
    const suite = der && now.getTime() - Date.parse(der.updated_at) < SUITE_MS && (b.startsWith(a) || a.startsWith(b))
    if (suite) await sb.from('recherches_log').update({ texte, categories, resultats, updated_at: now.toISOString() }).eq('id', der.id)
    else await sb.from('recherches_log').insert({ user_id: userId, texte, categories, resultats })
  } catch { /* le journal ne bloque jamais la recherche */ }
}
