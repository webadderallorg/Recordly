/**
 * Auto-video scripts: a JSON list of steps that Recordly performs on macOS
 * while recording (open an app or URL, move, click, type, press keys, scroll,
 * wait, and mark zooms).
 *
 * Coordinates are global screen points with the origin at the top-left of the
 * main display, the same space Electron's `screen` API and CGEvent use.
 * Displays left of or above the main display have negative coordinates.
 *
 * Example:
 * {
 *   "version": 1,
 *   "name": "Create a repo",
 *   "steps": [
 *     { "type": "open", "url": "https://github.com/new" },
 *     { "type": "wait", "ms": 2000 },
 *     { "type": "click", "x": 640, "y": 320 },
 *     { "type": "type", "text": "my-repo" },
 *     { "type": "key", "combo": "cmd+enter" }
 *   ]
 * }
 */

export const AUTO_VIDEO_SCRIPT_VERSION = 1;

export const AUTO_VIDEO_LIMITS = {
	maxSteps: 1000,
	maxWaitMs: 10 * 60 * 1000,
	maxMoveDurationMs: 10_000,
	maxTypeDelayMs: 2_000,
	maxTextLength: 10_000,
	maxScrollLines: 1_000,
	maxClickCount: 3,
} as const;

export const AUTO_VIDEO_DEFAULTS = {
	stepDelayMs: 400,
	moveDurationMs: 600,
	typeDelayMs: 60,
} as const;

export type MouseButton = "left" | "right" | "middle";
export type KeyModifier = "cmd" | "ctrl" | "alt" | "shift" | "fn";

export interface KeyCombo {
	key: string;
	modifiers: KeyModifier[];
}

export type AutoVideoStep =
	| { type: "open"; url: string }
	| { type: "open"; app: string }
	| { type: "move"; x: number; y: number; durationMs: number }
	| {
			type: "click";
			x: number;
			y: number;
			button: MouseButton;
			count: number;
			moveDurationMs: number;
	  }
	| { type: "type"; text: string; delayMs: number }
	| { type: "key"; combo: KeyCombo }
	| { type: "scroll"; dx: number; dy: number }
	| { type: "wait"; ms: number }
	| { type: "zoom" };

export type AutoVideoStepType = AutoVideoStep["type"];

export const AUTO_VIDEO_EXPORT_QUALITIES = ["medium", "good", "high", "source"] as const;
export type AutoVideoExportQuality = (typeof AUTO_VIDEO_EXPORT_QUALITIES)[number];

export interface AutoVideoScript {
	version: typeof AUTO_VIDEO_SCRIPT_VERSION;
	name?: string;
	/** Pause inserted after every step so viewers can follow along. */
	stepDelayMs: number;
	/** Export an MP4 automatically once the recording opens in the editor. */
	export: boolean;
	/**
	 * Where to save the MP4. Relative paths are resolved against the script's
	 * folder. When missing, the video is saved next to the script.
	 */
	output?: string;
	exportQuality: AutoVideoExportQuality;
	steps: AutoVideoStep[];
}

export type AutoVideoValidationResult =
	| { ok: true; script: AutoVideoScript }
	| { ok: false; errors: string[] };

const ROOT_FIELDS = [
	"version",
	"name",
	"stepDelayMs",
	"export",
	"output",
	"exportQuality",
	"steps",
	"comment",
];

const STEP_TYPES: readonly AutoVideoStepType[] = [
	"open",
	"move",
	"click",
	"type",
	"key",
	"scroll",
	"wait",
	"zoom",
];

const STEP_FIELDS: Record<AutoVideoStepType, readonly string[]> = {
	open: ["url", "app"],
	move: ["x", "y", "durationMs"],
	click: ["x", "y", "button", "count", "moveDurationMs"],
	type: ["text", "delayMs"],
	key: ["combo"],
	scroll: ["dx", "dy"],
	wait: ["ms"],
	zoom: [],
};

const MODIFIER_ALIASES: Record<string, KeyModifier> = {
	cmd: "cmd",
	command: "cmd",
	meta: "cmd",
	ctrl: "ctrl",
	control: "ctrl",
	alt: "alt",
	opt: "alt",
	option: "alt",
	shift: "shift",
	fn: "fn",
};

const MODIFIER_ORDER: readonly KeyModifier[] = ["ctrl", "alt", "shift", "cmd", "fn"];

const KEY_ALIASES: Record<string, string> = {
	return: "enter",
	esc: "escape",
	del: "forwarddelete",
	arrowup: "up",
	arrowdown: "down",
	arrowleft: "left",
	arrowright: "right",
	pgup: "pageup",
	pgdn: "pagedown",
};

const NAMED_KEYS = new Set([
	"enter",
	"tab",
	"space",
	"escape",
	"backspace",
	"forwarddelete",
	"up",
	"down",
	"left",
	"right",
	"home",
	"end",
	"pageup",
	"pagedown",
	...Array.from({ length: 20 }, (_, index) => `f${index + 1}`),
]);

