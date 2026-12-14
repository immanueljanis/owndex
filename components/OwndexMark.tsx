/**
 * The Owndex mark: an "O" with one piece lifted out, for "own a piece of what you buy".
 * It sits on a rounded tile in the brand blue. `size` is the tile edge in px.
 */
export function OwndexMark({ size = 30, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="Owndex">
      <rect width="32" height="32" rx="9" fill="#0A5FE0" />
      <path d="M22.5 17A7.5 7.5 0 1 1 15 9.5" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <path d="M17.2 14.8V6.2a8.6 8.6 0 0 1 8.6 8.6z" fill="#fff" />
    </svg>
  );
}
