import type { Metadata } from "next";
import { FindScreen } from "../../../../components/app/scan/FindScreen.tsx";
import "../scan.css";

export const metadata: Metadata = { title: "Find a brand · Owndex" };

/** Find a brand by name. */
export default function FindPage() {
  return <FindScreen />;
}
