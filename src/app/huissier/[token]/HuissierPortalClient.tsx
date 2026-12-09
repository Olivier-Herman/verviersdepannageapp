'use client'

// Portail des saisies d'huissier (public, lien à jeton). Liste des véhicules à enlever, où ils en sont, et le choix
// du chauffeur. Même charte que l'espace policier. Olivier 09/12/2026.

import { useEffect, useState } from 'react'

interface Chauffeur { id: string; nom: string }
interface Vehicule {
  id: string; numero: number | null; plaque: string | null; marque: string | null; modele: string | null; chassis: string | null
  lieu: string; contact: string | null; telephone: string | null; destination: string | null; remarque: string | null
  etape: { cle: string; libelle: string }; attribuable: boolean
  chauffeur: { id: string; nom: string } | null
  heures: Record<string, string | null>
}
interface Data { titre: string; chauffeurs: Chauffeur[]; vehicules: Vehicule[] }

const COULEURS: Record<string, { bg: string; fg: string; bd: string }> = {
  a_attribuer: { bg: '#fff7ed', fg: '#9a3412', bd: '#fed7aa' },
  attribuee:   { bg: '#eff6ff', fg: '#1e3a8a', bd: '#bfdbfe' },
  acceptee:    { bg: '#eff6ff', fg: '#1e3a8a', bd: '#bfdbfe' },
  en_route:    { bg: '#f5f3ff', fg: '#5b21b6', bd: '#ddd6fe' },
  sur_place:   { bg: '#f5f3ff', fg: '#5b21b6', bd: '#ddd6fe' },
  chargee:     { bg: '#f5f3ff', fg: '#5b21b6', bd: '#ddd6fe' },
  au_parc:     { bg: '#f0fdf4', fg: '#166534', bd: '#bbf7d0' },
  terminee:    { bg: '#f1f5f9', fg: '#334155', bd: '#e2e8f0' },
  autre:       { bg: '#f1f5f9', fg: '#334155', bd: '#e2e8f0' },
}
const ORDRE = ['a_attribuer', 'attribuee', 'acceptee', 'en_route', 'sur_place', 'chargee', 'au_parc', 'terminee', 'autre']

