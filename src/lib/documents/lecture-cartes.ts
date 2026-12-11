// src/lib/documents/lecture-cartes.ts
//
// Lecture des cartes du chauffeur sur photo, recto + verso (Olivier 11/12/2026 : « toutes les dates sont sur
// les documents, il suffit de faire photo recto verso »). Modèles belges actuels :
//  - carte d'identité : « Expire le » au recto (repli : la MRZ au verso) ;
//  - permis : 4b = échéance administrative ; verso, tableau des catégories : colonne 11 en face de C / C1 / CE =
//    date de la sélection médicale ; colonne 12 « 95(jj.mm.aa) » = échéance du CAP ;
//  - carte de conducteur (tachygraphe) : 4b = date d'expiration.
// L'IA lit, le code normalise les dates (années sur deux chiffres → 20xx) ; le chauffeur corrige toujours.

import { extractJsonFromImages } from '@/lib/ocr/vision-json'

export type Carte = 'id_card' | 'driving_license' | 'driver_card'

export interface Lecture {
  ok: boolean
  confiance: 'high' | 'medium' | 'low'
  nom: string | null
  numero: string | null
  dates: Partial<Record<'id_card' | 'driving_license' | 'medical' | 'cap' | 'driver_card', string | null>>
  categories: string[]
  remarque: string | null
}

const COMMUN = `Tu lis une photo d'un document officiel belge (recto et verso fournis). Réponds UNIQUEMENT par un JSON strict, sans markdown.
Recopie chaque date EXACTEMENT comme imprimée (ex. "08.12.2036", "09 04 2035", "06.12.31") : ne la convertis pas.
Si une valeur n'est pas lisible avec certitude, mets null : n'invente jamais. Si ce n'est pas le bon document, confidence = "low".`

const PROMPTS: Record<Carte, string> = {
  id_card: `${COMMUN}
Document attendu : carte d'identité.
{ "nom": <nom et prénom tels qu'imprimés>, "numero": <n° de carte>, "expire_le": <date « Expire le / Expires on »>, "mrz_expiration": <les 6 chiffres AAMMJJ de l'expiration dans la 2e ligne de la MRZ, ou null>, "confidence": "high"|"medium"|"low" }`,
  driving_license: `${COMMUN}
Document attendu : permis de conduire européen (carte rose).
Recto : ligne 4b = date d'échéance administrative ; ligne 5 = numéro du permis ; ligne 9 = catégories.
Verso : tableau ; colonne 9 = catégorie, colonne 10 = valable depuis, colonne 11 = valable jusqu'au, colonne 12 = mentions (ex. "01.01, 95(06.12.31)").
{ "nom": <nom et prénom, lignes 1 et 2>, "numero": <ligne 5>, "echeance_4b": <ligne 4b>,
  "categories": [ { "cat": <"B","C1","C",...>, "col10": <date ou null>, "col11": <date ou null>, "col12": <texte de la colonne 12 ou null> } ],
  "confidence": "high"|"medium"|"low" }
Ne liste que les catégories dont la colonne 10 porte une date. N'invente aucune ligne.`,
  driver_card: `${COMMUN}
Document attendu : carte de conducteur pour tachygraphe (« Carte de conducteur / Bestuurderskaart / Fahrerkarte »).
{ "nom": <lignes 1 et 2>, "numero": <ligne 5b, n° de la carte>, "expire_4b": <ligne 4b, date d'expiration>, "confidence": "high"|"medium"|"low" }`,
}

/** "08.12.2036", "09 04 2035", "06.12.31", "06/12/31" → "2036-12-08" ; null si invalide. */
export function dateBelge(s: unknown): string | null {
  if (typeof s !== 'string') return null
  const m = s.trim().match(/^(\d{1,2})[.\s/-]+(\d{1,2})[.\s/-]+(\d{2}|\d{4})$/)
  if (!m) return null
  const j = +m[1], mo = +m[2]
  let a = +m[3]
  if (m[3].length === 2) a += 2000
  if (mo < 1 || mo > 12 || j < 1 || j > 31 || a < 2000 || a > 2100) return null
  const d = new Date(Date.UTC(a, mo - 1, j))
  if (d.getUTCDate() !== j) return null
  return d.toISOString().slice(0, 10)
}

/** MRZ « AAMMJJ » (expiration) → ISO. */
function dateMrz(s: unknown): string | null {
  if (typeof s !== 'string' || !/^\d{6}$/.test(s)) return null
  return dateBelge(`${s.slice(4, 6)}.${s.slice(2, 4)}.${s.slice(0, 2)}`)
}

/** Échéance du CAP dans la colonne 12 : « 95(06.12.31) ». */
export function dateCap(col12: unknown): string | null {
  if (typeof col12 !== 'string') return null
  const m = col12.match(/95\s*\(\s*([0-9.\s/-]+?)\s*\)/)
  return m ? dateBelge(m[1]) : null
}

const POIDS_LOURD = ['C', 'C1', 'CE', 'C1E']

export function interpreter(carte: Carte, data: any): Lecture {
  const confiance = (['high', 'medium', 'low'].includes(data?.confidence) ? data.confidence : 'low') as Lecture['confiance']
  const base: Lecture = { ok: false, confiance, nom: data?.nom || null, numero: data?.numero || null, dates: {}, categories: [], remarque: null }
  if (carte === 'id_card') {
    const d = dateBelge(data?.expire_le) || dateMrz(data?.mrz_expiration)
    base.dates.id_card = d
    if (d && data?.mrz_expiration && dateMrz(data.mrz_expiration) && dateMrz(data.mrz_expiration) !== dateBelge(data?.expire_le)) base.remarque = 'La date imprimée et la bande du bas ne concordent pas : vérifie-la.'
  } else if (carte === 'driver_card') {
    base.dates.driver_card = dateBelge(data?.expire_4b)
  } else {
    base.dates.driving_license = dateBelge(data?.echeance_4b)
    const cats: any[] = Array.isArray(data?.categories) ? data.categories : []
    base.categories = cats.map(c => String(c?.cat || '').toUpperCase().trim()).filter(Boolean)
    const lourds = cats.filter(c => POIDS_LOURD.includes(String(c?.cat || '').toUpperCase().trim()))
    // Plusieurs lignes poids lourd : la date la plus proche fait foi (c'est elle qui expire la première).
    const plusProche = (xs: (string | null)[]) => xs.filter(Boolean).sort()[0] || null
    base.dates.medical = plusProche(lourds.map(c => dateBelge(c?.col11)))
    base.dates.cap = plusProche(lourds.map(c => dateCap(c?.col12)))
    if (!lourds.length) base.remarque = 'Aucune catégorie C ou C1 lue sur ce permis.'
  }
  base.ok = confiance !== 'low' && Object.values(base.dates).some(Boolean)
  return base
}

export async function lireCarte(carte: Carte, images: { base64: string; mimeType: string }[]): Promise<Lecture> {
  const r = await extractJsonFromImages(images, PROMPTS[carte], 'Voici le recto puis le verso. Retourne le JSON.', 900)
  if (!r.ok) return { ok: false, confiance: 'low', nom: null, numero: null, dates: {}, categories: [], remarque: 'Lecture impossible : reprends des photos plus nettes.' }
  return interpreter(carte, r.data)
}
