import { Features } from "../../components/site/Features.tsx";
import { Footer } from "../../components/site/Footer.tsx";
import { Hero } from "../../components/site/Hero.tsx";
import { Nav } from "../../components/site/Nav.tsx";
import { Owner } from "../../components/site/Owner.tsx";
import { SiteMotion } from "../../components/site/SiteMotion.tsx";
import { Wall } from "../../components/site/Wall.tsx";
import { loadLive } from "./live.ts";

export const dynamic = "force-dynamic";

/**
 * The landing page. The prices and the 1-year changes are read from CoinGecko on each request (cached for a minute by `getBrand`).
 * A brand that fails keeps its card and loses its numbers.
 */
export default async function LandingPage() {
  const live = await loadLive();
  return (
    <>
      <Nav />
      <main>
        <Hero live={live} />
        <div className="ia">
          <Features live={live} />
          <div className="wrap">
            <Wall />
            <Owner live={live} />
          </div>
        </div>
      </main>
      <Footer />
      <SiteMotion />
    </>
  );
}
