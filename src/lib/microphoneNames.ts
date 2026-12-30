import { readAppSetting, saveAppSetting } from "./appSettings";

export const MICROPHONE_NAMES_KEY = "recordly.microphoneNames.v1";

type Input = { deviceId: string; label: string; labelUnavailable?: boolean };
type MicrophoneName = Input & { name: string; origin: string; uniqueLabel: boolean };

export function canNameMicrophone({ deviceId, label, labelUnavailable }: Input) {
	return Boolean(
		deviceId &&
			label &&
			!labelUnavailable &&
			deviceId !== "default" &&
			deviceId !== "communications",
	);
}

export function loadMicrophoneNames(): MicrophoneName[] | undefined {
	const snapshot = readAppSetting(MICROPHONE_NAMES_KEY);
	if (!snapshot) return;
	return snapshot.found ? parseMicrophoneNames(snapshot.value) : [];
}

function parseMicrophoneNames(stored: unknown): MicrophoneName[] {
	if (!Array.isArray(stored)) return [];
	return stored.filter(
		(entry): entry is MicrophoneName =>
			entry &&
			typeof entry.deviceId === "string" &&
			typeof entry.label === "string" &&
			typeof entry.name === "string" &&
			typeof entry.origin === "string" &&
			typeof entry.uniqueLabel === "boolean",
	);
}

export function findMicrophoneName(input: Input, names: MicrophoneName[]) {
	if (!canNameMicrophone(input)) return;
	return names.find((entry) => entry.deviceId === input.deviceId);
}

// Chromium can assign new device IDs when the renderer port changes. A label
// match is only a draft for the rename dialog, never a device identity.
export function suggestMicrophoneName(
	input: Input,
	inputs: Input[],
	names: MicrophoneName[],
	origin: string,
) {
	if (!canNameMicrophone(input)) return;
	if (inputs.filter((other) => other.label === input.label).length !== 1) return;
	const matches = names.filter((entry) => entry.label === input.label);
	const [first] = matches;
	if (
		first &&
		matches.every(
			(entry) =>
				entry.uniqueLabel &&
				entry.origin !== origin &&
				entry.name === first.name &&
				!inputs.some((other) => other.deviceId === entry.deviceId),
		)
	)
		return first.name;
}

export function updateMicrophoneName(
	input: Input,
	inputs: Input[],
	names: MicrophoneName[],
	origin: string,
	value: string,
): MicrophoneName[] {
	const previous = findMicrophoneName(input, names);
	const next = names.filter((entry) => entry !== previous);
	const name = value.trim();
	if (canNameMicrophone(input) && name && name !== input.label) {
		next.push({
			deviceId: input.deviceId,
			label: input.label,
			name,
			origin,
			uniqueLabel: inputs.filter((other) => other.label === input.label).length === 1,
		});
	}
	return next;
}

export function saveMicrophoneName(input: Input, inputs: Input[], origin: string, value: string) {
	const snapshot = readAppSetting(MICROPHONE_NAMES_KEY);
	if (!snapshot) return;
	const names = parseMicrophoneNames(snapshot.value);
	// Never rewrite a newer or corrupt profile with a partial list.
	if (
		snapshot.found &&
		(!Array.isArray(snapshot.value) || names.length !== snapshot.value.length)
	)
		return;
	const next = updateMicrophoneName(input, inputs, names, origin, value);
	if (saveAppSetting(MICROPHONE_NAMES_KEY, next, snapshot)) return next;
}
