import { Input, type InputAudioTrack } from "mediabunny";
import { afterEach, expect, it, vi } from "vitest";
import { convertPreviewProxy } from "./convert";

afterEach(() => vi.restoreAllMocks());

it.each([
	false,
	true,
])("rejects ambiguous audio before encoding or requesting native HDR (retry: %s)", async (toneMapHdr) => {
	vi.spyOn(Input.prototype, "getAudioTracks").mockResolvedValue([
		{ id: 1 },
		{ id: 2 },
	] as InputAudioTrack[]);
	const write = vi.fn();
	await expect(
		convertPreviewProxy(
			{ source: new Blob(), target: new WritableStream({ write }), toneMapHdr },
			vi.fn(),
		),
	).rejects.toMatchObject({
		name: "NotSupportedError",
		message: "Multiple preview audio tracks",
	});
	expect(write).not.toHaveBeenCalled();
});
