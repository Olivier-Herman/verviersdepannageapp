// src/lib/vab/close-codes.ts
//
// ÉCRAN DE CODES VAB + DEMANDE DE REMORQUAGE (Olivier 2026-08-14).
//
// Reversé à partir d'une capture réseau d'une clôture réelle faite à la main.
// C'est la dernière étape de la clôture d'une PANNE — et c'est aussi là que se
// déclare le remorquage chez eux, ce qui manquait sur 13 dossiers en 10 jours.
//
// La séquence, dans cet ordre :
//   1. Change  wtSolutionCodeLevel1   (814|13938 = Pas Résolue — Remorquage)
//   2. Change  wtBreakdownCodeLevel1  (+ le niveau 2 de la solution)
//   3. Change  wtBreakdownCodeLevel2
//   4. Clic    wtLink_End             → ouvre BreakdownEnd_Popup.aspx
//   5. Dans la pop-up :
//        · remorquage → wtLink_ClickTow (champ = END) puis wtLink_Ok (champ = TOW)
//        · dépannage  → wtLink_Ok       (champ = END)
//   6. Notify de retour sur la fiche.
//
// Trois pièges qui ont coûté cinq échecs avant la capture :
//   • `__AJAX` a un format précis : `1901,2442,<id_underscore>,0,0,0,0,0,0,`.
//     Sans lui, le serveur ignore purement et simplement le changement.
//   • le coût supplémentaire vit dans DEUX champs, et ils s'INVERSENT : pendant
//     les Change, `…_mask` porte « 0,00 » et le champ réel est vide ; au clic
//     final, le masque est vide et le champ porte « 0.00 » (avec un POINT).
//   • le bouton « Confirmer » de l'écran, c'est `wtLink_End`.

import * as cheerio from 'cheerio'
import { splitAddress } from '@/lib/address-parts'

const BASE = 'https://comet.vab.be/Comet'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

export interface VabCodeInput {
  assignmentId: string
  cookieHeader: string
  /** true = déclarer un REMORQUAGE chez VAB (bouton « Tow » de la pop-up). */
  tow: boolean
  solution?: string     // niveau 1 « L1|L2 »
  solutionL2?: string   // niveau 2
  breakdown?: string    // panne niveau 1
  breakdownL2?: string  // panne niveau 2 (sinon : le premier proposé)
  /** Remorquage : où va le véhicule. Repris de la fiche, jamais saisi à la main. */
  destinationName?: string
  destinationAddress?: string
  /** Emplacement des clés (liste VAB). Par défaut « garagiste ». */
  keyLocation?: string
  /** Nombre de personnes à transporter (champ obligatoire de VAB). */
  numberOfPeople?: number
  /** Essai : tout est préparé (commune, rue) mais « Créer » n'est pas cliqué. */
  simulation?: boolean
}

export interface VabCodeResult { ok: boolean; steps: string[]; error?: string }

const SOL_TOW = '814|13938', SOL_TOW_L2 = '13939'    // Pas Résolue — Remorquage / Par Technicien
const SOL_FIX = '12900|13917'                        // Mobilité Rétablit — Problème Résolue
const BRK_OTHER = '4004|4066'                        // Divers — Autre Problème
const BRK_OTHER_L2 = '4591'                          // son niveau 2, relevé sur la capture
// Identifiants des liens de la pop-up de fin, relevés sur la capture. Ils sont
// stables (même page pour tous les dossiers) et servent de repli quand la
// lecture des handlers échoue.
const POP_TOW = 'WebPatterns_wt15_block_wtMainContent_wtLink_ClickTow'
const POP_OK  = 'WebPatterns_wt15_block_wtMainContent_wtLink_Ok'

/**
 * Identifiant DOM (`a_b_c`) → nom de contrôle ASP.NET (`a$b$c`).
 *
 * ⚠️ Le `$` ne sépare que les CONTENEURS. Deux familles gardent leur underscore
 * et les remplacer casse tout : les indices de widget (`LisbonTheme_wt401`,
 * `WebPatterns_wt15`) et le suffixe des liens (`wtLink_Ok`, `wtLink_End`,
 * `wtLink_ClickTow`). Un `wtLink$Ok` fait répondre à VAB « There was an error
 * processing your request » — c'est ce qui bloquait la pop-up de fin.
 * Vérifié dans les deux sens sur la capture d'Olivier. 2026-08-14.
 */
function toName(id: string): string {
  return id
    .replace(/_/g, '$')
    .replace(/\$wt(\d)/g, '_wt$1')
    .replace(/wtLink\$/g, 'wtLink_')
}

const detailUrl = (aid: string) => `${BASE}/BreakdownAssignments_Details.aspx?AssignmentId=${aid}`
const ts = () => Date.now()

