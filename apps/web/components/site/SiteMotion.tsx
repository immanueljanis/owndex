"use client";

import { useEffect } from "react";
import { clamp01, storyAt, storyStep, wallStep } from "@owndex/core/landing-view.ts";

type Feature = { update: () => void; teardown: () => void };

const REVEAL: ReadonlyArray<readonly [string, string, number]> = [
  [".ia-logos", "", 0],
  [".ia-head", "", 0],
  [".ia-feats .ft", "scale", 0.12],
  [".wl-l>*", "", 0.08],
  [".wl-r", "right", 0],
  [".mp-head", "", 0],
  [".mp-stage", "scale", 0],
  [".mp-card", "", 0.12],
  [".ft2", "", 0],
];

const PARALLAX: ReadonlyArray<readonly [string, number]> = [
  [".mp-conv", 0.06],
  [".mp-week", -0.05],
];

const NONE: Feature = { update: () => {}, teardown: () => {} };

function all<T extends HTMLElement>(root: ParentNode, selector: string): T[] {
  return Array.from(root.querySelectorAll<T>(selector));
}

/**
 * Adds the `js` class (the hero hides its words until the intro runs) and then the `intro` class on the next frames.
 * The layout also adds `js` before the first paint, so the hero never flashes.
 */
function startIntro(): () => void {
  document.documentElement.classList.add("js");
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(() => document.body.classList.add("intro"));
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

/**
 * Marks the blocks below the hero and fades each one in once it scrolls into view.
 * The marks are added here, not in the markup, so a page without script stays fully visible.
 */
function startReveal(reduce: boolean): () => void {
  const targets: HTMLElement[] = [];
  for (const [selector, kind, stagger] of REVEAL) {
    all(document, selector).forEach((el, i) => {
      if (!el.hasAttribute("data-r")) {
        el.setAttribute("data-r", kind);
        if (stagger) el.style.setProperty("--rd", `${i * stagger}s`);
      }
      targets.push(el);
    });
  }
  if (reduce) {
    targets.forEach((el) => el.classList.add("in"));
    return () => {};
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("in");
        io.unobserve(entry.target);
      }
    },
    { threshold: 0.15, rootMargin: "0px 0px -60px 0px" },
  );
  targets.filter((el) => !el.classList.contains("in")).forEach((el) => io.observe(el));
  return () => io.disconnect();
}

/** Moves the floating cards of the "behind every brand" section a little against the scroll. */
function setupParallax(): Feature {
  const items = PARALLAX.flatMap(([selector, k]) => all(document, selector).map((el) => ({ el, k })));
  items.forEach(({ el }) => el.setAttribute("data-p", ""));
  const update = () => {
    const vh = innerHeight;
    for (const { el, k } of items) {
      const r = el.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) continue;
      el.style.translate = `0 ${((r.top + r.height / 2 - vh / 2) * k).toFixed(1)}px`;
    }
  };
  return { update, teardown: () => items.forEach(({ el }) => (el.style.translate = "")) };
}

/** Switches the three brand wall steps while the wall section is pinned, and on a click of a step. */
function setupWall(): Feature {
  const pin = document.querySelector<HTMLElement>(".wl-pin");
  const panel = pin?.querySelector<HTMLElement>(".wl-r");
  if (!pin || !panel) return NONE;
  const items = all(pin, ".wl-list li");
  const span = () => Math.max(1, pin.getBoundingClientRect().height - innerHeight);
  let current = -1;
  const update = () => {
    const step = wallStep(-pin.getBoundingClientRect().top / span());
    if (step === current) return;
    current = step;
    items.forEach((li, k) => li.classList.toggle("on", k === step));
    panel.setAttribute("data-s", String(step));
  };
  const clicks = items.map((li, k) => {
    const onClick = () => scrollTo({ top: scrollY + pin.getBoundingClientRect().top + (span() * (k + 0.5)) / 3, behavior: "smooth" });
    li.addEventListener("click", onClick);
    return () => li.removeEventListener("click", onClick);
  });
  return { update, teardown: () => clicks.forEach((off) => off()) };
}

/** The scroll position where the hero story shows step `k`. */
function storyTop(story: HTMLElement, k: number): number {
  const box = story.getBoundingClientRect();
  return scrollY + box.top + Math.max(1, box.height - innerHeight) * storyAt(k);
}

/**
 * Drives the hero story from the scroll: the words fade out, the phone comes up, and five steps follow.
 * The sheet on the phone changes its height to fit the pane of the current step.
 * A click on a step bar scrolls to that step. The bars are hidden, so they take no click or focus, until the caption shows.
 */
