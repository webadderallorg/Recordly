import { useId } from "react";
import { getFrameStyleRings } from "@/components/video-editor/frameStyle";
import type { FrameStyle } from "@/components/video-editor/types";

const RING_SCALE = 1.6;
const VIDEO_X = 20;
const VIDEO_Y = 14;
const VIDEO_RADIUS = 4;

function roundedRectPath(x: number, y: number, size: number, radius: number) {
	const r = Math.min(radius, size / 2);
	const far = x + size;
	return `M${x + r} ${y}H${far - r}A${r} ${r} 0 0 1 ${far} ${y + r}V${y + size - r}A${r} ${r} 0 0 1 ${far - r} ${y + size}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + size - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
}

export function FrameStylePreview({ style }: { style: FrameStyle }) {
	const id = useId();
	return (
		<svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden="true">
			<defs>
				<linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stopColor="#64748b" />
					<stop offset="1" stopColor="#475569" />
				</linearGradient>
				<clipPath id={`${id}-clip`}>
					<rect width="64" height="48" rx="8" />
				</clipPath>
			</defs>
			<rect width="64" height="48" rx="8" fill={`url(#${id}-bg)`} />
			<g clipPath={`url(#${id}-clip)`}>
				{getFrameStyleRings(style).map((ring, index) => {
					const inner = ring.offset * RING_SCALE;
					const outer = inner + ring.width * RING_SCALE;
					const size = 80;
					const path =
						roundedRectPath(
							VIDEO_X - outer,
							VIDEO_Y - outer,
							size + outer,
							VIDEO_RADIUS + outer,
						) +
						roundedRectPath(
							VIDEO_X - inner,
							VIDEO_Y - inner,
							size + inner,
							VIDEO_RADIUS + inner,
						);
					return (
						<path
							key={`${ring.offset}-${index}`}
							d={path}
							fill={`#${ring.color.toString(16).padStart(6, "0")}`}
							fillOpacity={ring.alpha}
							fillRule="evenodd"
						/>
					);
				})}
				<path d={roundedRectPath(VIDEO_X, VIDEO_Y, 80, VIDEO_RADIUS)} fill="#f8fafc" />
			</g>
		</svg>
	);
}
