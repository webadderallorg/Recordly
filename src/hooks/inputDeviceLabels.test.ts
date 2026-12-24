import { afterEach, expect, it, vi } from "vitest";
import { createInputDeviceLister } from "./inputDeviceLabels";
import { acquireWebcamCapture } from "./webcamCapture";

afterEach(() => vi.unstubAllGlobals());

it.each([
	false,
	true,
])("retries a camera label request only for a live picker (reopened: %s)", async (reopened) => {
	const initial = Promise.withResolvers<MediaStream>();
	const stop = vi.fn();
	const getUserMedia = vi
		.fn()
		.mockReturnValueOnce(initial.promise)
		.mockResolvedValue({ active: true, getTracks: () => [{ stop }] });
	const enumerateDevices = vi.fn(async () => [
		{ kind: "videoinput", label: getUserMedia.mock.calls.length > 1 ? "Camera" : "" },
	]);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia, enumerateDevices } });
	const list = createInputDeviceLister("videoinput");
	const probe = async (stillRequested: () => boolean) =>
		(await acquireWebcamCapture("selected", "device-labels", stillRequested)).release;
	let open = true;
	const original = list(() => open, probe);
	await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
	open = false;
	const next = reopened ? list(() => true, probe) : undefined;
	if (next) await vi.waitFor(() => expect(enumerateDevices).toHaveBeenCalledTimes(2));
	initial.reject(new DOMException("Could not start video source", "NotReadableError"));
	await original;
	if (!next) expect(getUserMedia).toHaveBeenCalledOnce();
	const cameras = await (next ?? list(() => true, probe));
	expect(cameras[0].label).toBe("Camera");
	expect(getUserMedia).toHaveBeenCalledTimes(2);
	expect(stop).toHaveBeenCalledOnce();
});
