/**
 * The Owndex mark: a slanted O built from two identical pieces that lock together, one for the user and one for the company.
 * It takes the text color. `size` is the height in px. `animate` makes the pieces slide in and lock, for loading states.
 */
export function OwndexMark({ size = 18, animate = false, className }: { size?: number; animate?: boolean; className?: string }) {
  return (
    <svg
      className={[animate ? "mark-play" : "", className ?? ""].join(" ").trim() || undefined}
      width={(size * 25.2) / 18}
      height={size}
      viewBox="0 0 25.2 18"
      fill="currentColor"
      role="img"
      aria-label="Owndex"
    >
      <path className="mk-a" d="M7.2 0H17.4L15 6H10.8L6 18H0Z" />
      <path className="mk-b" d="M19.2 0H25.2L18 18H7.8L10.2 12H14.4Z" />
    </svg>
  );
}
