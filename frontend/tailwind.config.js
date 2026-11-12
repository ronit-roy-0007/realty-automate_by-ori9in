/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#07070C',
          900: '#0B0B12',
          800: '#12121C',
          700: '#1A1228',
          600: '#241A38',
        },
        lime: {
          400: '#D4FF3E',
          500: '#C8F542',
        },
        violet: {
          400: '#B794FF',
          500: '#8B5CF6',
          600: '#7C5CFC',
        },
      },
      fontFamily: {
        sans: ['"DM Sans"', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Space Grotesk"', 'Inter', 'sans-serif'],
      },
      boxShadow: {
        glow: '0 0 40px rgba(124, 92, 252, 0.18)',
        lime: '0 0 24px rgba(212, 255, 62, 0.18)',
      },
    },
  },
  plugins: [],
};
