import { drawSquircleOnCanvas } from "@/lib/geometry/squircle";
import {
	type CaptionRgb,
	compositeCaptionColor,
	parseCaptionColor,
	readableCaptionColor,
} from "./captionContrast";
import { CAPTION_FONT_WEIGHT, CAPTION_WORD_HIGHLIGHT } from "./captionStyle";
import type { AutoCaptionSettings, AutoCaptionStyle } from "./types";

export interface CaptionWordShadow {
	color: string;
	blurEm: number;
	offsetXEm?: number;
	offsetYEm?: number;
}

interface CaptionPreset {
	id: AutoCaptionStyle;
	label: string;
	fontWeight: number;
	italic?: boolean;
	uppercase?: boolean;
	revealWords?: boolean;
	fontFamily?: string;
	borderEm?: number;
	highlightFill: string | null;
	highlightTextColor?: string;
	outlineEm: number;
	activeScale?: number;
	activeTiltDeg?: number;
	glowColor?: string;
	underlineColor?: string;
	shadowEm?: CaptionWordShadow;
	backgroundRgb?: string;
	settings: Pick<
		AutoCaptionSettings,
		"textColor" | "inactiveTextColor" | "backgroundOpacity" | "boxRadius" | "animationStyle"
	>;
}

/** Shared by DOM preview, canvas export, and the style picker. No font downloads. */
export const CAPTION_PRESETS: readonly CaptionPreset[] = [
	{
		id: "classic",
		label: "Classic Pill",
		fontWeight: CAPTION_FONT_WEIGHT,
		highlightFill: CAPTION_WORD_HIGHLIGHT.fill,
		outlineEm: 0,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E5E7EB",
			backgroundOpacity: 0.7,
			boxRadius: 40,
			animationStyle: "fade",
		},
	},
	{
		id: "reveal",
		label: "Reveal",
		fontWeight: 400,
		revealWords: true,
		highlightFill: null,
		outlineEm: 0,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 1,
			boxRadius: 8,
			animationStyle: "none",
		},
	},
	{
		// A distinct ID preserves the former Classic rendering in saved projects.
		id: "serif",
		label: "Classic",
		fontWeight: 400,
		revealWords: true,
		fontFamily: '"Times New Roman", Times, serif',
		borderEm: 0.1,
		highlightFill: null,
		outlineEm: 0,
		backgroundRgb: "255, 255, 255",
		settings: {
			textColor: "#181818",
			inactiveTextColor: "#181818",
			backgroundOpacity: 1,
			boxRadius: 8,
			animationStyle: "none",
		},
	},
	{
		id: "tiktok",
		label: "TikTok",
		fontWeight: 800,
		uppercase: true,
		highlightFill: "#FFE600",
		highlightTextColor: "#161616",
		outlineEm: 0.14,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0.78,
			boxRadius: 12,
			animationStyle: "none",
		},
	},
	{
		id: "karaoke",
		label: "Karaoke",
		fontWeight: 700,
		highlightFill: "#B9FF43",
		highlightTextColor: "#142000",
		outlineEm: 0,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0.7,
			boxRadius: 12,
			animationStyle: "pop",
		},
	},
	{
		id: "minimal",
		label: "Minimal",
		fontWeight: 500,
		highlightFill: null,
		outlineEm: 0.1,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "neon",
		label: "Neon",
		fontWeight: 700,
		highlightFill: "#55206F",
		outlineEm: 0,
		settings: {
			textColor: "#65FFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0.7,
			boxRadius: 12,
			animationStyle: "rise",
		},
	},
	{
		id: "paper",
		label: "Paper",
		fontWeight: 600,
		highlightFill: "#FFE59A",
		outlineEm: 0,
		backgroundRgb: "255, 251, 235",
		settings: {
			textColor: "#1F2937",
			inactiveTextColor: "#4B5563",
			backgroundOpacity: 0.94,
			boxRadius: 12,
			animationStyle: "fade",
		},
	},
	{
		id: "hormozi",
		label: "Hormozi",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Montserrat", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FFE600",
		outlineEm: 0.16,
		activeScale: 1.14,
		shadowEm: { color: "rgba(0, 0, 0, 0.75)", blurEm: 0.14, offsetYEm: 0.06 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "beast",
		label: "Beast 3D",
		fontWeight: 900,
		italic: true,
		uppercase: true,
		fontFamily: '"Komika Axis", "Arial Black", "Montserrat", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FFFF00",
		outlineEm: 0.18,
		activeScale: 1.16,
		activeTiltDeg: -3,
		shadowEm: { color: "#000000", blurEm: 0, offsetXEm: 0.08, offsetYEm: 0.08 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "hustle",
		label: "Hustle",
		fontWeight: 900,
		italic: true,
		uppercase: true,
		fontFamily: '"Montserrat", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#22FF88",
		outlineEm: 0.16,
		activeScale: 1.12,
		shadowEm: { color: "rgba(0, 0, 0, 0.65)", blurEm: 0.1, offsetYEm: 0.05 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#D1D5DB",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "aliAbdaal",
		label: "Ali Abdaal",
		fontWeight: 700,
		fontFamily: '"Inter", "SF Pro Display", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FDE047",
		outlineEm: 0.08,
		activeScale: 1.06,
		shadowEm: { color: "rgba(0, 0, 0, 0.65)", blurEm: 0.28, offsetYEm: 0.04 },
		settings: {
			textColor: "#F8FAFC",
			inactiveTextColor: "#CBD5E1",
			backgroundOpacity: 0,
			boxRadius: 8,
			animationStyle: "fade",
		},
	},
	{
		id: "imanLuxury",
		label: "Iman Luxury",
		fontWeight: 700,
		italic: true,
		fontFamily: '"Playfair Display", Georgia, serif',
		highlightFill: null,
		highlightTextColor: "#E5B869",
		outlineEm: 0.09,
		activeScale: 1.07,
		shadowEm: { color: "rgba(0, 0, 0, 0.65)", blurEm: 0.25, offsetYEm: 0.04 },
		settings: {
			textColor: "#FBF7F0",
			inactiveTextColor: "#E7E0D6",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "crimsonPop",
		label: "Crimson Pop",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Montserrat", "Arial Black", sans-serif',
		highlightFill: "#E11D48",
		highlightTextColor: "#FFFFFF",
		outlineEm: 0.14,
		activeScale: 1.1,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 14,
			animationStyle: "pop",
		},
	},
	{
		id: "box",
		label: "Purple Box",
		fontWeight: 800,
		uppercase: true,
		fontFamily: '"Archivo Black", "Montserrat", sans-serif',
		highlightFill: "#7C3AED",
		highlightTextColor: "#FFFFFF",
		outlineEm: 0.12,
		activeScale: 1.08,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 16,
			animationStyle: "pop",
		},
	},
	{
		id: "yellowBox",
		label: "Yellow Pill",
		fontWeight: 800,
		highlightFill: "#FACC15",
		highlightTextColor: "#111111",
		outlineEm: 0.14,
		activeScale: 1.08,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 16,
			animationStyle: "none",
		},
	},
	{
		id: "karaokeBlue",
		label: "Karaoke Sky",
		fontWeight: 800,
		uppercase: true,
		fontFamily: '"Montserrat", sans-serif',
		highlightFill: null,
		highlightTextColor: "#38BDF8",
		outlineEm: 0.14,
		activeScale: 1.1,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E2E8F0",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "neonTube",
		label: "Neon Tube",
		fontWeight: 800,
		uppercase: true,
		fontFamily: '"Bebas Neue", "Montserrat", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FF2BD6",
		outlineEm: 0.08,
		activeScale: 1.1,
		glowColor: "#FF2BD6",
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E2E8F0",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "cyber",
		label: "Cyberpunk",
		fontWeight: 800,
		uppercase: true,
		fontFamily: '"Orbitron", "Montserrat", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FF007F",
		outlineEm: 0.1,
		activeScale: 1.1,
		glowColor: "#00F0FF",
		settings: {
			textColor: "#00F0FF",
			inactiveTextColor: "#A5F3FC",
			backgroundOpacity: 0.45,
			boxRadius: 10,
			animationStyle: "pop",
		},
	},
	{
		id: "podcast",
		label: "Podcast",
		fontWeight: 700,
		fontFamily: '"Poppins", "Inter", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FB923C",
		outlineEm: 0,
		underlineColor: "#FB923C",
		backgroundRgb: "11, 11, 18",
		settings: {
			textColor: "#F5F5F4",
			inactiveTextColor: "#D6D3D1",
			backgroundOpacity: 0.85,
			boxRadius: 16,
			animationStyle: "rise",
		},
	},
	{
		id: "vox",
		label: "Vox Explainer",
		fontWeight: 800,
		uppercase: true,
		highlightFill: null,
		highlightTextColor: "#FFE600",
		outlineEm: 0.14,
		activeScale: 1.08,
		underlineColor: "#FFE600",
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "sunset",
		label: "Sunset Glow",
		fontWeight: 800,
		highlightFill: null,
		highlightTextColor: "#FB7185",
		outlineEm: 0.1,
		activeScale: 1.1,
		glowColor: "#F97316",
		settings: {
			textColor: "#FFF7ED",
			inactiveTextColor: "#FED7AA",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "rise",
		},
	},
	{
		id: "aurora",
		label: "Aurora",
		fontWeight: 700,
		highlightFill: null,
		highlightTextColor: "#34D399",
		outlineEm: 0.1,
		activeScale: 1.08,
		glowColor: "#10B981",
		settings: {
			textColor: "#F0FDF4",
			inactiveTextColor: "#BBF7D0",
			backgroundOpacity: 0.35,
			boxRadius: 14,
			animationStyle: "fade",
		},
	},
	{
		id: "arcade",
		label: "Arcade",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Bangers", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#A3E635",
		outlineEm: 0.18,
		activeScale: 1.15,
		activeTiltDeg: 3,
		shadowEm: { color: "#000000", blurEm: 0, offsetXEm: 0.08, offsetYEm: 0.08 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "doodle",
		label: "Marker",
		fontWeight: 800,
		uppercase: true,
		fontFamily: '"Permanent Marker", "Comic Sans MS", cursive',
		highlightFill: "#FDE047",
		highlightTextColor: "#0B0B12",
		outlineEm: 0.12,
		activeScale: 1.1,
		activeTiltDeg: 2,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 10,
			animationStyle: "pop",
		},
	},
	{
		id: "softAi",
		label: "Soft AI",
		fontWeight: 800,
		revealWords: true,
		highlightFill: null,
		highlightTextColor: "#38BDF8",
		outlineEm: 0.08,
		glowColor: "#38BDF8",
		settings: {
			textColor: "#F8FAFC",
			inactiveTextColor: "#94A3B8",
			backgroundOpacity: 0.45,
			boxRadius: 14,
			animationStyle: "fade",
		},
	},
	{
		id: "poppin",
		label: "Poppin",
		fontWeight: 900,
		uppercase: true,
		highlightFill: "#7C3AED",
		highlightTextColor: "#FFFFFF",
		outlineEm: 0.1,
		activeScale: 1.08,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E2E8F0",
			backgroundOpacity: 0.65,
			boxRadius: 12,
			animationStyle: "rise",
		},
	},
	{
		id: "shorts",
		label: "Shorts",
		fontWeight: 800,
		fontFamily: '"Montserrat", sans-serif',
		highlightFill: "#15803D",
		highlightTextColor: "#FFFFFF",
		outlineEm: 0.12,
		activeScale: 1.06,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 12,
			animationStyle: "fade",
		},
	},
	{
		id: "hormoziBox",
		label: "Hormozi Box",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Montserrat", "Arial Black", sans-serif',
		highlightFill: "#22C55E",
		highlightTextColor: "#052E16",
		outlineEm: 0.14,
		activeScale: 1.1,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 12,
			animationStyle: "pop",
		},
	},
	{
		id: "aliPill",
		label: "Ali Pill",
		fontWeight: 600,
		fontFamily: '"Poppins", "Inter", sans-serif',
		highlightFill: "#FDE68A",
		highlightTextColor: "#1C1917",
		outlineEm: 0,
		backgroundRgb: "255, 255, 255",
		settings: {
			textColor: "#1C1917",
			inactiveTextColor: "#44403C",
			backgroundOpacity: 0.94,
			boxRadius: 16,
			animationStyle: "fade",
		},
	},
	{
		id: "karaokeBox",
		label: "Karaoke Box",
		fontWeight: 800,
		uppercase: true,
		fontFamily: '"Montserrat", sans-serif',
		highlightFill: "#BE185D",
		highlightTextColor: "#FFFFFF",
		outlineEm: 0.1,
		activeScale: 1.08,
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 12,
			animationStyle: "fade",
		},
	},
	{
		id: "typewriter",
		label: "Typewriter",
		fontWeight: 600,
		revealWords: true,
		fontFamily: '"Geist Mono", "Consolas", monospace',
		highlightFill: null,
		highlightTextColor: "#A3E635",
		outlineEm: 0,
		backgroundRgb: "12, 12, 14",
		settings: {
			textColor: "#F5F5F4",
			inactiveTextColor: "#D6D3D1",
			backgroundOpacity: 0.86,
			boxRadius: 10,
			animationStyle: "fade",
		},
	},
	{
		id: "wave",
		label: "Wave",
		fontWeight: 800,
		highlightFill: null,
		highlightTextColor: "#38BDF8",
		outlineEm: 0.1,
		activeScale: 1.1,
		activeTiltDeg: 2,
		shadowEm: { color: "rgba(0, 0, 0, 0.6)", blurEm: 0.25, offsetYEm: 0.05 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E2E8F0",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "slideIn",
		label: "Slide In",
		fontWeight: 700,
		revealWords: true,
		highlightFill: null,
		highlightTextColor: "#FB923C",
		outlineEm: 0.1,
		activeScale: 1.06,
		shadowEm: { color: "rgba(0, 0, 0, 0.6)", blurEm: 0.25, offsetYEm: 0.05 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E2E8F0",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "rise",
		},
	},
	{
		id: "dreamy",
		label: "Dreamy",
		fontWeight: 400,
		italic: true,
		revealWords: true,
		fontFamily: '"Instrument Serif", Georgia, serif',
		highlightFill: null,
		highlightTextColor: "#FBCFE8",
		outlineEm: 0.08,
		shadowEm: { color: "rgba(0, 0, 0, 0.55)", blurEm: 0.35, offsetYEm: 0.03 },
		settings: {
			textColor: "#FFF7ED",
			inactiveTextColor: "#FDE68A",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "stamp",
		label: "Stamp",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Anton", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#F87171",
		outlineEm: 0.14,
		activeScale: 1.16,
		shadowEm: { color: "rgba(0, 0, 0, 0.7)", blurEm: 0.2, offsetYEm: 0.06 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "retro3d",
		label: "Retro 3D",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Archivo Black", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#67E8F9",
		outlineEm: 0.12,
		activeScale: 1.1,
		shadowEm: { color: "#EC4899", blurEm: 0, offsetXEm: 0.08, offsetYEm: 0.09 },
		settings: {
			textColor: "#FEF08A",
			inactiveTextColor: "#FEF08A",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "handwritten",
		label: "Handwritten",
		fontWeight: 700,
		revealWords: true,
		fontFamily: '"Caveat", "Segoe Script", cursive',
		highlightFill: null,
		highlightTextColor: "#FDE047",
		outlineEm: 0.08,
		activeTiltDeg: -2,
		shadowEm: { color: "rgba(0, 0, 0, 0.6)", blurEm: 0.25, offsetYEm: 0.04 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#F8FAFC",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "lowerThird",
		label: "Lower Third",
		fontWeight: 600,
		highlightFill: null,
		highlightTextColor: "#FACC15",
		outlineEm: 0,
		underlineColor: "#FACC15",
		backgroundRgb: "10, 10, 12",
		settings: {
			textColor: "#FAFAF9",
			inactiveTextColor: "#E7E5E4",
			backgroundOpacity: 0.88,
			boxRadius: 6,
			animationStyle: "rise",
		},
	},
	{
		id: "headline",
		label: "Headline",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Archivo Black", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FDE047",
		outlineEm: 0,
		underlineColor: "#FFFFFF",
		backgroundRgb: "153, 27, 27",
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FEE2E2",
			backgroundOpacity: 0.96,
			boxRadius: 6,
			animationStyle: "pop",
		},
	},
	{
		id: "shake",
		label: "Shake",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Bangers", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FB923C",
		outlineEm: 0.16,
		activeScale: 1.15,
		activeTiltDeg: -4,
		shadowEm: { color: "#000000", blurEm: 0, offsetYEm: 0.08 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "classicBox",
		label: "Classic Box",
		fontWeight: 800,
		fontFamily: '"Montserrat", sans-serif',
		highlightFill: "#E2E8F0",
		highlightTextColor: "#111111",
		outlineEm: 0,
		backgroundRgb: "255, 255, 255",
		settings: {
			textColor: "#111111",
			inactiveTextColor: "#334155",
			backgroundOpacity: 1,
			boxRadius: 10,
			animationStyle: "pop",
		},
	},
	{
		id: "cinema",
		label: "Cinema",
		fontWeight: 500,
		uppercase: true,
		fontFamily: '"Instrument Serif", Georgia, serif',
		highlightFill: null,
		highlightTextColor: "#FDE68A",
		outlineEm: 0.08,
		shadowEm: { color: "rgba(0, 0, 0, 0.8)", blurEm: 0.45 },
		settings: {
			textColor: "#F8FAFC",
			inactiveTextColor: "#CBD5E1",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "fade",
		},
	},
	{
		id: "flip",
		label: "Flip",
		fontWeight: 800,
		uppercase: true,
		highlightFill: null,
		highlightTextColor: "#60A5FA",
		outlineEm: 0.13,
		activeScale: 1.12,
		shadowEm: { color: "rgba(0, 0, 0, 0.65)", blurEm: 0.16, offsetYEm: 0.05 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "rise",
		},
	},
	{
		id: "drop",
		label: "Drop",
		fontWeight: 900,
		uppercase: true,
		highlightFill: null,
		highlightTextColor: "#FB7185",
		outlineEm: 0.15,
		activeScale: 1.12,
		shadowEm: { color: "rgba(0, 0, 0, 0.65)", blurEm: 0.16, offsetYEm: 0.05 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "beatSync",
		label: "Beat Sync",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Anton", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#22D3EE",
		outlineEm: 0.14,
		activeScale: 1.14,
		shadowEm: { color: "rgba(0, 0, 0, 0.85)", blurEm: 0, offsetYEm: 0.07 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#FFFFFF",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
	{
		id: "punch",
		label: "Punch",
		fontWeight: 900,
		uppercase: true,
		fontFamily: '"Anton", "Arial Black", sans-serif',
		highlightFill: null,
		highlightTextColor: "#FACC15",
		outlineEm: 0.14,
		activeScale: 1.18,
		shadowEm: { color: "rgba(0, 0, 0, 0.65)", blurEm: 0.25, offsetYEm: 0.05 },
		settings: {
			textColor: "#FFFFFF",
			inactiveTextColor: "#E2E8F0",
			backgroundOpacity: 0,
			boxRadius: 0,
			animationStyle: "pop",
		},
	},
];

export function getCaptionPreset(style: unknown): CaptionPreset {
	return (
		CAPTION_PRESETS.find((preset) => preset.id === style) ??
		CAPTION_PRESETS.find((preset) => preset.id === "reveal")!
	);
}

/** Expose all 47 built-in and CapCut Pro / OpenCaptions / Capite presets in the style picker. */
export const CAPTION_STYLE_OPTIONS = [
	getCaptionPreset("reveal"),
	getCaptionPreset("serif"),
	getCaptionPreset("tiktok"),
	getCaptionPreset("hormozi"),
	getCaptionPreset("hormoziBox"),
	getCaptionPreset("beast"),
	getCaptionPreset("hustle"),
	getCaptionPreset("aliAbdaal"),
	getCaptionPreset("aliPill"),
	getCaptionPreset("imanLuxury"),
	getCaptionPreset("crimsonPop"),
	getCaptionPreset("shorts"),
	getCaptionPreset("box"),
	getCaptionPreset("yellowBox"),
	getCaptionPreset("karaoke"),
	getCaptionPreset("karaokeBox"),
	getCaptionPreset("karaokeBlue"),
	getCaptionPreset("neonTube"),
	getCaptionPreset("cyber"),
	getCaptionPreset("podcast"),
	getCaptionPreset("vox"),
	getCaptionPreset("headline"),
	getCaptionPreset("lowerThird"),
	getCaptionPreset("typewriter"),
	getCaptionPreset("sunset"),
	getCaptionPreset("aurora"),
	getCaptionPreset("retro3d"),
	getCaptionPreset("arcade"),
	getCaptionPreset("doodle"),
	getCaptionPreset("shake"),
	getCaptionPreset("stamp"),
	getCaptionPreset("punch"),
	getCaptionPreset("beatSync"),
	getCaptionPreset("flip"),
	getCaptionPreset("drop"),
	getCaptionPreset("wave"),
	getCaptionPreset("slideIn"),
	getCaptionPreset("dreamy"),
	getCaptionPreset("handwritten"),
	getCaptionPreset("cinema"),
	getCaptionPreset("classicBox"),
	getCaptionPreset("softAi"),
	getCaptionPreset("poppin"),
	getCaptionPreset("neon"),
	getCaptionPreset("paper"),
	getCaptionPreset("minimal"),
	getCaptionPreset("classic"),
];

/** Compute shared DOM + Canvas2D kinetic effects for an individual word. */
export function getCaptionWordEffects(style: unknown, isHighlighted: boolean) {
	const preset = getCaptionPreset(style);
	const scale = isHighlighted ? (preset.activeScale ?? 1) : 1;
	const tiltDeg = isHighlighted ? (preset.activeTiltDeg ?? 0) : 0;
	const shadow: CaptionWordShadow | undefined =
		isHighlighted && preset.glowColor
			? { color: preset.glowColor, blurEm: 0.35 }
			: preset.shadowEm;
	const textShadow =
		isHighlighted && preset.glowColor
			? `0 0 0.25em ${preset.glowColor}, 0 0 0.6em ${preset.glowColor}`
			: preset.shadowEm
				? `${preset.shadowEm.offsetXEm ?? 0}em ${preset.shadowEm.offsetYEm ?? 0}em ${preset.shadowEm.blurEm}em ${preset.shadowEm.color}`
				: undefined;
	const transform =
		scale !== 1 || tiltDeg !== 0
			? `scale(${scale})${tiltDeg !== 0 ? ` rotate(${tiltDeg}deg)` : ""}`
			: undefined;
	return {
		italic: Boolean(preset.italic),
		scale,
		tiltDeg,
		tiltRad: (tiltDeg * Math.PI) / 180,
		shadow,
		textShadow,
		transform,
		underlineColor: isHighlighted ? preset.underlineColor : undefined,
	};
}

/** Bound a full-line word rotated about its baseline without moving the caption box. */
export function getCaptionRasterMargin(
	style: unknown,
	fontSize: number,
	lineWidth: number,
	boxWidth: number,
) {
	const { scale, tiltRad, shadow, underlineColor } = getCaptionWordEffects(style, true);
	if (scale === 1 && !tiltRad && !shadow && !underlineColor) return { x: 0, y: 0 };
	const halfWidth = (lineWidth * scale) / 2;
	return {
		x: Math.ceil(Math.max(0, halfWidth - boxWidth / 2) + fontSize * 0.6),
		y: Math.ceil(halfWidth * Math.abs(Math.sin(tiltRad)) + fontSize * 0.45),
	};
}

/** Apply display casing before measuring and drawing, preserving editable source text. */
export function getCaptionDisplayText(text: string, style: unknown) {
	return getCaptionPreset(style).uppercase ? text.toUpperCase() : text;
}

export function getCaptionBackground(settings: AutoCaptionSettings) {
	return `rgba(${getCaptionPreset(settings.style).backgroundRgb ?? "0, 0, 0"}, ${settings.backgroundOpacity})`;
}

export function applyCaptionPreset(
	settings: AutoCaptionSettings,
	style: AutoCaptionStyle,
): AutoCaptionSettings {
	const preset = getCaptionPreset(style);
	return { ...settings, ...preset.settings, style: preset.id };
}

export function getCaptionWordColor(
	settings: AutoCaptionSettings,
	visual: { isHighlighted: boolean; isInactive: boolean },
) {
	const preset = getCaptionPreset(settings.style);
	const requested =
		visual.isHighlighted && preset.highlightTextColor
			? preset.highlightTextColor
			: visual.isInactive
				? settings.inactiveTextColor
				: settings.textColor;
	if (getCaptionWordOutline(settings, visual) > 0)
		return readableCaptionColor(requested, [[0, 0, 0]]);
	const rgb = (preset.backgroundRgb ?? "0, 0, 0").split(",").map(Number) as unknown as CaptionRgb;
	let backgrounds = [
		[0, 0, 0],
		[255, 255, 255],
	].map((behind) =>
		compositeCaptionColor(
			{ rgb, alpha: settings.backgroundOpacity },
			behind as unknown as CaptionRgb,
		),
	);
	const highlight = visual.isHighlighted ? parseCaptionColor(preset.highlightFill) : null;
	if (highlight)
		backgrounds = backgrounds.map((behind) => compositeCaptionColor(highlight, behind));
	return readableCaptionColor(requested, backgrounds);
}

/** A dark outline also protects text when the video is its only backdrop. */
export function getCaptionWordOutline(
	settings: AutoCaptionSettings,
	visual: { isHighlighted: boolean },
) {
	const preset = getCaptionPreset(settings.style);
	const highlight = visual.isHighlighted ? parseCaptionColor(preset.highlightFill) : null;
	// An opaque highlight provides its own contrast; keep its dark lettering crisp.
	if (highlight?.alpha === 1) return 0;
	return (
		preset.outlineEm || (settings.backgroundOpacity < 0.65 && highlight?.alpha !== 1 ? 0.1 : 0)
	);
}

export function drawCaptionBoxBorder(
	ctx: CanvasRenderingContext2D,
	style: unknown,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number,
	fontSize: number,
) {
	const border = (getCaptionPreset(style).borderEm ?? 0) * fontSize;
	if (!border) return;
	ctx.save();
	ctx.strokeStyle = "rgba(0, 0, 0, 0.12)";
	ctx.lineWidth = border;
	drawSquircleOnCanvas(ctx, {
		x: x + border / 2,
		y: y + border / 2,
		width: width - border,
		height: height - border,
		radius: radius - border / 2,
	});
	ctx.stroke();
	ctx.restore();
}
