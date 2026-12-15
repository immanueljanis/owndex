import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { mono, sans } from "../fonts.ts";
import { siteMeta } from "../meta.ts";
import { serif } from "./fonts.ts";
import "./site.css";

export const metadata: Metadata = siteMeta();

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
        {/* The hero sky is a CSS background, found late without this hint, and it is the LCP on a phone */}
        <link rel="preload" as="image" href="/sky.webp" fetchPriority="high" />
        {children}
      </body>
    </html>
  );
}
