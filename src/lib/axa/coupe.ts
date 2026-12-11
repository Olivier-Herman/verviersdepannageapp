// src/lib/axa/coupe.ts — connecteur go&assist COUPÉ à la demande d'AXA Partners (11/12/2026).
//
// AXA a désactivé le lien avec go&assist et demandé par écrit que notre outil n'y accède plus. Les missions AXA
// arrivent désormais par mail et sont encodées à partir de là (Olivier 11/12/2026). Aucune connexion, reconnexion,
// lecture, affectation ou clôture ne doit plus partir vers leur portail. Volontairement PAS un réglage : on ne le
// rallume pas par mégarde ; seul un accord écrit d'AXA justifierait de retirer ce verrou.

export const AXA_PORTAIL_COUPE = true

export const AXA_COUPE_MESSAGE = 'Liaison go&assist coupée à la demande d’AXA (11/12/2026) : les missions AXA arrivent par mail.'

export function assertAxaPortailOuvert(): void {
  if (AXA_PORTAIL_COUPE) throw new Error(AXA_COUPE_MESSAGE)
}
