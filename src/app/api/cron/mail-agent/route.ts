// Cron : analyse périodique du dossier mail surveillé.
// En mode 'draft' (défaut) le cron ne fait que préparer le diagnostic ;
// il n'écrit dans Odoo que si le mode 'auto' a été activé explicitement.

import { NextResponse } from 'next/server'
import { scanMailboxes } from '@/lib/mail-agent'
import { refreshAwpSenders } from '@/lib/mail-agent/handlers/awp-rejet'
import { refreshImaSenders } from '@/lib/mail-agent/handlers/ima-rejet'
import { withAiContext } from '@/lib/ai/usage'
import { createAdminClient } from '@/lib/supabase'

export const dynamic     = 'force-dynamic'
export const maxDuration = 300   // scan incrémental de toute la boîte (185 dossiers)

async function handleGET(req: Request) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  { const { assistantEnPause, SKIP_PAUSE } = await import('@/lib/facturation/suspension'); if (await assistantEnPause(createAdminClient(), 'agent_mail')) return NextResponse.json(SKIP_PAUSE) }   // « Mes assistants » (Olivier 28/10/2026)
  try {
    const sb = createAdminClient()
    // Justine (tri des mails d'info@ et d'administration@) travaille les jours VD d'Olivier (réglage mobi_heures_vd / son
    // agenda), dès le matin, même avant son arrivée (09/11/2026). Les autres jours, les mails attendent : le retard doit se voir.
    const { mobiJourVD } = await import('@/lib/notif/heures-mobi')
    const auTravail = await mobiJourVD()
    let scan: any = { skipped: 'hors des heures VD' }, settle: any = null
    if (auTravail) {
      // Expéditeurs des rejets = réglages métier, relus à chaque passage (plus de liste codée).
      await Promise.all([refreshAwpSenders(), refreshImaSenders()])
      // Olivier 23/09/2026 : toutes les 15 min. Deux jours minimum (06/10/2026) : une facture mise en attente de sa
      // version Peppol est revérifiée 24 h plus tard. Après une absence (week-end de jeudi 18 h à lundi 9 h = 87 h),
      // on relit depuis le dernier tri : sinon les mails du vendredi passaient sous la fenêtre de deux jours.
      const { data: last } = await sb.from('app_settings').select('value').eq('key', 'mail_agent_last_scan').maybeSingle()
      let lastAt = 0; try { lastAt = Date.parse(JSON.parse(String(last?.value || '""'))) || 0 } catch { /* jamais lu */ }
      const sinceDays = Math.min(7, Math.max(2, lastAt ? Math.ceil((Date.now() - lastAt) / 86_400_000) + 1 : 2))
      scan = await scanMailboxes({ sinceDays, limit: 200 })
      await sb.from('app_settings').upsert({ key: 'mail_agent_last_scan', value: JSON.stringify(new Date().toISOString()) }, { onConflict: 'key' }).then(() => {}, () => {})
      scan = { ...scan, sinceDays }
      // Cartes réglées dans la boîte : revérifiées et fermées « Fait ailleurs » ; rejets seulement sur preuve (06/10/2026).
      try { const { settleOpenCards } = await import('@/lib/mail-agent/settle'); settle = await settleOpenCards(sb, 60) }
      catch (e: any) { settle = { error: e?.message || String(e) } }
    }
    // Olivier 08/10/2026 : mails d'une mission d'assistance acceptée → dossier habituel de l'assistance.
    // Socle des imports et du dispatch : continue à toute heure.
    let missionFiling: any = null
    try { const { fileAcceptedMissionMails } = await import('@/lib/mail-agent/mission-filing'); const r = await fileAcceptedMissionMails(createAdminClient()); missionFiling = { missions: r.missions, moved: r.moved.length, skipped: r.skipped.length } }
    catch (e: any) { missionFiling = { error: e?.message || String(e) } }
    // Olivier 30/11/2026 : les mails qui citent la plaque, le n° de dossier ou le n° de PV s'attachent à la fiche
    // (Contacts, appels et interactions). Depuis le dernier passage réussi (3 h minimum, 7 jours au plus) ;
    // un mail déjà rattaché ne l'est pas deux fois. Le résultat est gardé pour être vu à l'écran en cas d'échec.
    let mailsFiches: any = null
    try {
      const { data: mode } = await sb.from('app_settings').select('value').eq('key', 'mails_fiches_mode').maybeSingle()
      let brut: any = String(mode?.value ?? 'on'); try { brut = JSON.parse(brut) } catch { /* texte simple */ }
      const actif = String(brut).trim().toLowerCase() !== 'off'
      if (actif) {
        const { data: der } = await sb.from('app_settings').select('value').eq('key', 'mails_fiches_dernier_passage').maybeSingle()
        let derAt = 0; try { derAt = Date.parse(JSON.parse(String(der?.value || '{}')).ok_at) || 0 } catch { /* jamais passé */ }
        const heures = Math.min(168, Math.max(3, derAt ? Math.ceil((Date.now() - derAt) / 3_600_000) + 1 : 3))
        const { rattacherMailsAuxFiches } = await import('@/lib/mail-agent/mails-fiches')
        const r = await rattacherMailsAuxFiches(sb, { heures })
        mailsFiches = { heures, lus: r.lus, mails: r.mails, rattaches: r.ecrits, erreur: r.erreur || null }
        const valeur = { ...mailsFiches, at: new Date().toISOString(), ok_at: r.erreur ? (derAt ? new Date(derAt).toISOString() : null) : new Date().toISOString() }
        await sb.from('app_settings').upsert({ key: 'mails_fiches_dernier_passage', value: JSON.stringify(valeur) }, { onConflict: 'key' }).then(() => {}, () => {})
      }
    } catch (e: any) { mailsFiches = { error: e?.message || String(e) } }
    return NextResponse.json({ ok: true, ...scan, settle, missionFiling, mailsFiches })
  } catch (err: any) {
    console.error('[cron mail-agent] KO:', err?.message)
    return NextResponse.json({ error: err?.message || 'Erreur' }, { status: 500 })
  }
}


// Les appels d'IA de ce passage sont comptés sous « cron:mail-agent » (conso_ia).
export async function GET(...args: Parameters<typeof handleGET>) {
  return withAiContext({ declencheur: 'cron:mail-agent' }, () => handleGET(...args))
}
