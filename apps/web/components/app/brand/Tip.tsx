"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Half the widest tooltip, and the space it keeps from the window edges and from the chip, in px. */
const HALF_WIDTH = 140;
const EDGE = 8;
const NEAR_TOP = 80;

type Place = { x: number; y: number; below: boolean };

/**
 * A chip that shows one line about itself on mouse hover, on keyboard focus and on tap. The line is a fixed tooltip above the
 * chip, or below it near the top of the window, kept inside the window, so a row that scrolls sideways never clips it.
 * The tooltip renders in `document.body`, because a transformed ancestor (the fade-in of the page) would move a fixed box.
 * A tap on the chip opens and closes it. A tap elsewhere, Escape, a scroll and a blur close it. Screen readers get the line as
 * the description of the button.
 */
export function Tip({ tip, className, children }: { tip: string; className?: string; children: ReactNode }) {
  const id = useId();
  const chip = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const show = () => {
    const box = chip.current?.getBoundingClientRect();
    if (!box) return;
    const below = box.top < NEAR_TOP;
    const x = Math.min(Math.max(box.left + box.width / 2, HALF_WIDTH + EDGE), window.innerWidth - HALF_WIDTH - EDGE);
    setPlace({ x, y: below ? box.bottom + EDGE : box.top - EDGE, below });
  };
  const hide = () => setPlace(null);
  useEffect(() => {
    if (!place) return;
    const away = (event: PointerEvent) => {
      if (!chip.current?.contains(event.target as Node)) setPlace(null);
    };
    const close = () => setPlace(null);
    window.addEventListener("pointerdown", away);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("scroll", close, true);
    };
  }, [place]);
  const box = (
    <span id={id} role="tooltip" className={`tip${place ? " on" : ""}${place?.below ? " below" : ""}`} style={place ? { left: place.x, top: place.y } : undefined}>
      {tip}
    </span>
  );
  return (
    <>
      <button
        ref={chip}
        type="button"
        className={className}
        aria-describedby={id}
        onPointerEnter={(event) => event.pointerType === "mouse" && show()}
        onPointerLeave={(event) => event.pointerType === "mouse" && hide()}
        onPointerDown={(event) => event.pointerType !== "mouse" && (place ? hide() : show())}
        onFocus={show}
        onBlur={hide}
        onKeyDown={(event) => event.key === "Escape" && hide()}
      >
        {children}
      </button>
      {typeof document === "undefined" ? box : createPortal(box, document.body)}
    </>
  );
}
