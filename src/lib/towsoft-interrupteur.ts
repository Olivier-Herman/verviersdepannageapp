// src/lib/towsoft-interrupteur.ts — interrupteur « création des fiches dans TowSoft » (réglage towsoft_create).
// app_settings.value est du TEXTE JSON (ou un objet sur d'anciennes écritures) : on accepte les deux.
// Sans réglage : activé (comportement historique). Olivier 08/12/2026 : coupé, TowSoft n'est plus utilisé.
export function lireInterrupteurTowsoft(value: unknown): boolean {
  let v: any = value
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = null } }
  return v?.enabled !== false
}
