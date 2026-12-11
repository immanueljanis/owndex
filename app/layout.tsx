import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "Owndex",
  description: "Own the brands you use.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
