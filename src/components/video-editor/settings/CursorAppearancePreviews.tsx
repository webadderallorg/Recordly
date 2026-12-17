import { Label } from "@heroui/react";
import { type ReactNode, useEffect, useState } from "react";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { cn } from "@/lib/utils";
import {
	type ClickPulseStyle,
	type CursorClickEffectStyle,
	type CursorStyle,
	DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
	isClickPulse,
} from "../types";
import { clickPulse } from "../videoPlayback/clickPulse";
import type { CursorStylePreviewAsset } from "../videoPlayback/cursorRenderer";
import { getCursorStyleSizeMultiplier } from "../videoPlayback/uploadedCursorAssets";
import { ClickPreview, type ClickPreviewSettings } from "./ClickPreview";
import styles from "./CursorAppearancePreviews.module.css";

const BUILTIN_CURSOR_PREVIEW_SIZE = 28;
const BUILTIN_CURSOR_PREVIEW_FRAME_SIZE = 48;

const CURSOR_CLICK_EFFECT_OPTIONS: Array<{
	id: CursorClickEffectStyle;
	label: string;
	description: string;
}> = [
	{
		id: "ripple",
		label: "Ripple",
		description: "A solid dot opens into a thinning ring and fades away.",
	},
	{
		id: "water-ripple",
		label: "Water ripple",
		description: "A wave spreads from each click, bending the image as it passes.",
	},
	{
		id: "burst",
		label: "Burst",
		description: "Short rays pop outward around the click point.",
	},
];

function PulsePreview({ effect, playing }: { effect: ClickPulseStyle; playing: boolean }) {
	const still = 0.66;
	const [remaining, setRemaining] = useState(still);
	useEffect(() => {
		if (!playing) return;
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
		let frame = 0;
		let start = 0;
		function tick(now: number) {
			setRemaining(Math.max(0, 1 - (Math.max(0, now - start) % 1100) / 680));
			frame = requestAnimationFrame(tick);
		}
		function syncMotion() {
			cancelAnimationFrame(frame);
			if (reduced.matches) {
				setRemaining(still);
				return;
			}
			start = performance.now();
			frame = requestAnimationFrame(tick);
		}
		syncMotion();
		reduced.addEventListener("change", syncMotion);
		return () => {
			cancelAnimationFrame(frame);
			reduced.removeEventListener("change", syncMotion);
		};
	}, [playing]);
	return (
		<svg viewBox="-2.2 -2.2 4.4 4.4" className="size-full" aria-hidden="true">
			{clickPulse(effect, playing ? remaining : still).map((mark, index) => (
				<circle
					key={index}
					cx={mark.x}
					cy={mark.y}
					r={mark.radius}
					fill={mark.width ? "none" : "currentColor"}
					stroke={mark.width ? "currentColor" : "none"}
					strokeWidth={mark.width}
					opacity={mark.alpha}
				/>
			))}
		</svg>
	);
}

export function CursorClickEffectPreview({
	effect,
	color = DEFAULT_CURSOR_CLICK_EFFECT_COLOR,
	playing = false,
}: {
	effect: CursorClickEffectStyle;
	color?: string;
	/** Loop the click animation instead of playing it only on hover. */
	playing?: boolean;
}) {
	return (
		<div
			className={cn(
				"relative flex items-center justify-center",
				!isClickPulse(effect) && styles.effectPreview,
				effect === "water-ripple" && styles.waterPreview,
				playing && !isClickPulse(effect) && styles.effectPreviewPlaying,
			)}
			style={{
				color,
				width: `${BUILTIN_CURSOR_PREVIEW_FRAME_SIZE}px`,
				height: `${BUILTIN_CURSOR_PREVIEW_FRAME_SIZE}px`,
			}}
		>
			{effect === "burst" ? (
				<svg className="absolute h-12 w-12" viewBox="0 0 48 48" aria-hidden="true">
					<g fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
						{Array.from({ length: 10 }, (_, index) => (
							<path
								key={index}
								d="M24 10V15"
								transform={`rotate(${index * 36} 24 24)`}
							/>
						))}
					</g>
				</svg>
			) : null}
			{isClickPulse(effect) && <PulsePreview effect={effect} playing={playing} />}
			{effect === "water-ripple" ? (
				<svg viewBox="0 0 48 48" aria-hidden="true" className="size-full">
					<g fill="none" stroke="currentColor" strokeWidth="1.9">
						{[19, 13, 7].map((radius, index) => (
							<ellipse
								key={radius}
								className={styles.wave}
								cx="23"
								cy="22"
								rx={radius}
								ry={radius * 0.62}
								opacity={0.5 + index * 0.23}
								style={{ animationDelay: `${index * 160}ms` }}
							/>
						))}
					</g>
					<path
						d="M22 20 36 31 30 32 33 39 29 41 26 34 21 38Z"
						fill="var(--foreground)"
						stroke="var(--background)"
						strokeWidth="1.6"
						strokeLinejoin="round"
					/>
				</svg>
			) : null}
			{effect === "spotlight" ? (
				<svg className="absolute h-12 w-12" viewBox="0 0 48 48" aria-hidden="true">
					<g fill="none" stroke="currentColor">
						<circle cx="24" cy="24" r="13.5" strokeWidth="1.5" opacity="0.3" />
						<circle cx="24" cy="24" r="9.75" strokeWidth="1.7" opacity="0.56" />
					</g>
				</svg>
			) : null}
			{effect === "echo" ? (
				<svg className="absolute h-12 w-12" viewBox="0 0 48 48" aria-hidden="true">
					<g fill="none" stroke="currentColor">
						<circle cx="24" cy="24" r="9" strokeWidth="1.8" opacity="0.72" />
						<circle cx="24" cy="24" r="14.5" strokeWidth="1.5" opacity="0.4" />
						<circle
							cx="24"
							cy="24"
							r="4.25"
							fill="currentColor"
							opacity="0.22"
							stroke="none"
						/>
					</g>
				</svg>
			) : null}
		</div>
	);
}

