import type { NewsRow } from "./news-view.ts";

/**
 * The news rows that the landing page shows: rows that say why the news matters come first, in their own order, then the
 * other rows, at most `max` in all. The landing shows the reason, so a row without one only fills a free place.
 */
export function topNews(rows: NewsRow[], max: number): NewsRow[] {
  return [...rows.filter((row) => row.why), ...rows.filter((row) => !row.why)].slice(0, Math.max(0, max));
}

/** The source line under one landing news row: the source, then its relative date ("3 days ago") when the row has one. */
export function sourceLine(row: NewsRow): string {
  return row.date ? `${row.source}, ${row.date.text}` : row.source;
}
