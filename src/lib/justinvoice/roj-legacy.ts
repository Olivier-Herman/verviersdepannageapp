// src/lib/justinvoice/roj-legacy.ts — anciennes factures Parquet déposées à la main sur JustInvoice (Olivier 07/12/2026).
//
// Circuit du 12/11/2026 : facture approuvée déposée sur JustInvoice → la taxation la transfère au bureau de liquidation
// → la facture ERP doit porter le n° de commande « ROJ-FJGK13 JINV<n° de dossier> » et repartir par Peppol, sinon le
// SPF ne la paie jamais. Pour les états de frais VD Soft, saisie-mail-watch le fait déjà ; pour les factures déposées à
// la main (enveloppes du 12/11), on les retrouve par la note posée au dépôt (« … dossier 584338-26 … ») et on fait pareil.

import { odooRpc } from '@/lib/odoo'
import { TAXATION_OFFICE_REF } from '@/lib/missions/saisie-odoo-invoice'

export type RojResultat = { ok: true; facture: string; peppol: string | null } | { ok: false; raison: string }

/** La facture ERP d'un dossier JustInvoice déposé à la main (null si aucune note ne cite le dossier). */
export async function factureDuDossier(ref: string): Promise<{ id: number; name: string } | null> {
  const msgs = await odooRpc<any[]>('mail.message', 'search_read', [[['model', '=', 'account.move'], ['body', 'ilike', `dossier ${ref}`]]], { fields: ['res_id'], limit: 5 })
  const ids = [...new Set(msgs.map(m => m.res_id))]
  if (!ids.length) return null
  const moves = await odooRpc<any[]>('account.move', 'read', [ids], { fields: ['id', 'name', 'move_type', 'state'] })
  const f = moves.filter(m => m.move_type === 'out_invoice' && m.state === 'posted')
  return f.length === 1 ? { id: f[0].id, name: f[0].name } : null
}

/** Référence ROJ-FJGK13 JINV<ref> sur la facture, ancienne référence gardée en note, puis envoi Peppol. */
export async function appliquerRojEtEnvoyer(ref: string): Promise<RojResultat> {
  const f = await factureDuDossier(ref)
  if (!f) return { ok: false, raison: `aucune facture ERP ne cite le dossier ${ref}` }
  const roj = `${TAXATION_OFFICE_REF} JINV${ref}`
  const [inv] = await odooRpc<any[]>('account.move', 'read', [[f.id]], { fields: ['name', 'ref', 'narration', 'payment_state'] })
  if (inv.payment_state === 'paid') return { ok: false, raison: `${inv.name} déjà payée` }
  if (inv.ref !== roj) {
    const note = `<p>Référence d’origine : ${inv.ref || '—'} (remplacée par le n° de commande Peppol ${roj} à la liquidation, ${new Date().toLocaleDateString('fr-BE', { timeZone: 'Europe/Brussels' })}).</p>`
    await odooRpc('account.move', 'write', [[f.id], { ref: roj, narration: (inv.narration || '') + note }])
  }
  const ctx = { context: { active_model: 'account.move', active_ids: [f.id], active_id: f.id } }
  const ouvrir = async () => {
    const wiz = await odooRpc<number>('account.move.send.wizard', 'create', [{ move_id: f.id }], ctx)
    const [w] = await odooRpc<any[]>('account.move.send.wizard', 'read', [[wiz]], { fields: ['sending_method_checkboxes'], ...ctx })
    return { wiz, boxes: w?.sending_method_checkboxes || {} }
  }
  let { wiz, boxes } = await ouvrir()
  // Déjà partie par Peppol sans ce n° de commande (rejetée par le SPF) : on la renvoie.
  if (boxes.peppol?.readonly) { await odooRpc('account.move', 'write', [[f.id], { peppol_move_state: false }]); ({ wiz, boxes } = await ouvrir()) }
  if (!boxes.peppol || boxes.peppol.readonly) return { ok: false, raison: `${inv.name} : envoi Peppol indisponible` }
  const coche = Object.fromEntries(Object.entries<any>(boxes).map(([k, v]) => [k, { ...v, checked: k === 'peppol' }]))
  await odooRpc('account.move.send.wizard', 'write', [[wiz], { sending_method_checkboxes: coche, sending_methods: ['peppol'] }], ctx)
  await odooRpc('account.move.send.wizard', 'action_send_and_print', [[wiz]], ctx)
  const [a] = await odooRpc<any[]>('account.move', 'read', [[f.id]], { fields: ['peppol_move_state'] })
  return { ok: true, facture: inv.name, peppol: a.peppol_move_state || null }
}
