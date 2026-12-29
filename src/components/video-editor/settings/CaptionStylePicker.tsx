import { useReducedMotion } from "motion/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useScopedT } from "@/contexts/I18nContext";
import { getAssetPath, getRenderableAssetUrl } from "@/lib/assetPath";
import { getSquircleCssRadius } from "@/lib/geometry/squircle";
import { springTiming } from "@/lib/uiSpring";
import { getCaptionFontFamily } from "../captionFonts";
import { prepareCaptionLayout } from "../captionLayout";
import {
	CAPTION_STYLE_OPTIONS,
	getCaptionBackground,
	getCaptionDisplayText,
	getCaptionPreset,
	getCaptionWordColor,
	getCaptionWordEffects,
	getCaptionWordOutline,
} from "../captionPresets";
import { CAPTION_WORD_HIGHLIGHT, getCaptionPadding, getCaptionScaledRadius } from "../captionStyle";
import { type AutoCaptionStyle, DEFAULT_AUTO_CAPTION_SETTINGS } from "../types";
import styles from "./CaptionStylePicker.module.css";

const COMPACT_STYLE_COUNT = 4;

const SAMPLE = [
	{
		id: "style-preview",
		startMs: 0,
		endMs: 1900,
		text: "Make it clear",
		words: [
			{ text: "Make", startMs: 80, endMs: 440 },
			{ text: "it", startMs: 500, endMs: 800, leadingSpace: true },
			{ text: "clear", startMs: 900, endMs: 1800, leadingSpace: true },
		],
	},
];

function CaptionStylePreview({
	style,
	active,
	background,
}: {
	style: AutoCaptionStyle;
	active: boolean;
	background?: string;
}) {
	const stage = useRef<HTMLSpanElement>(null);
	const [width, setWidth] = useState(120);
	const [time, setTime] = useState(0);
	const reducedMotion = useReducedMotion();
	const playing = active && !reducedMotion;
	useEffect(() => {
		const node = stage.current;
		if (!node) return;
		const observer = new ResizeObserver(() => setWidth(node.clientWidth));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		const start = performance.now();
		setTime(0);
		const animate = (now: number) => {
			setTime((now - start) % 2200);
			frame = requestAnimationFrame(animate);
		};
		frame = requestAnimationFrame(animate);
		return () => cancelAnimationFrame(frame);
	}, [playing]);
	const preset = getCaptionPreset(style);
	const fontSize = Math.max(
		8,
		Math.min(preset.uppercase ? 10.5 : 13, width * (preset.uppercase ? 0.08 : 0.1)),
	);
	const fontFamily = getCaptionFontFamily({ style, fontFamily: "" });
	const settings = useMemo(
		() => ({ ...DEFAULT_AUTO_CAPTION_SETTINGS, ...preset.settings, style }),
		[preset, style],
	);
	const sample = useMemo(() => {
		const context = document.createElement("canvas").getContext("2d")!;
		context.font = `${preset.fontWeight} ${fontSize}px ${fontFamily}`;
		return prepareCaptionLayout({
			cues: SAMPLE,
			settings,
			maxWidthPx: Math.max(1, width - 20),
			measureText: (text) => context.measureText(text).width,
		});
	}, [fontFamily, fontSize, preset.fontWeight, settings, width]);
	const layout = sample(playing ? time : 1500);
	const padding = getCaptionPadding(fontSize, style);
	return (
		<span
			ref={stage}
			className={styles.stage}
			aria-hidden="true"
			style={{ backgroundImage: background ? `url("${background}")` : undefined }}
			data-caption-style-preview={style}
			data-preview-playing={playing || undefined}
		>
			{layout && (
				<span
					className={styles.sample}
					style={{
						fontFamily,
						fontSize,
						fontWeight: preset.fontWeight,
						fontStyle: preset.italic ? "italic" : undefined,
						width: layout.visibleLines[0].width + padding.x * 2,
						padding: `${padding.y}px ${padding.x}px`,
						background: getCaptionBackground(settings),
						color: settings.textColor,
						borderRadius: getSquircleCssRadius(
							getCaptionScaledRadius(settings.boxRadius, fontSize),
						),
						boxShadow: preset.borderEm
							? `inset 0 0 0 ${preset.borderEm}em rgba(0, 0, 0, 0.12)`
							: undefined,
					}}
				>
					{layout.visibleLines[0].words.map((word) => {
						const isActive = word.state === "active";
						const isInactive = word.state === "upcoming";
						const color = getCaptionWordColor(settings, {
							isHighlighted: isActive,
							isInactive,
						});
						const outline = getCaptionWordOutline(settings, {
							isHighlighted: isActive,
						});
						const effects = getCaptionWordEffects(style, isActive);
						const outlineShadow = outline
							? `0 0 ${outline}em #000, ${outline}em ${outline}em 0 #000, -${outline}em -${outline}em 0 #000, ${outline}em -${outline}em 0 #000, -${outline}em ${outline}em 0 #000`
							: undefined;
						const combinedShadow =
							effects.textShadow && outlineShadow
								? `${effects.textShadow}, ${outlineShadow}`
								: (effects.textShadow ?? outlineShadow);
						return (
							<span key={word.index}>
								{word.leadingSpace ? " " : ""}
								<span
									data-caption-preview-word=""
									style={{
										display: "inline-block",
										position: "relative",
										color,
										transform: effects.transform,
										backgroundColor:
											isActive && preset.highlightFill
												? preset.highlightFill
												: undefined,
										borderRadius:
											isActive && preset.highlightFill
												? `${CAPTION_WORD_HIGHLIGHT.radiusEm}em`
												: undefined,
										padding:
											isActive && preset.highlightFill
												? `${CAPTION_WORD_HIGHLIGHT.paddingYEm}em ${CAPTION_WORD_HIGHLIGHT.paddingXEm}em`
												: undefined,
										borderBottom: effects.underlineColor
											? `2px solid ${effects.underlineColor}`
											: undefined,
										textShadow: combinedShadow,
										opacity: word.revealProgress,
										filter: `blur(${(1 - (word.revealProgress ?? 1)) * fontSize * 0.18}px)`,
									}}
								>
									{getCaptionDisplayText(word.text, style)}
								</span>
							</span>
						);
					})}
				</span>
			)}
		</span>
	);
}

