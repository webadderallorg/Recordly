// Paths in a 24-unit square keep the legends independent of the export host's fonts.
const strokes = new Map([
	["⌘", "M8 8H5a3 3 0 1 1 3-3v14a3 3 0 1 1-3-3h14a3 3 0 1 1-3 3V5a3 3 0 1 1 3 3Z"],
	["⇧", "M2 12 12 2l10 10h-5v9H7v-9Z"],
	["⇪", "M2 11 12 2l10 9h-5v4H7v-4ZM7 19h10v3H7Z"],
	["⌥", "M2 5h5l10 14h5M15 5h7"],
	["⌃", "M3 16 12 7l9 9"],
	["Return", "M21 5v6q0 4-4 4H3m5-5-5 5 5 5"],
	["Enter", "M21 5v10H3m5-5-5 5 5 5"],
	["Tab", "M2 12h15m-6-6 6 6-6 6M21 4v16"],
	["Backspace", "M1 12 8 4h15v16H8ZM12 9l6 6m0-6-6 6"],
	["Delete", "M23 12 16 4H1v16h15ZM6 9l6 6m0-6-6 6"],
	["Space", "M2 9v6h20V9"],
	["Esc", "M9 5a9 9 0 1 1-5 5M2 2l10 10M2 8V2h6"],
	["Home", "M4 4h12M4 16V4l16 16"],
	["End", "M20 20H8m12-12v12L4 4"],
	["Menu", "M4 2H20V22H4ZM8 7h8M8 12h8M8 17h6"],
	["PrtSc", "M2 7h5l2-3h6l2 3h5v13H2ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0"],
	["PgUp", "M3 3h18M5 13l7-7 7 7M12 6v16"],
	["PgDn", "M3 21h18M5 11l7 7 7-7M12 18V2"],
	["←", "M22 12H2l8-8M2 12l8 8"],
	["→", "M2 12h20l-8-8m8 8-8 8"],
	["↑", "M12 22V2l-8 8m8-8 8 8"],
	["↓", "M12 2v20l-8-8m8 8 8-8"],
]);
const paths = new Map<string, Path2D>();
export function drawKeyIcon(
	ctx: CanvasRenderingContext2D,
	key: string,
	x: number,
	y: number,
	size: number,
) {
	const stroke = strokes.get(key);
	if (!stroke && key !== "Win") return false;
	ctx.save();
	ctx.translate(x - size / 2, y - size / 2);
	ctx.scale(size / 24, size / 24);
	if (stroke) {
		let path = paths.get(key);
		if (!path) {
			path = new Path2D(stroke);
			paths.set(key, path);
		}
		ctx.strokeStyle = ctx.fillStyle;
		ctx.lineWidth = 2.1;
		ctx.lineJoin = "round";
		ctx.lineCap = "round";
		ctx.stroke(path);
	} else {
		// Windows 11 mark, with transparent gutters.
		for (const left of [1, 12.75])
			for (const top of [1, 12.75]) ctx.fillRect(left, top, 10.25, 10.25);
	}
	ctx.restore();
	return true;
}
