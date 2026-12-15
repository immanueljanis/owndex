import type { Fetch } from "./cg.ts";
import { AppError, readBytes } from "./http.ts";
import { DAY_MS } from "./parse.ts";
import { isSafeUrl, safeFetch } from "./safe-fetch.ts";

/** The hosts of the CoinGecko news images. The image route fetches no other host. */
const HOSTS = new Set(["assets.coingecko.com", "coin-images.coingecko.com"]);
const MAX_URL_LENGTH = 2048;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 5000;
const FAILED_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 300;
const MAX_STORED_BYTES = 32 * 1024 * 1024;

/**
 * The image types that the route sends, each with the first bytes of its file as lower-case hex of the first 12 bytes.
 * SVG is not one of them, because an SVG can hold script.
 */
const MAGIC: Array<[type: string, magic: RegExp]> = [
  ["image/jpeg", /^ffd8ff/],
  ["image/png", /^89504e470d0a1a0a/],
  ["image/gif", /^474946383[79]61/],
  ["image/webp", /^52494646.{8}57454250/],
];

export type NewsImage = { type: string; body: Buffer };

type Entry = { expiresAt: number; image: NewsImage } | { expiresAt: number; failure: AppError };

const store = new Map<string, Entry>();
let storedBytes = 0;

/**
 * True for the url of a CoinGecko news image: a string of at most 2048 characters that parses as an https URL on
 * `assets.coingecko.com` or `coin-images.coingecko.com`, with no port and no user name or password.
 */
export function isNewsImageUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH) return false;
  const url = URL.parse(value);
  return url !== null && url.protocol === "https:" && HOSTS.has(url.hostname) && url.port === "" && url.username === "" && url.password === "";
}

/** Page images that a news answer named, with the time each stays allowed. Only these leave the CoinGecko hosts. */
const pageImages = new Map<string, number>();
const MAX_PAGE_IMAGES = 500;
const PAGE_IMAGE_TTL_MS = 7 * 60 * 60 * 1000;
const PAGE_TIMEOUT_MS = 4000;
const MAX_HEAD_BYTES = 256 * 1024;

/**
 * Allows `/api/news-image` to serve `url`, the share image of a web news page, for 7 hours (news stay cached for 6).
 * Without it the route would fetch any url a caller sends. At most 500 urls are kept, the oldest go first.
 */
export function allowPageImage(url: string): void {
  if (!isSafeUrl(url)) return;
  pageImages.delete(url);
  pageImages.set(url, Date.now() + PAGE_IMAGE_TTL_MS);
  for (const [key] of pageImages) {
    if (pageImages.size <= MAX_PAGE_IMAGES) break;
    pageImages.delete(key);
  }
}

function isPageImage(url: unknown): url is string {
  const until = typeof url === "string" ? pageImages.get(url) : undefined;
  return until !== undefined && until > Date.now();
}

/** The text of the page up to the end of its head, at most 256 KB, so a large page is never read whole. */
async function readHead(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
    if (html.length >= MAX_HEAD_BYTES || /<\/head>/i.test(html)) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return html.slice(0, MAX_HEAD_BYTES);
}

const IMAGE_KEYS = ["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"];

/** The share image that a page head names (`og:image`, then `twitter:image`), resolved against the page url. */
export function shareImageOf(html: string, pageUrl: string): string | null {
  const found = new Map<string, string>();
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
    const key = (attr("property") ?? attr("name"))?.slice(2).find((v) => v !== undefined)?.toLowerCase();
    const content = attr("content")?.slice(2).find((v) => v !== undefined);
    if (key && content && IMAGE_KEYS.includes(key) && !found.has(key)) found.set(key, content.replace(/&amp;/g, "&").trim());
  }
  for (const key of IMAGE_KEYS) {
    const raw = found.get(key);
    if (!raw) continue;
    const url = URL.parse(raw, pageUrl);
    if (url && isSafeUrl(url.href)) return url.href;
  }
  return null;
}

/**
 * The share image of a web news page, or null when the page cannot be read in 4 seconds, is not HTML, or names no
 * usable image. It reads the page through `safeFetch` (public hosts only, no redirect) and only up to its head.
 */
