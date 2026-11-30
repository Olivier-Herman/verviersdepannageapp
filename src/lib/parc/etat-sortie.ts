// LA règle « ce véhicule est-il retenu au parc, ou peut-il sortir ? » (Olivier 29/11/2026, socle de la refonte du bureau).
//
// Avant ce fichier, cinq endroits la calculaient chacun à leur façon (restitution, sortie du parc, en-tête du dossier,
// bandeaux de la fiche, facturation du dossier) et ne disaient pas toujours la même chose :
//  - le rodéo comptait comme une saisie pour la restitution, pas pour la sortie du parc ;
//  - une levée enregistrée par l'encadré « Saisie » (levee_saisie_at) n'était pas vue par deux bandeaux de la fiche,
//    qui ne regardaient que l'ancienne case police_levee_saisie_ok ;
//  - la levée temporaire était acceptée à un endroit, refusée à un autre.
// Tout ce qui colore un dossier (rouge / vert), décide d'un bouton « Restituer » ou liste « ce qu'il faut pour sortir »
// passe désormais par ici. Fonctions pures, sans accès à la base : utilisables côté serveur ET côté écran.

export type EtatSortie = 'retenu' | 'libre'

export interface ConditionSortie {
  id: 'blocage' | 'levee' | 'controle_sortie' | 'snc'
  titre: string
  ok: boolean
  detail: string
}

export interface MissionSortie {
  source?: string | null
  saisie_motif_code?: string | null
  police_blocked?: boolean | null
  police_levee_saisie_ok?: boolean | null
  levee_saisie_at?: string | null
  levee_saisie_date?: string | null
  levee_saisie_type?: string | null
  snc_scenario?: string | null
}

/** Ce qui peut lever un blocage sans changer la fiche : dérogation accordée, contrôle de sortie accident. */
export interface ContexteSortie {
  blocageLeve?: boolean              // dérogation « déblocage » accordée par un responsable
  sortieSansLevee?: boolean          // dérogation « sortie sans levée » accordée (pour CETTE restitution)
  controleSortie?: { arme: boolean; autorise: boolean; raison?: string | null } | null   // accident : procédure du bureau d'expertise
}

/** Saisie au sens de la sortie : saisie judiciaire, rodéo, ou un motif de saisie encodé (quelle que soit la source). */
export function estSaisie(m: Pick<MissionSortie, 'source' | 'saisie_motif_code'>): boolean {
  return ['police_saisie', 'police_rodeo'].includes(String(m.source || '')) || !!m.saisie_motif_code
}

/** Levée de saisie au dossier, ancienne case ou encadré « Saisie ». */
export function levee(m: MissionSortie): { presente: boolean; definitive: boolean; texte: string } {
  const presente = !!(m.police_levee_saisie_ok || m.levee_saisie_at || m.levee_saisie_date)
  if (!presente) return { presente: false, definitive: false, texte: 'Pas de levée de saisie au dossier.' }
  const temporaire = m.levee_saisie_type === 'temporaire'
  const d = m.levee_saisie_date || m.levee_saisie_at
  const date = d ? new Date(d).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels' }) : null
  return { presente: true, definitive: !temporaire, texte: `Levée ${temporaire ? 'temporaire' : 'définitive'}${date ? ` du ${date}` : ''} au dossier.` }
}

/** Les conditions de sortie, dans l'ordre où le bureau les vérifie. */
export function conditionsSortie(m: MissionSortie, ctx: ContexteSortie = {}): ConditionSortie[] {
  const out: ConditionSortie[] = []
  if (m.police_blocked) {
    out.push({ id: 'blocage', titre: 'Blocage police', ok: !!ctx.blocageLeve,
      detail: ctx.blocageLeve ? 'Débloqué par un responsable.' : 'Véhicule bloqué par la police : seul un responsable peut le débloquer.' })
  } else if (!estSaisie(m)) {
    out.push({ id: 'blocage', titre: 'Pas de blocage police', ok: true, detail: '' })
  }
  // Une saisie sans levée EST un blocage police (Olivier 29/11/2026 : « si c'est une saisie et qu'on n'a pas de levée,
  // c'est qu'il y a un blocage police ») : une seule ligne, jamais « Pas de blocage police » à côté.
  if (estSaisie(m)) {
    const l = levee(m)
    // Une levée TEMPORAIRE permet la sortie vers un garagiste (le véhicule revient), pas la sortie définitive.
    const ok = (l.presente && l.definitive) || !!ctx.sortieSansLevee
    out.push({ id: 'levee', titre: 'Blocage police : levée de saisie', ok,
      detail: ctx.sortieSansLevee && !(l.presente && l.definitive) ? 'Sortie sans levée autorisée par un responsable.'
        : l.presente && !l.definitive ? `${l.texte} Sortie vers un garagiste seulement ; la sortie définitive attend la levée définitive.`
        : l.texte })
  }
  if (ctx.controleSortie?.arme) {
    out.push({ id: 'controle_sortie', titre: 'Contrôle de sortie (bureau d’expertise)', ok: ctx.controleSortie.autorise,
      detail: ctx.controleSortie.autorise ? 'Procédure de sortie complète.' : (ctx.controleSortie.raison || 'Procédure de sortie incomplète.') })
  }
  if (['police_snc', 'sia_couvert'].includes(String(m.source || '')) && !m.snc_scenario) {
    out.push({ id: 'snc', titre: 'Scénario Siabis', ok: false, detail: 'Choisir le scénario sur la fiche avant la sortie.' })
  }
  return out
}

/** Retenu dès qu'une condition manque ; sinon libre. Le paiement ne retient pas le véhicule : il se montre à part. */
export function etatSortie(m: MissionSortie, ctx: ContexteSortie = {}): { etat: EtatSortie; manque: ConditionSortie[]; conditions: ConditionSortie[] } {
  const conditions = conditionsSortie(m, ctx)
  const manque = conditions.filter(c => !c.ok)
  return { etat: manque.length ? 'retenu' : 'libre', manque, conditions }
}
