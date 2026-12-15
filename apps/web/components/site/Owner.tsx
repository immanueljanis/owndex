import { usd } from "../../lib/format.ts";
import type { Live } from "@owndex/core/landing-view.ts";
import { BRAND, brandHref, logoSrc } from "@owndex/core/landing-brands.ts";
import type { CssVars } from "./css.ts";

const SATELLITES: ReadonlyArray<{ slug: string; name: string; bg: string; angle: number; radius: number }> = [
  { slug: "instagram", name: "Instagram", bg: "#E1306C", angle: -150, radius: 120 },
  { slug: "whatsapp", name: "WhatsApp", bg: "#25D366", angle: -30, radius: 120 },
  { slug: "facebook", name: "Facebook", bg: "#0866FF", angle: 90, radius: 120 },
  { slug: "threads", name: "Threads", bg: "#111", angle: -90, radius: 190 },
  { slug: "messenger", name: "Messenger", bg: "#A033FF", angle: 40, radius: 190 },
];

const WEEK: ReadonlyArray<readonly [string, number]> = [
  ["Mon", 7],
  ["Tue", 8],
  ["Wed", 9],
  ["Thu", 10],
  ["Fri", 11],
  ["Sat", 12],
];

function Orbit() {
  return (
    <div className="ob" aria-hidden="true">
      <span className="ob-ring r1" />
      <span className="ob-ring r2" />
      <span className="ob-ring r3" />
      <div className="ob-core">
        <span className="ob-core-ic">
          <img src={logoSrc("meta", "0866FF")} alt="" width={30} height={30} />
        </span>
        <b>Meta</b>
        <small>Parent company</small>
      </div>
      {SATELLITES.map((s) => (
        <span className="ob-sat" key={s.slug} style={{ "--a": `${s.angle}deg`, "--r": `${s.radius}px` } as CssVars}>
          <span className="ob-ic" style={{ background: s.bg }}>
            <img src={logoSrc(s.slug, "ffffff")} alt="" width={18} height={18} />
          </span>
          <span className="ob-lb">{s.name}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * The "behind every brand" section. Meta is the example: its price is live, and the weekly card is an example of a user's own week.
 */
export function Owner({ live }: { live: Live }) {
  return (
    <section className="mp">
      <div className="mp-head">
        <div className="wl-eye">[ Behind every brand ]</div>
        <h2>
          Every brand leads back{" "}
          <br />
          to <em>a company you can own</em>
        </h2>
        <p>Instagram is Meta. YouTube is Google. Your morning coffee might be a company you have never heard of. We trace it for you.</p>
      </div>
      <div className="mp-stage">
        <Orbit />
        <div className="mp-card mp-conv">
          <div className="mp-t">Who owns it?</div>
          <div className="mp-s">Type a brand. We find who owns it.</div>
          <div className="mp-f">
            <span className="mp-fk">Brand</span>
            <div className="mp-fv">
              Instagram
              <span className="mp-chip">
                <img src={logoSrc("instagram", "E1306C")} alt="" width={14} height={14} />
                App
              </span>
            </div>
          </div>
          <div className="mp-f">
            <span className="mp-fk">Owned by</span>
            <div className="mp-fv">
              Meta Platforms
              <span className="mp-chip">
                <img src={logoSrc("meta", "0866FF")} alt="" width={14} height={14} />
                META
              </span>
            </div>
          </div>
          {live.meta ? (
            <div className="mp-row">
              <span>Share price</span>
              <span>{usd(live.meta.price)}</span>
            </div>
          ) : null}
          <a className="mp-btn" href={brandHref(BRAND.meta)}>
            Own Meta from $1
          </a>
        </div>
        <div className="mp-card mp-week">
          <div className="mp-t">
            Your week <span className="eg">Example</span>
          </div>
          <div className="mp-s">Brands you bought, ready to own</div>
          <div className="mp-days">
            {WEEK.map(([day, date]) => (
              <span className={date === 10 ? "on" : undefined} key={day}>
                {day}
                <b>{date}</b>
              </span>
            ))}
          </div>
          <div className="mp-item done">
            <i />
            <div>
              <b>Coca-Cola, owned</b>
              <small>Dec 10, $1.00 in KO</small>
            </div>
          </div>
          <div className="mp-item">
            <i />
            <div>
              <b>Big Mac, not owned yet</b>
              <small>Dec 10, own MCD from $1</small>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
