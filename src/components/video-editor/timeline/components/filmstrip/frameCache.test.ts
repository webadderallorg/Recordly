import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilmstripRequest } from "./filmstripWorker";
import {
	extractFilmstrip,
	extractFilmstripHover,
	extractFilmstripPoster,
	peekFilmstripFrames,
	peekFilmstripHover,
	peekFilmstripPoster,
} from "./frameCache";

vi.mock("@/lib/assetPath", () => ({ getRenderableVideoUrl: async (path: string) => path }));

class TestWorker {
	static jobs: TestWorker[] = [];
	request!: FilmstripRequest;
	onmessage?: ((event: { data: string | null }) => void) | null;
	terminate = vi.fn();
	postMessage(request: FilmstripRequest) {
		this.request = request;
		TestWorker.jobs.push(this);
	}
	emit(frame: string | null) {
		this.onmessage?.({ data: frame });
	}
}
async function job(index: number) {
	await vi.waitFor(() => expect(TestWorker.jobs[index]).toBeDefined(), { interval: 1 });
	return TestWorker.jobs[index];
}

describe("filmstrip preview jobs", () => {
	beforeEach(() => {
		TestWorker.jobs = [];
		vi.stubGlobal("Worker", TestWorker);
		vi.stubGlobal("VideoDecoder", class {});
		vi.stubGlobal("OffscreenCanvas", class {});
	});
	afterEach(() => vi.unstubAllGlobals());

	it("reveals successive frames before completion and paints hits ahead of a busy decoder", async () => {
		const path = "https://local.test/progress";
		const signal = new AbortController().signal;
		const paint = vi.fn();
		const result = extractFilmstrip(path, [25, 75], signal, { onFrame: paint });
		const first = await job(0);
		first.emit("first");
		expect(paint).toHaveBeenCalledWith(0, "first");
		expect(first.terminate).not.toHaveBeenCalled();
		const cached = vi.fn();
		const hit = extractFilmstrip(path, [25], signal, { onFrame: cached });
		expect(cached).toHaveBeenCalledWith(0, "first");
		expect(await hit).toEqual(["first"]);
		first.emit("second");
		expect(await result).toEqual(["first", "second"]);
		expect(first.terminate).toHaveBeenCalledOnce();
	});

	it("cancels the old source, discards late frames and starts the next clip", async () => {
		const paint = vi.fn();
		const old = new AbortController();
		const active = new AbortController();
		const a = extractFilmstrip("https://local.test/a", [50, 100], old.signal, {
			onFrame: paint,
		});
		const first = await job(0);
		first.emit("a0");
		const b = extractFilmstrip("https://local.test/b", [50, 100], active.signal, {
			onFrame: paint,
		});
		old.abort();
		first.emit("expired");
		expect(await a).toEqual([]);
		expect(first.terminate).toHaveBeenCalledOnce();
		const second = await job(1);
		second.emit("b0");
		second.emit("b1");
		expect(await b).toEqual(["b0", "b1"]);
		expect(paint.mock.calls).toEqual([
			[0, "a0"],
			[0, "b0"],
			[1, "b1"],
		]);
	});

	it("falls back only for missing tiles after a partial worker failure", async () => {
		const seeks: number[] = [];
		const video = new (class extends EventTarget {
			videoWidth = 640;
			videoHeight = 360;
			duration = 30;
			set src(_value: string) {
				this.dispatchEvent(new Event("loadeddata"));
			}
			get currentTime() {
				return seeks[seeks.length - 1] ?? 0;
			}
			set currentTime(value: number) {
				seeks.push(value);
				this.dispatchEvent(new Event("seeked"));
			}
			pause = vi.fn();
			removeAttribute = vi.fn();
			load = vi.fn();
		})();
		const canvas = {
			getContext: () => ({ drawImage: vi.fn() }),
			toBlob: (callback: BlobCallback) => callback(new Blob(["jpeg"])),
		};
		vi.stubGlobal("document", {
			createElement: (tag: string) => (tag === "video" ? video : canvas),
		});
		vi.stubGlobal(
			"FileReader",
			class {
				result = "native";
				onload!: () => void;
				readAsDataURL() {
					this.onload();
				}
			},
		);

		const result = extractFilmstrip(
			"https://local.test/fallback",
			[500, 1500],
			new AbortController().signal,
		);
		const first = await job(0);
		first.emit("first");
		first.emit(null);
		expect(await result).toEqual(["first", "native"]);
		expect(first.terminate).toHaveBeenCalledOnce();
		expect(seeks).toEqual([1.5]);
		expect(video.removeAttribute).toHaveBeenCalledWith("src");
		expect(video.load).toHaveBeenCalledOnce();
	});

	it("keeps moving tiles cached and aligns exact holds with missing worker slots", async () => {
		const path = "https://local.test/held";
		const signal = new AbortController().signal;
		const initial = extractFilmstrip(path, [3000, 9000], signal, { toleranceMs: 1500 });
		const first = await job(0);
		first.emit("moving");
		first.emit("approximate");
		await initial;
		const edited = extractFilmstrip(path, [3000, 9000, 15000], signal, {
			toleranceMs: [1500, 0, 1500],
		});
		const second = await job(1);
		expect(second.request).toMatchObject({ times: [9000, 15000], toleranceMs: [0, 1500] });
		second.emit("held");
		second.emit("tail");
		expect(await edited).toEqual(["moving", "held", "tail"]);
	});

	it("does not reuse wide keyframes after zooming, and only requests missing slots", async () => {
		const path = "https://local.test/zoom";
		const signal = new AbortController().signal;
		const wide = extractFilmstrip(path, [5000, 15000], signal, { toleranceMs: 2000 });
		const first = await job(0);
		first.emit("wide-a");
		first.emit("wide-b");
		await wide;
		const zoomed = extractFilmstrip(path, [5000, 5200], signal);
		const second = await job(1);
		expect(second.request).toMatchObject({ times: [5000, 5200], toleranceMs: 0 });
		second.emit("center");
		second.emit("next");
		expect(await zoomed).toEqual(["center", "next"]);
		const pan = extractFilmstrip(path, [5200, 5400, 5600], signal);
		const third = await job(2);
		expect(third.request.times).toEqual([5400, 5600]);
		third.emit("more");
		third.emit("last");
		expect(await pan).toEqual(["next", "more", "last"]);
	});
});

