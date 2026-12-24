import { afterEach, expect, it, vi } from "vitest";
import { SourceRedactionCanvas } from "@/lib/exporter/sourceRedaction";
import { createBasicPreview } from "./basicPreview";

afterEach(() => vi.unstubAllGlobals());

function setup() {
	vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
	const context = { clearRect: vi.fn(), drawImage: vi.fn() };
	const canvas = {
		width: 1,
		height: 1,
		getContext: () => context,
	} as unknown as HTMLCanvasElement;
	const video = { videoWidth: 800, videoHeight: 400, readyState: 2 } as HTMLVideoElement;
	const masks = new SourceRedactionCanvas();
	const render = vi.spyOn(masks, "render");
	const preview = createBasicPreview(canvas, video, masks);
	const options = {
		annotations: [],
		cropRegion: { x: 0.25, y: 0, width: 0.5, height: 1 },
		timeMs: 2130,
	};
	return { context, canvas, video, render, preview, options };
}

it("uses the masked frame at the clip timeline position and crops it", () => {
	const { context, canvas, video, render, preview, options } = setup();
	const masked = {} as HTMLCanvasElement;
	render.mockReturnValue(masked);
	expect(preview.draw(options)).toBe(true);
	expect(render).toHaveBeenCalledWith(video, { ...options, width: 800, height: 400 });
	expect(context.drawImage).toHaveBeenCalledWith(masked, 200, 0, 400, 400, 0, 0, 400, 400);
	expect(canvas).toMatchObject({ width: 400, height: 400 });
});

it("clears a stale frame on seek and never falls back to raw video when redaction fails", () => {
	const { context, video, render, preview, options } = setup();
	expect(preview.draw(options)).toBe(true);
	expect(context.drawImage.mock.calls[0][0]).toBe(video);
	Object.assign(video, { seeking: true });
	expect(preview.draw(options)).toBe(false);
	expect(context.clearRect).toHaveBeenLastCalledWith(0, 0, 400, 400);
	Object.assign(video, { seeking: false });
	render.mockImplementationOnce(() => {
		throw new Error("Mask failed");
	});
	expect(() => preview.draw(options)).toThrow("Mask failed");
	expect(context.drawImage).toHaveBeenCalledTimes(1);
	expect(context.clearRect).toHaveBeenCalledTimes(3);
});
