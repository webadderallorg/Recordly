// Shared design coordinates keep the faces, gaps and legends proportional at any export size.
const gap = 70;
const faceHeight = 408;
const groupHeight = 592;
const modifiers = new Map([
	["⇪", { name: "caps lock", symbol: "⇪", width: 872 }],
	["⌘", { name: "command", symbol: "⌘", width: 668 }],
	["⇧", { name: "shift", symbol: "⇧", width: 594 }],
	["⌥", { name: "option", symbol: "⌥", width: 646 }],
	["Ctrl", { name: "control", symbol: "⌃", width: 646 }],
	["Alt", { name: "alt", symbol: "⌥", width: 510 }],
	["Win", { name: "windows", symbol: "⊞", width: 668 }],
	["fn", { name: "function", symbol: "fn", width: 646 }],
	["Return", { name: "return", symbol: "↩", width: 660 }],
	["Enter", { name: "enter", symbol: "↵", width: 600 }],
	["Backspace", { name: "backspace", symbol: "⌫", width: 820 }],
	["Delete", { name: "delete", symbol: "⌦", width: 620 }],
	["Tab", { name: "tab", symbol: "⇥", width: 550 }],
	["Esc", { name: "esc", symbol: "⎋", width: 480 }],
	["Space", { name: "space", symbol: "␣", width: 1000 }],
	["Home", { name: "home", symbol: "↖", width: 600 }],
	["End", { name: "end", symbol: "↘", width: 550 }],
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
		ctx.font = weight + " " + size + "px system-ui, sans-serif";
	};
	font(186);
	const caps = keys.map((key) => {
		const modifier = modifiers.get(key);
		return {
			key,
			modifier,
			width:
				modifier?.width ?? Math.max(438, Math.min(1060, ctx.measureText(key).width + 140)),
		};
	});
	const groupWidth = caps.reduce((w, cap) => w + cap.width + gap, gap);
	const scale = Math.min(width / groupWidth, height / groupHeight);
	ctx.translate(x, y + height - groupHeight * scale);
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
	for (const { key, modifier, width: w } of caps) {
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
			font(104, 560);
			ctx.letterSpacing = "3px";
			ctx.fillText(modifier.name, w - 60, 337, w - 118);
			ctx.letterSpacing = "0px";
			ctx.textAlign = "center";
			font(136, 500);
			ctx.fillText(modifier.symbol, w - 128, 162);
			if (key === "⇪") {
				ctx.beginPath();
				ctx.arc(94, 94, 36, 0, 2 * Math.PI);
				ctx.fillStyle = gradient("#94fa30", "#59cc0c", 140);
				ctx.fill();
			}
		} else {
			ctx.textAlign = "center";
			ctx.fillStyle = "#121212";
			font(186);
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
		ctx.translate(w + gap, 0);
	}
	ctx.restore();
}
