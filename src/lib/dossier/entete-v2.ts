// En-tête du dossier revu (refonte du bureau, Olivier 29/11/2026, maquette LBVfTqq1NZH3jJXQGMu99c) : tout ce qui se lit
// d'un coup d'œil avant les actions A, B, C. Lecture seule.
//  - verdict : retenu ou peut sortir, avec la raison (règle unique src/lib/parc/etat-sortie.ts) ;
//  - « ce qu'il faut pour sortir » : chaque condition, cochée ou non ;
//  - remarques du bureau : toute remarque ÉCRITE PAR UNE PERSONNE (remarque classique ou de facturation, Olivier 29/11) ;
//    les remarques automatiques (sans auteur) et celles de l'assistance ou du chauffeur n'allument pas le bandeau ;
//  - paiement : assistance, frais de justice, payé, ou montant à encaisser (les dispatchers voient le tampon et ce montant,
//    pas le détail des prix — Olivier 29/11).
import type { FactureDossier } from '@/lib/facturation/paiements'
import type { DossierLeg } from '@/lib/dossier/build'
import { etatSortie, estSaisie, levee, type ConditionSortie, type EtatSortie } from '@/lib/parc/etat-sortie'
import { isAssistanceSource, getExitControlState } from '@/lib/missions/exit-control'
import { nightsBetween } from '@/lib/parc/nights'
import { KEY_LOCATION_LABELS } from '@/lib/key-location'
import { assistancePartnerIds } from '@/lib/restitution/server'
import { isFraisDeJustice } from '@/lib/missions/saisie-dossier'

/** Prise en charge par l'assistance, lue d'un coup d'œil (Olivier 01/12/2026, 10225900 : « pas assez de visibilité sur la
 *  prise en charge du premier appel police par l'assistance »). Qui paie quoi, groupe par groupe, et le contrat. */
export interface PriseEnCharge {
  payeur: string                         // nom du client du dossier (assistance)
  contrat: string | null                 // « L'Ardenne Prevoyante · AXA »
  couvert: boolean | null
  refs: string[]                         // n° de dossier de l'assistance, référence de mission
  plafondTtc: number | null
  preautoriseTtc: number | null
  consignes: string[]
  parts: { lettres: string[]; libelle: string; qui: string; assistance: boolean; ttc: number }[]
  depassement: number | null             // part de l'assistance au-delà du plafond (TVAC)
  sansAccord: boolean                    // au-delà du plafond, on facture quand même sans demander d'accord (AXA, Olivier 01/12/2026)
}
export interface RemarqueBureau { texte: string; auteur: string; quand: string; facturation: boolean }
export interface EnteteDossierV2 {
  /** Factures validées dans l'ERP, avec leurs lignes (tuile « Facture » sous le paiement). */
  factures: FactureDossier[]
  auParc: boolean
  /** Une sortie ou une restitution est faite (bloc « Sortie » terminé), même si une fiche est encore notée au parc. */
  sorti: boolean
  etat: EtatSortie
  raison: string
  conditions: ConditionSortie[]
  remarques: RemarqueBureau[]
  paiement: { genre: 'assistance' | 'frais_justice' | 'parquet' | 'paye' | 'a_facturer' | 'du' | 'rien'; titre: string; montant: number | null; detail: string; factures?: FactureDossier[]; assistance?: PriseEnCharge }
  photos: string[]
  /** Repères lus d'un coup d'œil (Olivier 29/11 : « l'espace sous frais de justice, pour la zone, le policier ») */
  reperes: { cleCode: { loc: string | null; hook: string | null } | null; zone: string | null; place: string | null; entree: string | null; nuits: number | null; sortie: string | null; cle: string | null; cleManque: boolean; policeZone: string | null; policier: string | null }
  fiche: { libelle: string; valeur: string }[]
  /** La personne qui regarde peut lever un blocage police (responsable de restitution). Posé par la page. */
  responsable?: boolean
  /** Intervention du dossier en cours (vue par les pilotes du drapeau bureau_v2 : Olivier Herman, Mobi, Jona, Momo, Matthieu) (à attribuer → chargé) : étape du chauffeur, montrée dans le bandeau
   *  à la place de « HORS DU PARC » (Olivier 03/12/2026, 10240828). */
  enCours?: EnCoursChauffeur | null
}

