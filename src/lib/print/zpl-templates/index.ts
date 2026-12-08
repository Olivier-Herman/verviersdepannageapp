// src/lib/print/zpl-templates/index.ts
//
// Registre central des templates d etiquettes ZPL. Toute la bibliotheque
// admin (/admin/labels) se sert de ce registre — pour ajouter un nouveau
// template, creer un fichier dans ce dossier puis l ajouter ici.
//
// Chaque template expose :
//   - key       : identifiant stable (ex: 'rel', 'parc-entree')
//   - name      : nom affiche dans la bibliotheque
//   - icon      : emoji (peut aussi etre un nom Lucide)
//   - category  : pour regroupement UI (mission / fixe / societe)
//   - description : aide affichee dans la card
//   - data_source : 'odoo_ticket' | 'mission' | 'static'
//                   pilote comment recuperer les donnees au moment de l impression
//   - build     : fonction qui prend les donnees et retourne le ZPL final

import { buildParcLabelZPL,  type ParcLabelData  } from './parc-label'
import { buildRelLabelZPL,   type RelLabelData   } from './rel'
import { buildScratchLabelZPL } from './scratch-label'
import { buildAxelLabelZPL } from './axel-label'
import { buildTexteLibreLabelZPL, type TexteLibreData } from './texte-libre'

export type LabelCategory = 'mission' | 'fixe' | 'societe'
export type LabelDataSource = 'odoo_ticket' | 'mission' | 'static' | 'texte'

export interface LabelTemplate {
  key:          string
  name:         string
  icon:         string
  category:     LabelCategory
  description:  string
  data_source:  LabelDataSource
  build:        (data: any) => string
}

export const LABEL_TEMPLATES: LabelTemplate[] = [
  {
    key:         'parc-entree',
    name:        'Entrée parc',
    icon:        '🏭',
    category:    'mission',
    description: 'Étiquette collée sur le véhicule à l’entrée au parc : motif, date, grand code QR et note.',
    data_source: 'odoo_ticket',
    build:       (data: ParcLabelData) => buildParcLabelZPL(data),
  },
  {
    key:         'rel',
    name:        'Relivraison (REL)',
    icon:        '🚚',
    category:    'mission',
    description: 'Étiquette de relivraison : petit code QR, plaque, véhicule, assistance et adresse de relivraison.',
    data_source: 'mission',
    build:       (data: RelLabelData) => buildRelLabelZPL(data),
  },
  {
    key:         'scratch',
    name:        'Scratch',
    icon:        '⚠️',
    category:    'fixe',
    description: 'Le mot SCRATCH en très grand, sur toute l’étiquette, à coller sur les véhicules qui partent en scratch.',
    data_source: 'static',
    build:       () => buildScratchLabelZPL(),
  },
  {
    key:         'axel',
    name:        'AXEL',
    icon:        '🏷️',
    category:    'fixe',
    description: 'Le mot AXEL en très grand, sur toute l’étiquette, à coller sur les véhicules repris par Axel.',
    data_source: 'static',
    build:       () => buildAxelLabelZPL(),
  },
  {
    key:         'texte-libre',
    name:        'Texte libre',
    icon:        '✏️',
    category:    'fixe',
    description: 'Tape une ou deux lignes (CPR, VENDU, un nom…) : imprimées en très grand sur toute l’étiquette.',
    data_source: 'texte',
    build:       (data: TexteLibreData) => buildTexteLibreLabelZPL(data),
  },
  // Ajouter ici les futurs templates : DOM, épave société X, restitution client, etc.
]

export function getLabelTemplate(key: string): LabelTemplate | undefined {
  return LABEL_TEMPLATES.find(t => t.key === key)
}

export function getLabelTemplatesByCategory(category: LabelCategory): LabelTemplate[] {
  return LABEL_TEMPLATES.filter(t => t.category === category)
}
