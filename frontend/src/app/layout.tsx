import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible_Next, Overpass, Overpass_Mono } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

// Overpass descends from the US highway signage alphabet; Atkinson Hyperlegible is
// designed to stay readable at a glance.
const highway = Overpass({ subsets: ["latin"], variable: "--font-highway" });
const body = Atkinson_Hyperlegible_Next({
  subsets: ["latin"],
  variable: "--font-body",
  // Next has no metrics for this family, so it cannot build an adjusted fallback.
  adjustFontFallback: false,
});
const figures = Overpass_Mono({ subsets: ["latin"], variable: "--font-figures" });

export const metadata: Metadata = {
  title: "Spotter: weather-aware truck routing",
  description:
    "Compare truck routes by the weather expected at each checkpoint on arrival, cargo weight and drive time.",
};

export const viewport: Viewport = { themeColor: "#0c2a33" };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={`${highway.variable} ${body.variable} ${figures.variable}`}>
      <body>{children}</body>
    </html>
  );
}
