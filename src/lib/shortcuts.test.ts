import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SHORTCUTS,
	FIXED_SHORTCUTS,
	findConflict,
	matchesShortcut,
	mergeWithDefaults,
	OPEN_EXPORT_MENU_SHORTCUT,
	SHORTCUT_ACTIONS,
	type ShortcutsConfig,
	serializeShortcuts,
} from "./shortcuts";

describe("shortcuts configuration and mergeWithDefaults", () => {
	it("preserves valid saved shortcuts", () => {
		const saved: Partial<ShortcutsConfig> = {
			splitClip: { key: "x" },
		};
		const merged = mergeWithDefaults(saved);
		expect(merged.splitClip).toEqual({ key: "x" });
		expect(merged.addZoom).toEqual(DEFAULT_SHORTCUTS.addZoom);
	});

	it("rejects saved shortcuts that conflict with FIXED_SHORTCUTS", () => {
		const saved: Partial<ShortcutsConfig> = {
			// Comma is a fixed shortcut for Step Backward 1 Frame
			splitClip: { key: "," },
			// Period is a fixed shortcut for Step Forward 1 Frame
			addAnnotation: { key: "." },
		};
		const merged = mergeWithDefaults(saved);
		expect(merged.splitClip).toEqual(DEFAULT_SHORTCUTS.splitClip);
		expect(merged.addAnnotation).toEqual(DEFAULT_SHORTCUTS.addAnnotation);
	});

	it("avoids duplicate bindings when a rejected saved shortcut's default is already taken", () => {
		const merged = mergeWithDefaults({
			addZoom: { key: "b", ctrl: true },
			splitClip: { key: "," },
		});
		expect(merged.addZoom).toEqual({ key: "b", ctrl: true });
		expect(merged.splitClip).not.toEqual({ key: "b", ctrl: true });
		expect(findConflict(merged.splitClip, "splitClip", merged)).toBeNull();
		expect(findConflict(merged.addZoom, "addZoom", merged)).toBeNull();
	});

	it("skips Undo and Redo when repairing a reserved shortcut with occupied Z variants", () => {
		const merged = mergeWithDefaults({
			addZoom: { key: "," },
			splitClip: { key: "z" },
			trimStart: { key: "z", shift: true },
			trimEnd: { key: "z", alt: true },
			addAnnotation: { key: "z", alt: true, shift: true },
		});
		for (const shift of [false, true]) {
			expect(findConflict({ key: "z", ctrl: true, shift }, "addZoom", merged)).toEqual({
				type: "fixed",
				label: shift ? "Redo" : "Undo",
			});
		}
		expect(findConflict(merged.addZoom, "addZoom", merged)).toBeNull();
	});

	it("preserves all saved variants when a rejected shortcut needs a different key", () => {
		const saved = {
			addZoom: { key: "b" },
			splitClip: { key: "arrowleft" },
			trimStart: { key: "b", shift: true },
			trimEnd: { key: "b", alt: true },
			addAnnotation: { key: "b", shift: true, alt: true },
			addKeyframe: { key: "b", ctrl: true },
			deleteSelected: { key: "b", ctrl: true, shift: true },
			duplicateSelected: { key: "b", ctrl: true, alt: true },
			playPause: { key: "b", ctrl: true, shift: true, alt: true },
		};
		const merged = mergeWithDefaults(saved);
		for (const action of SHORTCUT_ACTIONS) {
			expect(findConflict(merged[action], action, merged)).toBeNull();
			if (action !== "splitClip") expect(merged[action]).toEqual(saved[action]);
		}
	});

	it("repairs rejected trimStart and trimEnd bindings without colliding with accepted shortcuts", () => {
		const merged = mergeWithDefaults({
			addZoom: { key: "q" },
			trimStart: { key: "," },
			addAnnotation: { key: "w" },
			trimEnd: { key: "." },
		});
		expect(merged.addZoom).toEqual({ key: "q" });
		expect(merged.trimStart).toEqual({ key: "q", shift: true });
		expect(merged.addAnnotation).toEqual({ key: "w" });
		expect(merged.trimEnd).toEqual({ key: "w", shift: true });
		expect(findConflict(merged.trimStart, "trimStart", merged)).toBeNull();
		expect(findConflict(merged.trimEnd, "trimEnd", merged)).toBeNull();
	});

	it("contains frame stepping and timeline jump in FIXED_SHORTCUTS", () => {
		const labels = FIXED_SHORTCUTS.map((s) => s.label);
		expect(labels).toContain("Step Backward 1 Frame");
		expect(labels).toContain("Step Forward 1 Frame");
		expect(labels).toContain("Step Backward 1s");
		expect(labels).toContain("Step Forward 1s");
		expect(labels).toContain("Jump to Previous Clip Start, Zoom Start, or Keyframe");
		expect(labels).toContain("Jump to Next Clip Start, Zoom Start, or Keyframe");
	});
});

