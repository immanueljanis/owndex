import { OwndexMark } from "../OwndexMark.tsx";
import { NavMenu, type MenuLink } from "./NavMenu.tsx";

const PRODUCT: MenuLink[] = [
  { href: "/app", title: "Scan a brand", text: "Point any camera at a can, a logo or an app." },
  { href: "/app/find", title: "Find a company", text: "Search by name and own a piece from $1." },
  { href: "/app/wall", title: "My brand wall", text: "The brands you buy, and the ones you own." },
];

/**
 * The top bar of the landing page. It floats over the hero: the logo, three plain links and one action into the app.
 * "Product" is the one dropdown. The links hide below 960 px, where the logo and the action stay.
 */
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
          <NavMenu id="nav-product" label="Product" links={PRODUCT} />
          <a href="#story">How it works</a>
          <a href="#understand">Why Owndex</a>
        </nav>
        <div className="nav-cta">
          <a className="btn btn-sm nav-go" href="/app">
            Launch app
          </a>
        </div>
      </div>
    </header>
  );
}
