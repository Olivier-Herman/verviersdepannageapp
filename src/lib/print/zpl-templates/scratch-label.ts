// src/lib/print/zpl-templates/scratch-label.ts
//
// Étiquette « SCRATCH » : le mot seul, sur toute l'étiquette, à coller sur les
// véhicules qui partent en scratch (Olivier 02/12/2026, 20 imprimées ce jour-là
// et jugées bonnes). Aucune donnée : la quantité est ajoutée à l'impression (^PQ).
// Zebra ZD421, 8 dpmm, ~101×76 mm (812×609 points).

export function buildScratchLabelZPL(): string {
  return `^XA
^CI28
^PW812
^LL609
^LH0,0
^PR2
~SD30
^FO10,150
^A0N,300,140
^FB792,1,0,C,0
^FDSCRATCH^FS
^XZ`
}
