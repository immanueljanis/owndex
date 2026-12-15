import { BrandSkeleton } from "../../../../../components/app/brand/BrandSkeleton.tsx";

/** Shown at once while the brand page at /app/b/<id> loads: the same skeleton that the client view shows before its data. */
export default function Loading() {
  return <BrandSkeleton />;
}
