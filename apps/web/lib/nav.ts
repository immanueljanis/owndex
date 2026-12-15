/** The three places of the app: find a brand, the brands of the user, and the wallet. */
export type Tab = "scan" | "wall" | "wallet";

/** The path of the page of each place. */
export const TAB_HREF: Record<Tab, string> = { scan: "/app", wall: "/app/wall", wallet: "/app/wallet" };

/**
 * The place of an app path, from the whole first segment after `/app`. A prefix match is wrong here, because `/app/wall` is a prefix
 * of `/app/wallet`. The find page and a brand page count as Scan, because they are the find, understand and own steps of one brand.
 */
export function tabOf(path: string): Tab {
  const segment = path.split(/[?#]/)[0].split("/")[2] ?? "";
  if (segment === "wallet") return "wallet";
  if (segment === "wall") return "wall";
  return "scan";
}

/**
 * The `aria-current` value of the link to `tab` at `path`: `page` on the page of the place itself, `true` on another page of the
 * same place (the find page or a brand page under Scan), and none for the other places.
 */
export function currentOf(path: string, tab: Tab): "page" | "true" | undefined {
  if (tabOf(path) !== tab) return undefined;
  const bare = path.split(/[?#]/)[0].replace(/(.)\/+$/, "$1");
  return bare === TAB_HREF[tab] ? "page" : "true";
}
