import { OwndexMark } from "../OwndexMark.tsx";
import { BRAND, brandHref } from "@owndex/core/landing-brands.ts";

const MENU_BRANDS: ReadonlyArray<readonly [string, string]> = [
  ["Coca-Cola", BRAND.ko],
  ["McDonald's", BRAND.mcd],
  ["Apple", BRAND.aapl],
  ["Starbucks", BRAND.sbux],
  ["Meta", BRAND.meta],
];

function Caret() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/** The top bar of the landing page. It floats over the hero. */
export function Nav() {
  return (
    <header className="nav">
      <div className="wrap">
        <a className="logo" href="/">
          <span className="logo-mark" aria-hidden="true">
            <OwndexMark size={21} />
          </span>
          Owndex
        </a>
        <nav className="links" aria-label="Main">
          <details className="dd" name="nav-menu">
            <summary>
              Brands <Caret />
            </summary>
            <div className="menu">
              {MENU_BRANDS.map(([name, id]) => (
                <a key={id} href={brandHref(id)}>
                  {name}
                </a>
              ))}
            </div>
          </details>
          <details className="dd" name="nav-menu">
            <summary>
              Learn <Caret />
            </summary>
            <div className="menu">
              <a href="#how">How it works</a>
              <a href="#answers">The 5 answers</a>
            </div>
          </details>
          <a href="/app/wall">My brands</a>
        </nav>
        <div className="nav-cta">
          <a className="btn btn-ghost btn-sm" href="/app/wallet">
            Sign in
          </a>
        </div>
      </div>
    </header>
  );
}
