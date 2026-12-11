// src/lib/obligations/ouverture.ts
//
// Écrans obligatoires à l'ouverture de l'app (Olivier 11/12/2026) :
//  - « Choisis ton code de signature » : tout compte interne actif sans code (pas les garages ni partenaires) ;
//  - « Complète tes documents » : ceux qui conduisent, tant qu'un document manque ou est périmé.
// Départ, délai « Plus tard », pilotes et comptes exclus : réglage `obligations_ouverture` (app_settings).
// Jamais pendant une mission en cours : le chauffeur n'est pas interrompu sur la route.

import { createAdminClient } from '@/lib/supabase'

export const DOCUMENTS_REQUIS = ['id_card', 'driving_license', 'medical', 'cap', 'driver_card'] as const
export type TypeDocument = typeof DOCUMENTS_REQUIS[number]

/** Les trois cartes à photographier, et les documents que chacune renseigne. */
export const CARTES: Record<'id_card' | 'driving_license' | 'driver_card', TypeDocument[]> = {
  id_card:         ['id_card'],
  driving_license: ['driving_license', 'medical', 'cap'],
  driver_card:     ['driver_card'],
}

interface Config { debut: string; plus_tard_jours: number; pilotes: string[]; exclus: string[] }

export interface Obligations {
  code: boolean
  documents: null | {
    manquants: TypeDocument[]
    perimes:   TypeDocument[]
    cartes:    ('id_card' | 'driving_license' | 'driver_card')[]
    obligatoire: boolean          // délai « Plus tard » dépassé
    echeance: string              // fin du délai « Plus tard »
  }
  en_mission: boolean
}

const ROLES_EXTERNES = ['garage', 'partner']
const ROLES_CONDUITE = ['driver', 'chauffeur']
const MISSION_EN_COURS = ['accepted', 'in_progress', 'delivering']

async function config(sb: ReturnType<typeof createAdminClient>): Promise<Config | null> {
  const { data } = await sb.from('app_settings').select('value').eq('key', 'obligations_ouverture').maybeSingle()
  if (!data?.value) return null
  try {
    const c = JSON.parse(String(data.value))
    if (!c?.debut) return null
    return { debut: c.debut, plus_tard_jours: Number(c.plus_tard_jours) || 7, pilotes: c.pilotes || [], exclus: c.exclus || [] }
  } catch { return null }
}

/** Ce que l'utilisateur doit compléter maintenant (rien si l'obligation n'a pas démarré pour lui). */
export async function obligationsPour(userId: string): Promise<Obligations> {
  const rien: Obligations = { code: false, documents: null, en_mission: false }
  const sb = createAdminClient()
  const c = await config(sb)
  if (!c || c.exclus.includes(userId)) return rien
  const maintenant = Date.now()
  if (maintenant < new Date(c.debut).getTime() && !c.pilotes.includes(userId)) return rien

  const { data: u } = await sb.from('users').select('id, role, roles, active, verify_pin_hash').eq('id', userId).maybeSingle()
  if (!u || !u.active) return rien
  const roles = new Set([u.role || '', ...(Array.isArray(u.roles) ? u.roles : [])])
  if (ROLES_EXTERNES.some(r => roles.has(r)) && !roles.has('driver') && !roles.has('dispatcher')) return rien

  const out: Obligations = { code: !u.verify_pin_hash, documents: null, en_mission: false }

  if (ROLES_CONDUITE.some(r => roles.has(r))) {
    const { data: docs } = await sb.from('driver_documents').select('doc_type, expires_at, absent').eq('user_id', userId)
    const aujourdhui = new Date().toISOString().slice(0, 10)
    const par = new Map((docs || []).map((d: any) => [d.doc_type, d.expires_at as string | null]))
    // « Pas de carte de conducteur » déclaré = document périmé (Olivier 11/12/2026 : il doit l'avoir sur lui pour
    // rouler, même dans les 100 km où il ne l'introduit pas). Le bureau est prévenu, et l'app continue à la demander.
    const absents = new Set((docs || []).filter((d: any) => d.absent).map((d: any) => d.doc_type))
    const manquants = DOCUMENTS_REQUIS.filter(t => !par.get(t) && !absents.has(t))
    const perimes = DOCUMENTS_REQUIS.filter(t => { const e = par.get(t); return absents.has(t) || (!!e && e < aujourdhui) })
    if (manquants.length || perimes.length) {
      const aFaire = new Set<TypeDocument>([...manquants, ...perimes])
      const cartes = (Object.keys(CARTES) as (keyof typeof CARTES)[]).filter(k => CARTES[k].some(t => aFaire.has(t)))
      const echeance = new Date(new Date(c.debut).getTime() + c.plus_tard_jours * 86400_000)
      out.documents = { manquants, perimes, cartes, obligatoire: maintenant >= echeance.getTime(), echeance: echeance.toISOString() }
    }
  }

  if (out.code || out.documents) {
    const { data: m } = await sb.from('incoming_missions').select('id').eq('assigned_to', userId).in('status', MISSION_EN_COURS).limit(1)
    out.en_mission = !!m?.length
  }
  return out
}
