/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'hsl(var(--bg))',
        surface: 'hsl(var(--surface))',
        text: 'hsl(var(--text))',
        muted: 'hsl(var(--muted))',
        safe: 'hsl(var(--safe))',
        watch: 'hsl(var(--watch))',
        risk: 'hsl(var(--risk))',
        missed: 'hsl(var(--missed))',
        accent: 'hsl(var(--accent))',
        'train-b': 'hsl(var(--train-b))',
      },
      fontFamily: {
        sans: ['"Inter Variable"', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['"Inter Variable"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['ui-monospace', '"Cascadia Mono"', '"SF Mono"', 'Menlo', 'Consolas', 'monospace'],
      },
      borderRadius: {
        card: '18px',
        control: '10px',
      },
    },
  },
  plugins: [],
};