async function post(cookie: string, url: string, body: URLSearchParams, referer: string): Promise<string> {
  const r = await fetch(url, {
    method: 'POST', redirect: 'follow',
    headers: {
      'User-Agent': UA, Cookie: cookie,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'text/plain, */*; q=0.01',
      Origin: 'https://comet.vab.be', Referer: referer, 'X-Requested-With': 'XMLHttpRequest',
    },
    body: body.toString(),
  })
  const txt = await r.text()
  // Trace : compter les octets d'un refus n'apprend rien, il faut LIRE ce que
  // VAB répond. VAB_DUMP_DIR posé → chaque échange est écrit sur disque.
  if (process.env.VAB_DUMP_DIR) {
    const fs = await import('node:fs')
    const n = String(++dumpSeq).padStart(2, '0')
    const dir = process.env.VAB_DUMP_DIR
    fs.writeFileSync(`${dir}/${n}-req.txt`, `${url}\n\n${body.toString().replace(/&/g, '\n')}`)
    fs.writeFileSync(`${dir}/${n}-res.txt`, txt)
  }
  return txt
}
let dumpSeq = 0

/**
 * Tous les champs de la page, tels que le navigateur les renverrait.
 *
 * ⚠️ Ne PAS filtrer sur `type=text` : le formulaire de remorquage a un champ
 * `number` obligatoire (« Nombre de personnes ») qui passait à la trappe, et un
 * navigateur n'envoie QUE le radio coché — le mettre à `off` fait rejeter la
 * page en silence, sans marquer le champ en erreur. Olivier 2026-08-14.
 */
function formOf($: cheerio.CheerioAPI): URLSearchParams {
  const b = new URLSearchParams()
  $('input, textarea').each((_, e) => {
    const n = $(e).attr('name'); if (!n) return
    const t = ($(e).attr('type') || 'text').toLowerCase()
    if (t === 'submit' || t === 'button' || t === 'image' || t === 'file' || t === 'reset') return
    if (t === 'checkbox') { b.set(n, $(e).attr('checked') != null ? 'on' : 'off'); return }
    if (t === 'radio') { if ($(e).attr('checked') != null) b.set(n, $(e).attr('value') || ''); return }
    b.set(n, $(e).attr('value') || '')
  })
  $('select').each((_, e) => {
    const n = $(e).attr('name'); if (!n) return
    b.set(n, $(e).find('option[selected]').attr('value') || '__ossli_0')
  })
  return b
}

/**
 * Le nouvel état arrive dans la réponse — mais PAS sous forme de champ HTML :
 * OutSystems renvoie un payload JavaScript où il vit dans `"hidden":{"__OSVSTATE":"…"}`.
 * Chercher un `<input value="…">` ne trouvait rien, donc chaque appel repartait
 * de l'état initial et le serveur ignorait tout en silence. C'est CE détail qui
 * a fait échouer les six tentatives précédentes. Olivier 2026-08-14.
 */
function absorb($: cheerio.CheerioAPI, fragment: string): boolean {
  const m = fragment.match(/"__OSVSTATE"\s*:\s*"((?:[^"\\]|\\.)*)"/)
    || fragment.match(/__OSVSTATE[^>]*value="([^"]*)"/)
  if (!m) return false
  const v = m[1].replace(/\\u002f/gi, '/').replace(/\\\//g, '/').replace(/\\"/g, '"').replace(/&amp;/g, '&')
  $('input[name="__OSVSTATE"]').attr('value', v)
  return true
}

/** Retrouve l'identifiant d'un lien OutSystems dans les handlers de la page.
 *  ⚠️ Les apostrophes y sont échappées en `&#39;` : chercher `'…'` ne trouve
 *  rien. Piège vu le 14/08. */
const linkId = (html: string, suffixe: string): string => {
  const m = html.match(new RegExp(`(?:'|&#39;)([A-Za-z0-9_]*${suffixe})(?:'|&#39;)`))
  return m ? m[1] : ''
}

const suffix = ($: cheerio.CheerioAPI, s: string) => {
  let f = ''
  $('select, input, textarea').each((_, e) => { const n = $(e).attr('name') || ''; if (!f && n.endsWith(s)) f = n })
  return f
}
const toId = (n: string) => n.replace(/\$/g, '_')

/** Sans accents ni ponctuation, pour comparer « Straße » à « STRASSE ». */
const plat = (s: string) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/ß/g, 'ss').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Découpe « BMW Louyet Verviers, Av. du Parc 31, 4800 Verviers » en ses morceaux.
 * VAB veut le code postal, la ville, la rue et le numéro dans des champs séparés.
 */
export function decoupeAdresse(adresse: string): { zip: string; city: string; street: string; number: string } {
  // Même découpage que Touring et l'écran de clôture : une seule règle pour tous.
  return splitAddress(adresse)
}

/**
 * Le formulaire de DEMANDE DE REMORQUAGE (TowAssignments_Create.aspx).
 *
 * VAB propose 104 destinations connues — leur réseau BMW. Quand le garage y
 * figure, on le sélectionne : l'adresse suit toute seule et il n'y a rien à
 * retaper. Sinon on saisit code postal, ville, rue et numéro à la main.
 */
