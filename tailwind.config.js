/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '-apple-system', 'BlinkMacSystemFont', 'SF Pro Display', 'SF Pro Text',
          'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB',
          'Microsoft YaHei', 'sans-serif',
        ],
        mono: ['SF Mono', 'Cascadia Mono', 'Consolas', 'monospace'],
      },
      colors: {
        ink: 'rgb(var(--kb-ink, 29 29 31) / <alpha-value>)',
        subink: 'rgb(var(--kb-subink, 110 110 115) / <alpha-value>)',
        accent: '#0071e3',
        ok: '#34c759',
        warn: '#ff9f0a',
        bad: '#ff3b30',
      },
      boxShadow: {
        card: '0 1px 2px rgba(0,0,0,0.04), 0 8px 30px rgba(0,0,0,0.05)',
        float: '0 12px 40px rgba(0,0,0,0.12)',
      },
    },
  },
  plugins: [],
};
