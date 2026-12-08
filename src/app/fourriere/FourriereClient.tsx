'use client'

import { useEffect, useMemo, useState } from 'react'
import AppShell from '@/components/layout/AppShell'
import AmbientBackground from '@/components/AmbientBackground'
import { ArrowRightLeft, RefreshCw, X, ExternalLink, ScanLine, Map as MapIcon, AlertCircle, AlertTriangle, ArrowLeft, Building2, Eye, Trash2 } from 'lucide-react'
import Link from 'next/link'
import OfficerAutocomplete from '@/components/missions/OfficerAutocomplete'

interface Zone {
  state_id:    number | null
  code:        string
  label:       string
  full_name:   string
  description?: string
}

interface Vehicle {
  id:               number | null
  mission_id:       string | null
  mission_number?:  number | null
  plate:            string | null
  vin:              string | null
  brand:            string
  model:            string
  driver:           string | null
  state_id:         number | null
  zone_code:        string | null
  officer?:         string | null   // policier requérant (appels police)
  officer_partner_id?: number | null // contact dans l’ERP lié (sélecteur)
  police_zone?:     string | null
  zone_label:       string | null
  parc_row_number:  number | null
  parc_slot_index:  number | null
  leg_id?:          string | null   // fiche gardiennage (bascule Fourrière)
  days?:            number | null
  last_update:      string | null
  odoo_url:         string | null
  source?:          string | null
  external_id?:     string | null
}

interface Props {
  userRole:    string
  userName:    string
  userEmail?:  string | null
  userModules: string[]
  // Olivier 2026-06-03 : props optionnels pour la vue parc precis.
  // Si depotZoneKeys est defini, on restreint l affichage aux zones de ce parc
  // et on affiche TOUTES les zones (meme celles a 0 vehicule).
  depotName?:     string
  depotZoneKeys?: string[]
  // Bandeau tuiles parcs (navigation rapide entre parcs)
  parcsNav?: { id: string; name: string; active: boolean }[]
}

const ZONE_COLOR: Record<string, string> = {
  A:       'bg-critical/15 border-critical text-critical',          // Accident
  B:       'bg-info/15 border-info text-info',
  'B*':    'bg-purple-500/15 border-purple-500 text-purple-500',    // VIP
  C:       'bg-success/15 border-success text-success',
  D:       'bg-warning/15 border-warning text-warning',             // Étranger
  E:       'bg-amber-500/15 border-amber-500 text-amber-500',
  F:       'bg-cyan-500/15 border-cyan-500 text-cyan-500',
  G:       'bg-pink-500/15 border-pink-500 text-pink-500',
  H:       'bg-indigo-500/15 border-indigo-500 text-indigo-500',
  I:       'bg-rose-500/15 border-rose-500 text-rose-500',          // Domaine
  J:       'bg-emerald-500/15 border-emerald-500 text-emerald-500',
  K:       'bg-sky-500/15 border-sky-500 text-sky-500',
  L:       'bg-orange-500/15 border-orange-500 text-orange-500',    // Mal garée
  LABO:    'bg-teal-500/15 border-teal-500 text-teal-500',
  S:       'bg-violet-500/15 border-violet-500 text-violet-500',
  Box:     'bg-ink/10 border-ink/30 text-ink-secondary',
  Transit: 'bg-yellow-500/15 border-yellow-500 text-yellow-700',
}

function fmtDate(d: string | null): string {
  if (!d) return '—'
  try { return new Date(d).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) }
  catch { return d }
}

