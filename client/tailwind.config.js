/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./viewer.html",
    "./lexicon.html",
    "./viewer/**/*.{js,ts}",
    "./lexicon/**/*.{js,ts}",
    "./run/**/*.{js,ts}",
  ],
  theme: {
    extend: {},
  },
  plugins: [],
};
