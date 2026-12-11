'use client'
// src/components/obligations/ObligationsOuverture.tsx
//
// À l'ouverture de l'app (Olivier 11/12/2026) : d'abord « Choisis ton code de signature » (obligatoire),
// puis « Complète tes documents » pour ceux qui conduisent (bouton « Plus tard » pendant le délai fixé au
// réglage `obligations_ouverture`, ensuite obligatoire). Jamais pendant une mission en cours. Écran plein,
// fermé seulement par ses boutons. Passe devant le choix de la dépanneuse, qui suit une fois l'écran terminé. Revérifié quand l'app revient au premier plan (au plus toutes les 10 min).

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { usePathname } from 'next/navigation'
import ChoisirCode from './ChoisirCode'
import AssistantDocuments from './AssistantDocuments'
import { useI18n } from '@/lib/i18n/I18nProvider'

const HORS = ['/login', '/site', '/espace', '/assistance', '/garage', '/capture', '/qr', '/v/', '/compta', '/releve', '/verif-parc',
  '/caisse/ecran', '/boarding', '/tableau-bord', '/huissier', '/download', '/privacy-policy', '/documents', '/definir-code', '/eid', '/scan']
const PLUS_TARD_H = 12

interface Obl {
  code: boolean
  documents: null | { cartes: ('id_card' | 'driving_license' | 'driver_card')[]; obligatoire: boolean; echeance: string }
  en_mission: boolean
}

export default function ObligationsOuverture() {
  const { t } = useI18n()
  const { data: session, status } = useSession()
  const path = usePathname() || ''
  const uid = (session?.user as any)?.id as string | undefined
  const [obl, setObl] = useState<Obl | null>(null)
  const [plusTardJusqua, setPlusTardJusqua] = useState(0)
  const dernier = useRef(0)
  const cle = uid ? `vd_docs_plus_tard_${uid}` : ''

  const verifier = useCallback(async () => {
    if (!uid) return
    dernier.current = Date.now()
    try {
      const r = await fetch('/api/obligations', { cache: 'no-store' })
      if (r.ok) setObl(await r.json())
    } catch { /* hors ligne : rien n'est imposé */ }
  }, [uid])

  useEffect(() => {
    if (status !== 'authenticated' || !uid) { setObl(null); return }
    try { setPlusTardJusqua(Number(localStorage.getItem(cle)) || 0) } catch { /* stockage indisponible */ }
    verifier()
    const auRetour = () => { if (document.visibilityState === 'visible' && Date.now() - dernier.current > 10 * 60_000) verifier() }
    document.addEventListener('visibilitychange', auRetour)
    return () => document.removeEventListener('visibilitychange', auRetour)
  }, [status, uid, cle, verifier])

  if (!obl || obl.en_mission || HORS.some(p => path.startsWith(p))) return null

  const docs = obl.documents
  const reporte = !!docs && !docs.obligatoire && Date.now() < plusTardJusqua
  const montrerCode = obl.code
  const montrerDocs = !montrerCode && !!docs && docs.cartes.length > 0 && !reporte
  if (!montrerCode && !montrerDocs) return null

  const joursRestants = docs ? Math.max(1, Math.ceil((new Date(docs.echeance).getTime() - Date.now()) / 86400_000)) : 0
  const plusTard = () => {
    const jusqua = Date.now() + PLUS_TARD_H * 3600_000
    try { localStorage.setItem(cle, String(jusqua)) } catch { /* stockage indisponible : reproposé à la prochaine ouverture */ }
    setPlusTardJusqua(jusqua)
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={montrerCode ? t('obligations.code_titre') : t('obligations.docs_titre')}
      className="fixed inset-0 z-[310] bg-page overflow-y-auto"
      // bottom: 0 en ligne : couvre aussi la barre du bas (les fenêtres plein écran s'arrêtent sinon au-dessus d'elle).
      style={{ bottom: 0, paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <div className="max-w-md mx-auto px-4 py-8">
        {montrerCode
          ? <ChoisirCode onFini={() => { setObl(o => o ? { ...o, code: false } : o) }} />
          : <AssistantDocuments
              cartes={docs!.cartes}
              onFini={() => { setObl(o => o ? { ...o, documents: null } : o) }}
              plusTard={docs!.obligatoire ? null : { jours: joursRestants, onClick: plusTard }} />}
        {montrerDocs && docs!.obligatoire && <p className="text-center text-xs text-ink-muted mt-4">{t('obligations.docs_obligatoire')}</p>}
      </div>
    </div>
  )
}
