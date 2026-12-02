import localFont from "next/font/local";

// Self-hosted, Latin-only variable fonts (OFL) from Fontsource. No calls to font servers.
// Names differ from the mock-ups' "Public Sans"/"Fraunces" @font-face rules on purpose: font names are
// case-insensitive, and a clash makes the browser download the mock-ups' large TTF files too.
export const appBodyFont = localFont({
  src: "../node_modules/@fontsource-variable/public-sans/files/public-sans-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-public-sans",
  display: "swap",
  fallback: ["system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
});

// Headlines only: a slimmed copy of Fontsource's "full" Fraunces file (50 kB, was 121 kB), with SOFT 100 and
// WONK 0 fixed (the only values the Golden hour look uses), weights 500 to 600, and optical size kept.
// How it was made is in fonts/README.md.
export const appDisplayFont = localFont({
  src: "./fonts/fraunces-headline.woff2",
  weight: "500 600",
  variable: "--font-fraunces",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
});
