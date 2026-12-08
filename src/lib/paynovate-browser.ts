// src/lib/paynovate-browser.ts — relevé Paynovate par un vrai navigateur (Olivier 07/12/2026 : « go »).
//
// Depuis le 16/11/2026, portal.paynovate.com est derrière AWS WAF (défi JavaScript) : les appels HTTP de
// src/lib/paynovate.ts reçoivent « challenge » et les versements ne se rapprochent plus (8 versements bloqués du 01 au
// 04/12). Paynovate ne propose ni rapport par mail, ni API, ni dépôt SFTP. Un Chrome passe le défi comme un humain :
//   1. connexion à auth.paynovate.com (email + mot de passe de l'environnement), choix « Paynovate portal » ;
//   2. dans la page du portail (même cookies, même jeton WAF), lecture de /en/customers/lookup puis de l'export CSV de
//      chaque terminal (même adresse que fetchTransactions) ;
//   3. les transactions sont rangées dans app_settings.paynovate_releve ; fetchAllTransactions s'en sert quand le
//      portail refuse l'accès direct.
// Lancé par le worker du VPS (tâche « paynovate_releve », toutes les 2 h en journée), ou à la main.

import { createAdminClient } from '@/lib/supabase'
import { parsePaynovateCsv, type PaynovateTx } from '@/lib/paynovate'

const AUTH_BASE   = 'https://auth.paynovate.com'
const PORTAL_BASE = 'https://portal.paynovate.com'
export const PAYNOVATE_RELEVE_KEY = 'paynovate_releve'

const dmy = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`
const attendre = (ms: number) => new Promise(r => setTimeout(r, ms))

export interface RelevePaynovate { at: string; from: string; to: string; customers: { id: number; name: string }[]; txs: PaynovateTx[] }

export async function relevePaynovateNavigateur(jours = 45): Promise<RelevePaynovate> {
  const email = process.env.PAYNOVATE_EMAIL, password = process.env.PAYNOVATE_PASSWORD
  if (!email || !password) throw new Error('Paynovate : PAYNOVATE_EMAIL / PAYNOVATE_PASSWORD absents de l’environnement')
  const { launchBrowser } = await import('@/lib/vab/sign-browser')
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage()
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')
    await page.goto(`${AUTH_BASE}/login?lang=en`, { waitUntil: 'networkidle2', timeout: 60_000 })
    // Défi WAF : la page se recharge seule une fois le jeton obtenu.
    for (let i = 0; i < 15 && !(await page.$('input[name="email"]')); i++) await attendre(2000)
    if (!(await page.$('input[name="email"]'))) throw new Error('Paynovate : formulaire de connexion introuvable (défi WAF non passé ?)')
    await page.type('input[name="email"]', email, { delay: 20 })
    await page.type('input[name="password"]', password, { delay: 20 })
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60_000 }).catch(() => null), page.click('button[type="submit"], input[type="submit"]')])
    const html = await page.content()
    if (/these credentials|identifiants|invalid|incorrect/i.test(html) && /login/.test(page.url())) throw new Error('Paynovate : identifiants refusés')
    // Page « choose one application » : on prend le portail.
    if (/select-client/.test(page.url()) || /choose one application/i.test(html)) {
      const href = await page.$$eval('a', as => (as as any[]).map(a => a.href).find((h: string) => /oauth\/authorize/.test(h) && /portal\.paynovate\.com/.test(decodeURIComponent(h))))
      if (!href) throw new Error('Paynovate : lien « Paynovate portal » introuvable')
      await page.goto(href, { waitUntil: 'networkidle2', timeout: 60_000 })
    }
    if (!page.url().startsWith(PORTAL_BASE)) await page.goto(`${PORTAL_BASE}/en`, { waitUntil: 'networkidle2', timeout: 60_000 })
    for (let i = 0; i < 15 && !page.url().startsWith(PORTAL_BASE); i++) await attendre(2000)
    if (!page.url().startsWith(PORTAL_BASE)) throw new Error(`Paynovate : portail non atteint (${page.url().slice(0, 80)})`)

    // Appels faits PAR la page : mêmes cookies, même jeton WAF qu'un utilisateur.
    // Le portail se recharge encore (aller-retour OAuth, jeton WAF) : on attend qu'il soit stable avant de lire.
    await page.waitForNetworkIdle({ idleTime: 1500, timeout: 30_000 }).catch(() => {})
    const get = async (path: string, xhr: boolean): Promise<{ status: number; text: string }> => {
      for (let essai = 0; ; essai++) {
        try {
          return await page.evaluate(async (p: string, x: boolean) => {
            const r = await fetch(p, { credentials: 'include', headers: x ? { Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' } : {} })
            return { status: r.status, text: await r.text() }
          }, path, xhr)
        } catch (e: any) {
          if (essai >= 4 || !/context was destroyed|navigation/i.test(String(e?.message))) throw e
          await page.waitForNetworkIdle({ idleTime: 1500, timeout: 30_000 }).catch(() => {})
          await attendre(2000)
        }
      }
    }

    const lk = await get('/en/customers/lookup', true)
    let rows: any
    try { rows = JSON.parse(lk.text) } catch { throw new Error(`Paynovate : liste des terminaux illisible (HTTP ${lk.status})`) }
    const customers = (Array.isArray(rows) ? rows : []).map((r: any) => ({ id: Number(r.id), name: String(r.name || '') })).filter(c => c.id)
    if (!customers.length) throw new Error('Paynovate : aucun terminal dans le portail')

    const to = new Date(), from = new Date(Date.now() - jours * 864e5)
    const txs: PaynovateTx[] = []
    for (const c of customers) {
      const qs = `startDate=${encodeURIComponent(dmy(from))}&endDate=${encodeURIComponent(dmy(to))}&type=csv`
      const ex = await get(`/en/${c.id}/paymentexport/csv?${qs}`, false)
      if (!/Payment ID/i.test(ex.text.slice(0, 400))) throw new Error(`Paynovate : export CSV illisible pour le terminal ${c.name || c.id} (HTTP ${ex.status})`)
      txs.push(...parsePaynovateCsv(ex.text, c.id))
    }
    const releve: RelevePaynovate = { at: new Date().toISOString(), from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), customers, txs }
    await createAdminClient().from('app_settings').upsert({ key: PAYNOVATE_RELEVE_KEY, value: JSON.stringify(releve) }, { onConflict: 'key' })
    return releve
  } finally {
    await browser.close().catch(() => {})
  }
}

/** Dernier relevé rangé par le navigateur (null s'il n'y en a pas). */
export async function dernierRelevePaynovate(): Promise<RelevePaynovate | null> {
  const { data } = await createAdminClient().from('app_settings').select('value').eq('key', PAYNOVATE_RELEVE_KEY).maybeSingle()
  try { return data?.value ? JSON.parse(data.value) : null } catch { return null }
}