export interface EnCoursChauffeur {
  etape: 'a_attribuer' | 'attente_paiement' | 'attribuee' | 'acceptee' | 'en_route' | 'sur_place' | 'charge'
  titre: string
  texte: string
}

// Étapes actives d'une intervention (même liste que la vue chauffeur : le statut « en cours » couvre en route et sur
// place, l'étape se lit donc sur les pointages).
const ACTIVES = ['dispatching', 'assigned', 'accepted', 'on_way', 'on_site', 'in_progress', 'delivering']
const heure = (iso: string) => new Date(iso).toLocaleTimeString('fr-BE', { timeZone: 'Europe/Brussels', hour: '2-digit', minute: '2-digit' }).replace(':', ' h ')

async function lireEnCours(sb: any, ids: string[], legs: DossierLeg[]): Promise<EnCoursChauffeur | null> {
  const { data } = await sb.from('incoming_missions')
    .select('id, status, assigned_to, accepted_at, on_way_at, on_site_at, loaded_at, incident_address, destination_name, destination_address, attente_paiement_at')
    .in('id', ids).eq('dossier_leg', false).in('status', ACTIVES).order('created_at', { ascending: false }).limit(1)
  const c = (data as any[])?.[0]
  if (!c) return null
  const leg = legs.find(l => l.mission_id === c.id)
  const quoi = leg ? `${LIBELLE_GROUPE[leg.kind] || 'Intervention'} ${leg.letter}` : 'Intervention'
  let nom = ''
  if (c.assigned_to) {
    const { data: u } = await sb.from('users').select('name').eq('id', c.assigned_to).maybeSingle()
    nom = (u as any)?.name || 'Chauffeur'
  }
  const dest = [c.destination_name, c.destination_address].filter(Boolean).join(', ')
  const lieu = String(c.incident_address || '').trim()
  if (c.loaded_at || c.status === 'delivering')
    return { etape: 'charge', titre: 'VÉHICULE CHARGÉ', texte: `${quoi} · ${nom || 'Chauffeur'}${c.loaded_at ? `, chargé à ${heure(c.loaded_at)}` : ''}${dest ? ` · vers ${dest}` : ''}` }
  if (c.on_site_at || c.status === 'on_site')
    return { etape: 'sur_place', titre: 'SUR PLACE', texte: `${quoi} · ${nom || 'Chauffeur'}${c.on_site_at ? `, arrivé à ${heure(c.on_site_at)}` : ''}${lieu ? ` · ${lieu}` : ''}` }
  if (c.on_way_at || c.status === 'on_way')
    return { etape: 'en_route', titre: 'EN ROUTE', texte: `${quoi} · ${nom || 'Chauffeur'}${c.on_way_at ? `, parti à ${heure(c.on_way_at)}` : ''}${lieu ? ` · vers ${lieu}` : ''}` }
  if (c.assigned_to && c.accepted_at)
    return { etape: 'acceptee', titre: 'ACCEPTÉE', texte: `${quoi} · ${nom}, accepté à ${heure(c.accepted_at)}` }
  if (c.assigned_to)
    return { etape: 'attribuee', titre: 'ATTRIBUÉE', texte: `${quoi} · ${nom}, pas encore acceptée` }
  // Relivraison en attente du paiement du client (08/12/2026) : rien à attribuer tant que le client n'a pas payé.
  if (c.attente_paiement_at)
    return { etape: 'attente_paiement', titre: 'ATTENTE DU PAIEMENT', texte: `${quoi} · ne pas attribuer avant le paiement du client` }
  return { etape: 'a_attribuer', titre: 'À ATTRIBUER', texte: `${quoi} · aucun chauffeur` }
}

const NOM_ASSISTANCE: Record<string, string> = { touring: 'Touring', vab: 'VAB', axa: 'AXA', allianz: 'Allianz', ima: 'IMA' }
const LIBELLE_GROUPE: Record<string, string> = { rem: 'Remorquage', gard: 'Gardiennage', rel: 'Relivraison', out: 'Sortie' }
const arrondi = (n: number) => Math.round(n * 100) / 100

/** Qui paie quoi : chaque groupe A, B, C… va à l'assistance (client du dossier, ou rien de précisé sur le groupe) ou à
 *  son propre client (gardiennage au propriétaire…). Montants = estimation TVAC du dossier. Le contrat vient de la fiche. */
