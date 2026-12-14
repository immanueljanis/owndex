/** USD with 2 decimals: `$96.37`. Null shows a dash. */
export function usd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** A USDC amount with 2 decimals, the currency after it: `5.00 USDC`. Null shows a dash. */
export function usdc(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " USDC";
}

/** Large USD in short form: `$104k`, `$2.2M`. Below 1000 it falls back to {@link usd}. */
export function shortUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return "$" + Math.round(n / 1e3) + "k";
  return usd(n);
}

/** A stock amount with up to 4 significant digits: `0.0519`. */
export function amount(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n === 0) return "0";
  return Number(n.toPrecision(4)).toString();
}

/** A signed percent with an arrow, so the sign never depends on color: `▲ +1.24%`. */
export function pct(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "–";
  return (n >= 0 ? "▲ +" : "▼ −") + Math.abs(n).toFixed(digits) + "%";
}

/** A whole number with separators: `1,284`. */
export function count(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "–";
  return Math.round(n).toLocaleString("en-US");
}

/** Month and year of a timestamp in ms: `Jul 2025`. */
export function monthYear(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** A Solana address cut to its ends: `7xKq…F3m9`. */
export function shortAddress(a: string): string {
  return a.length > 10 ? a.slice(0, 4) + "…" + a.slice(-4) : a;
}
