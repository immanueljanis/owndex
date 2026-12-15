import type { Metadata } from "next";

const TITLE = "Owndex: own what you buy";
const DESCRIPTION = "Point your camera at something you buy, see the company behind it, and own a piece of its stock from $1.";

/** Share tags for both root layouts, so a link to any page shows the same card on X, Telegram and chat apps. */
export function siteMeta(title = TITLE, description = DESCRIPTION): Metadata {
  return {
    metadataBase: new URL("https://owndex.online"),
    title,
    description,
    applicationName: "Owndex",
    openGraph: {
      type: "website",
      siteName: "Owndex",
      title,
      description,
      images: [{ url: "/og.jpg", width: 1200, height: 630, alt: "Owndex: own the brands you already buy" }],
    },
    twitter: { card: "summary_large_image", site: "@owndex", title, description, images: ["/og.jpg"] },
  };
}