export default function FourriereClient({ userRole, userName, userEmail, userModules, depotName, depotZoneKeys, parcsNav }: Props) {
  const [vehicles, setVehicles]   = useState<Vehicle[]>([])
  const [listSource, setListSource] = useState<string>('vd_soft')
  const [allZones, setAllZones]   = useState<Zone[]>([])
  const [loading, setLoading]     = useState(true)
  const [filter, setFilter]       = useState<string>('')         // recherche libre
  const [zoneFilter, setZoneFilter] = useState<string>('all')    // code zone ou 'all'
  // Filtre par nom de policier (appels police). Les noms sont saisis librement,
  // « Nom Prénom » ou « Prénom Nom » selon la fiche : on compare mot à mot, sans
  // accents ni casse, dans n'importe quel ordre. Olivier 15/09/2026.
  const [officerFilter, setOfficerFilter] = useState<string>('')
  const [officerPartnerId, setOfficerPartnerId] = useState<number | null>(null)
  const normName = (x: string | null | undefined) =>
    String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const matchOfficer = (name: string | null | undefined, q: string) => {
    const n = normName(name); if (!n) return false
    return normName(q).split(/\s+/).filter(Boolean).every(tok => n.includes(tok))
  }
  const [onlyToPlace, setOnlyToPlace] = useState<boolean>(false) // toggle "À placer"
  const [moving, setMoving]       = useState<Vehicle | null>(null)
  const [unlocatedCount, setUnlocatedCount] = useState<number>(0)

  async function load() {
    setLoading(true)
    try {
      const [resList, resUnloc] = await Promise.all([
        fetch('/api/fourriere/list'),
        fetch('/api/fourriere/non-localises'),
      ])
      const j = await resList.json()
      setVehicles(j.vehicles || [])
      setListSource(j.source || 'vd_soft')
      setAllZones(j.zones || [])
      if (resUnloc.ok) {
        const ju = await resUnloc.json()
        setUnlocatedCount((ju.vehicles || []).length)
      }
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { load() }, [])

  // Un vehicule est "a placer" s il est dans une zone fourriere Odoo mais
  // qu il manque rangee ou emplacement dans incoming_missions
  function needsPlacement(v: Vehicle): boolean {
    return v.zone_code != null && (v.parc_row_number == null || v.parc_slot_index == null)
  }

  // Olivier 2026-06-03 : si vue parc precis (depotZoneKeys defini, meme vide),
  // on restreint zones et vehicules a ce parc. Un tableau vide = parc sans
  // zones, donc on doit afficher 0 zones (pas un fallback global qui leak les
  // zones des autres parcs).
  const zones = useMemo(() => {
    if (!depotZoneKeys) return allZones
    const set = new Set(depotZoneKeys)
    return allZones.filter(z => set.has(z.code))
  }, [allZones, depotZoneKeys])

  const scopedVehicles = useMemo(() => {
    if (!depotZoneKeys) return vehicles
    const set = new Set(depotZoneKeys)
    return vehicles.filter(v => v.zone_code && set.has(v.zone_code))
  }, [vehicles, depotZoneKeys])

  const toPlaceCount = useMemo(() => scopedVehicles.filter(needsPlacement).length, [scopedVehicles])

  const filtered = useMemo(() => {
    let res = scopedVehicles
    if (onlyToPlace) res = res.filter(needsPlacement)
    if (zoneFilter !== 'all') res = res.filter(v => v.zone_code === zoneFilter)
    // Contact Odoo choisi → filtre exact sur la liaison ; texte libre → nom.
    if (officerFilter.trim()) res = res.filter(v => (officerPartnerId != null && v.officer_partner_id === officerPartnerId) || matchOfficer(v.officer, officerFilter))
    const q = filter.toLowerCase().trim()
    if (q) {
      res = res.filter(v =>
        (v.plate || '').toLowerCase().includes(q) ||
        (v.vin || '').toLowerCase().includes(q) ||
        v.brand.toLowerCase().includes(q) ||
        v.model.toLowerCase().includes(q) ||
        (v.driver || '').toLowerCase().includes(q)
      )
    }
    return res
  }, [scopedVehicles, filter, zoneFilter, onlyToPlace, officerFilter, officerPartnerId])

  const countsByZone = useMemo(() => {
    const m = new Map<string, number>()
    for (const v of scopedVehicles) {
      if (!v.zone_code) continue
      m.set(v.zone_code, (m.get(v.zone_code) || 0) + 1)
    }
    return m
  }, [scopedVehicles])

  return (
    <AppShell title="Fourrière" userRole={userRole} userName={userName} userEmail={userEmail || undefined} userModules={userModules}>
      <AmbientBackground>
      <div className="p-4 lg:p-6 space-y-4 ambient-fade-up">

        {/* Bandeau de navigation entre parcs (uniquement en mode parc precis) */}
        {parcsNav && parcsNav.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap pb-1">
            <Link href="/fourriere"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-surface hover:bg-surface-hover border rounded-lg text-ink-secondary hover:text-ink text-xs font-medium transition">
              <ArrowLeft size={13} /> Recherche
            </Link>
            <div className="h-5 w-px bg-ink/15"></div>
            <div className="flex items-center gap-1.5 overflow-x-auto flex-1 min-w-0">
              {parcsNav.map(p => (
                <Link key={p.id} href={`/fourriere/parc/${p.id}`}
                  className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                    p.active
                      ? 'bg-brand text-white border-brand shadow-sm'
                      : 'bg-surface text-ink-secondary border hover:text-ink hover:bg-surface-hover'
                  }`}
                  title={p.active ? `Parc actuel : ${p.name}` : `Aller au parc ${p.name}`}
                >
                  <Building2 size={12} />
                  {p.name}
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* Header + actions */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            {depotName && (
              <h1 className="font-display text-xl font-bold text-ink mb-0.5">Parc {depotName}{listSource === 'gardiennage' && <span className="ml-2 align-middle text-[11px] font-semibold px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/40" title="Bascule Fourrière (test) : la liste lit les fiches Gardiennage de la Vue dossier">🧪 fiches Gardiennage</span>}</h1>
            )}
            <p className="text-ink-muted text-sm">{filtered.length} véhicule{filtered.length > 1 ? 's' : ''} affiché{filtered.length > 1 ? 's' : ''} · {scopedVehicles.length} total{depotName ? ' dans ce parc' : ''}</p>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/fourriere/non-localises"
              className={`flex items-center gap-2 px-3 py-2 border rounded-xl text-sm font-medium transition ${
                unlocatedCount > 0
                  ? 'bg-warning/10 hover:bg-warning/20 border-warning/40 text-warning'
                  : 'bg-surface-2 hover:bg-surface-hover border-ink/15 text-ink-secondary hover:text-ink'
              }`}>
              <AlertTriangle size={14} />
              Non-localisés
              {unlocatedCount > 0 && (
                <span className="px-1.5 py-0.5 bg-warning text-white rounded-full text-xs font-bold leading-none">
                  {unlocatedCount}
                </span>
              )}
            </Link>
            <Link href={parcsNav?.find(p => p.active)?.id ? `/fourriere/plan?depot=${parcsNav!.find(p => p.active)!.id}` : '/fourriere/plan'}
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition">
              <MapIcon size={14} />
              Plan du parc
            </Link>
            <Link href="/fourriere/destruction"
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition">
              <Trash2 size={14} />
              Sortie AVP
            </Link>
            <Link href="/fourriere/controle"
              className="flex items-center gap-2 px-3 py-2 bg-brand hover:bg-brand-hover text-white rounded-xl text-sm font-medium transition">
              <ScanLine size={14} />
              Contrôle du parc
            </Link>
            <Link href="/fourriere/controle-aleatoire"
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition"
              title="15 véhicules tirés au sort, mardi, jeudi et samedi">
              <ScanLine size={14} />
              Contrôle aléatoire
            </Link>
            <Link href="/dispatch/epaves"
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition"
              title="Abandons et mises en épave : CPR ou Axel">
              <Trash2 size={14} />
              Épaves à décider
            </Link>
            <Link href="/fourriere/releve"
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition"
              title="Véhicules sans étiquette : recherche fiche, Towsoft, mails, ERP puis décision">
              <ScanLine size={14} />
              Relevé sans étiquette
            </Link>
            {userRole === 'superadmin' && (
              <Link href="/fourriere/domaine"
                className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition"
                title="Domaine (SPF Finances) — gardiennage État, ventes d'épaves, remises « Dates IN »">
                🏛 Domaine
              </Link>
            )}
            <Link href="/fourriere/relance-requisitoire"
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition"
              title="Relancer les policiers pour les réquisitoires manquants (mail + lien de dépôt)">
              📨 Relance réquisitoires
            </Link>
            <button onClick={load} disabled={loading}
              className="flex items-center gap-2 px-3 py-2 bg-surface-2 hover:bg-surface-hover border rounded-xl text-ink-secondary hover:text-ink text-sm transition disabled:opacity-50">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Rafraîchir
            </button>
          </div>
        </div>

        {/* Filtres zones (pills) */}
        <div className="bg-surface border rounded-2xl p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-ink-muted text-xs uppercase tracking-wide font-medium">Filtrer par zone</p>
            {toPlaceCount > 0 && (
              <button
                onClick={() => setOnlyToPlace(v => !v)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                  onlyToPlace
                    ? 'bg-warning text-white border-warning shadow-sm'
                    : 'bg-warning/10 text-warning border-warning/40 hover:bg-warning/20'
                }`}
                title="N'afficher que les véhicules dont la rangée ou l'emplacement n'est pas encore défini"
              >
                <AlertCircle size={12} />
                {onlyToPlace ? 'Tous' : 'À placer'} ({toPlaceCount})
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setZoneFilter('all')}
              className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                zoneFilter === 'all' ? 'bg-brand text-white border-brand' : 'bg-surface text-ink-secondary hover:text-ink hover:bg-surface-hover'
              }`}
            >
              Toutes ({vehicles.length})
            </button>
            {zones.map(z => {
              const count = countsByZone.get(z.code) || 0
              const active = zoneFilter === z.code
              const colorClass = ZONE_COLOR[z.code] || 'bg-surface text-ink-secondary border'
              return (
                <button
                  key={z.code}
                  onClick={() => setZoneFilter(active ? 'all' : z.code)}
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                    active ? `${colorClass} scale-105 shadow-sm` : 'bg-surface text-ink-secondary border hover:text-ink hover:bg-surface-hover'
                  }`}
                  title={z.description || z.label}
                >
                  {z.code} · {count}
                </button>
              )
            })}
          </div>
        </div>

        {/* Recherche + filtre policier */}
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Rechercher plaque, VIN, marque, modèle, chauffeur..."
            className="flex-1 bg-surface-2 border rounded-xl px-3 py-2 text-ink text-sm focus:outline-none focus:border-brand placeholder:text-ink-faint"
          />
          <div className="relative sm:w-72">
            {/* Même sélecteur que la fiche chauffeur : contacts Odoo des zones de police (Olivier 16/09/2026). */}
            <OfficerAutocomplete compact allZones label="Policier" value={officerFilter} companyId={null}
              onChange={setOfficerFilter} onPickPartner={setOfficerPartnerId} />
            {officerFilter && (
              <button type="button" onClick={() => { setOfficerFilter(''); setOfficerPartnerId(null) }} aria-label="Effacer le filtre policier"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink text-lg leading-none">×</button>
            )}
          </div>
        </div>

        {/* Tableau */}
        {loading ? (
          <div className="bg-surface border rounded-2xl p-10 text-center text-ink-muted text-sm">
            <RefreshCw size={24} className="mx-auto animate-spin mb-3 text-brand" />
            Chargement…
          </div>
        ) : depotZoneKeys && depotZoneKeys.length === 0 ? (
          <div className="bg-surface border rounded-2xl p-10 text-center">
            <p className="text-ink-secondary text-sm font-medium">Aucune zone configurée pour ce parc.</p>
            <p className="text-ink-muted text-xs mt-2">
              Crée des zones depuis <Link href="/admin/parc" className="text-brand hover:underline">/admin/parc</Link> et assigne-les à ce parc.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-surface border rounded-2xl p-10 text-center">
            <p className="text-ink-muted text-sm">Aucun véhicule dans cette sélection.</p>
          </div>
        ) : (
          <div className="bg-surface border rounded-2xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 border-b text-ink-muted text-xs uppercase tracking-wide">
                  <th className="text-left px-3 py-2">Zone</th>
                  <th className="text-center px-2 py-2">Rangée</th>
                  <th className="text-center px-2 py-2">Empl.</th>
                  <th className="text-left px-3 py-2">Plaque</th>
                  <th className="text-left px-3 py-2">Véhicule</th>
                  <th className="text-left px-3 py-2">VIN</th>
                  <th className="text-left px-3 py-2">Dernier mvmt</th>
                  <th className="w-32"></th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filtered.map(v => {
                  const zoneColorClass = v.zone_code ? (ZONE_COLOR[v.zone_code] || 'bg-surface-2 text-ink-secondary border') : ''
                  const toPlace = needsPlacement(v)
                  return (
                    <tr key={v.mission_id || `odoo-${v.id}`} className={`hover:bg-surface-hover ${toPlace ? 'bg-warning/5' : ''}`}>
                      <td className="px-3 py-2">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold border ${zoneColorClass}`}>
                          {v.zone_code || '—'}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-ink-secondary">
                        {v.parc_row_number ?? <span className="text-warning font-bold" title="Rangée à définir">—</span>}
                      </td>
                      <td className="px-2 py-2 text-center font-mono text-ink-secondary">
                        {v.parc_slot_index ?? <span className="text-warning font-bold" title="Emplacement à définir">—</span>}
                      </td>
                      <td className="px-3 py-2 font-mono text-ink font-semibold">
                        {v.leg_id && v.mission_id && (
                          <Link href={`/dispatch/dossier/${v.mission_id}?open=${v.leg_id}`} target="_blank"
                            className="mr-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/40 hover:bg-amber-500/25"
                            title={`Dossier · gardiennage${v.days != null ? ' · ' + v.days + ' j' : ''}`}>
                            Dossier{v.days != null ? ` · ${v.days} j` : ''}
                          </Link>
                        )}
                        {v.mission_id ? (
                          <Link href={`/qr/mission/${v.mission_id}`}
                            className="hover:text-brand hover:underline transition"
                            title="Voir la mission VD Soft">
                            {v.plate || '—'}
                          </Link>
                        ) : (
                          v.plate || '—'
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <p className="text-ink">{[v.brand, v.model].filter(Boolean).join(' ') || '—'}</p>
                        {v.driver && <p className="text-ink-muted text-xs">{v.driver}</p>}
                        {v.officer && <p className="text-ink-muted text-xs">🚔 {v.officer}{v.police_zone ? ` · ${v.police_zone}` : ''}</p>}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-ink-secondary">{v.vin || '—'}</td>
                      <td className="px-3 py-2 text-xs text-ink-muted">{fmtDate(v.last_update)}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-1">
                          {v.mission_id && (
                            <Link href={`/qr/mission/${v.mission_id}`}
                              className="p-1.5 text-info hover:text-brand transition rounded"
                              title="Voir mission VD Soft">
                              <Eye size={14} />
                            </Link>
                          )}
                          {v.odoo_url && (
                            <a href={v.odoo_url} target="_blank" rel="noreferrer"
                              className="p-1.5 text-ink-faint hover:text-brand transition rounded"
                              title="Voir la fiche dans l’ERP (référence)">
                              <ExternalLink size={14} />
                            </a>
                          )}
                          <button onClick={() => setMoving(v)}
                            className="flex items-center gap-1 px-2.5 py-1 bg-brand hover:bg-brand-hover text-white rounded-md text-xs font-semibold transition">
                            <ArrowRightLeft size={12} />
                            Déplacer
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </AmbientBackground>

      {moving && (
        <MoveModal
          vehicle={moving}
          zones={zones}
          onClose={() => setMoving(null)}
          onSaved={() => { setMoving(null); load() }}
        />
      )}
    </AppShell>
  )
}

function MoveModal({
  vehicle, zones, onClose, onSaved,
}: {
  vehicle: Vehicle
  zones:   Zone[]
  onClose: () => void
  onSaved: () => void
}) {
  const [targetZone, setTargetZone] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError]   = useState<string | null>(null)

  async function save() {
    if (!targetZone) { setError('Sélectionne une zone'); return }
    if (!vehicle.mission_id) { setError('Pas de fiche VD Soft pour ce véhicule : déplace-le depuis le plan du parc.'); return }
    setSaving(true); setError(null)
    try {
      // Transfert VD Soft (parc_zones) — plus d'état Odoo (09/09/2026).
      const res = await fetch(`/api/missions/${vehicle.mission_id}/transfer-parc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ zone_key: targetZone, reason: notes.trim() || undefined }),
      })
      const j = await res.json()
      if (!res.ok) { setError(j.error || 'Erreur'); return }
      onSaved()
    } catch (e: any) {
      setError(e.message || 'Erreur réseau')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
      <div onClick={e => e.stopPropagation()} className="bg-surface w-full max-w-md rounded-2xl border p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-ink-muted text-xs">{vehicle.plate || '—'} · {[vehicle.brand, vehicle.model].filter(Boolean).join(' ')}</p>
            <h3 className="text-ink font-semibold">Déplacer vers une zone</h3>
          </div>
          <button onClick={onClose} className="text-ink-muted hover:text-ink"><X size={20} /></button>
        </div>

        <div>
          <p className="text-ink-muted text-xs mb-1">Zone actuelle</p>
          <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold border ${vehicle.zone_code ? (ZONE_COLOR[vehicle.zone_code] || '') : ''}`}>
            {vehicle.zone_label || '—'}
          </span>
        </div>

        <div>
          <label className="block text-ink-muted text-xs mb-2">Zone destination</label>
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
            {zones.filter(z => z.code !== vehicle.zone_code).map(z => {
              const active = targetZone === z.code
              const colorClass = ZONE_COLOR[z.code] || ''
              return (
                <button
                  key={z.code}
                  type="button"
                  onClick={() => setTargetZone(z.code)}
                  title={z.description || z.label}
                  className={`px-2 py-2 rounded-lg text-xs font-bold border transition ${
                    active ? `${colorClass} scale-105 shadow` : 'bg-surface-2 text-ink-secondary border hover:bg-surface-hover'
                  }`}
                >
                  {z.code}
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <label className="block text-ink-muted text-xs mb-1">Note (optionnel)</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
            placeholder="Motif du déplacement..."
            className="w-full bg-surface-2 border rounded-xl px-3 py-2 text-ink text-sm focus:outline-none focus:border-brand resize-none" />
        </div>

        {error && (
          <div className="bg-critical-soft border border-critical rounded-lg p-2 text-critical text-xs">⚠ {error}</div>
        )}

        <div className="flex gap-2 pt-1">
          <button onClick={onClose} disabled={saving}
            className="flex-1 py-2 bg-surface-2 hover:bg-surface-hover border text-ink-secondary rounded-xl text-sm transition">
            Annuler
          </button>
          <button onClick={save} disabled={saving || !targetZone}
            className="flex-1 py-2 bg-brand hover:bg-brand-hover disabled:opacity-50 text-white rounded-xl text-sm font-semibold transition">
            {saving ? '⏳…' : 'Confirmer'}
          </button>
        </div>
      </div>
    </div>
  )
}
