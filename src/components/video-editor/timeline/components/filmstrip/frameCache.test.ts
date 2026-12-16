import { afterEach, describe, expect, it, vi } from "vitest";
import {
	extractFilmstrip,
	extractFilmstripHover,
	extractFilmstripPoster,
	peekFilmstripFrames,
	peekFilmstripHover,
	peekFilmstripPoster,
} from "./frameCache";

vi.mock("@/lib/assetPath", () => ({
	getRenderableVideoUrl: async (path: string) => path,
}));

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
				toDataURL: () => (drawnTime < 1 ? "black" : drawnTime < 2.75 ? "green" : "blue"),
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