/** An effect's card drawing at chip size, in the effect's color. */
export function CursorClickEffectIcon({
	effect,
	color,
}: {
	effect: CursorClickEffectStyle;
	color: string;
}) {
	return (
		<span aria-hidden="true" className={styles.effectIcon}>
			{effect === "none" ? (
				<svg viewBox="0 0 48 48" className={styles.effectIconNone}>
					<circle
						cx="24"
						cy="24"
						r="14"
						fill="none"
						stroke="currentColor"
						strokeWidth="4"
						strokeDasharray="6 6"
					/>
				</svg>
			) : (
				<span className={styles.effectIconScale}>
					<CursorClickEffectPreview effect={effect} color={color} />
				</span>
			)}
		</span>
	);
}

export function CursorClickEffectCards({
	preview,
	title,
	onApply,
	tSettings,
	children,
}: {
	title: string;
	preview: ClickPreviewSettings;
	onApply: (effectId: CursorClickEffectStyle) => void;
	tSettings: (key: string, fallback?: string) => string;
	/** Controls shown between the title and the effect choices. */
	children?: ReactNode;
}) {
	const activeEffectId = preview.settings.effect;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between">
				<Label>{title}</Label>
				{activeEffectId === "none" && (
					<span className="text-xs text-muted-foreground">
						{tSettings("effects.cursorClickEffects.none.label", "Off")}
					</span>
				)}
			</div>
			{children}
			<ClickPreview preview={preview}>
				<ChoiceGroup
					type="single"
					allowDeselect
					value={activeEffectId === "none" ? "" : activeEffectId}
					onValueChange={(value) => {
						onApply((value || "none") as CursorClickEffectStyle);
					}}
					className="grid grid-cols-3 gap-1"
					aria-label={title}
				>
					{CURSOR_CLICK_EFFECT_OPTIONS.map((effect) => {
						const label = tSettings(
							`effects.cursorClickEffects.${effect.id}.label`,
							effect.label,
						);
						const description = tSettings(
							`effects.cursorClickEffects.${effect.id}.description`,
							effect.description,
						);

						return (
							<ChoiceItem
								key={effect.id}
								data-click-preview={effect.id}
								value={effect.id}
								aria-label={label}
								aria-description={description}
								className="h-auto min-w-0 px-1 py-2 text-center text-xs"
							>
								<span className="whitespace-normal [overflow-wrap:anywhere]">
									{label}
								</span>
							</ChoiceItem>
						);
					})}
				</ChoiceGroup>
			</ClickPreview>
		</div>
	);
}

export function CursorStylePreview({
	style,
	previewUrls,
	frameSize = BUILTIN_CURSOR_PREVIEW_FRAME_SIZE,
	previewSize = BUILTIN_CURSOR_PREVIEW_SIZE,
}: {
	style: CursorStyle;
	previewUrls: Partial<Record<string, CursorStylePreviewAsset>>;
	frameSize?: number;
	previewSize?: number;
}) {
	return (
		<div
			className="flex items-center justify-center"
			style={{ width: frameSize, height: frameSize }}
		>
			{(["arrow", "pointer"] as const).map((kind) => {
				const asset =
					previewUrls[kind === "arrow" ? style : `${style}:pointer`] ??
					previewUrls[style];
				if (!asset) return null;
				const size = previewSize * getCursorStyleSizeMultiplier(style);
				return (
					<img
						key={kind}
						src={asset.url}
						alt=""
						draggable={false}
						className={cn(
							"max-w-none",
							kind === "arrow"
								? "group-hover:hidden group-focus-visible:hidden"
								: "hidden group-hover:block group-focus-visible:block",
						)}
						style={{
							height: size,
							width: "auto",
							transform: `translate(${asset.offsetX * size}px, ${asset.offsetY * size}px)`,
							imageRendering: style === "pixel-hand" ? "pixelated" : "auto",
						}}
					/>
				);
			})}
		</div>
	);
}
