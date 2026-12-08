// src/lib/parc/factures-erp-parc.ts — facture faite au bureau (dans l'ERP) pour un véhicule encore « au parc » dans VD Soft.
//
// Olivier 02/12/2026 (bureau, point 9) : la Polo 2HDV821 et la BMW 2HTP628, deux mal garées reprises et payées au
// bureau (factures 2026/11/603 et 2026/10/570 faites directement dans l'ERP), sont restées « au parc » dans VD Soft :
// le contrôle aléatoire les cherchait pour rien. Sa règle :
//   - « une facture ne veut pas automatiquement dire une restitution » : la trace de la facture apparaît sur la fiche
//     (et au bureau du jour), le véhicule reste au parc ;
//   - « sauf pour les mal garées, car là elle part direct » : mal garée + facture payée → sortie du parc
//     (restitution) à l'heure de la facture, facture reliée à la fiche ;
//   - « parfois en saisie, le policier veut voir la facture acquittée avant de lever la saisie » : jamais de sortie
//     automatique pour une saisie ou toute autre source.
// Une facture n'est traitée qu'une fois (trace `facture_erp_detectee` dans le journal de la fiche).
import { odooRpc } from '@/lib/odoo'
import { exitParcNow } from '@/lib/parc/exit-parc'

const EN_PARC = ['parked', 'delivering', 'unlocated', 'awaiting_payment']
const CHAMP_VEHICULE = 'x_studio_plaque_1'   // véhicule du parc ERP porté par la facture (même champ que odoo-quote.ts)
const ACTION = 'facture_erp_detectee'

export type ResultatFactureParc = { fiche: number; plaque: string | null; facture: string; sortie: boolean; note: string }

const fmt = (iso: string) => new Date(iso).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', dateStyle: 'short', timeStyle: 'short' })