export function priseEnCharge(m: any, legs: DossierLeg[]): PriseEnCharge {
  const c = m.assistance_contrat || null
  const nomContrat = c ? [c.nom, c.assistance && NOM_ASSISTANCE[c.assistance] && NOM_ASSISTANCE[c.assistance] !== c.nom ? NOM_ASSISTANCE[c.assistance] : null].filter(Boolean).join(' · ') : null
  // « Autres » (client générique des accidents repris par une assistance) ne dit rien : le contrat le remplace.
  const payeur = nomContrat || m.billed_to_name || 'l’assistance'
  const parts: PriseEnCharge['parts'] = []
  for (const l of legs) {
    if (l.nothing_to_bill) continue
    const assistance = !l.billed_to_id || l.billed_inherited || Number(l.billed_to_id) === Number(m.billed_to_id)
    const qui = assistance ? payeur : (l.billed_to_name || 'le client')
    const libelle = LIBELLE_GROUPE[l.kind] || l.title
    const ttc = arrondi((l.amount_htva || 0) * 1.21)
    const p = parts.find(x => x.libelle === libelle && x.qui === qui)
    if (p) { p.lettres.push(l.letter); p.ttc = arrondi(p.ttc + ttc) } else parts.push({ lettres: [l.letter], libelle, qui, assistance, ttc })
  }
  const partAss = parts.filter(p => p.assistance).reduce((t, p) => t + p.ttc, 0)
  const plafond = c?.plafond_ttc != null ? Number(c.plafond_ttc) : null
  const refs = Array.from(new Set([c?.dossier, m.axa_mission_order_id, ...(String(m.dossier_number || '').split('/').map((s: string) => s.trim()))]
    .filter((s: any) => s && !/^ACC-/i.test(String(s))))) as string[]
  return {
    payeur, contrat: nomContrat || null, couvert: c?.couvert ?? null, refs,
    plafondTtc: plafond, preautoriseTtc: c?.preautorise_ttc != null ? Number(c.preautorise_ttc) : null,
    consignes: Array.isArray(c?.consignes) ? c.consignes : [],
    sansAccord: c?.assistance === 'axa',
    parts, depassement: plafond != null && partAss > plafond + 0.005 ? arrondi(partAss - plafond) : null,
  }
}

