import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AppWallet } from "../../components/app/AppWallet.tsx";
import { Shell } from "../../components/app/Shell.tsx";
import { mono, sans } from "../fonts.ts";
import { serif } from "../(site)/fonts.ts";
import "../tokens.css";
import "./app.css";

export const metadata: Metadata = {
  title: "Owndex",
  description: "Own what you buy. Scan a brand, see the company behind it, and own a piece from $1.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0A5FE0",
};

/** Root layout of the web app under /app. The landing page has its own root layout. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${serif.variable}`}>
      <body>
        <AppWallet>
          <Shell>{children}</Shell>
        </AppWallet>
      </body>
    </html>
  );
}