export async function controlerFacturesParc(sb: any): Promise<ResultatFactureParc[]> {
  const { data: fiches, error } = await sb.from('incoming_missions')
    .select('id, mission_number, vehicle_plate, source, status, odoo_vehicle_id, intervention_date, received_at, invoice_odoo_id')
    .in('status', EN_PARC).eq('dossier_leg', false).not('odoo_vehicle_id', 'is', null).is('invoice_odoo_id', null).limit(2000)
  if (error) throw new Error(error.message)
  if (!fiches?.length) return []

  const parVehicule = new Map<number, any[]>()
  for (const f of fiches) parVehicule.set(Number(f.odoo_vehicle_id), [...(parVehicule.get(Number(f.odoo_vehicle_id)) || []), f])
  const plusAncienne = fiches.map((f: any) => String(f.intervention_date || f.received_at || '')).filter(Boolean).sort()[0] || '2026-01-01'

  const factures: any[] = await odooRpc('account.move', 'search_read', [[
    ['move_type', '=', 'out_invoice'], ['state', '=', 'posted'],
    [CHAMP_VEHICULE, 'in', [...parVehicule.keys()]],
    ['create_date', '>=', plusAncienne.slice(0, 10)],
  ]], { fields: ['id', 'name', 'partner_id', 'amount_total', 'payment_state', 'invoice_date', 'create_date', CHAMP_VEHICULE], order: 'create_date asc', limit: 500 })
  if (!factures.length) return []

  // Déjà vues : une facture ne se traite qu'une fois par fiche.
  const ids = fiches.map((f: any) => f.id)
  const { data: vues } = await sb.from('mission_logs').select('mission_id, metadata').eq('action', ACTION).in('mission_id', ids)
  const deja = new Set((vues || []).map((v: any) => `${v.mission_id}:${v.metadata?.invoice_id}`))

  // Une facture déjà reliée à une fiche (restitution faite dans VD Soft, facturation du dossier) n'est pas « faite au
  // bureau » : on ne la signale pas. Et on laisse 30 minutes à une restitution en cours pour se terminer elle-même.
  const { data: reliees } = await sb.from('incoming_missions').select('invoice_odoo_id').in('invoice_odoo_id', factures.map(i => i.id))
  const dejaReliee = new Set((reliees || []).map((r: any) => Number(r.invoice_odoo_id)))
  const limite = new Date(Date.now() - 30 * 60_000).toISOString()

  // Regroupe par fiche : une fiche avec plusieurs factures (saisie facturée en plusieurs fois) = une seule remarque.
  const parFiche = new Map<string, { f: any; inv: any[] }>()
  for (const inv of factures) {
    const creeLe = String(inv.create_date).replace(' ', 'T') + 'Z'
    if (dejaReliee.has(Number(inv.id)) || creeLe > limite) continue
    for (const f of parVehicule.get(Number(inv[CHAMP_VEHICULE]?.[0])) || []) {
      // La facture doit suivre l'entrée au parc (une ancienne facture du même véhicule ne compte pas).
      const entree = String(f.intervention_date || f.received_at || '')
      if (entree && creeLe < entree) continue
      if (deja.has(`${f.id}:${inv.id}`)) continue
      const g = parFiche.get(f.id) || { f, inv: [] }
      g.inv.push(inv); parFiche.set(f.id, g)
    }
  }

  const out: ResultatFactureParc[] = []
  for (const { f, inv: lot } of parFiche.values()) {
    {
      // La dernière facture payée décide (mal garée) ; les autres sont citées dans la même remarque.
      const payees = lot.filter(i => ['paid', 'in_payment'].includes(i.payment_state))
      const inv = payees[payees.length - 1] || lot[lot.length - 1]
      const creeLe = String(inv.create_date).replace(' ', 'T') + 'Z'
      const client = inv.partner_id?.[1] || '?'
      const payee = ['paid', 'in_payment'].includes(inv.payment_state)
      const autres = lot.filter(i => i.id !== inv.id).map(i => `${i.name} (${Number(i.amount_total).toFixed(2)} €, ${['paid', 'in_payment'].includes(i.payment_state) ? 'payée' : 'pas encore payée'})`)
      const quoi = `Facture ${inv.name} faite au bureau le ${fmt(creeLe)} (${client}, ${Number(inv.amount_total).toFixed(2)} € TVAC, ${payee ? 'payée' : 'pas encore payée'})${autres.length ? ` ; aussi : ${autres.join(', ')}` : ''}`
      let sortie = false, note: string
      if (f.source === 'police_mg' && ['parked', 'unlocated'].includes(f.status) && payee) {
        // « Non localisée » (pas trouvée au contrôle) : elle est partie avec son propriétaire, on la remet au parc le
        // temps d'enregistrer la sortie (exitParcNow ne sort qu'un véhicule « au parc »).
        if (f.status === 'unlocated') await sb.from('incoming_missions').update({ status: 'parked' }).eq('id', f.id).eq('status', 'unlocated')
        const r = await exitParcNow(sb, f.id, { id: null, name: 'VD Soft' }, 'restitution', `${quoi} : mal garée reprise par son propriétaire`)
        if (r.ok) {
          sortie = true
          await sb.from('incoming_missions').update({ parc_exit_at: creeLe }).eq('parent_mission_id', f.id).eq('dossier_leg', true)
          await sb.from('incoming_missions').update({ status: 'completed', completed_at: creeLe, invoice_number: inv.name, invoice_odoo_id: inv.id, billed_to_name: client, client_name: client }).eq('id', f.id)
          note = `${quoi}. Mal garée : sortie du parc enregistrée à l'heure de la facture.`
        } else {
          if (f.status === 'unlocated') await sb.from('incoming_missions').update({ status: 'unlocated' }).eq('id', f.id).eq('status', 'parked')
          note = `${quoi}. Mal garée, mais la sortie n'a pas pu être enregistrée (${r.error}) : à faire à la main.`
        }
      } else {
        note = `${quoi}. Le véhicule reste au parc : la sortie se fait à la restitution (une facture ne vaut pas sortie).`
      }
      await sb.from('mission_logs').insert(lot.map(i => ({ mission_id: f.id, action: ACTION, notes: note, metadata: { invoice_id: i.id, invoice: i.name, sortie: sortie && i.id === inv.id } })))
      await sb.from('mission_remarks').insert({ mission_id: f.id, text: `🧾 ${note}` }).then(() => {}, () => {})
      out.push({ fiche: f.mission_number, plaque: f.vehicle_plate, facture: inv.name, sortie, note })
    }
  }
  return out
}

/** Pour le bureau du jour : factures trouvées ces 7 derniers jours sur un véhicule toujours au parc. */
export async function facturesParcRecentes(sb: any): Promise<{ fiche: number; plaque: string | null; note: string }[]> {
  const depuis = new Date(Date.now() - 7 * 864e5).toISOString()
  const { data: logs } = await sb.from('mission_logs').select('mission_id, notes, metadata').eq('action', ACTION).gte('created_at', depuis)
  const restes = (logs || []).filter((l: any) => !l.metadata?.sortie)
  if (!restes.length) return []
  const { data: m } = await sb.from('incoming_missions').select('id, mission_number, vehicle_plate, status').in('id', restes.map((l: any) => l.mission_id)).in('status', EN_PARC)
  return (m || []).map((x: any) => ({ fiche: x.mission_number, plaque: x.vehicle_plate, note: restes.find((l: any) => l.mission_id === x.id)?.notes || '' }))
}
