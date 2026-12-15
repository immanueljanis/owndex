import type { CSSProperties } from "react";

const API_PAGE = "https://www.coingecko.com/en/api?utm_source=owndex&utm_medium=referral";

const ROW: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "0.35em", color: "inherit", textDecoration: "none" };

const MARK: CSSProperties = { width: "1.25em", height: "1.25em", flex: "none" };

/**
 * The CoinGecko attribution: the official CoinGecko symbol from the CoinGecko brand kit (`public/coingecko.svg`, unchanged),
 * one text line high, then "Data by CoinGecko API". With `link` it is a link to the CoinGecko API page, as the CoinGecko
 * attribution guide asks. A card that is itself a button or a link uses it without `link`, because a link cannot sit inside
 * another control.
 */
export function CoinGeckoCredit({ link = false }: { link?: boolean }) {
  const content = (
    <>
      <img src="/coingecko.svg" alt="" width={12} height={12} style={MARK} />
      Data by CoinGecko API
    </>
  );
  return link ? (
    <a href={API_PAGE} target="_blank" rel="noopener noreferrer" style={ROW}>
      {content}
    </a>
  ) : (
    <span style={ROW}>{content}</span>
  );
}
