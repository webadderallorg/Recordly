import { type ReactNode, useId } from "react";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import type { ClickEffectEditableButton } from "../perButtonClickEffects";
import type { CursorClickEffectStyle } from "../types";
import styles from "./ClickEffectMouseDiagram.module.css";
import { CursorClickEffectIcon, CursorClickEffectPreview } from "./CursorAppearancePreviews";

export const CLICK_EFFECT_DIAGRAM_BUTTONS: readonly ClickEffectEditableButton[] = [
	"left",
	"middle",
	"right",
];

// Each button follows the body's outline and the curved seam below it (the seam split at x = 80).
const BUTTON_PATHS = {
	left: "M80 20C52 20 40 42 40 70V79C50 81 65 82 80 82Z",
	right: "M80 20C108 20 120 42 120 70V79C110 81 95 82 80 82Z",
} as const;

const WHEEL = { x: 75, y: 35, width: 10, height: 24, rx: 5 } as const;

/**
 * Outlines the selected button in its own effect color. A ring in the panel's
 * background color sits under the outline, so it stays visible over a fill of the
 * same color and over light or dark colors.
 */
function SelectionRing({ color, children }: { color: string; children: ReactNode }) {
	return (
		<g pointerEvents="none" fill="none">
			<g className={styles.ringHalo}>{children}</g>
			<g className={styles.ring} style={{ stroke: color }}>
				{children}
			</g>
		</g>
	);
}

/** Where each button's effect preview plays, as a share of the drawing's size. */
const EFFECT_ANCHORS: Record<ClickEffectEditableButton, { x: number; y: number }> = {
	left: { x: 62 / 160, y: 52 / 190 },
	middle: { x: 80 / 160, y: 47 / 190 },
	right: { x: 100 / 160, y: 52 / 190 },
};

/**
 * Mouse drawing that picks which button the click effect controls edit.
 * The drawing is decorative for assistive tech; the button chips below it are the accessible control.
 */
export function ClickEffectMouseDiagram({
	selected,
	onSelect,
	effects,
	labels,
	pickerLabel,
}: {
	selected: ClickEffectEditableButton;
	onSelect: (button: ClickEffectEditableButton) => void;
	effects: Record<ClickEffectEditableButton, { effect: CursorClickEffectStyle; color: string }>;
	labels: Record<ClickEffectEditableButton, string>;
	pickerLabel: string;
}) {
	const id = useId();
	const bodyGradient = `${id}-body`;
	const shineGradient = `${id}-shine`;
	const shadowGradient = `${id}-shadow`;
	const anchor = EFFECT_ANCHORS[selected];
	const selectedEffect = effects[selected];

	return (
		<div className={styles.stage}>
			<div className={styles.mouse}>
				<svg viewBox="0 0 160 190" aria-hidden="true" className={styles.drawing}>
					<defs>
						<linearGradient id={bodyGradient} x1="0" y1="0" x2="1" y2="1">
							<stop offset="0" className={styles.bodyLight} />
							<stop offset="0.55" className={styles.bodyMid} />
							<stop offset="1" className={styles.bodyDark} />
						</linearGradient>
						<linearGradient id={shineGradient} x1="0" y1="0" x2="0" y2="1">
							<stop offset="0" className={styles.shineTop} />
							<stop offset="1" className={styles.shineBottom} />
						</linearGradient>
						<radialGradient id={shadowGradient}>
							<stop offset="0" stopColor="#000" stopOpacity="0.5" />
							<stop offset="1" stopColor="#000" stopOpacity="0" />
						</radialGradient>
					</defs>
					<ellipse cx="81" cy="176" rx="46" ry="8" fill={`url(#${shadowGradient})`} />
					<path
						d="M80 20C52 20 40 42 40 70V118C40 148 58 168 80 168C102 168 120 148 120 118V70C120 42 108 20 80 20Z"
						fill={`url(#${bodyGradient})`}
						className={styles.body}
					/>
					{(["left", "right"] as const).map((button) => (
						<path
							key={button}
							d={BUTTON_PATHS[button]}
							className={styles.button}
							data-selected={selected === button}
							style={{ color: effects[button].color }}
							onClick={() => onSelect(button)}
						/>
					))}
					<path d="M80 20V82M40 79C60 83 100 83 120 79" className={styles.seam} />
					<path
						d="M54 34C62 26 72 23 80 23V40C70 40 60 44 52 52Z"
						fill={`url(#${shineGradient})`}
						pointerEvents="none"
					/>
					{selected !== "middle" && (
						<SelectionRing color={selectedEffect.color}>
							<path d={BUTTON_PATHS[selected]} />
						</SelectionRing>
					)}
					<rect
						{...WHEEL}
						className={styles.wheel}
						data-selected={selected === "middle"}
						style={{ color: effects.middle.color }}
						onClick={() => onSelect("middle")}
					/>
					{[41, 46, 51].map((y) => (
						<path key={y} d={`M77.5 ${y}H82.5`} className={styles.wheelRidge} />
					))}
					{selected === "middle" && (
						<SelectionRing color={selectedEffect.color}>
							<rect {...WHEEL} />
						</SelectionRing>
					)}
				</svg>
				{selectedEffect.effect !== "none" && (
					<div
						className={styles.effect}
						style={{ left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }}
						aria-hidden="true"
					>
						<CursorClickEffectPreview
							key={`${selected}-${selectedEffect.effect}`}
							effect={selectedEffect.effect}
							color={selectedEffect.color}
							playing
						/>
					</div>
				)}
			</div>
			<ChoiceGroup
				size="sm"
				value={selected}
				onValueChange={(value) => onSelect(value as ClickEffectEditableButton)}
				className="flex justify-center gap-1.5"
				aria-label={pickerLabel}
			>
				{CLICK_EFFECT_DIAGRAM_BUTTONS.map((button) => (
					<ChoiceItem key={button} value={button} aria-label={labels[button]}>
						<span className="flex items-center gap-1.5">
							<CursorClickEffectIcon
								effect={effects[button].effect}
								color={effects[button].color}
							/>
							{labels[button]}
						</span>
					</ChoiceItem>
				))}
			</ChoiceGroup>
		</div>
	);
}
