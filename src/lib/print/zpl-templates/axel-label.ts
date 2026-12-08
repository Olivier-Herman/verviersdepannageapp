// src/lib/print/zpl-templates/axel-label.ts
//
// Étiquette « AXEL » : le mot seul, en très grand, sur toute l'étiquette, comme « SCRATCH » (Olivier 08/12/2026).
// Aucune donnée : la quantité est ajoutée à l'impression (^PQ).
// Zebra ZD421, 8 dpmm, ~101×76 mm (812×609 points).

export function buildAxelLabelZPL(): string {
  return `^XA
^CI28
^PW812
^LL609
^LH0,0
^PR2
~SD30
^FO10,135
^A0N,340,190
^FB792,1,0,C,0
^FDAXEL^FS
^XZ`
}
