'use client'

import { useState } from 'react'
import AppShell from '@/components/layout/AppShell'
import { BookOpen, Download, ExternalLink } from 'lucide-react'
import { useT } from '@/lib/i18n/I18nProvider'

interface Guide {
  id:          string
  title:       string
  file:        string
  description: string
}

export default function AideClient({ guides, userName }: { guides: Guide[]; userName: string }) {
  const { t } = useT()
  // Par defaut, ouvre le premier guide disponible
  const [activeId, setActiveId] = useState<string>(guides[0]?.id || '')
  const activeGuide = guides.find(g => g.id === activeId)

  return (
    <AppShell title={t('aide.title')} userName={userName}>
      <div className="flex h-[calc(100vh-4rem)] overflow-hidden">

        {/* Sidebar : liste des guides disponibles */}
        <aside className="w-72 border-r border bg-surface overflow-y-auto flex-shrink-0">
          <div className="p-4 border-b">
            <h2 className="text-ink text-lg font-bold flex items-center gap-2">
              <BookOpen size={20} />
              {t('aide.guide_h')}
            </h2>
            <p className="text-ink-muted text-xs mt-1">
              {t('aide.guide_sub')}
            </p>
          </div>

          <nav className="p-2 space-y-1">
            {guides.length === 0 && (
              <div className="p-4 text-ink-muted text-sm text-center">
                {t('aide.none')}
              </div>
            )}
            {guides.map(g => (
              <button
                key={g.id}
                onClick={() => setActiveId(g.id)}
                className={`w-full text-left px-3 py-3 rounded-xl transition ${
                  activeId === g.id
                    ? 'bg-brand text-white shadow-md'
                    : 'hover:bg-surface-hover text-ink'
                }`}
              >
                <p className={`text-sm font-bold ${activeId === g.id ? 'text-white' : 'text-ink'}`}>
                  {g.title}
                </p>
                <p className={`text-xs mt-0.5 leading-tight ${
                  activeId === g.id ? 'text-white/80' : 'text-ink-muted'
                }`}>
                  {g.description}
                </p>
              </button>
            ))}
          </nav>

          {/* Actions globales */}
          {activeGuide && (
            <div className="p-3 mt-2 border-t space-y-2">
              <a
                href={activeGuide.file}
                target="_blank"
                rel="noopener"
                className="flex items-center gap-2 text-xs px-3 py-2 bg-surface-hover hover:bg-surface text-ink-secondary rounded-lg transition"
              >
                <ExternalLink size={14} />
                {t('aide.fullscreen')}
              </a>
              <a
                href={activeGuide.file}
                download
                className="flex items-center gap-2 text-xs px-3 py-2 bg-surface-hover hover:bg-surface text-ink-secondary rounded-lg transition"
              >
                <Download size={14} />
                {t('aide.download')}
              </a>
              <p className="text-ink-faint text-[10px] pt-2 leading-tight">
                {t('aide.print_hint')}
              </p>
            </div>
          )}
        </aside>

        {/* Contenu principal : iframe vers le HTML */}
        <main className="flex-1 overflow-hidden">
          {activeGuide ? (
            <iframe
              key={activeGuide.id}
              src={activeGuide.file}
              className="w-full h-full border-none"
              title={activeGuide.title}
            />
          ) : (
            <div className="h-full flex items-center justify-center text-ink-muted text-sm">
              {t('aide.select')}
            </div>
          )}
        </main>

      </div>
    </AppShell>
  )
}
