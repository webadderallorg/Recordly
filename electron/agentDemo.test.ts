import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { NativeImage } from "electron";
import ffmpeg from "ffmpeg-static";
import { expect, it } from "vitest";
import { startDemoEncoder } from "./agentDemoEncoder";
import { demoURL, publicAddress } from "./agentDemoNetwork";
import { type BrowserDriver, play, validate } from "./agentDemoScript";

it("accepts a public HTTPS name and rejects local addresses before any connection", () => {
	expect(demoURL("https://www.example.com/search?q=1").origin).toBe("https://www.example.com");
	for (const name of [
		"localhost",
		"127.0.0.1",
		"127.1",
		"[::1]",
		"[::ffff:127.0.0.1]",
		"first.local",
		"a.localhost",
		"test.internal",
		"a.home.",
	])
		expect(() => demoURL("https://" + name)).toThrow();
	for (const ip of [
		"127.0.0.1",
		"100.64.0.1",
		"172.23.0.1",
		"10.0.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"224.1.2.3",
		"ff80::1",
	])
		expect(publicAddress(ip)).toBe(false);
	expect(publicAddress("1.1.1.1")).toBe(true);
});
it("rejects cross-origin navigation and out-of-bounds actions at the desktop boundary", () => {
	const url = "https://example.com";
	validate({ url, steps: [{ action: "navigate", path: "/pricing" }] });
	expect(() =>
		validate({ url, steps: [{ action: "navigate", path: "/\\elsewhere.example" }] }),
	).toThrow();
	expect(() =>
		validate({
			url,
			steps: [{ action: "drag", target: "#a", to: { cx: 2, cy: 0.5 }, durationMs: 250 }],
		}),
	).toThrow();
});
it("scrolls the requested distance and sends only navigation keys in order", async () => {
	const script = {
		url: "recordly:demo",
		steps: [
			{ action: "press", key: "Tab" },
			{ action: "scroll", deltaY: -480 },
			{ action: "press", key: "Escape" },
		],
	} satisfies Parameters<typeof validate>[0];
	validate(script);
	expect(() =>
		validate(JSON.parse('{"url":"recordly:demo","steps":[{"action":"press","key":"Enter"}]}')),
	).toThrow();
	const events: (string | number)[] = [];
	let distance = 0;
	await play(
		script,
		{
			async dispatch(event) {
				if (event.type === "mouseWheel") distance += event.deltaY ?? 0;
			},
			async press(key) {
				events.push(key, distance);
			},
			async locate() {
				throw new Error("Unexpected lookup");
			},
			async select() {},
			async type() {},
			async navigate() {},
		},
		() => performance.now(),
		new AbortController().signal,
	);
	expect(events).toEqual(["Tab", 0, "Escape", -480]);
});
it(
	"uses actual press and release times including slow target lookup and uninterrupted drag",
	{ timeout: 10000 },
	async () => {
		const events: { type: string; timeMs: number; buttons: number }[] = [];
		const start = performance.now();
		const now = () => Math.round(performance.now() - start);
		let firstLookup = true;
		const driver: BrowserDriver = {
			async locate() {
				await sleep(100);
				// A small layout shift settles before we look up the destination.
				const x = firstLookup ? 500 : 502;
				firstLookup = false;
				return { x, y: 200 };
			},
			async dispatch(e) {
				events.push({ ...e, timeMs: now() });
			},
			async select() {},
			async type() {},
			async navigate() {},
			async press() {},
		};
		const result = await play(
			{
				url: "recordly:demo",
				steps: [
					{
						action: "drag",
						target: "#slider",
						to: { cx: 0.7, cy: 0.4 },
						durationMs: 300,
					},
				],
			},
			driver,
			now,
			new AbortController().signal,
		);
		const press = events.findIndex((e) => e.type === "mousePressed"),
			release = events.findIndex((e) => e.type === "mouseReleased");
		expect(press).toBeGreaterThan(1);
		expect(result.samples[press].cx).toBe(502 / 1280);
		expect(release - press).toBeGreaterThan(2);
		expect(events.slice(press, release).every((e) => e.buttons === 1)).toBe(true);
		expect(events[release].buttons).toBe(0);
		expect(Math.abs(result.samples[press].timeMs - events[press].timeMs)).toBeLessThan(8);
		expect(result.samples[press].interactionType).toBe("click");
		expect(result.samples[release].interactionType).toBe("mouseup");
		expect(
			result.samples[release].timeMs - result.samples[press].timeMs,
		).toBeGreaterThanOrEqual(300);
	},
);
it.skipIf(!ffmpeg)("encodes a silent frame stream and decodes a changing picture", async () => {
	const dir = await mkdtemp(join(tmpdir(), "demo-test-"));
	const video = join(dir, "test.mp4");
	function frame(color: string) {
		const data = execFileSync(ffmpeg!, [
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=" + color + ":size=320x180",
			"-frames:v",
			"1",
			"-c:v",
			"mjpeg",
			"-f",
			"image2pipe",
			"pipe:1",
		]);
		return { toJPEG: () => data, isEmpty: () => false } as NativeImage;
	}
	const first = frame("white"),
		next = frame("black");
	const encoder = startDemoEncoder(ffmpeg!, video, first, new AbortController());
	try {
		await sleep(250);
		encoder.paint(next);
		await sleep(250);
		const duration = await encoder.finish();
		expect(duration).toBeGreaterThanOrEqual(490);
		const bytes = execFileSync(ffmpeg!, [
			"-loglevel",
			"error",
			"-i",
			video,
			"-vf",
			"scale=1:1",
			"-pix_fmt",
			"gray",
			"-f",
			"rawvideo",
			"pipe:1",
		]);
		expect(bytes.length).toBe(Math.round((duration * 30) / 1000));
		expect(bytes[0]).toBeGreaterThan(200);
		expect(bytes[bytes.length - 1]).toBeLessThan(40);
	} finally {
		await encoder.close();
		await rm(dir, { recursive: true, force: true });
	}
});
