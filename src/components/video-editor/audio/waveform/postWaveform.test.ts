import { describe, expect, it, vi } from "vitest";
import { postWaveform, type WaveformWorkerRequest } from "./postWaveform";

describe("waveform PCM transfer", () => {
	it("transfers distinct and shared stereo channel buffers only once", () => {
		const pair = new Float32Array([0.25, 0.5, 0.75, 1]);
		const extra = new Float32Array([-1, -0.5]);
		const channels = [pair.subarray(0, 2), pair.subarray(2), extra];
		const postMessage = vi.fn((request: WaveformWorkerRequest, transfer?: Transferable[]) =>
			structuredClone(request, { transfer }),
		);
		postWaveform({ postMessage }, { requestId: 1, channels, samples: 2 });
		expect(postMessage).toHaveBeenCalledOnce();
		expect(postMessage.mock.calls[0][1]).toHaveLength(2);
		expect(postMessage.mock.results[0].value.channels.map((c: Float32Array) => [...c])).toEqual(
			[
				[0.25, 0.5],
				[0.75, 1],
				[-1, -0.5],
			],
		);
		expect(pair.byteLength + extra.byteLength).toBe(0);
	});

	it("clones without transferring when Web Audio buffers cannot be detached", () => {
		const request = { requestId: 2, channels: [new Float32Array([0.125])], samples: 1 };
		const postMessage = vi.fn().mockImplementationOnce(() => {
			throw new DOMException("Undetachable", "DataCloneError");
		});
		postWaveform({ postMessage }, request);
		expect(postMessage).toHaveBeenCalledTimes(2);
		expect(postMessage).toHaveBeenLastCalledWith(request);
	});

	it("does not retry unrelated worker errors", () => {
		const postMessage = vi.fn(() => {
			throw new Error("fatal");
		});
		expect(() =>
			postWaveform({ postMessage }, { requestId: 3, channels: [], samples: 1 }),
		).toThrow("fatal");
		expect(postMessage).toHaveBeenCalledOnce();
	});
});
