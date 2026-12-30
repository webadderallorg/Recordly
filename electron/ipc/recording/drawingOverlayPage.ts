/**
 * Page for the transparent draw-mode window. It has no preload and no IPC: the
 * main process reads strokes with `window.__recordlyDraw.snapshot()` and closes
 * the window itself on Escape or the toggle shortcut.
 *
 * Mouse modifiers pick the shape when a stroke starts, like ZoomIt:
 * Shift is a line, Ctrl or Cmd a rectangle, Alt an ellipse, Ctrl+Shift an arrow.
 */
export const DRAWING_OVERLAY_HINT_TEXT =
	"Draw  ·  R G B Y O P W colors  ·  H highlighter  ·  Wheel size  ·  Shift line  ·  Ctrl box  ·  Alt oval  ·  Ctrl+Shift arrow  ·  Ctrl+Z undo  ·  E clear  ·  Esc done";

const DRAWING_OVERLAY_SCRIPT = String.raw`
(() => {
	const COLORS = { r: "#ff3b30", g: "#34c759", b: "#0a84ff", y: "#ffd60a", o: "#ff9f0a", p: "#ff375f", w: "#ffffff" };
	const canvas = document.getElementById("board");
	const ctx = canvas.getContext("2d");
	const cursorDot = document.getElementById("cursor");
	const hint = document.getElementById("hint");
	const strokes = [];
	let color = COLORS.r;
	let size = 4;
	let highlighter = false;
	let active = null;
	let pointer = { x: -100, y: -100 };

	// The main process reads these as they happen, so closing the board never loses a stroke.
	let lastPush = 0;
	const push = (force) => {
		const now = Date.now();
		if (!force && now - lastPush < 40) return;
		lastPush = now;
		console.debug("recordly-draw:" + JSON.stringify(strokes));
	};

	const resize = () => {
		const ratio = window.devicePixelRatio || 1;
		canvas.width = Math.ceil(window.innerWidth * ratio);
		canvas.height = Math.ceil(window.innerHeight * ratio);
		render();
	};

	const smooth = (points) => {
		ctx.beginPath();
		ctx.moveTo(points[0][0], points[0][1]);
		if (points.length === 1) ctx.lineTo(points[0][0] + 0.01, points[0][1]);
		for (let i = 1; i < points.length - 1; i += 1) {
			ctx.quadraticCurveTo(points[i][0], points[i][1], (points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2);
		}
		if (points.length > 1) ctx.lineTo(points[points.length - 1][0], points[points.length - 1][1]);
	};

	const drawStroke = (stroke) => {
		const p = stroke.points;
		const [x0, y0] = p[0];
		const [x1, y1] = p[p.length - 1];
		ctx.save();
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		ctx.lineWidth = stroke.width;
		ctx.strokeStyle = stroke.color;
		if (stroke.tool === "highlighter") ctx.globalAlpha = 0.4;
		else {
			ctx.shadowColor = "rgba(0,0,0,0.35)";
			ctx.shadowBlur = stroke.width * 1.4;
			ctx.shadowOffsetY = stroke.width * 0.25;
		}
		if (stroke.tool === "pen" || stroke.tool === "highlighter") {
			smooth(p);
			ctx.stroke();
		} else if (p.length > 1) {
			ctx.beginPath();
			if (stroke.tool === "line" || stroke.tool === "arrow") {
				ctx.moveTo(x0, y0);
				ctx.lineTo(x1, y1);
				ctx.stroke();
				if (stroke.tool === "arrow") {
					const angle = Math.atan2(y1 - y0, x1 - x0);
					const length = Math.max(stroke.width * 4, 10);
					ctx.beginPath();
					ctx.moveTo(x1, y1);
					ctx.lineTo(x1 - length * Math.cos(angle - Math.PI / 7), y1 - length * Math.sin(angle - Math.PI / 7));
					ctx.moveTo(x1, y1);
					ctx.lineTo(x1 - length * Math.cos(angle + Math.PI / 7), y1 - length * Math.sin(angle + Math.PI / 7));
					ctx.stroke();
				}
			} else if (stroke.tool === "rectangle") {
				ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
				ctx.stroke();
			} else {
				ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.max(0.5, Math.abs(x1 - x0) / 2), Math.max(0.5, Math.abs(y1 - y0) / 2), 0, 0, Math.PI * 2);
				ctx.stroke();
			}
		}
		ctx.restore();
	};

	function render() {
		const ratio = window.devicePixelRatio || 1;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		ctx.scale(ratio, ratio);
		for (const stroke of strokes) if (stroke.removedAt === null) drawStroke(stroke);
	}

	const toolFor = (event) => {
		if ((event.ctrlKey || event.metaKey) && event.shiftKey) return "arrow";
		if (event.ctrlKey || event.metaKey) return "rectangle";
		if (event.altKey) return "ellipse";
		if (event.shiftKey) return "line";
		return highlighter ? "highlighter" : "pen";
	};

	const updateCursor = () => {
		const diameter = Math.max(8, highlighter ? size * 4 : size);
		cursorDot.style.width = cursorDot.style.height = diameter + "px";
		cursorDot.style.left = pointer.x - diameter / 2 + "px";
		cursorDot.style.top = pointer.y - diameter / 2 + "px";
		cursorDot.style.background = color;
		cursorDot.style.opacity = highlighter ? "0.45" : "0.9";
	};

	canvas.addEventListener("pointerdown", (event) => {
		if (event.button !== 0) return;
		canvas.setPointerCapture(event.pointerId);
		const tool = toolFor(event);
		const now = Date.now();
		active = {
			tool,
			color,
			width: tool === "highlighter" ? size * 4 : size,
			points: [[event.clientX, event.clientY]],
			pointTimes: [now],
			startAt: now,
			endAt: now,
			removedAt: null,
		};
		strokes.push(active);
		render();
		push(true);
	});

	canvas.addEventListener("pointermove", (event) => {
		pointer = { x: event.clientX, y: event.clientY };
		updateCursor();
		if (!active) return;
		// Fast mice report several positions per frame; keep them all for smooth curves.
		const samples = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
		const now = Date.now();
		for (const sample of samples.length ? samples : [event]) {
			const point = [sample.clientX, sample.clientY];
			const last = active.points[active.points.length - 1];
			const threshold = active.tool === "pen" || active.tool === "highlighter" ? 1.5 : 0;
			if (Math.hypot(point[0] - last[0], point[1] - last[1]) < threshold) continue;
			// Keep every shape endpoint too, so playback can follow direction changes.
			const age = Math.max(0, event.timeStamp - sample.timeStamp) || 0;
			active.endAt = Math.max(active.endAt, now - age);
			active.points.push(point);
			active.pointTimes.push(active.endAt);
		}
		render();
		push(false);
	});

	const finish = () => {
		if (!active) return;
		active = null;
		push(true);
	};
	canvas.addEventListener("pointerup", finish);
	canvas.addEventListener("pointercancel", finish);

	canvas.addEventListener("wheel", (event) => {
		event.preventDefault();
		size = Math.min(40, Math.max(2, size + (event.deltaY < 0 ? 1 : -1)));
		updateCursor();
	}, { passive: false });

	window.addEventListener("keydown", (event) => {
		const key = event.key.toLowerCase();
		if ((event.ctrlKey || event.metaKey) && key === "z") {
			for (let i = strokes.length - 1; i >= 0; i -= 1) {
				if (strokes[i].removedAt === null) {
					strokes[i].removedAt = Date.now();
					// A stroke removed mid-drag is over: later pointer events must not extend it.
					if (strokes[i] === active) finish();
					break;
				}
			}
			render();
			push(true);
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (COLORS[key]) {
			color = COLORS[key];
			highlighter = false;
		} else if (key === "h") highlighter = !highlighter;
		else if (key === "e" || key === "delete") {
			const now = Date.now();
			for (const stroke of strokes) if (stroke.removedAt === null) stroke.removedAt = now;
			finish();
			render();
			push(true);
		} else if (key === "[" || key === "-") size = Math.max(2, size - 1);
		else if (key === "]" || key === "=" || key === "+") size = Math.min(40, size + 1);
		updateCursor();
	});

	window.addEventListener("resize", resize);
	window.__recordlyDraw = { snapshot: () => JSON.parse(JSON.stringify(strokes)) };
	resize();
	updateCursor();
	setTimeout(() => hint.classList.add("gone"), 4500);
})();
`;

export function buildDrawingOverlayHtml(): string {
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;user-select:none}
#board{position:fixed;inset:0;width:100%;height:100%;cursor:none}
#cursor{position:fixed;border-radius:50%;pointer-events:none;box-shadow:0 0 0 1.5px rgba(0,0,0,.45),0 0 0 3px rgba(255,255,255,.55)}
#hint{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);padding:9px 16px;border-radius:999px;background:rgba(20,20,24,.82);color:#fff;font:500 12.5px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:.01em;white-space:nowrap;pointer-events:none;transition:opacity .5s}
#hint.gone{opacity:0}
</style></head><body><canvas id="board"></canvas><div id="cursor"></div><div id="hint">${DRAWING_OVERLAY_HINT_TEXT}</div><script>${DRAWING_OVERLAY_SCRIPT}</script></body></html>`;
}
