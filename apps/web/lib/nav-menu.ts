/**
 * The state of one nav dropdown: closed (null), or open and how it opened. `hover` follows the mouse, `focus` follows
 * keyboard focus on its button, and `pin` comes from a click or a tap and stays until the user closes it.
 */
export type MenuState = "hover" | "focus" | "pin" | null;

/**
 * `enter` is the mouse over the button or the panel. `leave` is the mouse gone for the whole close delay. `focus` is
 * keyboard focus on the button. `blur` is focus gone from the button and the panel. `press` is a click, a tap, Enter or
 * Space on the button; `mouse` is true for a mouse click. `follow` is a link in the panel used.
 */
export type MenuEvent = { type: "enter" | "leave" | "focus" | "blur" | "follow" | "escape" | "outside" } | { type: "press"; mouse: boolean };

/** The time in ms that the mouse may be away from the button and the panel before a hover menu closes. */
export const CLOSE_DELAY_MS = 220;

/**
 * The mouse opens the menu and the close delay closes it. A mouse click pins a hover menu open, and a second click closes it,
 * so the first click never closes the menu under the pointer. A tap, Enter or Space opens or closes it. Keyboard focus opens
 * it, and focus that leaves the menu closes it unless the mouse holds it. Escape, a click outside and a used link close it.
 */
export function menuReducer(state: MenuState, event: MenuEvent): MenuState {
  switch (event.type) {
    case "enter":
      return state ?? "hover";
    case "leave":
      return state === "hover" ? null : state;
    case "focus":
      return state ?? "focus";
    case "blur":
      return state === "hover" ? state : null;
    case "press":
      if (event.mouse) return state === "pin" ? null : "pin";
      return state === null ? "pin" : null;
    case "follow":
    case "escape":
    case "outside":
      return null;
  }
}
