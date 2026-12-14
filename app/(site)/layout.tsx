import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { mono, sans } from "../fonts.ts";
import { serif } from "./fonts.ts";
import "./site.css";

export const metadata: Metadata = {
  title: "Owndex: own what you buy",
  description: "Point your camera at a brand you buy, see the company behind it, and own a piece of its stock from $1.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0A5FE0",
};

const MARK_JS_CLASS = "document.documentElement.classList.add('js')";

/**
 * Root layout of the landing page at `/`. The app under /app has its own root layout.
 * The inline script marks the page as script-enabled before the first paint, so the hero words never flash.
 * The `html` element hides the hydration warning for that class.
 */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${serif.variable}`} suppressHydrationWarning>
      <body className="home">
        <script dangerouslySetInnerHTML={{ __html: MARK_JS_CLASS }} />
        {children}
      </body>
    </html>
  );
}
