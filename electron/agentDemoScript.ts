import { setTimeout as sleep } from "node:timers/promises";

export const width = 1280,
	height = 720;
type Point = { x: number; y: number };
type Target = string | { cx: number; cy: number };
type Step =
	| { action: "hover" | "click"; target: Target }
	| { action: "drag"; target: Target; to: Target; durationMs: number }
	| { action: "type"; target: Target; text: string }
	| { action: "select"; target: string; value: string }
	| { action: "scroll"; deltaY: number }
	| { action: "wait"; durationMs: number }
	| { action: "navigate"; path: string }
	| { action: "press"; key: DemoKey };
type DemoKey = "Escape" | "Tab";
export type Script = { url: string; steps: Step[] };
type Input = {
	type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel";
	button: "left" | "none";
	buttons: number;
	clickCount?: number;
	deltaY?: number;
	deltaX?: number;
} & Point;
export type BrowserDriver = {
	locate: (selector: string) => Promise<Point>;
	dispatch: (input: Input) => Promise<void>;
	type: (letter: string) => Promise<void>;
	select: (selector: string, value: string) => Promise<void>;
	navigate: (path: string) => Promise<void>;
	press: (key: DemoKey) => Promise<void>;
};
export class DemoError extends Error {}
function bounded(n: number, min: number, max: number) {
	return Number.isSafeInteger(n) && n >= min && n <= max;
}
function valid(t: Target) {
	if (typeof t === "string") return bounded(t.trim().length, 1, 250);
	return t && [t.cx, t.cy].every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
}
export function validate(script: Script) {
	if (
		!script ||
		typeof script.url !== "string" ||
		script.url.length > 2048 ||
		!Array.isArray(script.steps) ||
		!bounded(script.steps.length, 1, 75)
	)
		throw new DemoError("Invalid demo script.");
	for (const step of script.steps) {
		if ("target" in step && !valid(step.target)) throw new DemoError("Invalid target.");
		switch (step.action) {
			case "click":
			case "hover":
				if (valid(step.target)) continue;
				break;
			case "wait":
				if (bounded(step.durationMs, 50, 15000)) continue;
				break;
			case "drag":
				if (valid(step.target) && valid(step.to) && bounded(step.durationMs, 150, 5000))
					continue;
				break;
			case "select":
				if (
					typeof step.target === "string" &&
					typeof step.value === "string" &&
					step.value.length <= 160
				)
					continue;
				break;
			case "type":
				if (
					valid(step.target) &&
					typeof step.text === "string" &&
					bounded(step.text.length, 1, 160) &&
					!/[\p{Cc}]/u.test(step.text)
				)
					continue;
				break;
			case "press":
				if (step.key === "Tab" || step.key === "Escape") continue;
				break;
			case "scroll":
				if (bounded(step.deltaY, -3000, 3000)) continue;
				break;
			case "navigate":
				if (
					typeof step.path === "string" &&
					/^\/(?![\\/])/.test(step.path) &&
					step.path.length <= 2048 &&
					new URL(step.path, script.url).origin === new URL(script.url).origin
				)
					continue;
				break;
		}
		throw new DemoError("Unknown or invalid demo action.");
	}
}
export type Sample = {
	timeMs: number;
	cx: number;
	cy: number;
	interactionType: "move" | "click" | "mouseup";
	cursorType: "arrow";
};
// The encoder and input dispatcher share one monotonic clock. Use real dispatch times,
// including layout or navigation waits, so a slow page cannot get ahead of the cursor.
export async function play(
	script: Script,
	driver: BrowserDriver,
	clock: () => number,
	signal: AbortSignal,
) {
	let current = { x: Math.round(width * 0.47), y: Math.round(height * 0.77) };
	const samples: Sample[] = [];
	const actions = [];
	const pause = (ms: number) => sleep(ms, undefined, { signal });
	const point = (t: Target) =>
		typeof t === "string"
			? driver.locate(t)
			: { x: Math.round(t.cx * (width - 1)), y: Math.round(t.cy * (height - 1)) };
	async function mouse(type: Input["type"], p: Point, held = false, deltaY = 0) {
		signal.throwIfAborted();
		const timeMs = clock();
		const press = type === "mousePressed",
			release = type === "mouseReleased";
		await driver.dispatch({
			...p,
			type,
			button: press || release || held ? "left" : "none",
			buttons: press || held ? 1 : 0,
			...(press || release ? { clickCount: 1 } : {}),
			...(type === "mouseWheel" ? { deltaX: 0, deltaY } : {}),
		});
		samples.push({
			timeMs,
			cx: p.x / width,
			cy: p.y / height,
			interactionType: press ? "click" : release ? "mouseup" : "move",
			cursorType: "arrow",
		});
		current = p;
		return timeMs;
	}
	async function glide(end: Point, dragMs?: number) {
		const start = current;
		const dx = end.x - start.x,
			dy = end.y - start.y;
		const length = Math.hypot(dx, dy);
		const duration = dragMs ?? Math.round(145 + 142 * Math.log2(1 + length / 140));
		const bend = dragMs ? 0 : Math.min(0.1, 62 / (length || 1)) * (dy > 0 ? -1 : 1);
		const began = clock();
		for (;;) {
			const u = Math.min(1, (clock() - began) / duration);
			const s = dragMs ? u * u * (3 - 2 * u) : u ** 3 * (10 - 15 * u + 6 * u * u);
			const arc = 4 * bend * s * (1 - s);
			await mouse(
				"mouseMoved",
				{
					x: Math.min(width - 1, Math.max(0, Math.round(start.x + dx * s - dy * arc))),
					y: Math.min(height - 1, Math.max(0, Math.round(start.y + dy * s + dx * arc))),
				},
				Boolean(dragMs),
			);
			if (u >= 1) break;
			await pause(15);
		}
	}
	await mouse("mouseMoved", current);
	// Leave room for Recordly’s zoom ramps without altering press timestamps.
	await pause(950);
	for (const [index, step] of script.steps.entries()) {
		const startMs = clock();
		let pressMs: number | undefined, releaseMs: number | undefined;
		try {
			if (step.action === "wait") await pause(step.durationMs);
			else if (step.action === "navigate") await driver.navigate(step.path);
			else if (step.action === "press") await driver.press(step.key);
			else if (step.action === "scroll") {
				let total = 0;
				for (let i = 1; i <= 24; i++) {
					const u = i / 24;
					const next = Math.round(step.deltaY * u * u * (3 - 2 * u));
					await mouse("mouseWheel", current, false, next - total);
					total = next;
					await pause(16);
				}
			} else {
				const pos = await point(step.target);
				await glide(pos);
				await pause(75);
				if (typeof step.target === "string") {
					const actual = await point(step.target);
					if (
						Math.hypot(actual.x - current.x, actual.y - current.y) >
						(step.action === "drag" ? 0 : 3)
					)
						await glide(actual);
				}
				if (step.action === "select") await driver.select(step.target, step.value);
				else if (step.action !== "hover") {
					const to = step.action === "drag" ? await point(step.to) : undefined;
					if (to && typeof step.target === "string") {
						const source = await point(step.target);
						if (source.x !== current.x || source.y !== current.y)
							throw new DemoError(
								"Drag source moved while locating the destination.",
							);
					}
					pressMs = await mouse("mousePressed", current);
					if (step.action === "drag" && to) await glide(to, step.durationMs);
					else await pause(82);
					releaseMs = await mouse("mouseReleased", current);
					if (step.action === "type") {
						for (const letter of step.text) {
							await pause(65);
							await driver.type(letter);
						}
					}
				}
			}
			actions.push({ action: step.action, startMs, pressMs, releaseMs, endMs: clock() });
			if (step.action !== "wait") await pause(300);
		} catch (error) {
			throw new DemoError(
				`Step ${index + 1} (${step.action}) failed. ${error instanceof DemoError ? error.message : "Check that the target is visible and interactive."}`,
			);
		}
	}
	await pause(1750);
	return { samples, actions };
}
