// src/lib/documents/echeances.ts
//
// Alertes d'échéance des documents des chauffeurs : 6 mois, 3 mois et 1 mois avant, par mail (bureau +
// chauffeur) et notification sur son téléphone. Tâche quotidienne à part (Olivier 11/12/2026) : avant,
// ce contrôle ne tournait qu'après l'envoi du rapport des encaissements, donc jamais un jour sans encaissement.
// Une alerte n'est marquée envoyée que si le mail est parti.

import { createAdminClient } from '@/lib/supabase'
import { sendEmail }         from '@/lib/emails'
import { sendPushToUser }    from '@/lib/push'
import { getBusinessList }   from '@/lib/settings/business'

const LIBELLES: Record<string, string> = {
  id_card:         "Carte d'identité",
  driving_license: 'Permis de conduire',
  medical:         'Sélection médicale',
  cap:             'CAP (code 95)',
  driver_card:     'Carte de conducteur (tachygraphe)',
}

export async function alertesEcheances(): Promise<{ alertes: number; erreurs: string[] }> {
  const sb = createAdminClient()
  const bureau = await getBusinessList('documents_echeance_destinataires')
  const aujourdhui = new Date(); aujourdhui.setUTCHours(0, 0, 0, 0)
  const { data: docs, error } = await sb.from('driver_documents')
    .select('id, user_id, doc_type, expires_at, alert_6m_sent, alert_3m_sent, alert_1m_sent, user:users(name, email, personal_email, active)')
  if (error) throw new Error(error.message)

  let alertes = 0
  const erreurs: string[] = []
  for (const doc of (docs || []) as any[]) {
    if (!doc.expires_at || doc.user?.active === false) continue
    const exp = new Date(`${doc.expires_at}T00:00:00Z`)
    const jours = Math.ceil((exp.getTime() - aujourdhui.getTime()) / 86400_000)
    let niveau: '6m' | '3m' | '1m' | null = null
    if (jours <= 30 && jours >= 0 && !doc.alert_1m_sent) niveau = '1m'
    else if (jours <= 90 && jours > 30 && !doc.alert_3m_sent) niveau = '3m'
    else if (jours <= 180 && jours > 90 && !doc.alert_6m_sent) niveau = '6m'
    // Carte de conducteur : pas avant 2 mois, on ne peut pas la recommander plus tôt (Olivier 11/12/2026).
    if (doc.doc_type === 'driver_card' && jours > 60) niveau = null
    if (!niveau) continue

    const nom = doc.user?.name || 'Chauffeur'
    const libelle = LIBELLES[doc.doc_type] || doc.doc_type
    const date = exp.toLocaleDateString('fr-BE', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' })
    const delai = doc.doc_type === 'driver_card' && niveau === '3m' ? '2 mois' : { '6m': '6 mois', '3m': '3 mois', '1m': '1 mois' }[niveau]
    const couleur = niveau === '1m' ? '#b91c1c' : niveau === '3m' ? '#c2410c' : '#a16207'
    const html = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#1f2937">
      <h2 style="color:${couleur};margin:0 0 12px">Document à renouveler dans ${delai}</h2>
      <table cellpadding="6" style="font-size:14px">
        <tr><td style="color:#6b7280">Chauffeur</td><td><b>${nom}</b></td></tr>
        <tr><td style="color:#6b7280">Document</td><td>${libelle}</td></tr>
        <tr><td style="color:#6b7280">Expire le</td><td style="color:${couleur}"><b>${date}</b> (${jours} jour${jours > 1 ? 's' : ''})</td></tr>
      </table>
      <p style="color:#6b7280;font-size:13px">Une fois renouvelé, mets-le à jour dans l'app : Mes documents, « Mettre à jour avec des photos ».</p>
    </div>`
    const chauffeur = doc.user?.personal_email || doc.user?.email
    const a = [...bureau]
    if (chauffeur && !/\.invalid$/i.test(chauffeur)) a.push(chauffeur)
    try {
      await sendEmail(a[0], `Document expirant dans ${delai} — ${nom} — ${libelle}`, html, undefined, a.slice(1))
      await sb.from('driver_documents').update({ [`alert_${niveau}_sent`]: true }).eq('id', doc.id)
      alertes++
      await sendPushToUser(doc.user_id, {
        title: `Document à renouveler — ${libelle}`,
        body:  `Expire le ${date} (${jours} jour${jours > 1 ? 's' : ''})`,
        url:   '/documents',
        tag:   `doc-${doc.user_id}-${doc.doc_type}`,
      } as any).catch(() => {})
    } catch (e: any) {
      erreurs.push(`${nom} · ${libelle} : ${e?.message || e}`)
    }
  }
  return { alertes, erreurs }
}
