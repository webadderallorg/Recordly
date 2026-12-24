import { beforeEach, expect, it, vi } from "vitest";

const exec = vi.hoisted(() => vi.fn());
vi.mock("./constants", () => ({ execFileAsync: exec }));

import { createMetalValidation } from "./metalValidation";

const digest = "SHA256:" + "a".repeat(64);
const packets = Array.from({ length: 600 }, (_, i) => ({
	pts: i * 2000,
	size: "234",
	flags: i % 30 === 0 ? "K__" : "___",
	data_hash: digest,
}));
function scan(part = packets) {
	return {
		packets: part,
		streams: [
			{
				duration: "20",
				time_base: "1/60000",
				extradata_hash: digest,
				nb_read_frames: String(part.length),
			},
		],
	};
}
function mockProbe(
	head = scan(packets.slice(0, 450)),
	tail = scan(packets.slice(450)),
	final = scan(),
) {
	for (const data of [head, tail, final]) {
		exec.mockResolvedValueOnce({ stdout: JSON.stringify(data), stderr: "" });
	}
}
beforeEach(() => {
	exec.mockReset();
});
it("decodes the whole stream across the keyframe and checks the finalized packet table", async () => {
	mockProbe();
	const check = createMetalValidation("ffprobe", "out.mp4", 20, 30)!;
	check.begin();
	check.begin();
	expect(exec).toHaveBeenCalledTimes(1);
	expect(exec.mock.calls[0][1]).toEqual(expect.arrayContaining(["-count_frames", "%+#450"]));
	expect(await check.finish()).toBe(true);
	expect(exec.mock.calls[1][1]).toEqual(expect.arrayContaining(["-count_frames", "15%"]));
	expect(exec.mock.calls[2][1]).not.toContain("-read_intervals");
});
it.each([
	"missing frame",
	"seek landed early",
	"replaced packet",
	"changed timestamp",
	"changed parameters",
	"short file",
	"not keyframe",
])("requests a full decode on %s", async (problem) => {
	const head = scan(packets.slice(0, 450)),
		tail = scan(packets.slice(450)),
		final = structuredClone(scan());
	if (problem === "missing frame") head.streams[0].nb_read_frames = "449";
	if (problem === "seek landed early") tail.packets = packets.slice(420, 570);
	if (problem === "replaced packet") final.packets[6].data_hash = "SHA256:" + "b".repeat(64);
	if (problem === "changed timestamp") final.packets[500].pts++;
	if (problem === "changed parameters")
		head.streams[0].extradata_hash = "SHA256:" + "b".repeat(64);
	if (problem === "short file") final.streams[0].duration = "15";
	if (problem === "not keyframe") {
		tail.packets[0] = { ...tail.packets[0], flags: "___" };
		final.packets[450].flags = "___";
	}
	mockProbe(head, tail, final);
	const check = createMetalValidation("ffprobe", "out.mp4", 20, 30)!;
	check.begin();
	expect(await check.finish()).toBe(false);
});
it("uses normal validation when the writer emits no early progress or a probe fails", async () => {
	const check = createMetalValidation("ffprobe", "out.mp4", 20, 30)!;
	expect(await check.finish()).toBe(false);
	exec.mockRejectedValue(new Error("incomplete index"));
	check.begin();
	expect(await check.finish()).toBe(false);
});
it("cancels the early probe when rendering fails", async () => {
	const check = createMetalValidation("ffprobe", "out.mp4", 20, 30)!;
	exec.mockRejectedValue(new Error("aborted"));
	check.begin();
	check.cancel();
	expect(exec.mock.calls[0][2].signal.aborted).toBe(true);
	expect(await check.finish()).toBe(false);
	expect(exec).toHaveBeenCalledTimes(1);
});
it("leaves short clips, fractional rates and oversized packet tables on the existing scan", () => {
	for (const [seconds, rate] of [
		[5, 30],
		[60, 29.97],
		[3600, 60],
	])
		expect(createMetalValidation("ffprobe", "file", seconds, rate)).toBeUndefined();
});
