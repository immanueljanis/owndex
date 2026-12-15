import type { CSSProperties } from "react";

/** A style object that may also set CSS custom properties such as `--x`. */
export type CssVars = CSSProperties & { [name: `--${string}`]: string | number };
