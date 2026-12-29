import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import type { NativeImage } from "electron";
import { DemoError, height, width } from "./agentDemoScript";

export function startDemoEncoder(
	binary: string,
	path: string,
	first: NativeImage,
	controller: AbortController,
) {
	const fps = 30;
	const ff = spawn(
		binary,
		[
			"-nostdin",
			"-loglevel",
			"error",
			"-n",
			"-f",
			"image2pipe",
			"-framerate",
			String(fps),
			"-c:v",
			"mjpeg",
			"-i",
			"pipe:0",
			"-an",
			"-vf",
			`scale=${width}:${height}:flags=bicubic,setsar=1`,
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-preset",
			"veryfast",
			"-threads",
			"3",
			"-crf",
			"16",
			"-movflags",
			"+faststart",
			path,
		],
		{ stdio: ["pipe", "ignore", "ignore"], windowsHide: true },
	);
	const fail = () =>
		controller.abort(
			new DemoError("Could not encode the demo. Check FFmpeg and available space."),
		);
	const exit = new Promise<boolean>((resolve) => {
		ff.once("error", fail);
		ff.stdin.on("error", fail);
		ff.once("close", (code) => {
			if (code !== 0) fail();
			resolve(code === 0);
		});
	});
	let escalation: ReturnType<typeof setTimeout> | undefined;
	const stop = () => {
		if (ff.exitCode !== null || ff.signalCode !== null || escalation) return;
		ff.kill();
		// finish() can itself be waiting for close when the deadline expires.
		escalation = setTimeout(() => {
			if (ff.exitCode === null && ff.signalCode === null) ff.kill("SIGKILL");
		}, 1000);
	};
	void exit.then(() => clearTimeout(escalation));
	controller.signal.addEventListener("abort", stop, { once: true });
	let frames = 0;
	// A new paint must never replace older frames during encoder backpressure.
	// Queue compressed changes only, coalescing paints in the same frame.
	let bytes: Buffer;
	const changes: { frame: number; bytes: Buffer }[] = [];
	const started = performance.now();
	const clock = () => Math.round(performance.now() - started);
	function write(until = clock()) {
		try {
			if (controller.signal.aborted) return;
			const target = Math.floor((until * fps) / 1000) + 1;
			if (target - frames > fps * 3) throw Error("Encoder fell behind");
			if (ff.stdin.writableNeedDrain || frames >= target) return;
			if (!frames) bytes = first.toJPEG(93);
			while (frames < target) {
				while (changes.length && changes[0].frame <= frames) {
					bytes = changes.shift()!.bytes;
				}
				frames++;
				if (!ff.stdin.write(bytes)) break;
			}
		} catch {
			fail();
		}
	}
	const timer = setInterval(write, 16);
	write();
	return {
		clock,
		paint: (image: NativeImage) => {
			if (image.isEmpty() || controller.signal.aborted) return;
			const frame = Math.ceil((clock() * fps) / 1000);
			if (frame - frames > fps * 3) return fail();
			try {
				const next = { frame, bytes: image.toJPEG(93) };
				if (changes[changes.length - 1]?.frame === frame)
					changes[changes.length - 1] = next;
				else changes.push(next);
			} catch {
				fail();
			}
		},
		async finish() {
			clearInterval(timer);
			const end = clock();
			write(end);
			while (frames < Math.floor((end * fps) / 1000) + 1) {
				await sleep(10, undefined, { signal: controller.signal });
				write(end);
			}
			ff.stdin.end();
			if (!(await exit)) throw new DemoError("The demo could not be finalized.");
			return Math.round((frames * 1000) / fps);
		},
		async close() {
			clearInterval(timer);
			controller.signal.removeEventListener("abort", stop);
			if (ff.exitCode === null) stop();
			await exit;
		},
	};
}
