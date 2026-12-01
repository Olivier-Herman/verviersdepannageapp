// src/lib/finance/echeance-intersociete.ts — factures entre sociétés (Riga ↔ VD) : échéance fixe.
// Olivier 01/12/2026 : « à partir de maintenant on peut mettre les échéances au 31/12/2027, c'est pour ne pas que ça
// apparaisse dans les retards étant donné que c'est inter-société ». Chaque matin (tâche des comptes d'achat), toute
// facture ou note de crédit entre les deux sociétés émise depuis le 01/12/2026, encore ouverte, reçoit cette échéance,
// sur la pièce ET sur sa ligne client/fournisseur (c'est celle-là que lisent les suivis de retard).
import { odooRpc, odooRpcCompany, ODOO_COMPANIES } from '@/lib/odoo'
import { getBusinessText } from '@/lib/settings/business'

const DEPUIS = '2026-12-01'
const TVA_VD = 'BE0460759205', TVA_RIGA = 'BE0890464750'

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
