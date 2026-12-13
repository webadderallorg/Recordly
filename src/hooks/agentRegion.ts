// Only frames inside the approved rectangle enter the recorder. The original
// monitor stream stays in memory and follows the normal recorder cleanup path.
type Region = { x: number; y: number; width: number; height: number };
let pending: { sourceId: string; region: Region } | undefined;
export function prepareAgentRegion(sourceId: string, region?: Region) {
	pending = undefined;
	if (!region) return;
	if (
		!sourceId.startsWith("screen:") ||
		![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
		region.x < 0 ||
		region.y < 0 ||
		region.width <= 0 ||
		region.height <= 0 ||
		region.x + region.width > 1 ||
		region.y + region.height > 1
	)
		throw Error("Select a valid region inside a display.");
	pending = { sourceId, region: { ...region } };
}
export function clearAgentRegion() {
	pending = undefined;
}
export function agentRegion(sourceId: string) {
	if (pending && pending.sourceId !== sourceId) throw Error("The selected display changed.");
	return pending?.region;
}
export function regionPixels(region: Region, width: number, height: number) {
	// Round inward so that even fractional boundary pixels remain outside.
	const x = Math.ceil(width * region.x),
		y = Math.ceil(height * region.y);
	const w = 2 * Math.floor((width * (region.x + region.width) - x) / 2);
	const h = 2 * Math.floor((height * (region.y + region.height) - y) / 2);
	if (w < 2 || h < 2 || x + w > width || y + h > height)
		throw Error("Selected region is too small.");
	return { x, y, w, h };
}
export async function cropDisplayTrack(track: MediaStreamTrack, region: Region, portal: boolean) {
	if (portal && track.getSettings().displaySurface !== "monitor")
		throw Error("Choose an entire monitor in the portal to capture a region.");
	const video = document.createElement("video");
	video.muted = true;
	video.srcObject = new MediaStream([track]);
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d", { alpha: false });
	if (!ctx) throw Error("Area capture unavailable");
	await video.play();
	const width = video.videoWidth,
		height = video.videoHeight;
	const { x, y, w, h } = regionPixels(region, width, height);
	canvas.width = w;
	canvas.height = h;
	const output = canvas.captureStream(30).getVideoTracks()[0];
	if (!output) throw Error("Cannot capture the selected area");
	const stop = () => {
		video.pause();
		video.srcObject = null;
		if (output.readyState === "live") {
			output.stop();
			output.dispatchEvent(new Event("ended"));
		}
	};
	track.addEventListener("ended", stop, { once: true });
	const draw = () => {
		if (
			track.readyState === "ended" ||
			output.readyState === "ended" ||
			video.videoWidth !== width ||
			video.videoHeight !== height
		) {
			stop();
			return;
		}
		ctx.drawImage(video, x, y, w, h, 0, 0, w, h);
		video.requestVideoFrameCallback(draw);
	};
	draw();
	return output;
}
