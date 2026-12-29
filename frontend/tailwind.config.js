/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          navy: "#0F1D40",
          blue: "#1D5CE5",
          blueHover: "#174BC0",
        },
      },
      fontFamily: {
        sans: [
          "Inter",
          "Noto Sans Ethiopic",
          "Abyssinica SIL",
          "Nyala",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
