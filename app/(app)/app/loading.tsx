import { OwndexMark } from "../../../components/OwndexMark.tsx";

/** Shown while a screen under /app loads: the two pieces of the mark slide in and lock. */
export default function Loading() {
  return (
    <div className="page-load" role="status" aria-label="Loading">
      <OwndexMark size={40} animate />
    </div>
  );
}
