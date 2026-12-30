/**
 * Renderer and worker console warnings and errors, recorded by the main process.
 *
 * The renderer wraps console.warn/error, but that only sees calls made from page
 * JavaScript. Chromium's own messages (Content Security Policy blocks, failed loads,
 * WebGL context loss) and anything logged inside a worker never pass through it, and
 * a renderer that hangs or crashes loses its unsent entries. Electron reports all of
 * these to the main process, which writes them down as they happen.
 */

export const RENDERER_CONSOLE_LOG_LIMIT = 150;
const MAX_MESSAGE_CHARS = 2000;
const REPEAT_WINDOW_MS = 60_000;
const BURST_WINDOW_MS = 60_000;
const BURST_LIMIT = 40;
const MAX_TRACKED_MESSAGES = 500;
const FLUSH_DELAY_MS = 250;

export type RendererConsoleMessage = {
	level: "info" | "warning" | "error" | "debug";
	message: string;
	sourceId?: string;
	lineNumber?: number;
	surface: string;
};

type Repeat = { loggedAt: number; suppressed: number };

/** File name and line only: full URLs and paths can name the user or their projects. */
function sourceLocation(sourceId: string | undefined, lineNumber: number | undefined) {
	if (!sourceId) return undefined;
	const name = sourceId.split(/[?#]/)[0].split(/[\\/]/).pop();
	if (!name) return undefined;
	return lineNumber && lineNumber > 0 ? `${name}:${lineNumber}` : name;
}

/**
 * Matches the renderer's own console entries on the first line, so a feedback report
 * that holds both keeps one. The source goes on a second line for the same reason.
 */
export function formatRendererConsoleEntry(
	{ level, message, sourceId, lineNumber, surface }: RendererConsoleMessage,
	timestamp: Date,
	notes: string[] = [],
) {
	const text =
		message.length > MAX_MESSAGE_CHARS ? `${message.slice(0, MAX_MESSAGE_CHARS)}…` : message;
	const source = sourceLocation(sourceId, lineNumber);
	const details = [source ? `    at ${source}` : undefined, ...notes.map((note) => `    ${note}`)]
		.filter(Boolean)
		.join("\n");
	return `${timestamp.toISOString()} ${level === "error" ? "error" : "warn"}: [${surface}] ${text}${details ? `\n${details}` : ""}`;
}

/** Repeats that differ only by numbers (frame indexes, timings) count as one message. */
function repeatKey({ level, message, sourceId }: RendererConsoleMessage) {
	return `${level}|${sourceId ?? ""}|${message.slice(0, 400).replace(/\d+/g, "#")}`;
}

/**
 * Keeps warnings and errors, drops info and debug, and stops a message logged every
 * frame from pushing everything else out: each message is written at most once a minute
 * with a count of its repeats, and at most BURST_LIMIT entries are written a minute.
 */
export function createRendererConsoleRecorder(
	write: (entries: string[]) => unknown,
	now: () => number = Date.now,
) {
	const repeats = new Map<string, Repeat>();
	const recent: number[] = [];
	let dropped = 0;
	let buffered: string[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;

	const flush = () => {
		clearTimeout(timer);
		timer = undefined;
		if (!buffered.length) return;
		const entries = buffered;
		buffered = [];
		try {
			write(entries);
		} catch {
			// Logging must never affect the renderer that produced the message.
		}
	};

	const record = (input: RendererConsoleMessage) => {
		if (input.level !== "warning" && input.level !== "error") return;
		const at = now();
		const key = repeatKey(input);
		const repeat = repeats.get(key);
		if (repeat && at - repeat.loggedAt < REPEAT_WINDOW_MS) {
			repeat.suppressed++;
			return;
		}
		while (recent.length && at - recent[0] >= BURST_WINDOW_MS) recent.shift();
		if (recent.length >= BURST_LIMIT) {
			dropped++;
			return;
		}
		recent.push(at);
		const notes: string[] = [];
		if (repeat?.suppressed)
			notes.push(`repeated ${repeat.suppressed} more times in the previous minute`);
		if (dropped) notes.push(`${dropped} other console messages were dropped before this one`);
		dropped = 0;
		repeats.delete(key);
		repeats.set(key, { loggedAt: at, suppressed: 0 });
		if (repeats.size > MAX_TRACKED_MESSAGES) {
			const oldest = repeats.keys().next().value;
			if (oldest !== undefined) repeats.delete(oldest);
		}
		buffered.push(formatRendererConsoleEntry(input, new Date(at), notes));
		timer ??= setTimeout(flush, FLUSH_DELAY_MS);
	};

	return { record, flush };
}