/**
 * Single characters the input helper can press: the US ANSI keys plus the
 * characters typed with Shift on them. Must match `keyCodes` and
 * `shiftedCharacters` in electron/native/AutoVideoInputDriver.swift (a test
 * checks this), so an unpressable key fails validation instead of mid-recording.
 */
export const SINGLE_CHARACTER_KEYS: ReadonlySet<string> = new Set([
	..."abcdefghijklmnopqrstuvwxyz0123456789",
	..."=-][';\\,/.`",
	...'!@#$%^&*()_+{}|:"<>?~',
]);

type Fields = Record<string, unknown>;

function isPlainObject(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses a key combo such as "cmd+shift+4" or "Return". Returns null when the
 * combo is not one the injection helper can press.
 */
export function parseKeyCombo(input: string): KeyCombo | null {
	const parts = input
		.trim()
		.toLowerCase()
		.split("+")
		.map((part) => part.trim());
	// "cmd++" means Cmd and the plus key.
	if (parts.length >= 2 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") {
		parts.splice(-2, 2, "+");
	}
	if (parts.some((part) => part === "")) {
		return null;
	}

	const rawKey = parts.pop();
	if (rawKey === undefined) {
		return null;
	}

	const modifiers = new Set<KeyModifier>();
	for (const part of parts) {
		const modifier = MODIFIER_ALIASES[part];
		if (!modifier || modifiers.has(modifier)) {
			return null;
		}
		modifiers.add(modifier);
	}

	const key = KEY_ALIASES[rawKey] ?? rawKey;
	if (!SINGLE_CHARACTER_KEYS.has(key) && !NAMED_KEYS.has(key)) {
		return null;
	}

	return {
		key,
		modifiers: MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)),
	};
}

class StepReader {
	constructor(
		private readonly fields: Fields,
		private readonly path: string,
		private readonly errors: string[],
	) {}

	private fail(field: string, message: string) {
		this.errors.push(`${this.path ? `${this.path}.` : ""}${field} ${message}`);
	}

	has(field: string) {
		return this.fields[field] !== undefined;
	}

	coordinate(field: string): number {
		const value = this.fields[field];
		if (typeof value !== "number" || !Number.isFinite(value)) {
			this.fail(field, "must be a number");
			return 0;
		}
		return value;
	}

	integer(field: string, min: number, max: number, fallback?: number): number {
		const value = this.fields[field];
		if (value === undefined && fallback !== undefined) {
			return fallback;
		}
		if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
			this.fail(field, `must be a whole number from ${min} to ${max}`);
			return fallback ?? min;
		}
		return value;
	}

	string(field: string, maxLength: number, allowBlank = false): string {
		const value = this.fields[field];
		if (typeof value !== "string" || value === "" || (!allowBlank && value.trim() === "")) {
			this.fail(field, "must be a non-empty string");
			return "";
		}
		if (value.length > maxLength) {
			this.fail(field, `must be at most ${maxLength} characters`);
		}
		return value;
	}

	oneOf<T extends string>(field: string, options: readonly T[], fallback: T): T {
		const value = this.fields[field];
		if (value === undefined) {
			return fallback;
		}
		if (typeof value !== "string" || !options.includes(value as T)) {
			this.fail(field, `must be one of ${options.join(", ")}`);
			return fallback;
		}
		return value as T;
	}

	error(field: string, message: string) {
		this.fail(field, message);
	}
}

function readOpenStep(reader: StepReader): AutoVideoStep {
	const hasUrl = reader.has("url");
	const hasApp = reader.has("app");
	if (hasUrl === hasApp) {
		reader.error("url", 'or "app" is required, but not both');
		return { type: "open", url: "" };
	}
	if (hasApp) {
		return { type: "open", app: reader.string("app", 1024).trim() };
	}

	const url = reader.string("url", 4096).trim();
	if (url !== "") {
		let parsed: URL | null = null;
		try {
			parsed = new URL(url);
		} catch {
			parsed = null;
		}
		if (!parsed || !/^[a-z][a-z0-9+.-]*:$/i.test(parsed.protocol)) {
			reader.error("url", "must be a full URL such as https://example.com");
		}
	}
	return { type: "open", url };
}

