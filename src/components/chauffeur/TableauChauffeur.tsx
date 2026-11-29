'use client'
// Tableau de bord chauffeur en « menu de jeu » (Olivier 29/11/2026, maquette https://claude.ai/artifact/67K6qaBgPZhwTREYq7a9aW,
// « ça c'est magnifique, si tu arrives à me reproduire ça c'est génial »).
// Mission en cours en grand, puis « Où vas-tu ? » : une tuile par destination, seulement celles que le chauffeur a le droit d'ouvrir.
// Même allure en clair (photo de jour) et en Vice (photo de nuit) : titres en caractères de jeu dans les deux modes.
// Toutes les données sont réelles (src/lib/chauffeur/tableau.ts). Préversion chauffeur_v2.
import Link from 'next/link'
import { useT } from '@/lib/i18n/I18nProvider'
import { etapeCourante } from '@/components/chauffeur/BarreEtapes'
import { typeMission } from '@/components/chauffeur/CarteMission'
import type { TableauChauffeur as Donnees } from '@/lib/chauffeur/tableau'

export type Tuile = { id: string; href: string; ico: string; cle: string; sousCle: string; sousParams?: Record<string, string | number>; couleur: string; pastille?: string | null; grande?: boolean; urgence?: boolean }

const euros = (n: number) => n.toLocaleString('fr-BE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })

export default function TableauChauffeur({ d, tuiles }: { d: Donnees; tuiles: Tuile[] }) {
  const { t } = useT()
  const m = d.enCours
  let etape = 0, cles: string[] = []
  if (m) {
    const ty = typeMission(m)
    const rem = ty === 'rem', rel = ty === 'rel'
    // Mêmes étapes que la barre de la fiche (BarreEtapes) : le chauffeur voit ici ce que chaque trait veut dire.
    cles = rel ? ['accept', 'on_way', 'loaded', 'destination', 'close']
      : rem ? ['accept', 'on_way', 'on_site', 'loaded', 'destination', 'close'] : ['accept', 'on_way', 'on_site', 'close']
    etape = etapeCourante({ status: m.status, onSite: !!m.on_site_at, loaded: !!m.loaded_at, isRem: rem, isRel: rel })
  }
  const total = cles.length || 6
  const typeCle = m ? ({ rel: 'mission_detail.lock_type_rel', rem: 'mission_detail.lock_type_rem', dsp: 'mission_detail.lock_type_dsp', autre: 'mission_detail.lock_type_other' } as const)[typeMission(m)] : null
  const vehicule = m ? [m.vehicle_brand, m.vehicle_model].filter(Boolean).join(' ') : ''
  // Une demi-étoile par mission réussie : cinq étoiles pleines = 10 missions, l'objectif du jour (Olivier 29/11/2026).
  const demis = Math.min(10, d.reussiesJour)

  return (
    <div className="tbc">
      <div className="tbc-photo" aria-hidden />
      <div className="tbc-voile" aria-hidden />
      <div className="tbc-in">
        <div className="tbc-hud">
          <div className="tbc-avatar" aria-hidden>{(d.prenom[0] || '?').toUpperCase()}</div>
          <div className="tbc-qui">
            <b>{d.prenom.toUpperCase()}</b>
            <span>{d.camion || t('tableau_ch.no_truck')}</span>
          </div>
          <div className="tbc-hudd">
            <b>€ {euros(d.especes)}</b>
            <span>{t('tableau_ch.cash_in_pocket')}</span>
            <div className="tbc-etoiles" role="img" aria-label={t('tableau_ch.stars_label', { n: d.reussiesJour })}>
              {[0, 1, 2, 3, 4].map(i => <i key={i} className={demis >= 2 * i + 2 ? '' : demis === 2 * i + 1 ? 'demi' : 'off'} />)}
            </div>
          </div>
        </div>

        {m ? (
          <Link href={`/mission/${m.id}`} className="tbc-encours">
            <div className="tbc-h">{t('tableau_ch.current_mission')} {m.sourceLabel && <span>{m.sourceLabel}</span>}</div>
            <div className="tbc-c">
              <b>{typeCle ? t(typeCle) : ''}{vehicule ? ` · ${vehicule}` : ''}</b>
              <small>📍 {[m.incident_city, m.destination_city].filter(Boolean).join(' → ') || '—'}</small>
              <span className="tbc-go" aria-hidden>➜</span>
            </div>
            <div className="tbc-etapes" style={{ gridTemplateColumns: `repeat(${total}, minmax(0,1fr))` }}>
              {cles.map((k, i) => (
                <span key={k} className={i < etape ? 'f' : i === etape ? 'c' : ''}>
                  <i /><em>{t(`fiche_v2.step_${k}`)}</em>
                </span>
              ))}
            </div>
            <div className="tbc-ou">
              {t('fiche_v2.step_of', { n: Math.min(etape + 1, total), total })} · <b>{etape < total ? t(`fiche_v2.step_${cles[etape]}`) : t('fiche_v2.step_done')}</b>
              {etape + 1 < total && <> — {t('tableau_ch.next')} : {t(`fiche_v2.step_${cles[etape + 1]}`)}</>}
            </div>
          </Link>
        ) : (
          <Link href="/mission" className="tbc-encours tbc-vide">
            <div className="tbc-h">{t('tableau_ch.current_mission')}</div>
            <div className="tbc-c"><b>{t('tableau_ch.no_current')}</b><small>{d.aAccepter ? t('tableau_ch.to_accept_n', { n: d.aAccepter }) : t('tableau_ch.no_current_hint')}</small><span className="tbc-go" aria-hidden>➜</span></div>
          </Link>
        )}

        <div className="tbc-titre"><b>{t('tableau_ch.where_to')}</b><span>{t('tableau_ch.one_tap')}</span></div>
        <div className="tbc-tuiles">
          {tuiles.map(x => (
            <Link key={x.id} href={x.href} className={`tbc-tuile${x.grande ? ' grande' : ''}${x.urgence ? ' urgence' : ''}`} style={{ ['--k' as any]: x.couleur }}>
              <span className="tbc-ico" aria-hidden>{x.ico}</span>
              {x.pastille && <span className="tbc-pas">{x.pastille}</span>}
              <b>{t(x.cle)}</b>
              <small>{t(x.sousCle, x.sousParams)}</small>
            </Link>
          ))}
        </div>
      </div>
      <style jsx global>{`
.tbc { --bg:#f6f2fa; --t1:#1c1130; --t2:#4b3d63; --t3:#7a6c92; --carte:rgba(255,255,255,.88); --ligne:rgba(28,17,48,.12);
  --rose:#d6136a; --cyan:#0a8f93; --jaune:#b98500; --vert:#0f8a46; --rouge:#c0182b;
  --voile:linear-gradient(180deg,rgba(246,242,250,.05) 0%,rgba(246,242,250,.45) 30%,rgba(246,242,250,.94) 52%,#f6f2fa 62%);
  --photo:url(/chauffeur/connexion-jour.webp);
  position:relative; margin:-1px 0 0; min-height:calc(100vh - 56px); background:var(--bg); color:var(--t1); overflow:hidden; }
.theme-dark .tbc { --bg:#0d0716; --t1:#f4ecff; --t2:#cdbfe6; --t3:#8f7eb3; --carte:rgba(26,15,43,.8); --ligne:rgba(255,255,255,.12);
  --rose:#ff2e88; --cyan:#2de2e6; --jaune:#ffd23f; --vert:#3dff8a; --rouge:#ff4d5e;
  --voile:linear-gradient(180deg,rgba(13,7,22,.1) 0%,rgba(13,7,22,.5) 30%,rgba(13,7,22,.92) 50%,#0d0716 60%);
  --photo:url(/chauffeur/connexion-nuit.webp); }
.tbc-photo { position:absolute; inset:0 0 auto 0; height:440px; background:var(--photo) center/cover no-repeat; }
.tbc-voile { position:absolute; inset:0 0 auto 0; height:740px; background:var(--voile); }
.tbc-in { position:relative; max-width:560px; margin:0 auto; padding:18px 14px calc(28px + var(--vd-tabbar-h, 0px)); }
.tbc-hud { display:flex; align-items:center; gap:10px; padding:4px 2px 0; }
.tbc-avatar { width:48px; height:48px; border-radius:50%; flex:none; background:linear-gradient(135deg,var(--rose),#ff8a3d); display:grid; place-items:center;
  font:400 21px var(--font-vice-titre),Impact,sans-serif; color:#fff; box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--rose); }
.tbc-qui { flex:1; min-width:0; }
.tbc-qui b { display:block; font:400 23px/1 var(--font-vice-titre),Impact,sans-serif; letter-spacing:.03em; }
.tbc-qui span { display:block; font:600 12px var(--font-mono),monospace; color:var(--t2); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:3px; }
.tbc-hudd { text-align:right; font-family:var(--font-mono),monospace; }
.tbc-hudd b { display:block; font-size:20px; color:var(--vert); font-variant-numeric:tabular-nums; }
.tbc-hudd span { font-size:11px; color:var(--t3); }
.tbc-etoiles { display:flex; gap:3px; justify-content:flex-end; margin-top:3px; }
.tbc-etoiles i { width:11px; height:11px; clip-path:polygon(50% 0,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%); background:var(--jaune); }
.tbc-etoiles i.off { background:var(--ligne); }
.tbc-etoiles i.demi { background:linear-gradient(90deg,var(--jaune) 50%,var(--ligne) 50%); }
.tbc-encours { display:block; margin-top:170px; border-radius:18px; overflow:hidden; border:1px solid var(--ligne); background:var(--carte); backdrop-filter:blur(8px); color:var(--t1); text-decoration:none; box-shadow:0 10px 30px -14px rgba(0,0,0,.45); }
.tbc-h { display:flex; justify-content:space-between; align-items:center; padding:9px 12px; background:linear-gradient(90deg,var(--rose),#ff8a3d); color:#fff;
  font:400 15px var(--font-vice-titre),Impact,sans-serif; letter-spacing:.06em; text-transform:uppercase; }
.tbc-h span { font:700 11px var(--font-mono),monospace; letter-spacing:0; text-transform:none; background:rgba(0,0,0,.25); border-radius:999px; padding:2px 8px; }
.tbc-c { padding:10px 12px; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 10px; align-items:center; }
.tbc-c b { font:400 22px/1.08 var(--font-vice-titre),Impact,sans-serif; letter-spacing:.02em; }
.tbc-c small { color:var(--t2); font-size:13px; grid-column:1; }
.tbc-go { grid-row:1/span 2; grid-column:2; width:50px; height:50px; border-radius:14px; background:var(--rose); color:#fff; display:grid; place-items:center; font-size:22px;
  box-shadow:0 0 18px color-mix(in srgb,var(--rose) 55%,transparent); }
.tbc-etapes { display:grid; gap:3px; padding:0 12px 4px; }
.tbc-etapes span { min-width:0; display:flex; flex-direction:column; gap:3px; }
.tbc-etapes i { display:block; height:6px; border-radius:3px; background:var(--ligne); }
.tbc-etapes .f i { background:var(--vert); }
.tbc-etapes .c i { background:var(--jaune); animation:tbc-cl 1s steps(2) infinite; }
.tbc-etapes em { font:600 9.5px/1.1 var(--font-mono),monospace; font-style:normal; color:var(--t3); text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tbc-etapes .f em { color:var(--vert); }
.tbc-etapes .c em { color:var(--t1); font-weight:800; }
.tbc-ou { padding:4px 12px 11px; font-size:13px; color:var(--t2); }
.tbc-ou b { color:var(--t1); }
@keyframes tbc-cl { 50% { opacity:.35 } }
.tbc-vide .tbc-h { background:linear-gradient(90deg,#5d5273,#7a6c92); }
.theme-dark .tbc-vide .tbc-h { background:linear-gradient(90deg,#36224f,#5a3d7a); }
.tbc-vide .tbc-go { background:#5d5273; box-shadow:none; }
.theme-dark .tbc-vide .tbc-go { background:#5a3d7a; }
.tbc-titre { display:flex; justify-content:space-between; align-items:baseline; padding:18px 2px 8px; }
.tbc-titre b { font:400 15px var(--font-vice-titre),Impact,sans-serif; letter-spacing:.14em; color:var(--t2); text-transform:uppercase; }
.tbc-titre span { font:600 11px var(--font-mono),monospace; color:var(--t3); }
.tbc-tuiles { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; }
.tbc-tuile { position:relative; aspect-ratio:1; min-height:96px; border-radius:16px; border:1px solid var(--ligne); background:var(--carte); backdrop-filter:blur(8px);
  display:flex; flex-direction:column; justify-content:flex-end; align-items:flex-start; padding:9px; overflow:hidden; color:var(--t1); text-decoration:none; transition:transform .12s; }
.tbc-tuile:active { transform:scale(.96); }
.tbc-tuile::before { content:""; position:absolute; inset:0; background:radial-gradient(120% 90% at 0% 0%,color-mix(in srgb,var(--k) 34%,transparent),transparent 60%); }
.tbc-tuile > * { position:relative; }
.tbc-ico { position:absolute !important; top:9px; left:9px; font-size:26px; filter:drop-shadow(0 0 8px color-mix(in srgb,var(--k) 70%,transparent)); }
.tbc-tuile b { font:400 16px/1.02 var(--font-vice-titre),Impact,sans-serif; letter-spacing:.03em; }
.tbc-tuile small { font:600 10.5px var(--font-mono),monospace; color:var(--t3); margin-top:3px; }
.tbc-pas { position:absolute !important; top:8px; right:8px; min-width:22px; height:22px; border-radius:11px; background:var(--k); color:#fff; font:700 12px var(--font-mono),monospace;
  display:grid; place-items:center; padding:0 6px; box-shadow:0 0 10px var(--k); }
.tbc-tuile.grande { grid-column:span 2; aspect-ratio:auto; }
.tbc-tuile.urgence { border-color:color-mix(in srgb,var(--rouge) 60%,transparent); }
.tbc a:focus-visible { outline:2px solid var(--cyan); outline-offset:2px; }
@media (prefers-reduced-motion:reduce) { .tbc * { animation:none !important; transition:none !important; } }
      `}</style>
    </div>
  )
}
