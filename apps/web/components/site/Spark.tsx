import { sparkPath } from "@owndex/core/landing-view.ts";

type Props = { values: number[]; width: number; height: number; color: string; id: string; className?: string; strokeWidth?: number };

/** A line chart of a series with a soft area under it. It draws nothing for a series that is too short. */
export function Spark({ values, width, height, color, id, className, strokeWidth = 2 }: Props) {
  const path = sparkPath(values, width, height);
  if (!path) return null;
  return (
    <svg className={className} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".2" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path.area} fill={`url(#${id})`} />
      <path d={path.line} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
