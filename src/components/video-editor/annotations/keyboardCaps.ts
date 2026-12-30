import { drawKeyIcon } from "./keyboardIcons";

// Shared design coordinates keep the faces, gaps and legends proportional at any export size.
const gap = 70;
const faceHeight = 408;
const groupHeight = 592;
const modifiers = new Map([
	["⇪", { name: "caps lock", width: 872 }],
	["⌘", { name: "command", width: 668 }],
	["⇧", { name: "shift", width: 594 }],
	["⌥", { name: "option", width: 646 }],
	["Ctrl", { name: "control", width: 646 }],
	["Alt", { name: "alt", width: 510 }],
	["Win", { name: "windows", width: 668 }],
	["fn", { name: "function", width: 646 }],
	["Return", { name: "return", width: 660 }],
	["Enter", { name: "enter", width: 600 }],
	["Backspace", { name: "backspace", width: 820 }],
	["Delete", { name: "delete", width: 620 }],
	["Tab", { name: "tab", width: 550 }],
	["Esc", { name: "esc", width: 480 }],
	["Space", { name: "space", width: 1000 }],
	["Home", { name: "home", width: 600 }],
	["End", { name: "end", width: 550 }],
	["PgUp", { name: "page up", width: 720 }],
	["PgDn", { name: "page down", width: 860 }],
	["Ins", { name: "Ins", width: 480 }],
	["PrtSc", { name: "PrtSc", width: 600 }],
	["AltGr", { name: "AltGr", width: 620 }],
	["Num Lock", { name: "Num Lock", width: 850 }],
	["Scroll Lock", { name: "Scroll Lock", width: 920 }],
	["Pause", { name: "Pause", width: 630 }],
	["Menu", { name: "Menu", width: 610 }],
]);

const windowsKeys = new Set([
	"Win",
	"AltGr",
	"Ins",
	"PrtSc",
	"Num Lock",
	"Scroll Lock",
	"Pause",
	"Menu",
	"PgUp",
	"PgDn",
	"Enter",
]);

export function drawKeyboard(
	ctx: CanvasRenderingContext2D,
	keys: string[],
	x: number,
	y: number,
	width: number,
	height: number,
) {
	ctx.save();
	const font = (size: number, weight = 500) => {
		ctx.font = `${weight} ${size}px "Webadderall Sans"`;
	};
	font(186);
	const mac = keys.some((k) => k === "⌘" || k === "⌥");
	const windows = keys.some((k) => !mac && (windowsKeys.has(k) || k === "Alt" || k === "Ctrl"));
	const caps = keys.map((label) => {
		const key = label === "⇪ On" || label === "⇪ Off" ? "⇪" : label;
		const modifier = modifiers.get(key);
		return {
			key,
			capsLockOn: label === "⇪ On",
			modifier,
			width:
				modifier?.width ?? Math.max(438, Math.min(1060, ctx.measureText(key).width + 140)),
		};
	});
	const groupWidth = caps.reduce((w, cap) => w + cap.width + gap, gap);
	const scale = Math.min(width / groupWidth, height / groupHeight);
	ctx.translate(x + (width - groupWidth * scale) / 2, y + (height - groupHeight * scale) / 2);
	ctx.scale(scale, scale);
	const gradient = (top: string, bottom: string, length = faceHeight) => {
		const g = ctx.createLinearGradient(0, 0, 0, length);
		g.addColorStop(0, top);
		g.addColorStop(1, bottom);
		return g;
	};
	const box = (w: number, h: number, r: number, fill: string | CanvasGradient) => {
		ctx.beginPath();
		ctx.roundRect(0, 0, w, h, r);
		ctx.fillStyle = fill;
		ctx.fill();
	};
	ctx.translate(gap, gap);
	ctx.textBaseline = "alphabetic";
	for (const { key, capsLockOn, modifier, width: w } of caps) {
		ctx.save();
		ctx.shadowColor = "#000b";
		ctx.shadowBlur = 16 * scale;
		ctx.shadowOffsetY = 8 * scale;
		box(w, 452, 44, modifier ? "#343434" : "#b4b4b6");
		ctx.restore();
		const lip = ctx.createLinearGradient(0, 0, w, 0);
		lip.addColorStop(0, "#0003");
		lip.addColorStop(0.5, "#ffffff1a");
		lip.addColorStop(1, "#0003");
		box(w, 452, 44, lip);
		ctx.save();
		ctx.shadowColor = "#0004";
		ctx.shadowBlur = 20 * scale;
		ctx.shadowOffsetY = 10 * scale;
		box(
			w,
			faceHeight,
			36,
			modifier ? gradient("#666666", "#4c4c4c") : gradient("#fcfcfc", "#c3c3c3"),
		);
		ctx.restore();
		ctx.strokeStyle = modifier ? "#ffffff16" : "#00000014";
		ctx.lineWidth = 6;
		ctx.stroke();
		if (modifier) {
			ctx.fillStyle = "#fafafa";
			ctx.textAlign = "right";
			const icon = mac && key === "Ctrl" ? "⌃" : mac && key === "Alt" ? "⌥" : key;
			const hasIcon = drawKeyIcon(ctx, icon, w - 120, 112, 120);
			if (!hasIcon && key !== "fn") {
				ctx.textAlign = "center";
				font(132, 560);
				ctx.fillText(key, w / 2, 250, w - 100);
			} else {
				font(104, 560);
				ctx.letterSpacing = "3px";
				const name = windows
					? modifier.name.replace(/\b[a-z]/g, (c) => c.toUpperCase())
					: modifier.name;
				ctx.fillText(name, w - 60, 337, w - 118);
				ctx.letterSpacing = "0px";
				ctx.textAlign = "center";
				font(136, 500);
				if (key === "fn") ctx.fillText("fn", w - 128, 162);
			}
			if (key === "⇪") {
				ctx.beginPath();
				ctx.arc(94, 94, 36, 0, 2 * Math.PI);
				ctx.fillStyle = capsLockOn
					? gradient("#94fa30", "#59cc0c", 140)
					: gradient("#292929", "#444444", 140);
				ctx.fill();
			}
		} else {
			ctx.textAlign = "center";
			ctx.fillStyle = "#121212";
			font(186);
			if (!drawKeyIcon(ctx, key, w / 2, faceHeight / 2, 174)) {
				const metrics = ctx.measureText(key);
				ctx.fillText(
					key,
					w / 2,
					faceHeight / 2 -
						6 +
						(metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2,
					w - 100,
				);
			}
		}
		ctx.translate(w + gap, 0);
	}
	ctx.restore();
}
