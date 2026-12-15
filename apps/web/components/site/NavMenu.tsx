"use client";

import { useEffect, useReducer, useRef } from "react";
import { CLOSE_DELAY_MS, menuReducer } from "../../lib/nav-menu.ts";

/** One link of a nav dropdown, with a short line under its title. */
export type MenuLink = { href: string; title: string; text: string };

function Caret() {
  return (
    <svg className="dd-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/**
 * A nav dropdown in the disclosure pattern: a button with `aria-expanded` that shows a list of links.
 * The mouse opens it on hover and it closes {@link CLOSE_DELAY_MS} after the mouse leaves, so the pointer can cross the gap
 * into the panel. Keyboard focus on the button and a tap also open it. Escape closes it and gives focus back to the button
 * when focus was inside, without opening it again; a click outside and a used link close it too (see `menuReducer`).
 */
export function NavMenu({ id, label, links }: { id: string; label: string; links: MenuLink[] }) {
  const [state, dispatch] = useReducer(menuReducer, null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mousePress = useRef(false);
  const returning = useRef(false);
  const open = state !== null;

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const inside = root.current?.contains(document.activeElement);
      dispatch({ type: "escape" });
      if (!inside) return;
      returning.current = true;
      button.current?.focus();
      returning.current = false;
    };
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && root.current?.contains(event.target))) dispatch({ type: "outside" });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className={`dd${open ? " open" : ""}`}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        clearTimeout(timer.current);
        dispatch({ type: "enter" });
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => dispatch({ type: "leave" }), CLOSE_DELAY_MS);
      }}
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) dispatch({ type: "blur" });
      }}
    >
      <button
        ref={button}
        type="button"
        className="dd-btn"
        aria-expanded={open}
        aria-controls={id}
        onPointerDown={(event) => {
          mousePress.current = event.pointerType === "mouse";
        }}
        onFocus={(event) => {
          if (!returning.current && event.currentTarget.matches(":focus-visible")) dispatch({ type: "focus" });
        }}
        onClick={() => {
          dispatch({ type: "press", mouse: mousePress.current });
          mousePress.current = false;
        }}
      >
        {label}
        <Caret />
      </button>
      <div className="dd-panel" id={id}>
        <ul>
          {links.map((link) => (
            <li key={link.href}>
              <a href={link.href} onClick={() => dispatch({ type: "follow" })}>
                <b>{link.title}</b>
                <span>{link.text}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