describe("split shortcut migration", () => {
	it("updates an existing saved C default to the primary-modifier B binding", () => {
		expect(
			mergeWithDefaults({ ...DEFAULT_SHORTCUTS, splitClip: { key: "c" } }).splitClip,
		).toEqual({ key: "b", ctrl: true });
	});
	it("preserves a customized split shortcut", () => {
		expect(mergeWithDefaults({ splitClip: { key: "x", shift: true } }).splitClip).toEqual({
			key: "x",
			shift: true,
		});
	});
	it("does not overwrite another action's custom Cmd/Ctrl+B binding", () => {
		expect(
			mergeWithDefaults({ splitClip: { key: "c" }, addZoom: { key: "b", ctrl: true } })
				.splitClip,
		).toEqual({ key: "c" });
	});
});

it("does not migrate an explicitly saved C binding on subsequent loads", () => {
	const first = mergeWithDefaults({ ...DEFAULT_SHORTCUTS, splitClip: { key: "c" } });
	const manual = serializeShortcuts({
		...first,
		splitClip: { key: "c" },
		addAnnotation: { key: "p", shift: true },
	});
	expect(mergeWithDefaults(manual)).toMatchObject({
		splitClip: { key: "c" },
		addAnnotation: { key: "p", shift: true },
	});
	expect(mergeWithDefaults(serializeShortcuts(mergeWithDefaults(manual))).splitClip).toEqual({
		key: "c",
	});
});
it("does not retry a collision-skipped migration after the user changes the conflict", () => {
	const first = serializeShortcuts(
		mergeWithDefaults({ splitClip: { key: "c" }, addZoom: { key: "b", ctrl: true } }),
	);
	expect(mergeWithDefaults({ ...first, addZoom: { key: "z" } }).splitClip).toEqual({ key: "c" });
});

it("preserves saved Q and W bindings when adding the new trim shortcuts", () => {
	const merged = mergeWithDefaults({
		version: 1,
		addZoom: { key: "q" },
		addAnnotation: { key: "w" },
		addKeyframe: { key: "w", shift: true },
	});
	expect(merged).toMatchObject({
		addZoom: { key: "q" },
		addAnnotation: { key: "w" },
		addKeyframe: { key: "w", shift: true },
		trimStart: { key: "q", shift: true },
		trimEnd: { key: "w", alt: true },
	});
	expect(mergeWithDefaults(serializeShortcuts(merged))).toEqual(merged);
});

it("recognizes a macOS Option letter when the shortcut emits a symbol", () => {
	const optionW = { key: "w", alt: true };
	const event = {
		key: "∑",
		code: "KeyW",
		altKey: true,
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
	} as KeyboardEvent;
	expect(matchesShortcut(event, optionW, true)).toBe(false);
	expect(matchesShortcut(event, optionW, true, "option")).toBe(true);
	expect(matchesShortcut({ ...event, code: "KeyQ" }, optionW, true, "option")).toBe(false);
	expect(matchesShortcut({ ...event, key: "z" }, optionW, true, "option")).toBe(false);
	expect(matchesShortcut({ ...event, shiftKey: true }, optionW, true, "option")).toBe(false);
	expect(matchesShortcut(event, { key: "∑", alt: true }, true)).toBe(true);
	expect(matchesShortcut(event, optionW, false, "option")).toBe(false);
});

it("recognizes the primary clipboard letter on a non-Latin layout", () => {
	const copy = { key: "c", ctrl: true };
	const event = {
		key: "с",
		code: "KeyC",
		ctrlKey: true,
		altKey: false,
		shiftKey: false,
	} as KeyboardEvent;
	expect(matchesShortcut(event, copy, false, "primary")).toBe(true);
	expect(matchesShortcut({ ...event, altKey: true }, copy, false, "primary")).toBe(false);
	expect(matchesShortcut({ ...event, ctrlKey: false }, copy, false, "primary")).toBe(false);
});

const providerHooks = vi.hoisted(() => {
	const slots: unknown[] = [];
	let cursor = 0;
	let effects: (() => void)[] = [];
	return {
		reset() {
			slots.length = 0;
			cursor = 0;
			effects = [];
		},
		render<T>(factory: () => T): T {
			cursor = 0;
			effects = [];
			const result = factory();
			for (const effect of effects) effect();
			return result;
		},
		useCallback: <T>(callback: T) => callback,
		useMemo: <T>(factory: () => T) => factory(),
		useRef<T>(current: T) {
			const index = cursor++;
			slots[index] ??= { current };
			return slots[index] as { current: T };
		},
		useState<T>(initial: T) {
			const index = cursor++;
			let state = slots[index] as { value: T; set: (value: T) => void } | undefined;
			if (!state) {
				const created = {
					value: initial,
					set: (value: T) => {
						created.value = value;
					},
				};
				slots[index] = created;
				state = created;
			}
			return [state.value, state.set] as const;
		},
		useEffect(effect: () => void, _deps: readonly unknown[]) {
			const index = cursor++;
			if (!slots[index]) {
				slots[index] = true;
				effects.push(effect);
			}
		},
	};
});
vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	...providerHooks,
}));
vi.mock("@/utils/platformUtils", () => ({ isMac: async () => false }));