function simulateDecoder() {
	const rendered: number[] = [];
	let decoders = 0;
	let drawnTime = 0;

	class Video extends EventTarget {
		private seek = 0;
		duration = 4;
		videoWidth = 640;
		videoHeight = 360;
		set src(_: string) {
			this.dispatchEvent(new Event("loadeddata"));
		}
		get currentTime() {
			return this.seek;
		}
		set currentTime(next: number) {
			this.seek = next;
			this.dispatchEvent(new Event("seeked"));
		}
		pause() {}
		removeAttribute() {}
		load() {}
	}

	vi.stubGlobal(
		"FileReader",
		class {
			result: string | undefined;
			onload?: () => void;
			readAsDataURL() {
				this.result = drawnTime < 1 ? "black" : drawnTime < 2.75 ? "green" : "blue";
				this.onload?.();
			}
		},
	);
	vi.stubGlobal("document", {
		createElement: (tag: string) => {
			if (tag === "video") {
				decoders++;
				return new Video();
			}
			return {
				getContext: () => ({
					drawImage: (video: Video) => {
						drawnTime = video.currentTime;
						rendered.push(drawnTime);
					},
				}),
				toBlob: (callback: (blob: Blob) => void) => callback(new Blob()),
			};
		},
	});
	return { rendered, decoderCount: () => decoders };
}

afterEach(() => vi.unstubAllGlobals());

describe("preview proxy posters", () => {
	it("reads cached middle frames instead of a black first frame", async () => {
		const { decoderCount } = simulateDecoder();
		const path = "http://localhost:9000/recording.webm";
		const signal = new AbortController().signal;
		await extractFilmstrip(path, [0, 750, 2150, 3000], signal);
		await extractFilmstrip(`${path}:other`, [3000], signal);
		expect(peekFilmstripPoster(path, 4000)).toBe("green");
		expect(await extractFilmstripPoster(path, signal, 4000)).toBe("green");
		expect(peekFilmstripFrames(path).map(({ timeMs }) => timeMs)).toEqual([750, 2150, 3000]);
		expect(decoderCount()).toBe(2);
	});

	it("samples the actual midpoint once if no usable frame is cached", async () => {
		const { rendered, decoderCount } = simulateDecoder();
		const path = "cold.webm";
		const signal = new AbortController().signal;
		expect(await extractFilmstrip(path, [0], signal)).toEqual(["black"]);
		expect(peekFilmstripPoster(path)).toBeUndefined();
		expect(await extractFilmstripPoster(path, signal)).toBe("green");
		expect(await extractFilmstripPoster(path, signal)).toBe("green");
		expect(rendered).toEqual([0, 2]);
		expect(decoderCount()).toBe(2);
	});

	it("fills a clustered cache on hover, keeps chronological frames, and reuses them", async () => {
		const { decoderCount } = simulateDecoder();
		const path = "cluster.webm";
		const signal = new AbortController().signal;
		await extractFilmstrip(path, [950, 1050, 2000], signal);
		expect(peekFilmstripHover(path, 4000)).toEqual({
			images: ["black", "green"],
			needsSamples: true,
		});
		expect(await extractFilmstripHover(path, signal, 4000)).toEqual(["black", "green", "blue"]);
		expect(await extractFilmstripHover(path, signal, 4000)).toEqual(["black", "green", "blue"]);
		expect(decoderCount()).toBe(2);
	});

	it("does not decode after the menu is closed", async () => {
		const { decoderCount } = simulateDecoder();
		const controller = new AbortController();
		const request = extractFilmstripPoster("canceled.webm", controller.signal);
		controller.abort();
		expect(await request).toBeUndefined();
		expect(decoderCount()).toBe(0);
	});
});
