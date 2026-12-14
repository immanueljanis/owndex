import { BrandView } from "../../../../../components/app/brand/BrandView.tsx";
import "./brand.css";

/** The brand page at /app/b/<id>. The id is the CoinGecko RWA id. The client view loads the data. */
export default async function BrandPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BrandView key={id} id={id} />;
}
