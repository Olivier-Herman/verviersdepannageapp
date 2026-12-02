// src/lib/finance/echeance-intersociete.ts — factures entre sociétés (Riga ↔ VD) : échéance fixe.
// Olivier 01/12/2026 : « à partir de maintenant on peut mettre les échéances au 31/12/2027, c'est pour ne pas que ça
// apparaisse dans les retards étant donné que c'est inter-société ». Chaque matin (tâche des comptes d'achat), toute
// facture ou note de crédit entre les deux sociétés émise depuis le 01/12/2026, encore ouverte, reçoit cette échéance,
// sur la pièce ET sur sa ligne client/fournisseur (c'est celle-là que lisent les suivis de retard).
import { odooRpc, odooRpcCompany, ODOO_COMPANIES } from '@/lib/odoo'
import { getBusinessText } from '@/lib/settings/business'

const DEPUIS = '2026-12-01'
export const TVA_VD = 'BE0460759205', TVA_RIGA = 'BE0890464750'

export async function echeancesIntersociete(): Promise<{ vd: number; riga: number; echeance: string }> {
  const echeance = String(await getBusinessText('echeance_intersociete').catch(() => '') || '2027-12-31').replace(/"/g, '') || '2027-12-31'
  const passe = async (rpc: (m: string, f: string, a: any[], k?: any) => Promise<any>, tvaAutre: string) => {
    const moves: any[] = await rpc('account.move', 'search_read', [[
      ['state', '=', 'posted'], ['move_type', 'in', ['in_invoice', 'in_refund', 'out_invoice', 'out_refund']],
      ['payment_state', 'in', ['not_paid', 'partial']], ['invoice_date', '>=', DEPUIS],
      ['commercial_partner_id.vat', '=', tvaAutre], ['invoice_date_due', '!=', echeance],
    ]], { fields: ['id'], limit: 500 })
    if (!moves.length) return 0
    const ids = moves.map(m => m.id)
    await rpc('account.move', 'write', [ids, { invoice_date_due: echeance }])
    const lignes: any[] = await rpc('account.move.line', 'search_read', [[['move_id', 'in', ids], ['account_id.account_type', 'in', ['liability_payable', 'asset_receivable']], ['reconciled', '=', false]]], { fields: ['id'] })
    if (lignes.length) await rpc('account.move.line', 'write', [lignes.map(l => l.id), { date_maturity: echeance }])
    return ids.length
  }
  const vd = await passe((m, f, a, k) => odooRpc(m, f, a, k), TVA_RIGA)
  const riga = await passe((m, f, a, k) => odooRpcCompany(ODOO_COMPANIES.riga, m, f, a, k), TVA_VD)
  return { vd, riga, echeance }
}

/**
 * Virement entre VD et Riga : quelles factures il solde (Olivier 02/12/2026).
 * Règle : les plus anciennes d'abord, dans l'ordre des numéros de l'émetteur (« 2026/09/012 » avant « 2026/10/001 »),
 * et la MÊME liste des deux côtés. Côté VD, une facture d'achat Riga porte ce numéro dans sa référence ; côté Riga,
 * c'est le numéro de la facture. Avant, l'agent prenait côté VD l'ordre des pièces d'achat (BILL/…) : 30/11/2026,
 * VD avait soldé 2026/10/005 et 10/003 quand Riga soldait 10/001 et 10/002.
 *
 * Rend null si la ligne n'est pas un virement entre les deux sociétés (ou si rien n'est ouvert).
 */
export async function ventilationIntersociete(company: number, montant: number, moveTypes: string[]): Promise<{ facture_id: number; montant: number }[] | null> {
  if (company !== ODOO_COMPANIES.vd && company !== ODOO_COMPANIES.riga) return null
  const tvaAutre = company === ODOO_COMPANIES.vd ? TVA_RIGA : TVA_VD
  const types = moveTypes.filter(t => t === 'in_invoice' || t === 'out_invoice')
  if (!types.length || new Set(types).size !== 1) return null
  const rpc = (m: string, f: string, a: any[], k?: any) => odooRpcCompany<any[]>(company, m, f, a, k)
  const moves = await rpc('account.move', 'search_read', [[
    ['state', '=', 'posted'], ['move_type', '=', types[0]], ['payment_state', 'in', ['not_paid', 'partial']],
    ['commercial_partner_id.vat', '=', tvaAutre],
  ]], { fields: ['id', 'name', 'ref', 'invoice_date', 'amount_residual'], limit: 500 })
  if (!moves.length) return null
  // Numéro de l'émetteur : la facture elle-même pour une vente, la référence fournisseur pour un achat.
  const cle = (m: any) => `${String((types[0] === 'out_invoice' ? m.name : (m.ref || m.name)) || '').trim()}|${m.invoice_date || ''}|${String(m.id).padStart(9, '0')}`
  moves.sort((a, b) => cle(a).localeCompare(cle(b)))
  const r2 = (n: number) => Math.round(n * 100) / 100
  const sens = Math.sign(montant)
  let reste = r2(Math.abs(montant))
  const out: { facture_id: number; montant: number }[] = []
  for (const m of moves) {
    if (reste <= 0.004) break
    const du = r2(Math.abs(Number(m.amount_residual) || 0))
    if (du <= 0) continue
    const pris = r2(Math.min(du, reste))
    out.push({ facture_id: m.id, montant: r2(sens * pris) })
    reste = r2(reste - pris)
  }
  return reste > 0.004 ? null : out   // plus d'argent que de factures ouvertes : on laisse la ventilation de l'agent
}
