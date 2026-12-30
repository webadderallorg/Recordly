import { useLayoutEffect, useRef } from "react";
import { BluetoothKeys } from "@/components/ui/bluetooth-key";
import { drawSquircleOnCanvas } from "@/lib/geometry/squircle";
import { CAPTION_FONT_WEIGHT, getCaptionPadding, getCaptionScaledRadius } from "../captionStyle";
import { type AnnotationRegion, getDefaultCaptionFontFamily } from "../types";
import { drawKeyboard } from "./keyboardCaps";
import { shortcutKeys } from "./shortcuts";

const sprites = new Map<string, Promise<HTMLImageElement>>();
async function raisedSprite(labels: string[]) {
	const { renderToStaticMarkup } = await import("react-dom/server");
	const svg = renderToStaticMarkup(<BluetoothKeys labels={labels} />);
	const image = new Image();
	image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
	await image.decode();
	return image;
}

// Flat keycaps adapted from Abhishek Das's Recordly #980.
export async function drawShortcut(
	ctx: CanvasRenderingContext2D,
	annotation: Pick<AnnotationRegion, "content" | "shortcutStyle">,
	x: number,
	y: number,
	width: number,
	height: number,
) {
	const keys = shortcutKeys(annotation.content);
	if (!keys.length || width <= 0 || height <= 0) return;
	if ((annotation.shortcutStyle ?? "keyboard") === "keyboard")
		return drawKeyboard(ctx, keys, x, y, width, height);
	if (annotation.shortcutStyle === "raised") {
		const id = JSON.stringify(keys);
		let sprite = sprites.get(id);
		if (!sprite) {
			if (sprites.size >= 64) sprites.delete(sprites.keys().next().value!);
			sprite = raisedSprite(keys).catch((error) => {
				sprites.delete(id);
				throw error;
			});
			sprites.set(id, sprite);
		}
		const image = await sprite;
		const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
		ctx.drawImage(
			image,
			x + (width - image.naturalWidth * scale) / 2,
			y + (height - image.naturalHeight * scale) / 2,
			image.naturalWidth * scale,
			image.naturalHeight * scale,
		);
		return;
	}
	const fontSize = 30;
	const pad = getCaptionPadding(fontSize);
	const h = fontSize + 2 * pad.y,
		gap = fontSize * 0.22,
		radius = getCaptionScaledRadius(17.5, fontSize);
	ctx.save();
	ctx.font = CAPTION_FONT_WEIGHT + " " + fontSize + "px " + getDefaultCaptionFontFamily();
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	const widths = keys.map((key) => Math.max(h, ctx.measureText(key).width + 2 * pad.x));
	const total = widths.reduce((a, b) => a + b, 0) + gap * (keys.length - 1);
	const scale = Math.min(width / total, height / h);
	ctx.translate(x + (width - total * scale) / 2, y + (height - h * scale) / 2);
	ctx.scale(scale, scale);
	for (const [i, key] of keys.entries()) {
		const w = widths[i];
		ctx.fillStyle = "rgba(0,0,0,0.9)";
		drawSquircleOnCanvas(ctx, { x: 0, y: 0, width: w, height: h, radius });
		ctx.fill();
		ctx.fillStyle = "#fff";
		ctx.fillText(key, w / 2, h / 2);
		ctx.translate(w + gap, 0);
	}
	ctx.restore();
}
export function ShortcutCaps({
	content,
	shortcutStyle,
}: Pick<AnnotationRegion, "content" | "shortcutStyle">) {
	if (shortcutStyle === "raised") return <BluetoothKeys labels={shortcutKeys(content)} />;
	return <CanvasKeys content={content} shortcutStyle={shortcutStyle} />;
}
function CanvasKeys({
	content,
	shortcutStyle,
}: Pick<AnnotationRegion, "content" | "shortcutStyle">) {
	const ref = useRef<HTMLCanvasElement>(null);
	useLayoutEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		const draw = () => {
			const scale = window.devicePixelRatio || 1;
			canvas.width = Math.ceil(canvas.clientWidth * scale);
			canvas.height = Math.ceil(canvas.clientHeight * scale);
			const ctx = canvas.getContext("2d");
			if (ctx)
				void drawShortcut(
					ctx,
					{ content, shortcutStyle },
					0,
					0,
					canvas.width,
					canvas.height,
				);
		};
		draw();
		// Canvas text doesn't repaint automatically when the bundled face finishes loading.
		let active = true;
		if (shortcutStyle !== "flat" && document.fonts.status === "loading") {
			void document.fonts.ready.then(() => {
				if (active) draw();
			});
		}
		const observer = new ResizeObserver(draw);
		observer.observe(canvas);
		return () => {
			active = false;
			observer.disconnect();
		};
	}, [content, shortcutStyle]);
	return (
		<canvas ref={ref} aria-label={content} className="block size-full pointer-events-none" />
	);
}
