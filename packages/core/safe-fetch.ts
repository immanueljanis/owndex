import { lookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";

/** Address ranges that a fetch of a third-party url must never reach: private, loopback, link-local, shared, reserved. */
const BLOCKED = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  BLOCKED.addSubnet(net, bits, "ipv4");
}
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  BLOCKED.addSubnet(net, bits, "ipv6");
}

/** True for an IP address that is on the public internet. Anything that does not parse as an address is false. */
/**
 * True for an address on the public internet. An IPv4-mapped IPv6 address is refused: DNS never needs to give one, and a
 * BlockList rule for it would also match every IPv4 address.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 6 && address.toLowerCase().startsWith("::ffff:")) return false;
  return !BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * True for a url that `safeFetch` may request: https on the default port, at most 2048 characters, no user name or
 * password, and a host name, not an address (Node connects to an address without a lookup, so the address check would
 * not run).
 */
export function isSafeUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || (url.port !== "" && url.port !== "443") || url.username || url.password) return false;
  return isIP(url.hostname) === 0 && !url.hostname.startsWith("[") && url.hostname.includes(".");
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * The lookup of every connection that `safeFetch` opens. It refuses a host when any of its addresses is not public, so
 * the check covers the address the socket really connects to, and a DNS answer that changes between two lookups cannot
 * point a request at the internal network.
 */
function publicLookup(hostname: string, options: { all?: boolean }, callback: LookupCallback): void {
  lookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    if (addresses.length === 0 || addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(Object.assign(new Error("Refused a host that is not on the public internet"), { code: "EREFUSED" }), []);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * A GET of a third-party url, shaped like `fetch` so that callers can read it the same way, for urls that come from
 * outside (web search results, the pages they point to). It refuses a url that `isSafeUrl` refuses and any host with an
 * address that is not public, sends no cookie and no credential, never follows a redirect (a 3xx answer comes back as it
 * is, and is not ok), and stops on `init.signal`. The caller limits the body size.
 */
export function safeFetch(url: string, init: { signal?: AbortSignal; accept?: string } = {}): Promise<Response> {
  if (!isSafeUrl(url)) return Promise.reject(new Error("Refused url"));
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        lookup: publicLookup as never,
        signal: init.signal,
        headers: { "user-agent": "Mozilla/5.0 (compatible; OwndexBot/1.0)", accept: init.accept ?? "*/*" },
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) if (typeof value === "string") headers.set(name, value);
        const empty = status === 204 || status === 205 || status === 304;
        if (empty) res.resume();
        const body = empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
        resolve(new Response(body, { status: status >= 200 && status <= 599 ? status : 502, headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
