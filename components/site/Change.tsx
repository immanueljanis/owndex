import { pct } from "../../lib/client/format.ts";

/** A signed percent with an arrow in green or red. It draws nothing when there is no value. */
export function Change({ value, digits = 1, className = "" }: { value: number | null; digits?: number; className?: string }) {
  if (value === null) return null;
  return <b className={`${value >= 0 ? "up" : "down"} ${className}`.trim()}>{pct(value, digits)}</b>;
}
