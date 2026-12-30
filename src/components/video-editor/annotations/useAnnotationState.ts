import { type SetStateAction, useCallback, useMemo, useReducer } from "react";
import type { AnnotationRegion, ClipRegion } from "../types";
import { type AnnotationCommand, applyAnnotationCommand } from "./model";
import { upgradeShortcutDefaults } from "./shortcuts";

type State = { regions: AnnotationRegion[]; selected: string | null };
type Action =
	| AnnotationCommand
	| { op: "replace"; value: SetStateAction<AnnotationRegion[]> }
	| { op: "select"; value: SetStateAction<string | null> };

export function reduceAnnotations(state: State, action: Action): State {
	if (action.op === "select") {
		const selected =
			typeof action.value === "function" ? action.value(state.selected) : action.value;
		return selected === state.selected ? state : { ...state, selected };
	}
	// Project loads, undo, and clip ripple operations supply complete snapshots.
	const regions =
		action.op === "replace"
			? typeof action.value === "function"
				? action.value(state.regions)
				: action.value
			: applyAnnotationCommand(state.regions, action);
	if (regions === state.regions) return state;
	const selected =
		state.selected && regions.some((region) => region.id === state.selected)
			? state.selected
			: null;
	return { regions, selected };
}

export function useAnnotationState(clips: ClipRegion[]) {
	const [state, dispatchAnnotation] = useReducer(reduceAnnotations, {
		regions: [],
		selected: null,
	});
	// Undo snapshots and already-open projects can predate the shortcut preset.
	const regions = useMemo(
		() => upgradeShortcutDefaults(state.regions, clips),
		[state.regions, clips],
	);
	if (regions !== state.regions) dispatchAnnotation({ op: "replace", value: regions });
	const setAnnotationRegions = useCallback(
		(value: SetStateAction<AnnotationRegion[]>) => dispatchAnnotation({ op: "replace", value }),
		[],
	);
	const setSelectedAnnotationId = useCallback(
		(value: SetStateAction<string | null>) => dispatchAnnotation({ op: "select", value }),
		[],
	);
	return {
		annotationRegions: state.regions,
		selectedAnnotationId: state.selected,
		dispatchAnnotation,
		setAnnotationRegions,
		setSelectedAnnotationId,
	};
}
