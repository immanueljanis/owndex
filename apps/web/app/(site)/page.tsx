import { Features } from "../../components/site/Features.tsx";
import { Footer } from "../../components/site/Footer.tsx";
import { Hero } from "../../components/site/Hero.tsx";
import { Nav } from "../../components/site/Nav.tsx";
import { Owner } from "../../components/site/Owner.tsx";
import { SiteMotion } from "../../components/site/SiteMotion.tsx";
import { Understand } from "../../components/site/Understand.tsx";
import { Wall } from "../../components/site/Wall.tsx";
import { loadLive } from "./live.ts";

export const dynamic = "force-dynamic";

/**
 * The landing page. Its prices and 1-year changes come from `/api/landing` on each request (each card is kept for five minutes there).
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
            <Understand ko={live.ko} />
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
