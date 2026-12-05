import { Bebas_Neue, Caveat, Fraunces, Playfair_Display, Space_Grotesk } from "next/font/google";

// Display faces for printed designs only. They load on the print studio pages, not across the app.
export const fraunces = Fraunces({ subsets: ["latin"], variable: "--pf-serif", display: "swap" });
export const playfair = Playfair_Display({ subsets: ["latin"], variable: "--pf-elegant", display: "swap", weight: ["400", "600", "700"], style: ["normal", "italic"] });
export const bebas = Bebas_Neue({ subsets: ["latin"], variable: "--pf-condensed", display: "swap", weight: "400" });
export const caveat = Caveat({ subsets: ["latin"], variable: "--pf-hand", display: "swap", weight: ["500", "700"] });
export const grotesk = Space_Grotesk({ subsets: ["latin"], variable: "--pf-grotesk", display: "swap", weight: ["400", "500", "700"] });

export const printFontVars = [fraunces.variable, playfair.variable, bebas.variable, caveat.variable, grotesk.variable].join(" ");
