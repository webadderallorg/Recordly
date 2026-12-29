import fs from "node:fs/promises";
import { TYPING_TELEMETRY_VERSION } from "../constants";
import type { TypingTelemetryPoint } from "../types";

export const MAX_TYPING_SECONDS = 36000;
const coarse = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10) / 10;
export function activityBucket({ timeMs, cx, cy }: TypingTelemetryPoint): TypingTelemetryPoint {
	return { timeMs: Math.floor(timeMs / 1000) * 1000, cx: coarse(cx), cy: coarse(cy) };
}

// Only accept the aggregate format. Never load or migrate legacy per-key data.
export function normalizeTypingTelemetrySamples(raw: unknown): TypingTelemetryPoint[] {
	if (
		!raw ||
		typeof raw !== "object" ||
		!("version" in raw) ||
		raw.version !== TYPING_TELEMETRY_VERSION ||
		!("samples" in raw) ||
		!Array.isArray(raw.samples) ||
		raw.samples.length > MAX_TYPING_SECONDS
	)
		return [];
	const result: TypingTelemetryPoint[] = [];
	for (const sample of raw.samples) {
		if (
			!sample ||
			typeof sample !== "object" ||
			Object.keys(sample).length !== 3 ||
			!Number.isSafeInteger(sample.timeMs) ||
			sample.timeMs < 0 ||
			sample.timeMs % 1000 !== 0 ||
			sample.timeMs <= (result[result.length - 1]?.timeMs ?? -1) ||
			!Number.isFinite(sample.cx) ||
			!Number.isFinite(sample.cy)
		)
			return [];
		const point = activityBucket(sample);
		if (point.cx !== sample.cx || point.cy !== sample.cy) return [];
		result.push(point);
	}
	return result;
}

export async function readTypingActivity(path: string) {
	const info = await fs.lstat(path);
	if (!info.isFile() || info.size > 4 * 1024 * 1024) return [];
	return normalizeTypingTelemetrySamples(JSON.parse(await fs.readFile(path, "utf8")));
}
