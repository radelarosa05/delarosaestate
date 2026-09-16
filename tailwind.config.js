/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./domino_web_server_diagnostic_suite_ai.html'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['Roboto Mono', 'Menlo', 'Consolas', 'monospace'],
      },
    },
  },
};