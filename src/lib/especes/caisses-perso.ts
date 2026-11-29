// src/lib/especes/caisses-perso.ts — les espèces quittent la caisse personnelle quand elles entrent dans le livre de caisse.
//
// Règle d'Olivier (29/11/2026) :
//   1. encaissement → « + » dans la caisse personnelle de celui qui encaisse ;
//   2. mise dans le livre de caisse → « − » chez lui, « + » dans la caisse de Momo (la caisse officielle) ;
//   3. dépôt en banque par Momo → « − » dans la caisse de Momo.
// Les chauffeurs passaient déjà par la remise à Momo. Les encaissements faits au bureau directement dans l'ERP
// (Mobi, Jona) n'avaient que le « + » : 15 620,51 € « en poche » pour Mobi, 17 108,05 € pour Jona au 29/11/2026.
//
// « Dans le livre de caisse » = le paiement espèces de l'ERP est rapproché (relevé du livre de caisse importé).
// Chaque écriture porte un repère [livre:<paiement>] ou [banque:<ligne>] : jamais deux fois la même.

import { createAdminClient } from '@/lib/supabase'
import { odooRpc } from '@/lib/odoo'
import { getBusinessText, getBusinessNumber, getBusinessList } from '@/lib/settings/business'

const r2 = (n: number) => Math.round(n * 100) / 100
const DEPART_DEPOTS = '2026-11-29' // mise à niveau de la caisse de Momo

export interface BilanCaisses { mises: { user: string; montant: number; paiement: string }[]; depots: { montant: number; ref: string }[] }

export async function appliquerLivreDeCaisse(opts: { simulation?: boolean; depots?: boolean } = {}): Promise<BilanCaisses> {
  const sb = createAdminClient() as any
  const bilan: BilanCaisses = { mises: [], depots: [] }
  const momo = String(await getBusinessText('especes_receveur_user_id').catch(() => '') || '').replace(/"/g, '')
  if (!momo) throw new Error('Réglage especes_receveur_user_id absent : caisse de Momo inconnue')
  const momoIds: string[] = [...new Set([momo, ...await getBusinessList('especes_momo_user_ids').catch(() => [] as string[])])]

  // 1 — encaissements ERP encore « en poche » alors que le paiement est entré dans le livre de caisse.
  const { data: enc } = await sb.from('cash_register').select('id, driver_id, amount, notes, odoo_payment_id, created_at')
    .eq('type', 'encaissement').not('odoo_payment_id', 'is', null).limit(5000)
  const lignes = (enc || []).filter((e: any) => !momoIds.includes(e.driver_id))
  if (lignes.length) {
    const { data: rem } = await sb.from('cash_register').select('driver_id, notes').eq('type', 'remise').limit(10000)
    const pays: any[] = await odooRpc('account.payment', 'read', [lignes.map((e: any) => Number(e.odoo_payment_id))], { fields: ['id', 'name', 'is_matched', 'memo'] })
    const P = new Map(pays.map(p => [p.id, p]))
    const { data: noms } = await sb.from('users').select('id, name').in('id', [...new Set(lignes.map((e: any) => e.driver_id))])
    const nom = new Map((noms || []).map((u: any) => [u.id, u.name]))
    for (const e of lignes) {
      const p = P.get(Number(e.odoo_payment_id)); if (!p?.is_matched) continue
      const deja = (rem || []).some((x: any) => x.driver_id === e.driver_id && (String(x.notes || '').includes(`[livre:${p.id}]`) || (p.name && String(x.notes || '').includes(p.name))))
      if (deja) continue
      const quoi = `${p.name}${e.notes ? ` (${e.notes})` : ''}`
      bilan.mises.push({ user: String(nom.get(e.driver_id) || e.driver_id), montant: r2(Number(e.amount)), paiement: quoi })
      if (opts.simulation) continue
      await sb.from('cash_register').insert([
        { driver_id: e.driver_id, amount: e.amount, type: 'remise', notes: `Mis dans le livre de caisse — ${quoi} [livre:${p.id}]` },
        { driver_id: momo, amount: e.amount, type: 'reception', notes: `Livre de caisse : espèces de ${nom.get(e.driver_id) || '?'} — ${quoi} [livre:${p.id}]` },
      ])
    }
  }

  // 2 — dépôts en banque depuis le livre de caisse (« CB/CABA » du relevé) : « − » chez Momo.
  // La caisse de Momo a été remise au niveau du livre de caisse le 29/11/2026 (solde du relevé + caisse dépannage) :
  // seuls les dépôts postérieurs comptent, les anciens sont déjà dans ce solde.
  if (opts.depots === false) return bilan
  const journal = await getBusinessNumber('odoo_journal_scrada').catch(() => 40)
  const depots: any[] = await odooRpc('account.bank.statement.line', 'search_read',
    [[['journal_id', '=', journal], ['amount', '<', 0], ['payment_ref', '=ilike', 'CB/CABA%'], ['date', '>', DEPART_DEPOTS]]], { fields: ['id', 'date', 'amount', 'payment_ref'], limit: 2000 })
  if (depots.length) {
    const { data: dm } = await sb.from('cash_register').select('notes').eq('driver_id', momo).eq('type', 'remise').ilike('notes', '%[banque:%').limit(5000)
    const vus = new Set((dm || []).map((x: any) => (String(x.notes).match(/\[banque:(\d+)\]/) || [])[1]).filter(Boolean))
    for (const d of depots) {
      if (vus.has(String(d.id))) continue
      const ref = `${d.date} ${String(d.payment_ref || '').replace(/\s+/g, ' ').slice(0, 80)}`
      bilan.depots.push({ montant: r2(-Number(d.amount)), ref })
      if (opts.simulation) continue
      await sb.from('cash_register').insert({ driver_id: momo, amount: r2(-Number(d.amount)), type: 'remise', notes: `Déposé en banque depuis le livre de caisse — ${ref} [banque:${d.id}]`, created_at: `${d.date}T12:00:00Z` })
    }
  }
  return bilan
}