function readStep(value: unknown, index: number, errors: string[]): AutoVideoStep | null {
	const path = `steps[${index}]`;
	if (!isPlainObject(value)) {
		errors.push(`${path} must be an object`);
		return null;
	}

	const type = value.type;
	if (typeof type !== "string" || !STEP_TYPES.includes(type as AutoVideoStepType)) {
		errors.push(`${path}.type must be one of ${STEP_TYPES.join(", ")}`);
		return null;
	}
	const stepType = type as AutoVideoStepType;

	const allowed = STEP_FIELDS[stepType];
	for (const field of Object.keys(value)) {
		if (field !== "type" && field !== "comment" && !allowed.includes(field)) {
			errors.push(`${path}.${field} is not allowed on a "${stepType}" step`);
		}
	}

	const reader = new StepReader(value, path, errors);
	const limits = AUTO_VIDEO_LIMITS;

	switch (stepType) {
		case "open":
			return readOpenStep(reader);
		case "move":
			return {
				type: "move",
				x: reader.coordinate("x"),
				y: reader.coordinate("y"),
				durationMs: reader.integer(
					"durationMs",
					0,
					limits.maxMoveDurationMs,
					AUTO_VIDEO_DEFAULTS.moveDurationMs,
				),
			};
		case "click":
			return {
				type: "click",
				x: reader.coordinate("x"),
				y: reader.coordinate("y"),
				button: reader.oneOf("button", ["left", "right", "middle"] as const, "left"),
				count: reader.integer("count", 1, limits.maxClickCount, 1),
				moveDurationMs: reader.integer(
					"moveDurationMs",
					0,
					limits.maxMoveDurationMs,
					AUTO_VIDEO_DEFAULTS.moveDurationMs,
				),
			};
		case "type":
			return {
				type: "type",
				text: reader.string("text", limits.maxTextLength, true),
				delayMs: reader.integer(
					"delayMs",
					0,
					limits.maxTypeDelayMs,
					AUTO_VIDEO_DEFAULTS.typeDelayMs,
				),
			};
		case "key": {
			const raw = reader.string("combo", 64);
			const combo = raw === "" ? null : parseKeyCombo(raw);
			if (raw !== "" && !combo) {
				reader.error("combo", `"${raw}" is not a key combo such as cmd+shift+4 or enter`);
			}
			return { type: "key", combo: combo ?? { key: "", modifiers: [] } };
		}
		case "scroll": {
			if (!reader.has("dx") && !reader.has("dy")) {
				reader.error("dy", 'or "dx" is required');
			}
			const dx = reader.integer("dx", -limits.maxScrollLines, limits.maxScrollLines, 0);
			const dy = reader.integer("dy", -limits.maxScrollLines, limits.maxScrollLines, 0);
			return { type: "scroll", dx, dy };
		}
		case "wait":
			return { type: "wait", ms: reader.integer("ms", 0, limits.maxWaitMs) };
		case "zoom":
			return { type: "zoom" };
	}
}

/**
 * Checks an already-parsed script and returns it with defaults filled in, or
 * every problem found (each prefixed with its location, e.g. "steps[2].x").
 */
export function validateAutoVideoScript(input: unknown): AutoVideoValidationResult {
	const errors: string[] = [];
	if (!isPlainObject(input)) {
		return { ok: false, errors: ["script must be a JSON object"] };
	}

	for (const field of Object.keys(input)) {
		if (!ROOT_FIELDS.includes(field)) {
			errors.push(`${field} is not a script field`);
		}
	}

	if (input.version !== AUTO_VIDEO_SCRIPT_VERSION) {
		errors.push(`version must be ${AUTO_VIDEO_SCRIPT_VERSION}`);
	}

	let name: string | undefined;
	if (input.name !== undefined) {
		if (typeof input.name !== "string") {
			errors.push("name must be a string");
		} else if (input.name.trim() !== "") {
			name = input.name.trim();
		}
	}

	const rootReader = new StepReader(input, "", errors);
	const stepDelayMs = rootReader.integer(
		"stepDelayMs",
		0,
		AUTO_VIDEO_LIMITS.maxWaitMs,
		AUTO_VIDEO_DEFAULTS.stepDelayMs,
	);

	let exportVideo = true;
	if (input.export !== undefined) {
		if (typeof input.export !== "boolean") {
			errors.push("export must be true or false");
		} else {
			exportVideo = input.export;
		}
	}

	let output: string | undefined;
	if (input.output !== undefined) {
		if (typeof input.output !== "string" || input.output.trim() === "") {
			errors.push("output must be a non-empty file path");
		} else if (!/\.mp4$/i.test(input.output.trim())) {
			errors.push("output must end in .mp4");
		} else {
			output = input.output.trim();
		}
	}

	const exportQuality = rootReader.oneOf("exportQuality", AUTO_VIDEO_EXPORT_QUALITIES, "good");

	const steps: AutoVideoStep[] = [];
	if (!Array.isArray(input.steps) || input.steps.length === 0) {
		errors.push("steps must be a non-empty list");
	} else if (input.steps.length > AUTO_VIDEO_LIMITS.maxSteps) {
		errors.push(`steps must have at most ${AUTO_VIDEO_LIMITS.maxSteps} entries`);
	} else {
		input.steps.forEach((value, index) => {
			const step = readStep(value, index, errors);
			if (step) {
				steps.push(step);
			}
		});
	}

	if (errors.length > 0) {
		return { ok: false, errors };
	}
	return {
		ok: true,
		script: {
			version: AUTO_VIDEO_SCRIPT_VERSION,
			...(name ? { name } : {}),
			stepDelayMs,
			export: exportVideo,
			...(output ? { output } : {}),
			exportQuality,
			steps,
		},
	};
}

/** Parses and validates the text of a script file. */
export function parseAutoVideoScript(text: string): AutoVideoValidationResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { ok: false, errors: [`script is not valid JSON: ${detail}`] };
	}
	return validateAutoVideoScript(parsed);
}
