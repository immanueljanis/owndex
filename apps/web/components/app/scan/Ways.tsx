import Link from "next/link";
import type { ChangeEvent, ReactNode } from "react";

/**
 * A button that opens the photo picker. The file input sits inside the label and stays focusable,
 * so the keyboard works and the label shows the focus ring.
 */
export function PhotoButton({ onFile, disabled, className = "way", children }: { onFile: (file: File) => void; disabled?: boolean; className?: string; children: ReactNode }) {
  function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) onFile(file);
  }
  return (
    <label className={className} aria-disabled={disabled || undefined}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <circle cx="9" cy="10" r="1.6" />
        <path d="M21 16l-5-5-9 8" />
      </svg>
      {children}
      <input className="way-file" type="file" accept="image/*" onChange={pick} disabled={disabled} />
    </label>
  );
}

/** A link to the name search. */
export function NameLink({ href }: { href: string }) {
  return (
    <Link className="way" href={href}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7V5h16v2M9 19h6M12 5v14" />
      </svg>
      Type a name
    </Link>
  );
}
