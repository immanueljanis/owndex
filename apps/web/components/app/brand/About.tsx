"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import type { ProfileProduct } from "@owndex/core/profile.ts";
import { productsOf } from "../../../lib/market-view.ts";
import type { ProfileState } from "./hooks.ts";
import { Tip } from "./Tip.tsx";

/**
 * What the company does, cut to 3 lines, and how it makes money behind the same "Read more" button. The button shows when
 * the text is longer than 3 lines or when there is a "how it makes money" line, and opens both in place. Screen readers get
 * the whole text in both states.
 */
function Lead({ text, money }: { text: string; money: string | null }) {
  const lead = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = lead.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, [open, text]);
  return (
    <div id="ab-lead">
      <p ref={lead} className={open ? "ab-lead" : "ab-lead clamp"}>
        {text}
      </p>
      {money && open && (
        <dl className="ab-dl">
          <div>
            <dt>How it makes money</dt>
            <dd>{money}</dd>
          </div>
        </dl>
      )}
      {(long || money) && (
        <button type="button" className="bp-more" aria-expanded={open} aria-controls="ab-lead" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </div>
  );
}

/** The logo of a product through `/api/logo/{slug}`, or its first letter when it has no slug or the logo does not load. */
function Mark({ product }: { product: ProfileProduct }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="ab-mark" aria-hidden="true">
      {product.slug && !failed ? (
        <img src={`/api/logo/${product.slug}`} alt="" width={16} height={16} onError={() => setFailed(true)} />
      ) : (
        product.name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

/** One "Known for" chip: the logo and the name. A product with a line shows it on hover, focus or tap. */
function Product({ product }: { product: ProfileProduct }) {
  const content = (
    <>
      <Mark product={product} />
      {product.name}
    </>
  );
  return <li>{product.about ? <Tip tip={product.about} className="ab-chip">{content}</Tip> : <span className="ab-chip">{content}</span>}</li>;
}

/**
 * The profile of the company from `/api/profile/{id}`: a skeleton while it loads, and nothing when it fails. The sector
 * shows in the page head, so it is not repeated here. The "Known for" chips sit on one line, which scrolls sideways on a phone.
 */
function Profile({ state }: { state: ProfileState }) {
  if (state.status === "none") return null;
  if (state.status === "loading") {
    return (
      <div className="ab-profile" role="status" aria-label="Loading the company profile">
        <div className="skel ab-sk ab-sk-1" />
        <div className="skel ab-sk ab-sk-2" />
        <div className="skel ab-sk ab-sk-3" />
      </div>
    );
  }
  const { whatItDoes, howItMakesMoney } = state.data;
  const products = productsOf(state.data);
  return (
    <div className="ab-profile">
      <Lead text={whatItDoes} money={howItMakesMoney} />
      {products.length > 0 && (
        <div className="ab-known">
          <h3 className="ab-k">Known for</h3>
          <ul className="ab-tags">
            {products.map((product) => (
              <Product key={product.name} product={product} />
            ))}
          </ul>
        </div>
      )}
      <p className="ab-ai">Summary made with AI. Not investment advice.</p>
    </div>
  );
}

/** The company part of the brand page: what it does and makes, how it makes money, and the products people know it by. */
export function About({ brand, profile }: { brand: BrandResponse; profile: ProfileState }) {
  return (
    <section className="bp-sec ab" aria-labelledby="ab-title">
      <div className="bp-sec-head">
        <h2 id="ab-title">About {brand.name}</h2>
      </div>
      <Profile state={profile} />
    </section>
  );
}