export async function createTowAssignment(cookie: string, input: VabCodeInput, steps: string[]): Promise<boolean> {
  // ⚠️ FORMULAIRE REFAIT PAR VAB (relevé le 29/11/2026 sur JJJ53X, demande réussie : affectation 57022503).
  // Code postal + ville = UNE liste (« 4800 - VERVIERS », valeur F1210) ; la rue = une liste qui ne se remplit
  // qu'APRÈS le choix de la commune (appel « Change ») ; le nom du lieu = un champ texte. L'ancien code visait des
  // champs disparus et envoyait le formulaire SANS destination : VAB ne créait pas de remorquage (30 sur 38
  // transformations du 01/10 au 29/11 sans mission de remorquage reçue).
  const url = `${BASE}/TowAssignments_Create.aspx?BreakdownAssignmentId=${input.assignmentId}`
  let html = await (await fetch(url, { headers: { 'User-Agent': UA, Cookie: cookie } })).text()
  const $ = cheerio.load(html)
  const ajaxUrl = () => `${BASE}/TowAssignments_Create.aspx?_ts=${ts()}`

  // Depuis le 08/12/2026, le « Nom » est une liste fermée de concessions et l'adresse est verrouillée (remplie
  // d'après le garage choisi). Notre destination n'y est pas : on fait comme Olivier, lien « Pas trouvé la
  // garage ? », qui ramène le nom à taper et la commune et la rue à choisir — la version que l'on sait remplir.
  if (suffix($, 'wtComboBox_Destination_Name') && !suffix($, 'wtInput_Destination_Name_NoAutoFill')) {
    const lien = $('a').filter((_, a) => /pas trouv/i.test($(a).text()) || /manuellement/i.test($(a).attr('title') || '')).first()
    const id = lien.attr('id') || ''
    const nom = ((lien.attr('onclick') || '').match(/OsAjax\([^,]+,\s*'[^']*'\s*,\s*'([^']+)'/) || [])[1] || toName(id)
    if (!id) steps.push('lien « Pas trouvé la garage ? » introuvable')
    else {
      const b = formOf($)
      b.set('__EVENTTARGET', nom); b.set('__EVENTARGUMENT', ''); b.set('__AJAX', `1400,1314,${id},1124,40,2,0,0,2,`)
      b.delete('__AJAXEVENT')
      const r = await post(cookie, ajaxUrl(), b, url)
      absorb($, r)
      for (const [cible, inner] of Object.entries(outersOf(r))) $(`[id="${cible}"]`).html(inner)
      html = $.html()
      steps.push(suffix($, 'wtInput_Destination_Name_NoAutoFill') ? 'garage hors liste : « Pas trouvé la garage ? »' : 'garage hors liste : clic sans effet')
    }
  }

  const nKey     = suffix($, 'wtComboBox_KeyLocation')
  const nPers    = suffix($, 'wtInput_NumberOfPeople_NoAutoFill')
  const nName    = suffix($, 'wtInput_Destination_Name_NoAutoFill')
  const nCountry = suffix($, 'wtComboBox_Destination_Country')
  const nZip     = suffix($, 'wtComboBox_ZipcodeCity')
  const nStreet  = suffix($, 'wtComboBox_Destination_Street')
  const nNum     = suffix($, 'wtInput_Destination_HouseNumber_NoAutoFill')
  // Variante « à taper » : code postal, ville, rue en champs texte. VAB sert de nouveau cette version (relevée le
  // 08/12/2026 sur 2EKA949, après celle à listes du 29/11) : on sait remplir les deux.
  const nZipT    = suffix($, 'wtInput_Destination_ZipCode_NoAutoFill')
  const nCityT   = suffix($, 'wtInput_Destination_City_NoAutoFill')
  const nStreetT = suffix($, 'wtInput_Destination_Street_NoAutoFill')
  const aTaper = !nZip && !!nZipT && !!nCityT && !!nStreetT && !!nNum
  if (!aTaper && (!nZip || !nStreet || !nNum)) { steps.push('formulaire de remorquage méconnaissable (champs d’adresse introuvables)'); return false }

  const a = decoupeAdresse(input.destinationAddress || '')
  if (!a.zip || !a.street) { steps.push(`adresse illisible : « ${input.destinationAddress || '—'} »`); return false }

  if (aTaper) {
    const b = formOf($)
    if (nCountry) {
      const be = $(`select[name="${nCountry}"] option`).filter((_, o) => /belgi/i.test($(o).text())).first().attr('value')
      b.set(nCountry, be || '21')
    }
    b.set(nZipT, a.zip); b.set(nCityT, a.city); b.set(nStreetT, a.street); b.set(nNum, a.number || '')
    const nNomListe = suffix($, 'wtComboBox_Destination_Name')
    if (nNomListe) b.set(nNomListe, '__ossli_0')        // pas de garage de leur liste : l'adresse tapée fait foi
    if (nKey) b.set(nKey, input.keyLocation || '1402')
    if (nPers) b.set(nPers, String(input.numberOfPeople ?? 0))
    $('input[type=radio]').each((_, e) => {              // « Le moteur fonctionne ? » : non, c'est un remorquage
      const n = $(e).attr('name') || ''
      if (/^\d{6,}$/.test(n) && $(e).attr('value') === 'False') b.set(n, 'False')
    })
    steps.push(`destination saisie : ${a.street} ${a.number}, ${a.zip} ${a.city}`)
    const createId = linkId(html, 'wtLink_Create')
    if (!createId) { steps.push('bouton Créer introuvable'); return false }
    if (input.simulation) { steps.push('simulation : « Créer » non cliqué'); return true }
    b.set('__EVENTTARGET', toName(createId)); b.set('__EVENTARGUMENT', ''); b.set('__AJAX', `1400,1314,${createId},1124,40,2,0,0,2,`)
    b.delete('__AJAXEVENT')
    const r = await post(cookie, ajaxUrl(), b, url)
    const refus = refusRemorquage(r)
    steps.push(refus || 'formulaire de remorquage envoyé')
    return !refus
  }

  // 1 — la commune, choisie dans LEUR liste : même code postal, et la ville qui correspond (FR ou NL).
  const communes: { v: string; zip: string; ville: string }[] = []
  $(`select[name="${nZip}"] option`).each((_, o) => {
    const v = $(o).attr('value') || ''; const t = $(o).text().trim()
    const m = t.match(/^(\d{4,5})\s*-\s*(.+)$/); if (v && m) communes.push({ v, zip: m[1], ville: m[2] })
  })
  const memeZip = communes.filter(c => c.zip === a.zip)
  const commune = memeZip.find(c => plat(c.ville) === plat(a.city)) || memeZip.find(c => plat(a.city).includes(plat(c.ville)) || plat(c.ville).includes(plat(a.city))) || (memeZip.length === 1 ? memeZip[0] : null)
  if (!commune) { steps.push(`commune introuvable dans la liste VAB : ${a.zip} ${a.city}`); return false }

  const base = () => {
    const b = formOf($)
    if (nCountry) b.set(nCountry, '21')            // Belgique (les communes de la liste sont belges)
    b.set(nZip, commune.v)
    return b
  }
  const ajax = async (b: URLSearchParams, target: string, ajax: string, event?: string) => {
    b.set('__EVENTTARGET', target); b.set('__EVENTARGUMENT', ''); b.set('__AJAX', ajax)
    if (event) b.set('__AJAXEVENT', event); else b.delete('__AJAXEVENT')
    const r = await post(cookie, ajaxUrl(), b, url)
    absorb($, r)
    return r
  }

  // 2 — « Change » sur la commune : VAB renvoie la liste des rues de cette commune.
  const rz = await ajax(base(), nZip, `1400,1314,${toId(nZip)},0,0,0,0,0,0,`, 'Change')
  const rues: { v: string; nom: string }[] = []
  for (const m of rz.matchAll(/<option value=\\?"([A-Z]\d+)\\?"[^>]*>([^<]+)</g)) {
    // VAB code les accents (« Avenue de Norv&#232;ge ») : sans décodage, toute rue accentuée était « introuvable »
    // (2GEZ948, 12/12/2026, une boucle d'essais toute la nuit).
    const nom = m[2]
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim()
    if (!rues.some(r => r.v === m[1])) rues.push({ v: m[1], nom })
  }
  if (!rues.length) { steps.push(`aucune rue renvoyée par VAB pour ${commune.zip} ${commune.ville}`); return false }
  // Abréviations courantes des adresses (« Rte de Waimes » chez nous, « ROUTE DE WAIMES » chez VAB : 1GQS300,
  // 4 refus le 10/12/2026) : on compare les rues écrites en entier.
  const ABREV: Record<string, string> = {
    R: 'RUE', RTE: 'ROUTE', AV: 'AVENUE', AVE: 'AVENUE', BD: 'BOULEVARD', BLD: 'BOULEVARD', BOUL: 'BOULEVARD',
    CH: 'CHAUSSEE', CHSS: 'CHAUSSEE', CHAUS: 'CHAUSSEE', PL: 'PLACE', SQ: 'SQUARE', IMP: 'IMPASSE', ALL: 'ALLEE',
    STR: 'STRASSE', ST: 'SAINT', STE: 'SAINTE', STWG: 'STEENWEG', LN: 'LAAN',
  }
  const entier = (s: string) => plat(s).split(' ').map(w => ABREV[w] || w).join(' ')
  const cible = entier(a.street)
  const mots = cible.split(' ').filter(w => w.length > 2 && !['RUE', 'AVENUE', 'CHAUSSEE', 'PLACE', 'ROUTE', 'BOULEVARD', 'STRASSE', 'IMPASSE', 'ALLEE', 'SQUARE', 'STEENWEG', 'LAAN'].includes(w))
  const rue = rues.find(r => entier(r.nom) === cible)
    || rues.find(r => mots.length > 0 && mots.every(w => entier(r.nom).includes(w)))
  if (!rue) { steps.push(`rue introuvable dans la liste VAB : « ${a.street} » (${commune.zip} ${commune.ville})`); return false }

  // 3 — le reste du formulaire, puis « Créer ».
  const b = base()
  b.set(nStreet, rue.v)
  b.set(nNum, a.number || '')
  // Sans nom de lieu, « Garage » (Olivier 08/12/2026) : le champ est obligatoire une fois « Pas trouvé la garage ? » cliqué.
  if (nName) b.set(nName, (input.destinationName || '').trim().slice(0, 50) || 'Garage')
  if (nKey) b.set(nKey, input.keyLocation || '1402')   // « garagiste » par défaut
  // Deux champs obligatoires : « Nombre de personnes » et « Le Moteur Fonctionne? » (non : c'est un remorquage).
  if (nPers) b.set(nPers, String(input.numberOfPeople ?? 0))
  $('input[type=radio]').each((_, e) => {
    const n = $(e).attr('name') || ''
    if (/^\d{6,}$/.test(n) && $(e).attr('value') === 'False') b.set(n, 'False')
  })
  steps.push(`destination : ${(input.destinationName || '').trim() || 'Garage'}, ${rue.nom} ${a.number}, ${commune.zip} ${commune.ville}`)

  const createId = linkId(html, 'wtLink_Create')
  if (!createId) { steps.push('bouton Créer introuvable'); return false }
  if (input.simulation) { steps.push('simulation : « Créer » non cliqué'); return true }
  const r = await ajax(b, toName(createId), `1400,1314,${createId},1124,40,2,0,0,2,`)
  // VAB peut répondre « There is a problem retrieving the data from the VAB back-end application! » alors que la
  // mission est bien créée (JJJ53X, 29/11/2026) : la preuve est la mission de remorquage dans leur liste,
  // vérifiée après la clôture (runVabTowClose).
  const refus = refusRemorquage(r)
  steps.push(refus || 'formulaire de remorquage envoyé')
  return !refus
}

/** Les morceaux de page que VAB renvoie après un clic : `OsJSONUpdate({"outers":{"<id>":{"inner":"…"}}})`. */
function outersOf(r: string): Record<string, string> {
  const res: Record<string, string> = {}
  let i = r.indexOf('OsJSONUpdate({')
  while (i >= 0) {
    const debut = i + 'OsJSONUpdate('.length
    let prof = 0, dansChaine = false, fin = -1
    for (let k = debut; k < r.length; k++) {
      const c = r[k]
      if (dansChaine) { if (c === '\\') k++; else if (c === '"') dansChaine = false; continue }
      if (c === '"') dansChaine = true
      else if (c === '{') prof++
      else if (c === '}' && --prof === 0) { fin = k + 1; break }
    }
    if (fin < 0) break
    try {
      const o = JSON.parse(r.slice(debut, fin))
      for (const [cible, v] of Object.entries<any>(o?.outers || {})) if (typeof v?.inner === 'string') res[cible] = v.inner
    } catch { /* bloc illisible : ignoré */ }
    i = r.indexOf('OsJSONUpdate({', fin)
  }
  return res
}

/** Début de l'étape qui marque un formulaire de remorquage refusé par VAB (lu par la clôture et le filet). */
export const REMORQUAGE_REFUSE = 'VAB refuse le remorquage'

/**
 * Réponse de VAB au « Créer » : un refus, et lequel, ou '' si rien ne l'indique.
 * VAB ne renvoie pas d'erreur visible quand un champ obligatoire manque : il marque le champ `Not_Valid` et
 * ne crée rien. Avant le 08/12/2026, seule l'erreur générale était lue, et l'app annonçait « formulaire de
 * remorquage envoyé » alors que VAB avait refusé (2EKA949, 1YXQ564 : garage de destination absent de leur liste).
 */
function refusRemorquage(r: string): string {
  if (/There was an error processing/.test(r)) return `${REMORQUAGE_REFUSE} (erreur de leur côté)`
  const champs = [...r.matchAll(/wtContent_(?:wt\d+_)?wt(?:ComboBox|Input)_([A-Za-z_]+?)(?:_NoAutoFill)?\\?"[^>]{0,400}?class=\\?"[^"\\]*Not_Valid/g)].map(m => m[1])
  if (!champs.length && !/Not_Valid/.test(r)) return ''
  const libellé: Record<string, string> = {
    Destination_Name: 'garage de destination à choisir dans leur liste', Destination_Country: 'pays',
    Destination_ZipCode: 'code postal', Destination_City: 'ville', Destination_Street: 'rue',
    Destination_HouseNumber: 'numéro', KeyLocation: 'clés', NumberOfPeople: 'nombre de personnes',
  }
  const quoi = [...new Set(champs)].map(c => libellé[c] || c).join(', ')
  return `${REMORQUAGE_REFUSE}${quoi ? ` : ${quoi}` : ' (champ obligatoire manquant)'}`
}

export async function closeVabCodeScreen(input: VabCodeInput): Promise<VabCodeResult> {
  const steps: string[] = []
  const cookie = input.cookieHeader
  const SOL  = input.solution   || (input.tow ? SOL_TOW : SOL_FIX)
  const SOL2 = input.solutionL2 || (input.tow ? SOL_TOW_L2 : '')
  const BRK  = input.breakdown  || BRK_OTHER

  try {
    const dUrl = detailUrl(input.assignmentId)
    let html = await (await fetch(dUrl, { headers: { 'User-Agent': UA, Cookie: cookie } })).text()
    const $ = cheerio.load(html)

    const nSol = suffix($, 'wtSolutionCodeLevel1')
    if (!nSol || $(`select[name="${nSol}"] option`).length <= 1) {
      return { ok: false, steps, error: 'écran de codes indisponible (listes vides)' }
    }
    const nSol2 = suffix($, 'wtSolutionCodesLevel2')
    const nBrk  = suffix($, 'wtBreakdownCodeLevel1')
    const nBrk2 = suffix($, 'wtBreakdownCodeLevel2')
    const nCost = suffix($, 'wtBreakdownExtraCostInput')

    // Pendant les Change : masque « 0,00 », champ vide.
    const costChange = nCost ? { [`${nCost}_mask`]: '0,00', [nCost]: '' } : {}
    // Au clic final : masque vide, champ « 0.00 ».
    const costEnd    = nCost ? { [`${nCost}_mask`]: '', [nCost]: '0.00' } : {}

    const change = async (name: string, extra: Record<string, string>) => {
      const b = formOf($)
      for (const [k, v] of Object.entries({ ...costChange, ...extra })) b.set(k, v)
      b.set('__EVENTTARGET', name); b.set('__EVENTARGUMENT', '')
      b.set('__AJAX', `1901,2442,${toId(name)},0,0,0,0,0,0,`)
      b.set('__AJAXEVENT', 'Change')
      const frag = await post(cookie, `${BASE}/BreakdownAssignments_Details.aspx?_ts=${ts()}`, b, dUrl)
      absorb($, frag)
      return frag
    }

    // 1 — code solution
    const frag0 = await change(nSol, { [nSol]: SOL })
    // Le libellé suit le code RÉELLEMENT envoyé : figé, il annonçait « mobilité
    // rétablie » sur une clôture « Client Pas Aidé » et le journal mentait.
    const libelléSol = $(`select[name="${nSol}"] option[value="${SOL}"]`).text().trim().replace(/\s*---\s*/, ' — ')
    steps.push(`solution : ${libelléSol || (input.tow ? 'remorquage' : 'mobilité rétablie')}`)

    // 1b — niveau 2 de la solution (« Par Technicien » pour un remorquage), CHOISI chez VAB : poser la valeur sans
    // l'appel « Change » laissait la liste vide côté serveur, et le remorquage n'était jamais créé (Olivier 08/12/2026,
    // 2EKA949 : « il te manque une option dans code de solutions, tu dois sélectionner Par technicien »).
    let SOL2r = SOL2
    if (nSol2 && SOL2) {
      const blocSol2 = frag0.match(/SolutionCodesLevel2[\s\S]{0,20000}?<\\?\/select>/)?.[0] || frag0
      const opts = [...blocSol2.matchAll(/<option value=\\?"(\d{3,6})\\?"[^>]*>([^<]{0,60})/g)].map(m => ({ v: m[1], t: m[2].trim() }))
      const parTech = input.tow ? opts.find(o => /par\s*technicien/i.test(o.t)) : undefined
      if (parTech) SOL2r = parTech.v
      await change(nSol2, { [nSol]: SOL, [nSol2]: SOL2r })
      steps.push(`solution niveau 2 : ${opts.find(o => o.v === SOL2r)?.t || SOL2r}`)
    }

    // 2 — code panne (en portant le niveau 2 de la solution)
    const sol2 = nSol2 && SOL2r ? { [nSol2]: SOL2r } : {}
    let frag = await change(nBrk, { [nSol]: SOL, ...sol2, [nBrk]: BRK })
    steps.push('code panne')

    // 3 — code panne niveau 2 : celui que VAB vient de proposer
    // Le niveau 2 est OBLIGATOIRE : sans lui, « Confirmer » redessine la page au
    // lieu de valider. On le lit sur la fiche RELUE après le choix du niveau 1 —
    // le fragment AJAX, lui, ne contient pas toujours la liste repeuplée.
    // Le niveau 2 est OBLIGATOIRE : sans lui, « Confirmer » redessine la page au
    // lieu de valider. Il n'existe QUE dans le fragment renvoyé par le choix du
    // niveau 1 — relire la fiche ne sert à rien, l'état vit dans __OSVSTATE et
    // un GET repart de zéro. Et dans ce fragment, le HTML est échappé en JSON :
    // les guillemets des attributs sont précédés d'un antislash.
    let brk2 = input.breakdownL2 || ''
    if (!brk2 && nBrk2) {
      const bloc = frag.match(/BreakdownCodeLevel2[\s\S]{0,20000}?<\\?\/select>/)?.[0] || frag
      // On lit aussi le LIBELLÉ : « Voir Varia » veut dire « c'est écrit dans les
      // remarques », et c'est ce que demande Olivier quand rien de precis ne
      // colle. Sans ça on prenait la première ligne de la liste, au hasard.
      const paires = [...bloc.matchAll(/<option value=\\?"(\d{3,6})\\?"[^>]*>([^<]{0,60})/g)]
        .map(m => ({ v: m[1], t: m[2].trim() }))
      const varia = paires.find(p => /voir\s*varia/i.test(p.t))
      brk2 = varia?.v || paires[0]?.v || (BRK === BRK_OTHER ? BRK_OTHER_L2 : '')
      steps.push(`niveau 2 : ${paires.length} option(s) → ${varia ? 'Voir Varia' : brk2 || 'aucune'}`)
    }
    if (nBrk2 && brk2) {
      await change(nBrk2, { [nSol]: SOL, ...sol2, [nBrk]: BRK, [nBrk2]: brk2 })
      steps.push(`code panne niveau 2 (${brk2})`)
    }

    // Carnet d'entretien : « Numérique ». Sur « Lisible », VAB réclame en plus
    // le garage et la date du dernier entretien, que personne ne collecte sur
    // le terrain. La voie navigateur cliquait bien ce bouton — en HTTP il
    // manquait, et `formOf` mettait même les radios à `off`. Olivier 2026-08-14.
    //
    // ⚠️ Mettre la valeur dans le Confirmer ne suffit PAS : VAB coche « Lisible » par défaut, et c'est le CLIC sur
    // « Numérique » (un appel « Change » au serveur) qui retire les champs du dernier entretien (garage, km, date).
    // Sans ce Change, le serveur les croit encore obligatoires et refuse le Confirmer : 2EKA949 (pneu) et 1YXQ564
    // bloqués des jours, formulaire de remorquage jamais ouvert (Olivier 08/12/2026). On rejoue donc le clic.
    let nCarnet = '', vCarnet = '', cibleCarnet = ''
    $('input[type=radio][value="3"]').each((_, e) => {
      if (nCarnet) return
      nCarnet = $(e).attr('name') || ''; vCarnet = '3'
      cibleCarnet = ((($(e).attr('onclick') || '').match(/OsAjax\([^,]+,\s*'[^']*'\s*,\s*'([^']+)'/) || [])[1]) || ''
    })
    if (nCarnet) {
      if (cibleCarnet) await change(cibleCarnet, { [nSol]: SOL, ...sol2, [nBrk]: BRK, ...(nBrk2 && brk2 ? { [nBrk2]: brk2 } : {}), [nCarnet]: vCarnet })
      steps.push(cibleCarnet ? 'carnet : numérique (choisi chez VAB)' : 'carnet : numérique (sans clic, cible introuvable)')
    }

    let endResponse = ''
    // 4 — Confirmer
    const endName = linkId(html, 'wtLink_End')
    if (!endName) return { ok: false, steps, error: 'bouton Confirmer introuvable' }
    const nEnd = toName(endName)
    {
      // ⚠️ La vraie requête n'envoie que 21 champs, pas toute la page. Envoyer
      // l'intégralité des champs cachés faisait redessiner l'écran au lieu de
      // valider. On reproduit STRICTEMENT la liste de la capture.
      const b = new URLSearchParams()
      for (const n of ['__OSVSTATE', '__VIEWSTATE', '__VIEWSTATEGENERATOR']) {
        b.set(n, $(`input[name="${n}"]`).attr('value') || '')
      }
      // Les deux cases à cocher « frais » de la section détours.
      $('input[type=checkbox]').each((_, e) => {
        const n = $(e).attr('name') || ''
        if (/wt410$|wt277$/.test(n)) b.set(n, 'off')
      })
      // Les champs texte de la zone frais/détours/remarque, vides.
      for (const suf of ['wtInput_ExtraCostReason', 'wtInput_DetourNrOfKm', 'wtInput_DetourReason',
                         'wt168', 'wtInput_ExtraTimeReason', 'wtInput_ExtraVehicleReason',
                         'wtInput_RemarksIntervention']) {
        const n = suffix($, suf); if (n) b.set(n, '')
      }
      for (const [k, v] of Object.entries({ ...costEnd, [nSol]: SOL, ...sol2, [nBrk]: BRK, ...(brk2 ? { [nBrk2]: brk2 } : {}) })) b.set(k, v)
      if (nCarnet) b.set(nCarnet, vCarnet)
      b.set('__EVENTTARGET', nEnd); b.set('__EVENTARGUMENT', '')
      // Les nombres qui suivent l'identifiant ne sont PAS décoratifs : la capture
      // montre `2252,40,1166,0,106,2263` là où j'envoyais des zéros, et avec des
      // zéros le serveur redessine la page au lieu de valider. Repris tels quels.
      b.set('__AJAX', `1901,2442,${endName},2252,40,1166,0,106,2263,`)
      const rEnd = await post(cookie, `${BASE}/BreakdownAssignments_Details.aspx?_ts=${ts()}`, b, dUrl)
      absorb($, rEnd)
      // Le serveur annonce lui-même le résultat : on le lit plutôt que de le
      // supposer. « Mission complétée et envoyée à VAB. » = le clic a porté.
      const dit = (rEnd.match(/Mission[^"\\]{0,60}VAB[^"\\]{0,10}/) || [])[0]
        || (rEnd.match(/"messages?"\s*:\s*"([^"]{5,90})"/) || [])[1]
        || (rEnd.match(/Champ obligatoire[^"]{0,40}/) || [])[0]
        || `${rEnd.length} octets`
      steps.push(`confirmer → ${dit}`)
      endResponse = rEnd
    }

    // 5 — la pop-up de fin : c'est ELLE qui déclare le remorquage.
    //
    // ⚠️ Elle s'ouvre en IFRAME, avec des paramètres que la réponse du Confirmer
    // nous donne — dont le numéro du dossier. La charger nue, comme je le
    // faisais, renvoie une page sans contexte et VAB répond « There was an error
    // processing your request ». Olivier 2026-08-14.
    const popQuery = (endResponse.match(/BreakdownEnd_Popup\.aspx\?([^"'\\]{5,200})/) || [])[1]
    const popUrl = popQuery
      ? `${BASE}/BreakdownEnd_Popup.aspx?${popQuery.replace(/&amp;/g, '&')}`
      : `${BASE}/BreakdownEnd_Popup.aspx?BreakdownAssignmentId=${input.assignmentId}`
    const popHtml = await (await fetch(popUrl, { headers: { 'User-Agent': UA, Cookie: cookie, Referer: dUrl } })).text()
    const $p = cheerio.load(popHtml)
    // Le champ d'état de la pop-up (nom numérique) bascule END → TOW.
    let stateField = ''
    $p('input[type=hidden]').each((_, e) => { const n = $p(e).attr('name') || ''; if (!stateField && /^\d{6,}$/.test(n)) stateField = n })

    // Les nombres qui suivent l'identifiant sont repris tels quels de la capture,
    // comme pour le Confirmer où des zéros faisaient échouer le clic.
    const popPost = async (linkSuffix: string, ajaxTail: string, stateValue?: string) => {
      const name = linkId(popHtml, linkSuffix)
        || (linkSuffix === 'wtLink_ClickTow' ? POP_TOW : linkSuffix === 'wtLink_Ok' ? POP_OK : '')
        || `WebPatterns_wt15_block_wtMainContent_${linkSuffix}`
      const b = formOf($p)
      if (stateField && stateValue) b.set(stateField, stateValue)
      b.set('__EVENTTARGET', toName(name)); b.set('__EVENTARGUMENT', '')
      b.set('__AJAX', `480,219,${name},${ajaxTail}`)
      const r = await post(cookie, popUrl, b, popUrl)
      absorb($p, r)
      return !/There was an error processing/.test(r)
    }

    // La pop-up demande D'ABORD ce qu'on fait du véhicule — remorquage, dépôt,
    // livraison ou fin sur place — et c'est ce clic qui pose l'état. Le forcer
    // dans le champ caché ne suffit pas : la page expose bien un `wtLink_ClickEnd`
    // pour le simple dépannage. Olivier 2026-08-14.
    if (input.tow) {
      steps.push(await popPost('wtLink_ClickTow', '58,49,0,0,139,67,', 'END') ? 'demande de remorquage' : 'remorquage refusé')
      const rem = await createTowAssignment(cookie, input, steps)
      if (!rem) return { ok: false, steps, error: steps.find(x => x.startsWith(REMORQUAGE_REFUSE)) || 'formulaire de remorquage refusé' }
      steps.push(await popPost('wtLink_Ok', '173,200,0,0,239,181,', 'TOW') ? 'validation remorquage' : 'validation refusée')
    } else {
      steps.push(await popPost('wtLink_ClickEnd', '58,49,0,0,139,67,', 'END') ? 'fin sur place' : 'fin refusée')
      steps.push(await popPost('wtLink_Ok', '173,200,0,0,239,181,', 'END') ? 'validation fin' : 'validation refusée')
    }

    // 6 — vérification réelle : l'écran de codes a-t-il disparu ?
    const after = await (await fetch(dUrl, { headers: { 'User-Agent': UA, Cookie: cookie } })).text()
    const encore = cheerio.load(after)('select[name$="wtSolutionCodeLevel1"] option').length > 1
    steps.push(encore ? 'toujours à l’écran de codes' : 'dossier soldé')
    return { ok: !encore, steps }
  } catch (e: any) {
    return { ok: false, steps, error: e?.message || String(e) }
  }
}
