import { execFileAsync } from "./constants";
import { validateNativeVideoStreamStats } from "./validation";

type Packet = { pts: number; size: string; flags: string; data_hash: string };
type Scan = {
	packets: Packet[];
	streams: Array<{
		duration: string;
		time_base: string;
		nb_read_frames?: string;
		extradata_hash: string;
	}>;
};

const hash = /^SHA256:[a-f0-9]{64}$/;

// The writer flattens the temporary fragments when it closes the MP4. Only
// reuse the earlier decode if the final packet table and codec config agree.
function matches(scan: Scan, final: Scan, offset: number, count: number) {
	const stream = scan.streams[0];
	const output = final.streams[0];
	return (
		scan.packets.length === count &&
		Number(stream.nb_read_frames) === count &&
		stream.time_base === output.time_base &&
		stream.extradata_hash === output.extradata_hash &&
		scan.packets[0]?.flags.startsWith("K") &&
		scan.packets.every((packet, i) => {
			const other = final.packets[offset + i];
			return (
				Number.isSafeInteger(packet.pts) &&
				packet.pts === other.pts &&
				packet.flags === other.flags &&
				packet.size === other.size &&
				hash.test(packet.data_hash) &&
				packet.data_hash === other.data_hash
			);
		})
	);
}

export function createMetalValidation(
	ffprobe: string,
	path: string,
	durationSec: number,
	frameRate: number,
) {
	const targetFrames = Math.ceil(durationSec * frameRate);
	// Short clips don't amortize extra probes. Bound packet metadata in the
	// main process and leave fractional rates to the full-file decoder.
	if (
		!Number.isInteger(frameRate) ||
		frameRate <= 0 ||
		durationSec < 15 ||
		targetFrames < 450 ||
		targetFrames > 36000
	)
		return;
	const startFrame = Math.round(targetFrames * 0.8);
	const splitSeconds = Math.floor(startFrame / frameRate) - 1;
	const split = splitSeconds * frameRate;
	const abort = new AbortController();
	async function scan(interval?: string): Promise<Scan> {
		const { stdout, stderr } = await execFileAsync(
			ffprobe,
			[
				"-v",
				"error",
				"-select_streams",
				"v:0",
				...(interval
					? ["-threads", "0", "-read_intervals", interval, "-count_frames"]
					: []),
				"-show_packets",
				"-show_data_hash",
				"sha256",
				"-show_entries",
				"packet=pts,size,flags,data_hash:stream=duration,time_base,nb_read_frames,extradata_hash",
				"-of",
				"json=compact=1",
				path,
			],
			{ signal: abort.signal, timeout: 120000, maxBuffer: 8 * 1024 * 1024 },
		);
		if (stderr.trim()) throw new Error("Unable to verify Metal packets");
		return JSON.parse(stdout);
	}
	let prefix: Promise<Scan | null> | undefined;
	return {
		startFrame,
		begin() {
			prefix ??= scan("%+#" + split).catch(() => null);
		},
		cancel() {
			abort.abort();
		},
		async finish() {
			if (!prefix || abort.signal.aborted) return false;
			try {
				const [head, tail, final] = await Promise.all([
					prefix,
					scan(splitSeconds + "%"),
					scan(),
				]);
				const stream = final.streams[0];
				if (
					!head ||
					!stream.time_base ||
					!hash.test(stream.extradata_hash) ||
					final.packets.length !== targetFrames ||
					!matches(head, final, 0, split) ||
					!matches(tail, final, split, targetFrames - split)
				)
					return false;
				const duration = Number(stream.duration);
				return (
					Number.isFinite(duration) &&
					validateNativeVideoStreamStats(
						{ frameCount: targetFrames, durationSec: duration, frameRate },
						{ durationSec, targetFrames },
					).length === 0
				);
			} catch {
				// A partial file may not have a complete index yet. The caller always
				// falls back to its normal full decode on missing or uncertain results.
				return false;
			} finally {
				abort.abort();
			}
		},
	};
}
