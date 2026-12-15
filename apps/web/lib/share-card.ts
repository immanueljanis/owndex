import { slugOf } from "./logo.ts";
import type { Tile } from "./wall.ts";

/** One brand on the share card: the name under the logo and the slug of `/api/logo/{slug}`. It holds no amount and no address. */
export type ShareBrand = { name: string; slug: string | null };

/** The owned brands of the wall in wall order, as the share card draws them. Seen-only brands are left out. */
export function shareBrands(tiles: Tile[]): ShareBrand[] {
  return tiles.filter((t) => t.owned).map((t) => ({ name: t.label, slug: slugOf(t.name, t.symbol) }));
}

/** The line at the top of the share card. */
export function shareHeadline(count: number): string {
  return `I own a piece of ${count} ${count === 1 ? "brand" : "brands"} I use every day`;
}

const W = 1080;
const H = 1350;
const PAD = 96;
const COLS = 3;
const MAX_LOGOS = 9;
const CIRCLE = 168;
const NAME_GAP = 20;
const NAME_SIZE = 28;
const ROW_GAP = 40;
const INK = "#0B1230";
const MARK = ["M7.2 0H17.4L15 6H10.8L6 18H0Z", "M19.2 0H25.2L18 18H7.8L10.2 12H14.4Z"];

/**
 * Loads one logo through the same-origin route `/api/logo/{slug}`, never from a third-party host.
 * The SVG gets a width and a height, because some browsers do not draw an SVG without them on a canvas. Any failure gives null,
 * and the card draws the first letter instead.
 */
async function logoImage(slug: string | null): Promise<HTMLImageElement | null> {
  if (!slug) return null;
  try {
    const res = await fetch(`/api/logo/${slug}`);
    const svg = res.ok ? await res.text() : "";
    if (!svg.startsWith("<svg")) return null;
    const url = URL.createObjectURL(new Blob([svg.replace("<svg", '<svg width="96" height="96"')], { type: "image/svg+xml" }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** Splits `text` into lines no wider than `max` at the current font of `ctx`. */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  return line ? [...lines, line] : lines;
}

/** `text` cut with an ellipsis so it fits in `max` at the current font of `ctx`. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && ctx.measureText(`${chars.join("").trimEnd()}…`).width > max) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

/**
 * Draws the share card as a 1080 × 1350 PNG: the headline, up to 9 owned logos with their names, and the Owndex name with
 * `site`. With more than 9 brands, the ninth place shows how many more there are. The card shows no amount and no address.
 */
export async function drawShareCard(brands: ShareBrand[], site: string): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No 2d canvas");
  const sans = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim() || "system-ui, sans-serif";
  await Promise.all([document.fonts.load(`500 68px ${sans}`), document.fonts.load(`600 36px ${sans}`)]).catch(() => undefined);
  const more = brands.length > MAX_LOGOS ? brands.length - (MAX_LOGOS - 1) : 0;
  const shown = more ? brands.slice(0, MAX_LOGOS - 1) : brands;
  const logos = await Promise.all(shown.map((b) => logoImage(b.slug)));

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#2F6BF0");
  bg.addColorStop(1, "#0A3FC8");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = "#FFFFFF";
  ctx.textBaseline = "top";
  ctx.font = `500 68px ${sans}`;
  const lines = wrap(ctx, shareHeadline(brands.length), W - 2 * PAD);
  lines.forEach((line, i) => ctx.fillText(line, PAD, PAD + i * 80));
  const top = PAD + lines.length * 80 + 48;

  const footer = H - PAD - 36;
  const slots = shown.length + (more ? 1 : 0);
  const rows = Math.ceil(slots / COLS);
  const rowH = CIRCLE + NAME_GAP + NAME_SIZE * 1.3;
  const gridH = rows * rowH + (rows - 1) * ROW_GAP;
  const gridTop = top + Math.max(0, (footer - 48 - top - gridH) / 2);
  const cell = (W - 2 * PAD) / COLS;

  for (let i = 0; i < slots; i++) {
    const row = Math.floor(i / COLS);
    const inRow = Math.min(COLS, slots - row * COLS);
    const cx = PAD + (COLS - inRow) * (cell / 2) + (i % COLS) * cell + cell / 2;
    const cy = gridTop + row * (rowH + ROW_GAP) + CIRCLE / 2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, CIRCLE / 2, 0, Math.PI * 2);
    if (i < shown.length) {
      ctx.shadowColor = "#04185A59";
      ctx.shadowBlur = 36;
      ctx.shadowOffsetY = 14;
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
    } else {
      ctx.fillStyle = "#FFFFFF29";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#FFFFFF66";
      ctx.stroke();
    }
    ctx.restore();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (i < shown.length) {
      const logo = logos[i];
      if (logo) {
        ctx.drawImage(logo, cx - 42, cy - 42, 84, 84);
      } else {
        ctx.fillStyle = INK;
        ctx.font = `600 64px ${sans}`;
        ctx.fillText(Array.from(shown[i].name.trim())[0]?.toUpperCase() ?? "?", cx, cy + 4);
      }
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `500 ${NAME_SIZE}px ${sans}`;
      ctx.textBaseline = "top";
      ctx.fillText(fit(ctx, shown[i].name, cell - 24), cx, cy + CIRCLE / 2 + NAME_GAP);
    } else {
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `600 52px ${sans}`;
      ctx.fillText(`+${more}`, cx, cy + 3);
    }
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#FFFFFF";
  ctx.save();
  ctx.translate(PAD, footer);
  ctx.scale(2, 2);
  for (const d of MARK) ctx.fill(new Path2D(d));
  ctx.restore();
  ctx.font = `600 36px ${sans}`;
  ctx.fillText("Owndex", PAD + 50.4 + 16, footer + 19);
  ctx.textAlign = "right";
  ctx.fillStyle = "#DCE8FF";
  ctx.font = `500 30px ${sans}`;
  ctx.fillText(site, W - PAD, footer + 19);

  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No PNG"))), "image/png"));
}
