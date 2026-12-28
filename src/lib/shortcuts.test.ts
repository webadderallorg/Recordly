import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SHORTCUTS,
	findConflict,
	matchesShortcut,
	mergeWithDefaults,
	OPEN_EXPORT_MENU_SHORTCUT,
	serializeShortcuts,
} from "./shortcuts";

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

it.each([
	["Undo", { key: "z", ctrl: true }],
	["Redo", { key: "z", ctrl: true, shift: true }],
	["Redo", { key: "y", ctrl: true }],
])("reserves the fixed %s shortcut", (label, binding) => {
	expect(findConflict(binding, "splitClip", DEFAULT_SHORTCUTS)).toEqual({ type: "fixed", label });
});

it("leaves Cmd+Y available on macOS, where it is not a redo shortcut", () => {
	expect(findConflict({ key: "y", ctrl: true }, "splitClip", DEFAULT_SHORTCUTS, true)).toBeNull();
});
