import type { Config } from 'tailwindcss'

const config: Config = {
  // dark mode = classe '.theme-dark' sur <html> (cf. mockup v3, géré par ThemeProvider)
  darkMode: ['class', '.theme-dark'],

  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],

  theme: {
    extend: {
      // ─────────────────────────────────────────────────────
      // COULEURS
      // ─────────────────────────────────────────────────────
      colors: {
        // Marque — mêmes valeurs en clair et en sombre (rouge VD), mais passées par des variables
        // pour que l'espace chauffeur en mode sombre (« Vice », Olivier 29/11/2026) puisse les changer.
        // Format « r g b » pour garder les opacités (bg-brand/10…). Valeurs : globals.css.
        brand: {
          DEFAULT: 'rgb(var(--brand-rgb) / <alpha-value>)',
          hover:   'rgb(var(--brand-hover-rgb) / <alpha-value>)',
          dark:    'rgb(var(--brand-hover-rgb) / <alpha-value>)', // alias pour compat ascendante avec bg-brand-dark
          soft:    'rgb(var(--brand-soft-rgb) / <alpha-value>)',
        },

        // Sémantique — basculent automatiquement avec le thème via CSS vars
        // Variants : DEFAULT (texte/icône), soft (fond fade), fill (fond solide)
        success: {
          DEFAULT: 'var(--color-success)',
          soft:    'var(--color-success-soft)',
          fill:    'var(--color-success-fill)',
        },
        warning: {
          DEFAULT: 'var(--color-warning)',
          soft:    'var(--color-warning-soft)',
          fill:    'var(--color-warning-fill)',
        },
        alert: {
          DEFAULT: 'var(--color-alert)',
          soft:    'var(--color-alert-soft)',
          fill:    'var(--color-alert-fill)',
        },
        critical: {
          DEFAULT: 'var(--color-critical)',
          soft:    'var(--color-critical-soft)',
          fill:    'var(--color-critical-fill)',
        },
        info: {
          DEFAULT: 'var(--color-info)',
          soft:    'var(--color-info-soft)',
          fill:    'var(--color-info-fill)',
        },
        purple: {
          DEFAULT: 'var(--color-purple)',
          soft:    'var(--color-purple-soft)',
        },

        // Structurels (chaud) — basculent avec le thème
        page:    'var(--bg-page)',
        surface: {
          DEFAULT: 'var(--bg-surface)',
          2:       'var(--bg-surface-2)',
          hover:   'var(--bg-surface-hover)',
        },
        // Texte (préfixe `ink` = encre, pas de collision avec utilitaires Tailwind)
        ink: {
          DEFAULT:   'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          muted:     'var(--text-muted)',
          faint:     'var(--text-faint)',
        },
        // Bordure : on garde `border` comme couleur (préserve les 13 `border-border`
        // existants) ; en complément on définit `borderColor.DEFAULT` plus bas.
        border: 'var(--border)',
      },

      // Permet d'utiliser `border` (sans suffixe) avec la couleur du thème,
      // et `border-strong` pour la teinte plus marquée.
      borderColor: {
        DEFAULT: 'var(--border)',
        strong:  'var(--border-strong)',
      },

      // ─────────────────────────────────────────────────────
      // POLICES — variables CSS chargées via next/font dans layout.tsx
      // ─────────────────────────────────────────────────────
      fontFamily: {
        // `sans` = body par défaut (Inter)
        sans:    ['var(--font-body)',    'Inter', 'system-ui', 'sans-serif'],
        body:    ['var(--font-body)',    'Inter', 'sans-serif'],
        display: ['var(--font-display)', 'Plus Jakarta Sans', 'sans-serif'],
        mono:    ['var(--font-mono)',    'JetBrains Mono', 'Menlo', 'monospace'],
        // Espace chauffeur « Vice » : titres. Hors Vice, retombe sur la police des titres habituelle.
        vice:    ['var(--font-vice, var(--font-display))', 'Plus Jakarta Sans', 'sans-serif'],
      },

      // ─────────────────────────────────────────────────────
      // BORDER RADIUS — défauts Tailwind suffisent, on ajoute 2 alias sémantiques
      // (Tailwind: md=6px, lg=8px, xl=12px, 2xl=16px)
      // ─────────────────────────────────────────────────────
      borderRadius: {
        btn:  '8px',  // alias rounded-btn  → boutons
        card: '12px', // alias rounded-card → panels et cards
      },

      // ─────────────────────────────────────────────────────
      // SHADOWS — référencent les vars (chaud en light, neutre en dark)
      // ─────────────────────────────────────────────────────
      boxShadow: {
        sm:           'var(--shadow-sm)',
        DEFAULT:      'var(--shadow-md)',
        md:           'var(--shadow-md)',
        card:         'var(--shadow-card)',
        // Lueur rouge marque pour le CTA primaire (cf. mockup v3 .btn-primary)
        brand:        '0 1px 2px rgb(var(--brand-rgb) / 0.20), inset 0 1px 0 rgba(255,255,255,0.15)',
        'brand-hover':'0 2px 6px rgb(var(--brand-rgb) / 0.30)',
      },

      // ─────────────────────────────────────────────────────
      // ANIMATIONS — pulse-soft pour les éléments en alerte
      // ─────────────────────────────────────────────────────
      keyframes: {
        'pulse-soft': {
          '0%, 100%': { opacity: '1', transform: 'scale(1)' },
          '50%':      { opacity: '0.7', transform: 'scale(1.05)' },
        },
      },
      animation: {
        'pulse-soft': 'pulse-soft 1.6s ease-in-out infinite',
      },
    },
  },

  plugins: [],
}

export default config
