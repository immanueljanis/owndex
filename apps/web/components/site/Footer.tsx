import { CoinGeckoCredit } from "../CoinGeckoCredit.tsx";
import { OwndexMark } from "../OwndexMark.tsx";
import { BRAND, brandHref } from "@owndex/core/landing-brands.ts";

/** The blue footer with the legal line, the data credit and the big wordmark. */
export function Footer() {
  return (
    <footer className="ft2">
      <div className="ft2-top">
        <div className="ft2-brand">
          <a className="ft2-logo" href="/">
            <span className="logo-mark" aria-hidden="true">
              <OwndexMark size={21} />
            </span>
            Owndex
          </a>
          <p>Own what you buy.</p>
          <a className="btn ft2-cta" href="/app">
            Scan a brand
          </a>
        </div>
        <nav className="ft2-cols" aria-label="Footer">
          <div>
            <h2>Product</h2>
            <a href="/app">Scan a brand</a>
            <a href="/app">Own from $1</a>
            <a href="/app/wall">My brands</a>
          </div>
          <div>
            <h2>Brands</h2>
            <a href={brandHref(BRAND.ko)}>Coca-Cola</a>
            <a href={brandHref(BRAND.aapl)}>Apple</a>
            <a href={brandHref(BRAND.mcd)}>McDonald&apos;s</a>
            <a href={brandHref(BRAND.sbux)}>Starbucks</a>
          </div>
          <div>
            <h2>Learn</h2>
            <a href="#how">How it works</a>
            <a href="#answers">Know the company</a>
          </div>
        </nav>
      </div>
      <div className="ft2-bot">
        <span>© 2026 Owndex</span>
        <span>Not investment advice. Stock tokens are issued by third parties.</span>
        <span className="ft2-cg">
          <CoinGeckoCredit link />
        </span>
      </div>
      <div className="ft2-word" aria-hidden="true">
        Owndex
      </div>
    </footer>
  );
}
