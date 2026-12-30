import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { iosCaptureMetadata } from "@/shared/__fixtures__/iosCaptureMetadata";
import { DEFAULT_EDITOR_PREFERENCES } from "../editorPreferences";
import { useAppearanceState } from "../state/useAppearanceState";
import { applyFreshDeviceDefaults, type FreshDeviceState } from "./recordingCapture";

function renderSourceChanges(steps: ((state: FreshDeviceState) => void)[]) {
	const snapshots: { cursor: boolean; radius: number; suppressSave: boolean }[] = [];
	function Editor() {
		const appearance = useAppearanceState({
			...DEFAULT_EDITOR_PREFERENCES,
			showCursor: true,
			borderRadius: 12,
		});
		const [step, setStep] = useState(0);
		const state = {
			appearance,
			project: { setCaptureMetadata: vi.fn() },
			timeline: { setCursorTelemetry: vi.fn(), setCursorTelemetrySourcePath: vi.fn() },
			restoringPreferencesRef: { current: false },
		} as unknown as FreshDeviceState;
		if (steps[step]) {
			steps[step](state);
			setStep(step + 1);
		}
		snapshots.push({
			cursor: appearance.showCursor,
			radius: appearance.borderRadius,
			suppressSave: state.restoringPreferencesRef.current,
		});
		return null;
	}
	renderToStaticMarkup(createElement(Editor));
	return snapshots;
}

const phone = (state: FreshDeviceState) => applyFreshDeviceDefaults(iosCaptureMetadata, state);
const desktop = (state: FreshDeviceState) => applyFreshDeviceDefaults(undefined, state);

it("restores the original cursor and radius after consecutive phone takes without saving either transition", () => {
	const frames = renderSourceChanges([phone, phone, desktop]);
	expect(frames[1]).toMatchObject({ cursor: false, radius: 0 });
	expect(frames[1].suppressSave).toBe(true);
	expect(frames[2].suppressSave).toBe(true);
	expect(frames[3]).toMatchObject({ cursor: true, radius: 12 });
});

it("restores only unedited defaults and preserves an explicit return to zero", () => {
	const frames = renderSourceChanges([
		phone,
		({ appearance }) => appearance.setBorderRadius(8),
		({ appearance }) => appearance.setBorderRadius(0),
		desktop,
	]);
	expect(frames[4]).toMatchObject({ cursor: true, radius: 0 });
});

it("leaves saved project settings intact after switching away from a phone take", () => {
	const frames = renderSourceChanges([
		phone,
		({ appearance }) => {
			appearance.setShowCursor(false);
			appearance.setBorderRadius(16);
		},
		desktop,
	]);
	expect(frames[2].suppressSave).toBe(false);
	expect(frames[3]).toMatchObject({ cursor: false, radius: 16 });
});

it("keeps an explicit edit made while another phone import is pending", () => {
	let captured: FreshDeviceState["appearance"];
	const frames = renderSourceChanges([
		phone,
		({ appearance }) => {
			captured = appearance;
			appearance.setBorderRadius(8);
		},
		(state) => phone({ ...state, appearance: captured }),
		desktop,
	]);
	expect(frames[2]).toMatchObject({ radius: 8, suppressSave: true });
	expect(frames[3].radius).toBe(0);
	expect(frames[4].radius).toBe(8);
});
