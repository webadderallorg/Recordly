import { type ReactNode, useEffect, useId, useRef } from "react";
import { rippleDisplacement, waterRippleWave } from "@/lib/exporter/waterRipple";
import { type CursorClickEffectOverride, normalizeCursorClickEffectStyle } from "../types";
import { drawClickEffectOnCanvas } from "../videoPlayback/cursorClickEffects";
import { clickEffectProgress } from "../videoPlayback/cursorVisualState";

export interface ClickPreviewSettings {
	settings: Pick<
		CursorClickEffectOverride,
		"effect" | "color" | "scale" | "opacity" | "durationMs"
	>;
	size: number;
}

const REPLAY_PAUSE_MS = 1000;

// Filter the live controls together so the wave crosses tile edges. The map
// contains only offsets, never captured UI or recording pixels.
function makeMap(width: number, height: number, size: number) {
	const canvas = document.createElement("canvas");
	canvas.width = Math.ceil(width / 2);
	canvas.height = Math.ceil(height / 2);
	const { width: w, height: h } = canvas;
	const ctx = canvas.getContext("2d")!;
	const image = ctx.createImageData(w, h);
	return (wave: ReturnType<typeof waterRippleWave>, x: number, y: number) => {
		for (let row = 0, i = 0; row < h; row++) {
			const dy = ((row + 0.5) * height) / h - y;
			for (let col = 0; col < w; col++) {
				const dx = ((col + 0.5) * width) / w - x;
				const shift = (rippleDisplacement(Math.sqrt(dx * dx + dy * dy), wave) * 255) / size;
				image.data[i++] = 127.5 + dx * shift;
				image.data[i++] = 127.5 + dy * shift;
				image.data[i++] = 0;
				image.data[i++] = 255;
			}
		}
		ctx.putImageData(image, 0, 0);
		return canvas.toDataURL();
	};
}

export function ClickPreview({
	children,
	preview,
}: {
	children: ReactNode;
	preview: ClickPreviewSettings;
}) {
	const id = useId();
	const panel = useRef<HTMLDivElement>(null);
	const overlay = useRef<HTMLCanvasElement>(null);
	const map = useRef<SVGFEImageElement>(null);
	const {
		settings: { color, scale, opacity, durationMs },
		size,
	} = preview;
	// Allow room for the full ripple and for burst rays at their minimum pixel size.
	const bleed = Math.max(48, Math.ceil(size * scale * 2.2));
	const range = Math.max(1, size * scale * 0.4);

	useEffect(() => {
		const root = panel.current!;
		const layer = overlay.current!;
		const ctx = layer.getContext("2d");
		if (!ctx || !opacity) return;
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
		let frame = 0;
		let replay = 0;
		let tile: HTMLElement | null = null;
		let clientX = 0,
			clientY = 0;
		function clear() {
			root.style.filter = "";
			ctx?.clearRect(0, 0, layer.width, layer.height);
		}
		function stop() {
			cancelAnimationFrame(frame);
			window.clearTimeout(replay);
			tile = null;
			clear();
		}
		function track(event: PointerEvent) {
			if (event.pointerType === "touch" || reduced.matches) return;
			clientX = event.clientX;
			clientY = event.clientY;
			const next =
				event.target instanceof Element
					? event.target.closest<HTMLElement>("[data-click-preview]")
					: null;
			if (next === tile) return;
			stop();
			if (!next || !ctx) return;
			tile = next;
			const effect = normalizeCursorClickEffectStyle(next.dataset.clickPreview);
			const { width, height } = root.getBoundingClientRect();
			const encode = effect === "water-ripple" ? makeMap(width, height, range) : null;
			if (!encode) {
				layer.width = (width + 2 * bleed) * devicePixelRatio;
				layer.height = (height + 2 * bleed) * devicePixelRatio;
				ctx.scale(devicePixelRatio, devicePixelRatio);
			}
			let start = performance.now();
			const tick = (now: number) => {
				const remaining = clickEffectProgress(effect, durationMs, Math.max(0, now - start));
				if (!remaining) {
					clear();
					replay = window.setTimeout(() => {
						start = performance.now();
						frame = requestAnimationFrame(tick);
					}, REPLAY_PAUSE_MS);
					return;
				} else {
					const rect = root.getBoundingClientRect();
					const x = clientX - rect.left,
						y = clientY - rect.top;
					if (encode) {
						map.current!.setAttribute(
							"href",
							encode(waterRippleWave(size * scale, remaining, opacity), x, y),
						);
						root.style.filter = `url("#${id}")`;
					} else {
						ctx.clearRect(0, 0, width + 2 * bleed, height + 2 * bleed);
						drawClickEffectOnCanvas(
							ctx,
							effect,
							x + bleed,
							y + bleed,
							size,
							remaining,
							scale,
							opacity,
							color,
						);
					}
				}
				frame = requestAnimationFrame(tick);
			};
			frame = requestAnimationFrame(tick);
		}
		function leave(event: PointerEvent) {
			if (!(event.relatedTarget instanceof Node && tile?.contains(event.relatedTarget)))
				stop();
		}
		root.addEventListener("pointerover", track);
		root.addEventListener("pointermove", track);
		root.addEventListener("pointerout", leave);
		root.addEventListener("pointercancel", stop);
		window.addEventListener("blur", stop);
		reduced.addEventListener("change", stop);
		return () => {
			stop();
			root.removeEventListener("pointerover", track);
			root.removeEventListener("pointermove", track);
			root.removeEventListener("pointerout", leave);
			root.removeEventListener("pointercancel", stop);
			window.removeEventListener("blur", stop);
			reduced.removeEventListener("change", stop);
		};
	}, [color, scale, opacity, durationMs, size, range, bleed, id]);

	return (
		<div className="relative">
			<svg aria-hidden="true" width="0" height="0" className="absolute">
				<filter
					id={id}
					x="0"
					y="0"
					width="100%"
					height="100%"
					colorInterpolationFilters="sRGB"
				>
					<feImage
						ref={map}
						x="0"
						y="0"
						width="100%"
						height="100%"
						preserveAspectRatio="none"
						result="wave"
					/>
					{/* Transparent pixels outside feImage would sample the row at a negative
					    offset. A neutral map also covers frames while the next PNG decodes. */}
					<feFlood floodColor="#808080" result="neutral" />
					<feComposite in="wave" in2="neutral" operator="over" result="offsets" />
					<feDisplacementMap
						scale={range}
						in="SourceGraphic"
						in2="offsets"
						xChannelSelector="R"
						yChannelSelector="G"
					/>
				</filter>
			</svg>
			<div ref={panel}>{children}</div>
			<canvas
				ref={overlay}
				className="pointer-events-none absolute max-w-none"
				style={{
					left: -bleed,
					top: -bleed,
					width: `calc(100% + ${2 * bleed}px)`,
					height: `calc(100% + ${2 * bleed}px)`,
				}}
				aria-hidden="true"
			/>
		</div>
	);
}
