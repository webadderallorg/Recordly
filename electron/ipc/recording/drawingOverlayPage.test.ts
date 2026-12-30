import { describe, expect, it, vi } from "vitest";
import { buildDrawingOverlayHtml } from "./drawingOverlayPage";

describe("buildDrawingOverlayHtml", () => {
	it("embeds a script that parses and exposes the snapshot hook", () => {
		const html = buildDrawingOverlayHtml();
		const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
		expect(script).toBeTruthy();
		expect(() => new Function(script as string)).not.toThrow();
		expect(script).toContain("__recordlyDraw");
		expect(html).toContain('id="board"');
	});

	function runPage() {
		const listeners = new Map<string, (event: Record<string, unknown>) => void>();
		const canvasListeners = new Map<string, (event: Record<string, unknown>) => void>();
		const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
		const element = () => ({
			style: {},
			classList: { add: () => undefined },
			getContext: () => ctx,
			setPointerCapture: () => undefined,
			addEventListener: (name: string, handler: never) => canvasListeners.set(name, handler),
		});
		const pushed: string[] = [];
		const win = {
			innerWidth: 100,
			innerHeight: 100,
			devicePixelRatio: 1,
			addEventListener: (name: string, handler: never) => listeners.set(name, handler),
		} as Record<string, unknown>;
		const script = buildDrawingOverlayHtml().match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
		new Function("window", "document", "console", "setTimeout", script)(
			win,
			{ getElementById: element },
			{ debug: (message: string) => pushed.push(message) },
			() => 0,
		);
		const strokes = () =>
			(win.__recordlyDraw as { snapshot: () => Array<Record<string, unknown>> }).snapshot();
		const pointer = (x: number, y: number) => ({
			button: 0,
			pointerId: 1,
			clientX: x,
			clientY: y,
		});
		return { listeners, canvasListeners, pushed, strokes, pointer };
	}

	it("ends the stroke being drawn when undo removes it", () => {
		vi.useFakeTimers();
		try {
			const page = runPage();
			page.canvasListeners.get("pointerdown")?.(page.pointer(10, 10));
			page.canvasListeners.get("pointermove")?.(page.pointer(40, 40));
			page.listeners.get("keydown")?.({ key: "z", ctrlKey: true });
			const [removed] = page.strokes();
			const pointsBefore = (removed.points as unknown[]).length;
			vi.advanceTimersByTime(500);
			page.canvasListeners.get("pointermove")?.(page.pointer(80, 80));

			const [after] = page.strokes();
			expect(after.removedAt).not.toBeNull();
			expect((after.points as unknown[]).length).toBe(pointsBefore);
			expect(after.endAt).toBeLessThanOrEqual(after.removedAt as number);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		false,
		true,
	])("keeps the original motion times after a long hold (line %s)", (shiftKey) => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(11000);
			const page = runPage();
			page.canvasListeners.get("pointerdown")?.({ ...page.pointer(10, 10), shiftKey });
			vi.advanceTimersByTime(200);
			page.canvasListeners.get("pointermove")?.({
				...page.pointer(30, 30),
				timeStamp: 200,
				getCoalescedEvents: () => [
					{ ...page.pointer(20, 20), timeStamp: 100 },
					{ ...page.pointer(30, 30), timeStamp: 200 },
				],
			});
			vi.advanceTimersByTime(9800);
			page.canvasListeners.get("pointerup")?.(page.pointer(30, 30));
			expect(page.strokes()[0]).toMatchObject({
				points: [
					[10, 10],
					[20, 20],
					[30, 30],
				],
				pointTimes: [11000, 11100, 11200],
				endAt: 11200,
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("hands strokes to the main process as they are drawn", () => {
		const page = runPage();
		page.canvasListeners.get("pointerdown")?.(page.pointer(10, 10));
		expect(page.pushed.at(-1)?.startsWith("recordly-draw:")).toBe(true);
		expect(JSON.parse(page.pushed.at(-1)?.slice("recordly-draw:".length) ?? "[]")).toHaveLength(
			1,
		);
	});
});
