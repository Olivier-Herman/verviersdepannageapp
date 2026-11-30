// En-tête du dossier revu (refonte du bureau, Olivier 29/11/2026, maquette LBVfTqq1NZH3jJXQGMu99c) : tout ce qui se lit
// d'un coup d'œil avant les actions A, B, C. Lecture seule.
//  - verdict : retenu ou peut sortir, avec la raison (règle unique src/lib/parc/etat-sortie.ts) ;
//  - « ce qu'il faut pour sortir » : chaque condition, cochée ou non ;
//  - remarques du bureau : toute remarque ÉCRITE PAR UNE PERSONNE (remarque classique ou de facturation, Olivier 29/11) ;
//    les remarques automatiques (sans auteur) et celles de l'assistance ou du chauffeur n'allument pas le bandeau ;
//  - paiement : assistance, frais de justice, payé, ou montant à encaisser (les dispatchers voient le tampon et ce montant,
//    pas le détail des prix — Olivier 29/11).
import type { FactureDossier } from '@/lib/facturation/paiements'
import { etatSortie, estSaisie, levee, type ConditionSortie, type EtatSortie } from '@/lib/parc/etat-sortie'
import { isAssistanceSource, getExitControlState } from '@/lib/missions/exit-control'
import { nightsBetween } from '@/lib/parc/nights'
import { KEY_LOCATION_LABELS } from '@/lib/key-location'
import { assistancePartnerIds } from '@/lib/restitution/server'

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
  paiement: { genre: 'assistance' | 'frais_justice' | 'paye' | 'a_facturer' | 'du' | 'rien'; titre: string; montant: number | null; detail: string; factures?: FactureDossier[] }
  photos: string[]
  /** Repères lus d'un coup d'œil (Olivier 29/11 : « l'espace sous frais de justice, pour la zone, le policier ») */
  reperes: { cleCode: { loc: string | null; hook: string | null } | null; zone: string | null; place: string | null; entree: string | null; nuits: number | null; sortie: string | null; cle: string | null; cleManque: boolean; policeZone: string | null; policier: string | null }
  fiche: { libelle: string; valeur: string }[]
}

export async function lireEnteteV2(sb: any, rootId: string, missionIds: string[], totaux: { due_tvac: number; collected: number; remaining?: number }, paye: boolean, sorti = false, factures: FactureDossier[] = []): Promise<EnteteDossierV2 | null> {
  const { data: m } = await sb.from('incoming_missions')
    .select('id, status, source, saisie_motif_code, police_blocked, police_levee_saisie_ok, levee_saisie_at, levee_saisie_date, levee_saisie_type, levee_saisie_payer, snc_scenario, driver_photos, client_name, parc_zone_key, parc_row_number, parc_slot_index, parked_at, received_at, incident_city, vehicle_vin, key_location, saisie_key_hook, police_zone, officer_name, billed_to_id, billed_to_name, zone_t_at')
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
  else if (estSaisie(m) && m.levee_saisie_payer !== 'client' && !(e.etat === 'libre' && totaux.due_tvac > 0.005))
    paiement = { genre: 'frais_justice', titre: 'FRAIS DE JUSTICE', montant: null, detail: 'Porté sur l’état de frais : rien à réclamer à la personne.' }
  // isAssistanceSource laisse passer les fiches parc, garage, inconnues ou reprises d'Odoo : elles montrent leur montant réel.
  // Olivier 30/11/2026 (2DCN251) : un accident police repris par une assistance garde sa source, seuls le payeur et le
  // n° de dossier passent à l'assistance — le payeur fait donc foi, comme pour la restitution (assistancePartnerIds).
  else if ((isAssistanceSource(m.source) && !/^(legacy|fourriere|garage|unknown)/.test(String(m.source || '')))
    || (m.billed_to_id && (await assistancePartnerIds(sb)).has(Number(m.billed_to_id))))
    paiement = { genre: 'assistance', titre: 'ASSISTANCE', montant: null, detail: `Pris en charge par ${m.billed_to_id && !isAssistanceSource(m.source) && m.billed_to_name ? m.billed_to_name : 'l’assistance'} : rien à réclamer au client.` }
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
  return { auParc, sorti, etat: e.etat, raison: raisonFinale, conditions, remarques, paiement, photos, fiche, reperes, factures }
}
