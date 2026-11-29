'use client'

// Photos du véhicule dans l'en-tête du dossier revu : un appui ouvre la visionneuse de l'app (toutes les photos, flèches),
// au lieu d'un nouvel onglet (Olivier 29/11/2026).
import { useState } from 'react'
import PhotoLightbox from '@/components/ui/PhotoLightbox'

export function PhotoPrincipale({ photos }: { photos: string[] }) {
  const [ouverte, setOuverte] = useState<number | null>(null)
  return (
    <>
      <button type="button" onClick={() => setOuverte(0)} aria-label={`Voir les ${photos.length} photos`}
        className="block w-full rounded-xl h-44 sm:h-auto sm:aspect-[4/3] bg-surface-2 bg-cover bg-center relative" style={{ backgroundImage: `url("${photos[0]}")` }}>
        <span className="absolute right-2 bottom-2 rounded-lg bg-black/70 text-white text-xs px-2 py-0.5">{photos.length} photo{photos.length > 1 ? 's' : ''}</span>
      </button>
      {ouverte !== null && <PhotoLightbox photos={photos} startIndex={ouverte} onClose={() => setOuverte(null)} />}
    </>
  )
}

export function Vignettes({ photos }: { photos: string[] }) {
  const [ouverte, setOuverte] = useState<number | null>(null)
  if (photos.length < 2) return null
  return (
    <>
      <div className="flex gap-2 mt-3 flex-wrap">
        {photos.slice(1).map((p, i) => (
          <button key={p} type="button" onClick={() => setOuverte(i + 1)} aria-label={`Photo ${i + 2}`}
            className="w-16 aspect-[4/3] rounded-lg border bg-cover bg-center" style={{ backgroundImage: `url("${p}")` }} />
        ))}
      </div>
      {ouverte !== null && <PhotoLightbox photos={photos} startIndex={ouverte} onClose={() => setOuverte(null)} />}
    </>
  )
}