const quand = (iso?: string | null) => {
  if (!iso) return ''
  try { return new Date(iso).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Brussels' }) } catch { return '' }
}

export default function HuissierPortalClient({ token }: { token: string }) {
  const [data, setData]   = useState<Data | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'invalid' | 'erreur'>('loading')
  const [maj, setMaj]     = useState<Date | null>(null)

  const load = () => fetch(`/api/huissier/${token}`, { cache: 'no-store' })
    .then(async r => {
      if (r.status === 403) { setState('invalid'); return }
      if (!r.ok) { setState(s => s === 'ready' ? s : 'erreur'); return }
      setData(await r.json()); setState('ready'); setMaj(new Date())
    })
    .catch(() => setState(s => s === 'ready' ? s : 'erreur'))

  // Mise à jour toute seule toutes les 30 s tant que la page est visible.
  useEffect(() => {
    load()
    const t = setInterval(() => { if (document.visibilityState === 'visible') load() }, 30_000)
    const vis = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const vehicules = [...(data?.vehicules || [])].sort((a, b) => ORDRE.indexOf(a.etape.cle) - ORDRE.indexOf(b.etape.cle))
  const compte = (cles: string[]) => vehicules.filter(v => cles.includes(v.etape.cle)).length

  return (
    <div style={S.wrap}>
      <div style={S.card}>
        <div style={S.header}>
          <div style={{ fontWeight: 800, fontSize: 18, letterSpacing: '-.3px' }}>VERVIERS DÉPANNAGE</div>
          <div style={{ fontSize: 12, opacity: .85 }}>{data?.titre || 'Saisies huissier'}</div>
        </div>

        <div style={S.body}>
          {state === 'loading' && <p style={S.muted}>Chargement…</p>}
          {state === 'erreur' && <p style={S.err}>La liste n’a pas pu être chargée. Vérifiez la connexion puis <button style={S.lien} onClick={load}>réessayez</button>.</p>}
          {state === 'invalid' && (
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 40 }}>⚠️</div>
              <p style={S.muted}>Ce lien n’est plus valable. Demandez un nouveau lien à Verviers Dépannage.</p>
            </div>
          )}

          {state === 'ready' && data && (
            <>
              <div style={S.compteurs}>
                <Compteur n={compte(['a_attribuer'])} label="à attribuer" c={COULEURS.a_attribuer} />
                <Compteur n={compte(['attribuee', 'acceptee', 'en_route', 'sur_place', 'chargee'])} label="en cours" c={COULEURS.en_route} />
                <Compteur n={compte(['au_parc', 'terminee'])} label="rentrés" c={COULEURS.au_parc} />
              </div>
              <Ajout token={token} onData={d => { setData(d); setMaj(new Date()) }} />
              {!vehicules.length && <p style={S.muted}>Aucun véhicule pour l’instant.</p>}
              {vehicules.map(v => <Ligne key={v.id} v={v} chauffeurs={data.chauffeurs} token={token} onData={d => { setData(d); setMaj(new Date()) }} />)}
              <p style={{ fontSize: 11, color: '#94a3b8', textAlign: 'center', margin: '20px 0 0' }}>
                Mise à jour toute seule toutes les 30 secondes{maj ? ` · dernière à ${maj.toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}` : ''}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const VIDE = { plaque: '', chassis: '', marque: '', modele: '', moto: false, date_saisie: '', lieu: '', depanneur: '', telephone: '', remarque: '' }

// Ajout d'un véhicule : mêmes colonnes que le tableau de l'avocat (plaque, châssis, modèle, date de saisie,
// lieu d'entreposage, contact).
function Ajout({ token, onData }: { token: string; onData: (d: Data) => void }) {
  const [ouvert, setOuvert] = useState(false)
  const [f, setF]           = useState({ ...VIDE })
  const [busy, setBusy]     = useState(false)
  const [msg, setMsg]       = useState<{ ok: boolean; t: string } | null>(null)
  const champ = (k: keyof typeof VIDE) => (e: React.ChangeEvent<HTMLInputElement>) => setF(p => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

  const envoyer = async () => {
    if (!f.plaque.trim() && !f.chassis.trim()) { setMsg({ ok: false, t: 'Indiquez la plaque ou le numéro de châssis.' }); return }
    if (!f.lieu.trim()) { setMsg({ ok: false, t: 'Indiquez où se trouve le véhicule.' }); return }
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(`/api/huissier/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ajouter', vehicule: f }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setMsg({ ok: false, t: j.error || 'Ajout impossible, réessayez.' }); return }
      setMsg({ ok: true, t: `${f.plaque || f.chassis} ajouté à la liste.` })
      setF({ ...VIDE }); onData(j)
    } catch { setMsg({ ok: false, t: 'Pas de connexion, réessayez.' }) }
    finally { setBusy(false) }
  }

  if (!ouvert) return (
    <div style={{ margin: '0 0 14px' }}>
      <button style={S.btn2} onClick={() => { setOuvert(true); setMsg(null) }}>＋ Ajouter un véhicule</button>
      {msg?.ok && <p style={{ fontSize: 13, margin: '8px 0 0', color: '#15803d' }}>✅ {msg.t}</p>}
    </div>
  )
  return (
    <div style={{ ...S.ligne, background: '#fff', borderColor: '#cbd5e1', margin: '0 0 16px' }}>
      <div style={{ fontWeight: 800, fontSize: 15, color: '#0b1120', margin: '0 0 10px' }}>Ajouter un véhicule</div>
      <div style={S.grille}>
        <Champ label="Plaque" value={f.plaque} onChange={champ('plaque')} placeholder="2ABC123" />
        <Champ label="N° de châssis" value={f.chassis} onChange={champ('chassis')} placeholder="17 caractères" />
        <Champ label="Marque" value={f.marque} onChange={champ('marque')} placeholder="Peugeot" />
        <Champ label="Modèle" value={f.modele} onChange={champ('modele')} placeholder="Expert" />
        <Champ label="Date de saisie" value={f.date_saisie} onChange={champ('date_saisie')} placeholder="01/12/2026" />
        <Champ label="Dépanneur ou garage qui le garde" value={f.depanneur} onChange={champ('depanneur')} placeholder="ML Dépannage" />
        <Champ label="Adresse du véhicule" value={f.lieu} onChange={champ('lieu')} placeholder="Chaussée de Louvain 530, 1930 Zaventem" large />
        <Champ label="Téléphone" value={f.telephone} onChange={champ('telephone')} placeholder="02 244 94 52" type="tel" />
        <Champ label="Remarque" value={f.remarque} onChange={champ('remarque')} placeholder="Clé, horaires…" />
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#0b1120', margin: '10px 0 0', minHeight: 44 }}>
        <input type="checkbox" checked={f.moto} onChange={champ('moto')} style={{ width: 20, height: 20 }} /> C’est une moto
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <button style={{ ...S.btn, opacity: busy ? .5 : 1 }} disabled={busy} onClick={envoyer}>{busy ? 'Ajout…' : 'Ajouter à la liste'}</button>
        <button style={S.btn2} disabled={busy} onClick={() => { setOuvert(false); setMsg(null) }}>Fermer</button>
      </div>
      {msg && <p style={{ fontSize: 13, margin: '8px 0 0', color: msg.ok ? '#15803d' : '#b91c1c' }}>{msg.ok ? '✅' : '⚠'} {msg.t}</p>}
    </div>
  )
}

function Champ({ label, large, ...p }: { label: string; large?: boolean } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: '#334155', gridColumn: large ? '1 / -1' : undefined, minWidth: 0 }}>
      {label}
      <input {...p} style={S.input} />
    </label>
  )
}

function Compteur({ n, label, c }: { n: number; label: string; c: { bg: string; fg: string; bd: string } }) {
  return (
    <div style={{ flex: '1 1 0', minWidth: 90, background: c.bg, border: `1px solid ${c.bd}`, color: c.fg, borderRadius: 12, padding: '10px 12px' }}>
      <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1 }}>{n}</div>
      <div style={{ fontSize: 12, fontWeight: 600, marginTop: 4 }}>{label}</div>
    </div>
  )
}

function Ligne({ v, chauffeurs, token, onData }: { v: Vehicule; chauffeurs: Chauffeur[]; token: string; onData: (d: Data) => void }) {
  const [choix, setChoix] = useState(v.chauffeur?.id || '')
  const [busy, setBusy]   = useState(false)
  const [msg, setMsg]     = useState<{ ok: boolean; t: string } | null>(null)
  useEffect(() => { setChoix(v.chauffeur?.id || '') }, [v.chauffeur?.id])
  const c = COULEURS[v.etape.cle] || COULEURS.autre

  const envoyer = async (driverId: string | null) => {
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(`/api/huissier/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mission_id: v.id, driver_id: driverId }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setMsg({ ok: false, t: j.error || 'Attribution impossible, réessayez.' }); return }
      const nom = chauffeurs.find(x => x.id === driverId)?.nom
      setMsg({ ok: true, t: driverId ? `Envoyé à ${nom || 'ce chauffeur'} : il reçoit la mission sur son téléphone.` : 'Chauffeur retiré.' })
      onData(j)
    } catch { setMsg({ ok: false, t: 'Pas de connexion, réessayez.' }) }
    finally { setBusy(false) }
  }

  const derniere = v.heures.terminee || v.heures.au_parc || v.heures.chargee || v.heures.sur_place || v.heures.en_route || v.heures.attribuee
  return (
    <div style={{ ...S.ligne, borderLeft: `4px solid ${c.fg}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <div style={{ minWidth: 0 }}>
          <span style={S.plaque}>{v.plaque || 'Sans plaque'}</span>
          <span style={{ marginLeft: 8, color: '#0b1120', fontSize: 14, fontWeight: 600 }}>{[v.marque, v.modele].filter(Boolean).join(' ')}</span>
        </div>
        <span style={{ background: c.bg, color: c.fg, border: `1px solid ${c.bd}`, borderRadius: 999, fontSize: 12, fontWeight: 700, padding: '3px 10px' }}>
          {v.etape.libelle}{derniere ? ` · ${quand(derniere)}` : ''}
        </span>
      </div>
      <div style={{ fontSize: 13, color: '#475569', marginTop: 6, lineHeight: 1.55 }}>
        {v.chassis && <div>Châssis <b style={{ color: '#0b1120', fontFamily: 'ui-monospace,Menlo,monospace' }}>{v.chassis}</b></div>}
        <div>📍 À enlever : <b style={{ color: '#0b1120' }}>{v.lieu || '—'}</b></div>
        {(v.contact || v.telephone) && <div>☎️ {v.contact || ''}{v.telephone ? <> · <a href={`tel:${v.telephone.replace(/\s/g, '')}`} style={{ color: '#1d4ed8', fontWeight: 600 }}>{v.telephone}</a></> : null}</div>}
        {v.destination && <div>🏁 Vers : {v.destination}</div>}
        {v.remarque && <div style={{ marginTop: 4, color: '#334155' }}>{v.remarque}</div>}
      </div>

      <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {v.attribuable ? (
          <>
            <select value={choix} onChange={e => setChoix(e.target.value)} disabled={busy} style={S.select} aria-label="Chauffeur">
              <option value="">Choisir un chauffeur…</option>
              {chauffeurs.map(ch => <option key={ch.id} value={ch.id}>{ch.nom}</option>)}
            </select>
            <button style={{ ...S.btn, opacity: busy || !choix || choix === v.chauffeur?.id ? .5 : 1 }} disabled={busy || !choix || choix === v.chauffeur?.id} onClick={() => envoyer(choix)}>
              {busy ? 'Envoi…' : v.chauffeur ? 'Changer' : 'Attribuer'}
            </button>
            {v.chauffeur && <button style={{ ...S.btn2, opacity: busy ? .5 : 1 }} disabled={busy} onClick={() => envoyer(null)}>Retirer</button>}
          </>
        ) : (
          <span style={{ fontSize: 13, color: '#334155' }}>🚛 {v.chauffeur ? v.chauffeur.nom : '—'}</span>
        )}
      </div>
      {msg && <p style={{ fontSize: 13, margin: '8px 0 0', color: msg.ok ? '#15803d' : '#b91c1c' }}>{msg.ok ? '✅' : '⚠'} {msg.t}</p>}
    </div>
  )
}

const S: Record<string, React.CSSProperties> = {
  wrap: { minHeight: '100vh', background: '#f0f2f5', display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
    padding: '24px 16px', fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif' },
  card: { width: '100%', maxWidth: 760, background: '#fff', borderRadius: 14, overflow: 'hidden', boxShadow: '0 4px 24px rgba(15,23,42,.1)' },
  header: { background: '#CC2222', color: '#fff', padding: '20px 24px' },
  body: { padding: '20px' },
  muted: { fontSize: 14, color: '#64748b', lineHeight: 1.55, margin: '0 0 14px' },
  err: { fontSize: 14, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: '10px 14px', margin: '0 0 14px' },
  lien: { background: 'none', border: 'none', padding: 0, color: '#1d4ed8', fontWeight: 700, cursor: 'pointer', fontSize: 14, textDecoration: 'underline' },
  compteurs: { display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 16px' },
  ligne: { background: '#f8fafc', border: '1px solid #e5e7eb', borderRadius: 12, padding: '12px 14px', margin: '0 0 10px' },
  plaque: { fontFamily: 'ui-monospace,Menlo,monospace', fontWeight: 800, fontSize: 15, color: '#0b1120', background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '1px 7px' },
  select: { minHeight: 44, minWidth: 0, flex: '1 1 180px', borderRadius: 10, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 15, color: '#0b1120', background: '#fff' },
  btn: { minHeight: 44, background: '#CC2222', color: '#fff', border: 'none', borderRadius: 10, padding: '0 18px', fontSize: 15, fontWeight: 700, cursor: 'pointer' },
  grille: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 },
  input: { minHeight: 44, borderRadius: 10, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 15, color: '#0b1120', background: '#fff', width: '100%', boxSizing: 'border-box' },
  btn2: { minHeight: 44, background: '#fff', color: '#334155', border: '1px solid #cbd5e1', borderRadius: 10, padding: '0 14px', fontSize: 14, fontWeight: 600, cursor: 'pointer' },
}