function setupStory(reduce: boolean): Feature {
  const story = document.querySelector<HTMLElement>(".hero-pin");
  const phone = story?.querySelector<HTMLElement>(".st-phone");
  const caption = story?.querySelector<HTMLElement>(".st-cap");
  const progress = story?.querySelector<HTMLElement>(".st-prog");
  if (!story || !phone || !caption || !progress) return NONE;
  const copy = story.querySelector<HTMLElement>(".sky-copy");
  const hint = story.querySelector<HTMLElement>(".sky-scroll");
  const floats = story.querySelector<HTMLElement>(".floats");
  const sheet = story.querySelector<HTMLElement>(".st-sheet");
  const grab = story.querySelector<HTMLElement>(".st-grab");
  const panes = [".pane-r", ".pane-b", ".pane-d"].map((selector) => story.querySelector<HTMLElement>(selector));
  const steps = all(story, ".st-step");
  const dots = all(progress, "button");
  let current = -1;

  const fit = () => {
    const pane = panes[current >= 4 ? 2 : current === 3 ? 1 : 0];
    if (!sheet || !grab || !pane) return;
    const style = getComputedStyle(sheet);
    const grabHeight = grab.offsetHeight + parseFloat(getComputedStyle(grab).marginBottom);
    sheet.style.height = `${(parseFloat(style.paddingTop) + grabHeight + pane.offsetHeight + parseFloat(style.paddingBottom)).toFixed(1)}px`;
  };

  const choose = (step: number) => {
    if (step === current) return;
    current = step;
    story.setAttribute("data-s", String(step));
    steps.forEach((el, i) => el.classList.toggle("on", i === step));
    dots.forEach((el, i) => {
      el.classList.toggle("on", i <= step);
      if (i === step) el.setAttribute("aria-current", "step");
      else el.removeAttribute("aria-current");
    });
    fit();
  };

  const update = () => {
    const box = story.getBoundingClientRect();
    const p = clamp01(-box.top / Math.max(1, box.height - innerHeight));
    const rise = clamp01(p / 0.16);
    const eased = 1 - Math.pow(1 - rise, 3);
    const out = clamp01(p / 0.1);
    if (copy) {
      copy.style.opacity = (1 - out).toFixed(3);
      copy.style.transform = reduce ? "" : `translateY(${(-out * 60).toFixed(1)}px)`;
      copy.style.pointerEvents = out > 0.5 ? "none" : "";
    }
    if (hint) hint.style.opacity = (0.9 * (1 - out)).toFixed(3);
    if (floats) {
      floats.style.opacity = (1 - out).toFixed(3);
      floats.classList.toggle("off", out > 0.3);
      floats.inert = out > 0.3;
      floats.style.visibility = out >= 1 ? "hidden" : "";
      floats.style.transform = reduce ? "" : `scale(${(1 + out * 0.15).toFixed(3)})`;
    }
    phone.style.transform = reduce ? "" : `translateY(${((1 - eased) * 80).toFixed(2)}vh) scale(${(0.9 + 0.1 * eased).toFixed(3)})`;
    phone.style.opacity = reduce ? (rise > 0 ? "1" : "0") : "1";
    const shown = clamp01((p - 0.1) / 0.08);
    caption.style.opacity = shown.toFixed(3);
    progress.style.opacity = shown.toFixed(3);
    progress.style.visibility = shown > 0 ? "visible" : "hidden";
    choose(storyStep(p));
  };

  const clicks = dots.map((el, k) => {
    const onClick = () => scrollTo({ top: storyTop(story, k), behavior: reduce ? "auto" : "smooth" });
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  });
  addEventListener("load", fit);
  addEventListener("resize", fit);
  return {
    update,
    teardown: () => {
      removeEventListener("load", fit);
      removeEventListener("resize", fit);
      clicks.forEach((off) => off());
    },
  };
}

/** Closes every open nav menu except `keep`. */
function closeMenus(keep: Element | null): void {
  for (const menu of all<HTMLDetailsElement>(document, "details.dd[open]")) if (menu !== keep) menu.open = false;
}

/**
 * Scrolls the "See how it works" link to the first step of the story.
 * Closes a nav menu after a click on one of its links, on a click outside it, and on Escape, which gives the focus back to its title.
 */
function startClicks(): () => void {
  const onKey = (event: KeyboardEvent) => {
    const open = document.querySelector<HTMLDetailsElement>("details.dd[open]");
    if (event.key !== "Escape" || !open) return;
    open.open = false;
    open.querySelector<HTMLElement>("summary")?.focus();
  };
  const onClick = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    closeMenus(event.target.closest("details.dd"));
    const menu = event.target.closest<HTMLAnchorElement>(".dd .menu a");
    if (menu) menu.closest("details")?.removeAttribute("open");
    if (!event.target.closest('a[href="#story"]')) return;
    const story = document.querySelector<HTMLElement>(".hero-pin");
    if (!story) return;
    event.preventDefault();
    scrollTo({ top: storyTop(story, 0), behavior: "smooth" });
  };
  document.addEventListener("click", onClick);
  document.addEventListener("keydown", onKey);
  return () => {
    document.removeEventListener("click", onClick);
    document.removeEventListener("keydown", onKey);
  };
}

/**
 * The scroll behavior of the landing page. It draws nothing. It adds the hero intro, the fade-in of the sections,
 * the parallax of two cards, the three wall steps and the hero story. Reduced motion keeps every block visible and still.
 */
export function SiteMotion() {
  useEffect(() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stops = [startIntro(), startReveal(reduce), startClicks()];
    const features = [setupWall(), setupStory(reduce), ...(reduce ? [] : [setupParallax()])];
    let queued = 0;
    const run = () => {
      queued = 0;
      features.forEach((feature) => feature.update());
    };
    const onScroll = () => {
      if (!queued) queued = requestAnimationFrame(run);
    };
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", onScroll);
    run();
    return () => {
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onScroll);
      cancelAnimationFrame(queued);
      stops.forEach((stop) => stop());
      features.forEach((feature) => feature.teardown());
    };
  }, []);
  return null;
}