export async function pageImage(pageUrl: string, doFetch: (url: string, init: { signal: AbortSignal; accept: string }) => Promise<Response> = safeFetch): Promise<string | null> {
  if (!isSafeUrl(pageUrl)) return null;
  try {
    const res = await doFetch(pageUrl, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS), accept: "text/html" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return shareImageOf(await readHead(res), pageUrl);
  } catch {
    return null;
  }
}

/** The image type of a body from its first bytes, or null when it is not a JPEG, PNG, GIF or WEBP file. */
function imageType(body: Buffer): string | null {
  const head = body.subarray(0, 12).toString("hex");
  return MAGIC.find(([, magic]) => magic.test(head))?.[0] ?? null;
}

/**
 * Fetches one image. A 404 throws NOT_FOUND. Any other failure throws UPSTREAM_ERROR with fixed text: a failed request,
 * a redirect, a timeout after 5 seconds (the body read included), another status, a body over 2 MB, or a body whose
 * first bytes are not a JPEG, PNG, GIF or WEBP file. The upstream content type is never trusted or sent on.
 */
async function fetchImage(url: string, doFetch: Fetch): Promise<NewsImage> {
  let res: Response;
  try {
    res = await doFetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  } catch {
    console.error("news-image: request failed");
    throw new AppError("UPSTREAM_ERROR", "Image request failed");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw res.status === 404 ? new AppError("NOT_FOUND", "No such image") : new AppError("UPSTREAM_ERROR", "Image request failed");
  }
  const body = await readBytes(res, MAX_IMAGE_BYTES).catch(() => {
    throw new AppError("UPSTREAM_ERROR", "Image response was too large or failed");
  });
  const type = imageType(body);
  if (!type) throw new AppError("UPSTREAM_ERROR", "Image response was not an image");
  return { type, body };
}

function sizeOf(entry: Entry): number {
  return "image" in entry ? entry.image.body.length : 0;
}

function forget(url: string): void {
  const old = store.get(url);
  if (!old) return;
  store.delete(url);
  storedBytes -= sizeOf(old);
}

/**
 * Stores an entry as the newest one, then deletes the oldest entries until the store holds at most 300 entries and
 * 32 MB of images, so random urls cannot grow the memory of the process.
 */
function remember(url: string, entry: Entry): void {
  forget(url);
  store.set(url, entry);
  storedBytes += sizeOf(entry);
  for (const [key] of store) {
    if (store.size <= MAX_ENTRIES && storedBytes <= MAX_STORED_BYTES) break;
    forget(key);
  }
}

/**
 * Returns the news image at `url`, from a store in process memory when it is there: a CoinGecko image, or the share image
 * of a web news page that `allowPageImage` allowed, which is fetched through `safeFetch`.
 * Any other url throws INVALID_INPUT before any lookup or request.
 * The store keeps an image for 24 hours and a NOT_FOUND or UPSTREAM_ERROR for 10 minutes, at most 300 entries and 32 MB,
 * and drops the least recently used entry first. A hit moves the entry to the newest place.
 * `beforeFetch` runs on a miss only, before the request. The route passes its limits there, so a hit spends no unit, and
 * a miss that a limit refuses is not stored. Two misses for one url at the same time each send a request; the limits
 * bound them.
 */
export async function getNewsImage(url: unknown, deps: { fetch?: Fetch; beforeFetch?: () => void | Promise<void> } = {}): Promise<NewsImage> {
  const fromCoinGecko = isNewsImageUrl(url);
  if (!fromCoinGecko && !isPageImage(url)) throw new AppError("INVALID_INPUT", "url must be a CoinGecko image or the image of a news page");
  const hit = store.get(url);
  if (hit && hit.expiresAt > Date.now()) {
    store.delete(url);
    store.set(url, hit);
    if ("failure" in hit) throw hit.failure;
    return hit.image;
  }
  await deps.beforeFetch?.();
  try {
    const image = await fetchImage(url, deps.fetch ?? (fromCoinGecko ? fetch : (safeFetch as Fetch)));
    remember(url, { expiresAt: Date.now() + DAY_MS, image });
    return image;
  } catch (err) {
    if (err instanceof AppError) remember(url, { expiresAt: Date.now() + FAILED_TTL_MS, failure: err });
    throw err;
  }
}

/** Test hook: empties the image store. */
export function clearNewsImages(): void {
  store.clear();
  pageImages.clear();
  storedBytes = 0;
}