export function CaptionStylePicker({
	value,
	onChange,
}: {
	value: AutoCaptionStyle | undefined;
	onChange: (style: AutoCaptionStyle) => void;
}) {
	const te = useScopedT("editing");
	const optionsId = useId();
	const optionsRef = useRef<HTMLDivElement>(null);
	const startHeight = useRef<number | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [hovered, setHovered] = useState<AutoCaptionStyle | null>(null);
	const [focused, setFocused] = useState<AutoCaptionStyle | null>(null);
	const [background, setBackground] = useState<string>();
	useLayoutEffect(() => {
		const list = optionsRef.current;
		const from = startHeight.current;
		startHeight.current = null;
		if (!list) return;
		if (!expanded) list.scrollTop = 0;
		if (from === null) return;
		const to = list.getBoundingClientRect().height;
		if (from === to) return;
		const animation = list.animate(
			[{ height: `${from}px` }, { height: `${to}px` }],
			springTiming,
		);
		return () => animation.cancel();
	}, [expanded]);
	useEffect(() => {
		let active = true;
		void getAssetPath("wallpapers/macos-hello-black.jpg")
			.then(getRenderableAssetUrl)
			.then((url) => {
				if (active) setBackground(url);
			})
			.catch((error: unknown) =>
				console.warn("Caption preview background unavailable", error),
			);
		return () => {
			active = false;
		};
	}, []);
	const selected = getCaptionPreset(value);
	const compact = CAPTION_STYLE_OPTIONS.slice(0, COMPACT_STYLE_COUNT);
	if (!compact.includes(selected)) compact[COMPACT_STYLE_COUNT - 1] = selected;
	const options = expanded ? CAPTION_STYLE_OPTIONS : compact;
	return (
		<div className={styles.picker}>
			<div
				id={optionsId}
				ref={optionsRef}
				role="group"
				aria-label={te("captionStyle", "Caption style")}
				className={styles.options}
			>
				{options.map((preset) => {
					const label =
						preset.id === "serif"
							? te("captionStyleClassic", "Classic")
							: preset.id === "reveal"
								? te("captionStyleReveal", "Reveal")
								: preset.label;
					return (
						<Button
							key={preset.id}
							type="button"
							variant="outline"
							aria-label={label}
							aria-pressed={selected.id === preset.id}
							data-selected={selected.id === preset.id}
							className={styles.card}
							onClick={() => onChange(preset.id)}
							onMouseEnter={() => setHovered(preset.id)}
							onMouseLeave={() => setHovered(null)}
							onFocus={(event) => {
								if (event.currentTarget.matches(":focus-visible"))
									setFocused(preset.id);
							}}
							onBlur={() => setFocused(null)}
						>
							<CaptionStylePreview
								style={preset.id}
								active={(hovered ?? focused) === preset.id}
								background={background}
							/>
							<span className={styles.label}>{label}</span>
						</Button>
					);
				})}
			</div>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				aria-expanded={expanded}
				aria-controls={optionsId}
				className="mt-1 h-7 w-full text-xs text-foreground/75"
				onPress={(event) => {
					const pointer = ["mouse", "touch", "pen"].includes(event.pointerType);
					// Read the visible height before any previous transition is cancelled.
					startHeight.current =
						pointer && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
							? (optionsRef.current?.getBoundingClientRect().height ?? null)
							: null;
					setHovered(null);
					setFocused(null);
					setExpanded((previous) => !previous);
				}}
			>
				{expanded
					? te("captionStyleShowFewer", "Show fewer styles")
					: te("captionStyleSeeMore", "See more styles")}
			</Button>
		</div>
	);
}