export async function lireEnteteV2(sb: any, rootId: string, missionIds: string[], totaux: { due_tvac: number; collected: number; remaining?: number }, paye: boolean, sorti = false, factures: FactureDossier[] = [], legs: DossierLeg[] = []): Promise<EnteteDossierV2 | null> {
  const { data: m } = await sb.from('incoming_missions')
    .select('id, status, source, assistance_contrat, axa_mission_order_id, dossier_number, saisie_motif_code, police_blocked, police_levee_saisie_ok, levee_saisie_at, levee_saisie_date, levee_saisie_type, levee_saisie_payer, snc_scenario, driver_photos, client_name, parc_zone_key, parc_row_number, parc_slot_index, parked_at, received_at, incident_city, vehicle_vin, key_location, saisie_key_hook, police_zone, officer_name, billed_to_id, billed_to_name, zone_t_at')
    .eq('id', rootId).maybeSingle()
  if (!m) return null
  const ids = missionIds.length ? missionIds : [rootId]
  const [{ data: derogs }, ec, { data: r1 }, { data: r2 }, { data: legsParc }] = await Promise.all([
    sb.from('derogation_requests').select('kind, status').eq('mission_id', rootId).eq('kind', 'blk').eq('status', 'approved'),
    getExitControlState(sb, rootId).catch(() => null),
    sb.from('mission_remarks').select('text, created_by, created_at').in('mission_id', ids).not('created_by', 'is', null).order('created_at', { ascending: false }).limit(15),
    sb.from('mission_billing_remarks').select('text, created_by, created_at').in('mission_id', ids).not('created_by', 'is', null).order('created_at', { ascending: false }).limit(15),
    sb.from('incoming_missions').select('id').in('id', ids).eq('status', 'parked').limit(1),
  ])
  const auParc = m.status === 'parked' || !!(legsParc || []).length
  const e = etatSortie(m, {
    blocageLeve: !!(derogs || []).length,
    controleSortie: ec ? { arme: !!(ec as any).armed, autorise: !!(ec as any).allowed, raison: (ec as any).reason } : null,
  })
  const raison = e.etat === 'retenu'
    ? e.manque.map(c => c.id === 'levee' ? (levee(m).presente ? `Saisie, ${c.detail.charAt(0).toLowerCase()}${c.detail.slice(1).replace(/\.$/, '')}` : 'Saisie sans levée au dossier')
        : c.detail.replace(/\.$/, '')).join(' · ') + '.'
    : estSaisie(m) ? 'Saisie levée : le propriétaire peut reprendre son véhicule.' : 'Rien ne retient ce véhicule.'

  // Les notes automatiques de l'app (réquisitoire annexé, source changée, mail parti…) commencent par un pictogramme
  // et portent le nom de la personne qui a déclenché l'action : elles ne sont pas des remarques du bureau.
  const auto = (t: string) => /^\s*\p{Extended_Pictographic}/u.test(t)
  const brut = [...((r1 || []) as any[]).map(r => ({ ...r, facturation: false })), ...((r2 || []) as any[]).map(r => ({ ...r, facturation: true }))]
    .filter(r => !auto(String(r.text || ''))).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 4)
  const auteurs = Array.from(new Set(brut.map(r => r.created_by)))
  const { data: us } = auteurs.length ? await sb.from('users').select('id, name').in('id', auteurs) : { data: [] }
  const nom = (id: string) => ((us || []) as any[]).find(u => u.id === id)?.name || '—'
  const remarques: RemarqueBureau[] = brut.map(r => ({ texte: String(r.text || '').trim(), auteur: nom(r.created_by), quand: r.created_at, facturation: r.facturation }))

  const fmt = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
  let paiement: EnteteDossierV2['paiement']
  // Payé d'abord : une saisie dont le client a réglé sa facture n'est plus « frais de justice, rien à réclamer »
  // (vérification du 30/11/2026, 16NPLT : facture 2026/10/027 soldée).
  // Factures validées dans l'ERP (lues à l'ouverture) : la tuile montre la facture et son paiement (Olivier 30/11/2026 :
  // « une tuile comme le non payé pour afficher la facture et le payé »).
  const totalFact = factures.reduce((t, f) => t + f.total, 0)
  const resteFact = factures.reduce((t, f) => t + f.reste, 0)
  const refsFact = factures.map(f => f.numero).join(', ')
  if (paye) paiement = { genre: 'paye', titre: 'PAYÉ', montant: factures.length ? totalFact : null, detail: factures.length ? `Facture${factures.length > 1 ? 's' : ''} ${refsFact} réglée${factures.length > 1 ? 's' : ''}.` : 'Dossier réglé.', factures }
  // Frais de justice = saisie judiciaire, ou levée notée « frais de justice » ; toute autre saisie (défaut d'assurance,
  // VE.86, motif non précisé) va au Parquet tant que le propriétaire ne se présente pas — même règle que le choix du
  // destinataire de l'état de frais (isFraisDeJustice). Avant : « FRAIS DE JUSTICE » pour toutes (Olivier 02/12/2026,
  // 10240563 : « c'est un VE.86 donc défaut d'assurance […] parquet actuellement sauf si le propriétaire se présente »).
  else if (estSaisie(m) && m.levee_saisie_payer !== 'client' && isFraisDeJustice(m.saisie_motif_code, m.levee_saisie_payer) && !(e.etat === 'libre' && totaux.due_tvac > 0.005))
    paiement = { genre: 'frais_justice', titre: 'FRAIS DE JUSTICE', montant: null, detail: 'Porté sur l’état de frais : rien à réclamer à la personne.' }
  else if (estSaisie(m) && !levee(m).presente)
    paiement = { genre: 'parquet', titre: 'PARQUET', montant: totaux.due_tvac > 0.005 ? totaux.due_tvac : null,
      detail: `Porté sur l’état de frais au Parquet tant que le propriétaire ne se présente pas.${totaux.due_tvac > 0.005 ? ` S’il se présente : ${fmt(totaux.due_tvac)} TVAC à encaisser.` : ''}` }
  // isAssistanceSource laisse passer les fiches parc, garage, inconnues ou reprises d'Odoo : elles montrent leur montant réel.
  // Olivier 30/11/2026 (2DCN251) : un accident police repris par une assistance garde sa source, seuls le payeur et le
  // n° de dossier passent à l'assistance — le payeur fait donc foi, comme pour la restitution (assistancePartnerIds).
  else if ((isAssistanceSource(m.source) && !/^(legacy|fourriere|garage|unknown)/.test(String(m.source || '')))
    || (m.billed_to_id && (await assistancePartnerIds(sb)).has(Number(m.billed_to_id))))
  {
    const pec = priseEnCharge(m, legs)
    const client = pec.parts.filter(p => !p.assistance && p.ttc > 0.005)
    const nomAss = m.billed_to_id && !isAssistanceSource(m.source) && m.billed_to_name ? m.billed_to_name : 'l’assistance'
    // L'assistance ne prend en charge que ses groupes (le premier appel police) : un gardiennage facturé au propriétaire
    // reste dû par lui et se paie avant la sortie (Olivier 01/12/2026, 10225900 : « assistance pour le premier appel
    // police oui, mais pas pour le gardiennage »).
    const duClient = arrondi(client.reduce((t, p) => t + p.ttc, 0) - (totaux.collected || 0))
    const partAss = pec.parts.filter(p => p.assistance).map(p => `${p.libelle.toLowerCase()} (${p.lettres.join(', ')})`).join(' et ')
    paiement = client.length && duClient > 0.005
      ? { genre: 'du', titre: 'NON PAYÉ', montant: duClient, assistance: pec,
          detail: `${client.map(p => `${p.libelle} (${p.lettres.join(', ')})`).join(' et ')} à charge de ${Array.from(new Set(client.map(p => p.qui))).join(', ')}${partAss ? ` ; ${partAss} pris en charge par ${pec.contrat || nomAss}` : ''}.` }
      : { genre: 'assistance', titre: 'ASSISTANCE', montant: null, assistance: pec,
          detail: `Pris en charge par ${pec.contrat || nomAss} : rien à réclamer au client.` }
  }
  // Garage payeur (Car Avenue, EBAC, Centracar… : sources « garage » hors « clients du garage » qui paient sur place) :
  // le dossier se facture au garage, rien à encaisser (Olivier 30/11/2026, 10240330 : « non payé, à facturer et pas à
  // encaisser »). La famille vient du catalogue des sources (étiquette encaissement_chauffeur), pas d'une liste en dur.
  else if (/^garage/.test(String(m.source || '')) && !((await sb.from('mission_source_catalog').select('tags').eq('key', m.source).maybeSingle()).data?.tags || []).some((t: string) => ['encaissement_chauffeur', 'client_garage'].includes(t)))
    paiement = { genre: 'a_facturer', titre: 'À FACTURER', montant: totaux.due_tvac > 0.005 ? totaux.due_tvac : null, detail: `Non payé : facturé ${m.billed_to_name ? `à ${m.billed_to_name}` : 'au garage'}, rien à encaisser sur place.` }
  // Tout est facturé mais pas encore réglé : le reste de la facture remplace l'estimation (frais retirés sur la facture).
  else if (factures.length && !(totaux.remaining! > 0.005) && resteFact > 0.005 && !estSaisie(m))
    paiement = { genre: 'du', titre: 'NON PAYÉ', montant: resteFact, detail: `Facture${factures.length > 1 ? 's' : ''} ${refsFact} : reste ${fmt(resteFact)} TVAC à payer${resteFact < totalFact - 0.005 ? ` sur ${fmt(totalFact)}` : ''}.`, factures }
  else if (totaux.due_tvac > 0.005) paiement = { genre: 'du', titre: 'NON PAYÉ', montant: totaux.due_tvac, detail: `À encaisser : ${fmt(totaux.due_tvac)} TVAC${totaux.collected > 0.005 ? ` · déjà encaissé ${fmt(totaux.collected)}` : ''}.` }
  else paiement = { genre: 'rien', titre: 'RIEN À ENCAISSER', montant: null, detail: totaux.collected > 0.005 ? `Encaissé sur place : ${fmt(totaux.collected)}.` : 'Aucun montant dû pour l’instant.' }

  // Fiche d'identité du véhicule (maquette : photo + quelques lignes).
  const { data: srcCat } = await sb.from('mission_source_catalog').select('label').eq('key', m.source).maybeSingle()
  const jour = (d?: string | null) => d ? new Date(d).toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels' }) : null
  const place = [m.parc_zone_key, m.parc_row_number, m.parc_slot_index].filter((v: any) => v !== null && v !== undefined && v !== '').join(' · ')
  const fiche = [
    { libelle: 'Source', valeur: (srcCat as any)?.label || m.source || '' },
    { libelle: 'Lieu', valeur: m.incident_city || '' },
    { libelle: 'Châssis', valeur: m.vehicle_vin || '' },
  ].filter(l => l.valeur)
  const photos = Array.isArray(m.driver_photos) ? (m.driver_photos as any[]).filter(p => typeof p === 'string' && p.startsWith('https://')) : []
  // Paiement : une condition de sortie visible (maquette : ligne « Paiement · Encaisser »). Le véhicule reste « peut sortir »
  // pour la règle (une dérogation « départ sans paiement » existe), mais la phrase le dit.
  const conditions = [...e.conditions]
  let raisonFinale = raison
  if (auParc && !sorti && paiement.genre === 'du' && paiement.montant != null) {
    conditions.push({ id: 'paiement' as any, titre: 'Paiement', ok: false, detail: `${fmt(paiement.montant)} TVAC à encaisser avant la sortie.` })
    if (e.etat === 'libre') raisonFinale = `Peut sortir dès que ${fmt(paiement.montant)} TVAC sont encaissés.`
  }
  // Clé : la fiche de départ d'abord, sinon une autre fiche du dossier (fiche de parc, relivraison…). Libellés de la liste
  // unique (src/lib/key-location.ts) : Dans le véhicule, Bureau / Digibox Rent A Car, Digibox Dépannage, Pas de clé.
  let keyLoc: string | null = m.key_location || null, keyHook: string | null = m.saisie_key_hook || null
  if (!keyLoc && !keyHook && ids.length > 1) {
    const { data: autres } = await sb.from('incoming_missions').select('key_location, saisie_key_hook').in('id', ids).neq('id', rootId)
    const k = (autres || []).find((x: any) => x.key_location || x.saisie_key_hook)
    if (k) { keyLoc = k.key_location || null; keyHook = k.saisie_key_hook || null }
  }
  const cleLibelle = keyLoc ? (KEY_LOCATION_LABELS[keyLoc] || `🔑 ${keyLoc}`) : null
  // Entrée au parc : la fiche de départ, sinon le début du gardiennage (fiche de parc du dossier).
  const { data: gard } = auParc && !m.parked_at ? await sb.from('incoming_missions').select('parked_at, received_at').in('id', ids).not('parked_at', 'is', null).order('parked_at').limit(1) : { data: [] }
  const entreeIso = m.parked_at || (gard as any[])?.[0]?.parked_at || null
  // Sortie du parc : affichée seulement quand le véhicule est sorti (Olivier 30/11 : « toujours au parc » n'apporte rien).
  let sortieIso: string | null = null
  if (sorti) {
    const { data: sorties } = await sb.from('incoming_missions').select('parc_exit_at').in('id', ids).not('parc_exit_at', 'is', null).order('parc_exit_at', { ascending: false }).limit(1)
    sortieIso = (sorties as any[])?.[0]?.parc_exit_at || null
  }
  const { data: entreeSortie } = sorti && !entreeIso ? await sb.from('incoming_missions').select('parked_at').in('id', ids).not('parked_at', 'is', null).order('parked_at').limit(1) : { data: [] }
  const entreeIso2 = entreeIso || (entreeSortie as any[])?.[0]?.parked_at || null
  const reperes = {
    cleCode: (keyLoc || keyHook) ? { loc: keyLoc, hook: keyHook } : null,
    zone: auParc ? (m.parc_zone_key || null) : null,
    place: auParc ? ([m.parc_row_number != null ? `rangée ${m.parc_row_number}` : null, m.parc_slot_index != null ? `place ${m.parc_slot_index}` : null].filter(Boolean).join(' · ') || null) : null,
    entree: auParc || sorti ? jour(entreeIso2) : null,
    // Zone T (chez le garagiste) : le gardiennage est arrêté, pas de compteur de nuits (vérification du 30/11/2026, 16NPLT).
    nuits: auParc && !sorti && entreeIso && !m.zone_t_at ? nightsBetween(entreeIso) : null,
    sortie: sorti ? jour(sortieIso) : null,
    cle: [cleLibelle, keyHook ? `crochet ${keyHook}` : null].filter(Boolean).join(' · ') || null,
    cleManque: auParc && !sorti && !keyLoc && !keyHook,
    policeZone: m.police_zone || null,
    policier: m.officer_name || null,
  }
  const enCours = await lireEnCours(sb, ids, legs).catch(() => null)
  return { auParc, sorti, etat: e.etat, raison: raisonFinale, conditions, remarques, paiement, photos, fiche, reperes, factures, enCours }
}
