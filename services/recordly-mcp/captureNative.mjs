import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export function registerNativeCapture({ tool, send, ProjectError }) {
	const call = (op, args = {}, signal) => send({ ...args, kind: "capture", op }, signal);
	const status = () => call("status");
	const recordingId = z.string().min(1).max(80);
	tool(
		"list_capture_sources",
		"List Recordly recorder screens and windows with source IDs and current HUD audio and camera settings. Wayland uses an interactive system picker. Does not return screenshots.",
		{},
		() => call("list"),
	);
	tool(
		"native_recording_status",
		"Inspect the Recordly recorder, including a manual take, current recording ID, active inputs and last finalized take.",
		{},
		status,
	);
	tool(
		"start_native_recording",
		"Start the visible Recordly recorder with its normal countdown and cursor tracking. Use list_capture_sources first. All three input flags must match the HUD, only opt in with permission. On supported Mac screens only, area uses absolute desktop points with even dimensions. On Windows and Linux use region with fractions of the monitor (0 to 1) for in-stream crop. In the Wayland picker select a monitor to crop. Native capture may raise a target window. Keep Windows targets unobscured. For background Mac window capture use start_recording instead. Check native_recording_status until recording.",
		{
			sourceId: z.string().regex(/^[a-f0-9]{64}$/),
			area: z
				.object({
					x: z.int(),
					y: z.int(),
					width: z.int().min(32).multipleOf(2),
					height: z.int().min(32).multipleOf(2),
				})
				.strict()
				.optional(),
			region: z
				.object({
					x: z.number().min(0).lt(1),
					y: z.number().min(0).lt(1),
					width: z.number().positive().max(1),
					height: z.number().positive().max(1),
				})
				.strict()
				.refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1)
				.optional(),
			microphone: z.boolean().default(false),
			systemAudio: z.boolean().default(false),
			webcam: z.boolean().default(false),
		},
		(args) => call("start", args),
		false,
	);
	for (const [key, op, description] of [
		["pause_recording", "pause", "Pause an active native Recordly take."],
		["resume_recording", "resume", "Resume a paused native Recordly take."],
		[
			"stop_native_recording",
			"stop",
			"Stop a native take and finalize it in the app. Wait for completion with wait_for_recording using the same ID.",
		],
	])
		tool(
			key,
			description +
				" Use native_recording_status for the ID. Does not control the separate background window helper.",
			{ recordingId },
			(args) => call(op, args),
			false,
		);
	tool(
		"wait_for_recording",
		"Wait for the current or next manual Recordly take to finish, or a specific native recording ID. Returns the saved main video name at editor handoff. Audio and camera processing can still be finishing. Timeout leaves the recorder untouched.",
		{
			recordingId: recordingId.optional(),
			timeoutSeconds: z.int().min(1).max(300).default(45),
		},
		async ({ recordingId, timeoutSeconds }) => {
			const deadline = performance.now() + timeoutSeconds * 1000;
			let target = recordingId;
			let first = true;
			let before;
			while (performance.now() < deadline) {
				const remaining = Math.ceil(deadline - performance.now());
				if (remaining <= 0) break;
				const signal = AbortSignal.timeout(remaining);
				let state;
				try {
					state = await call("status", target ? { recordingId: target } : {}, signal);
				} catch (error) {
					if (signal.aborted) break;
					throw error;
				}
				if (signal.aborted || performance.now() >= deadline) break;
				const completed = state.completed;
				if (first) {
					before = completed?.recordingId;
					first = false;
				}
				// A later take may already be active when the previous receipt arrives.
				if (
					completed &&
					(target ? completed.recordingId === target : completed.recordingId !== before)
				)
					return { status: "completed", ...completed };
				target ??= state.recordingId;
				if (target && state.recordingId !== target)
					throw new ProjectError(
						"Take unavailable, canceled, failed or receipt expired (last 100 takes this app session). Inspect Recordly.",
					);
				await delay(Math.min(750, Math.ceil(deadline - performance.now())));
			}
			return { status: "timeout", recordingId: target };
		},
	);
}