import { ShortcutsProvider } from "../contexts/ShortcutsContext";

function provider() {
	return providerHooks.render(() => ShortcutsProvider({ children: null })).props.value;
}
const flushProvider = async () => {
	await Promise.resolve();
	await Promise.resolve();
};
afterEach(() => vi.unstubAllGlobals());

it("persists the migration once, orders its write before manual C, and preserves C after reload", async () => {
	providerHooks.reset();
	let stored = { ...DEFAULT_SHORTCUTS, splitClip: { key: "c" } } as Record<string, unknown>;
	let finishMigration!: () => void;
	const save = vi.fn((config: Record<string, unknown>) => {
		if (save.mock.calls.length === 1)
			return new Promise((resolve) => {
				finishMigration = () => {
					stored = config;
					resolve({ success: true });
				};
			});
		stored = config;
		return Promise.resolve({ success: true });
	});
	vi.stubGlobal("window", {
		electronAPI: { getShortcuts: async () => stored, saveShortcuts: save },
	});
	provider();
	await flushProvider();
	expect(save).toHaveBeenCalledWith(
		expect.objectContaining({ version: 1, splitClip: { key: "b", ctrl: true } }),
	);
	const current = provider();
	const manual = { ...current.shortcuts, splitClip: { key: "c" } };
	current.setShortcuts(manual);
	const saving = current.persistShortcuts(manual);
	await flushProvider();
	expect(save).toHaveBeenCalledTimes(1);
	finishMigration();
	await saving;
	expect(stored).toMatchObject({ version: 1, splitClip: { key: "c" } });
	providerHooks.reset();
	provider();
	await flushProvider();
	expect(provider().shortcuts.splitClip).toEqual({ key: "c" });
	expect(save).toHaveBeenCalledTimes(2);
});

it("does not hydrate or migrate over a manual save while the initial load is delayed", async () => {
	providerHooks.reset();
	let load!: (value: unknown) => void;
	const saved = vi.fn(async () => ({ success: true }));
	vi.stubGlobal("window", {
		electronAPI: {
			getShortcuts: () =>
				new Promise((resolve) => {
					load = resolve;
				}),
			saveShortcuts: saved,
		},
	});
	const current = provider();
	const manual = { ...DEFAULT_SHORTCUTS, splitClip: { key: "c" } };
	current.setShortcuts(manual);
	await current.persistShortcuts(manual);
	load({ ...DEFAULT_SHORTCUTS, splitClip: { key: "c" } });
	await flushProvider();
	expect(provider().shortcuts.splitClip).toEqual({ key: "c" });
	expect(saved).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ version: 1, splitClip: { key: "c" } }),
	);
});

describe("open export menu shortcut", () => {
	const keyEvent = (init: Partial<KeyboardEvent>) =>
		({
			altKey: false,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			...init,
		}) as KeyboardEvent;

	it("matches Ctrl+E on Windows/Linux and Cmd+E on macOS only", () => {
		expect(
			matchesShortcut(
				keyEvent({ key: "e", ctrlKey: true }),
				OPEN_EXPORT_MENU_SHORTCUT,
				false,
			),
		).toBe(true);
		expect(
			matchesShortcut(keyEvent({ key: "e", metaKey: true }), OPEN_EXPORT_MENU_SHORTCUT, true),
		).toBe(true);
		expect(matchesShortcut(keyEvent({ key: "e" }), OPEN_EXPORT_MENU_SHORTCUT, false)).toBe(
			false,
		);
		expect(
			matchesShortcut(
				keyEvent({ key: "e", ctrlKey: true, shiftKey: true }),
				OPEN_EXPORT_MENU_SHORTCUT,
				false,
			),
		).toBe(false);
	});

	it("matches the physical E key on non-Latin layouts, as the export menu calls it", () => {
		const cyrillic = keyEvent({ key: "у", code: "KeyE", ctrlKey: true });
		expect(matchesShortcut(cyrillic, OPEN_EXPORT_MENU_SHORTCUT, false)).toBe(false);
		expect(matchesShortcut(cyrillic, OPEN_EXPORT_MENU_SHORTCUT, false, "primary")).toBe(true);
		expect(
			matchesShortcut(
				{ ...cyrillic, altKey: true },
				OPEN_EXPORT_MENU_SHORTCUT,
				false,
				"primary",
			),
		).toBe(false);
	});

	it("is reserved so a configurable action cannot take it", () => {
		expect(findConflict(OPEN_EXPORT_MENU_SHORTCUT, "addZoom", DEFAULT_SHORTCUTS)).toEqual({
			type: "fixed",
			label: "Open Export Menu",
		});
	});
});
