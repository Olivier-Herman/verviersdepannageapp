// Couleur du haut de l'écran publiée par la page (<meta name="theme-color">), mise à jour avec le thème
// (Olivier 29/11/2026). L'app iPhone la recopie sur les bandes du haut et du bas (zones de sécurité), qui restaient
// blanches ou noires selon l'apparence du téléphone. Les navigateurs s'en servent aussi pour teinter leur barre.
// La couleur est celle des en-têtes de l'app (surface du thème en cours : clair, sombre, ou Vice côté chauffeur).
export function majCouleurBarre(): void {
  if (typeof document === 'undefined') return
  try {
    const c = getComputedStyle(document.documentElement).getPropertyValue('--bg-surface').trim()
    if (!c) return
    let m = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null
    if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m) }
    if (m.content !== c) m.content = c
  } catch { /* jamais bloquant */ }
}
