import { expect, it, vi } from "vitest";
import { readAppSetting, saveAppSetting } from "./appSettings";
import {
	canNameMicrophone,
	findMicrophoneName,
	loadMicrophoneNames,
	MICROPHONE_NAMES_KEY,
	saveMicrophoneName,
	suggestMicrophoneName,
	updateMicrophoneName,
} from "./microphoneNames";

vi.mock("./appSettings", () => ({
	readAppSetting: vi.fn(),
	saveAppSetting: vi.fn(),
}));

const phone = { deviceId: "phone-1", label: "iPhone Microphone" };
const laptop = { deviceId: "builtin", label: "Laptop Microphone" };
const inputs = [phone, laptop];
const origin = "http://127.0.0.1:1234";
const restarted = "http://127.0.0.1:4321";
const names = updateMicrophoneName(phone, inputs, [], origin, "  Clip mic  ");

it("stores a trimmed display name and leaves other inputs alone", () => {
	expect(findMicrophoneName(phone, names)?.name).toBe("Clip mic");
	expect(findMicrophoneName(laptop, names)).toBeUndefined();
	expect(findMicrophoneName({ ...phone, label: "New OS name" }, names)?.name).toBe("Clip mic");
});

it("never displays or clears a disconnected microphone’s alias based on a label", () => {
	const replacement = { ...phone, deviceId: "another-microphone" };
	const available = [replacement, laptop];
	expect(findMicrophoneName(replacement, names)).toBeUndefined();
	for (const clear of ["   ", replacement.label]) {
		expect(updateMicrophoneName(replacement, available, names, restarted, clear)).toEqual(
			names,
		);
	}
	const edited = updateMicrophoneName(replacement, available, names, restarted, "Wireless");
	expect(findMicrophoneName(replacement, edited)?.name).toBe("Wireless");
	expect(findMicrophoneName(phone, edited)?.name).toBe("Clip mic");
	expect(updateMicrophoneName(replacement, available, edited, restarted, "")).toEqual(names);
});

it("offers a cross-origin name only as a draft until the user saves it", () => {
	const returning = { ...phone, deviceId: "new-salted-id" };
	const available = [returning, laptop];
	expect(suggestMicrophoneName(returning, available, names, origin)).toBeUndefined();
	const draft = suggestMicrophoneName(returning, available, names, restarted);
	expect(draft).toBe("Clip mic");
	expect(findMicrophoneName(returning, names)).toBeUndefined();
	const saved = updateMicrophoneName(returning, available, names, restarted, draft ?? "");
	expect(findMicrophoneName(returning, saved)?.name).toBe("Clip mic");
	const again = { ...phone, deviceId: "another-salted-id" };
	expect(suggestMicrophoneName(again, [again], saved, "http://127.0.0.1:5678")).toBe("Clip mic");
});

it("uses distinct IDs for identical labels and declines ambiguous reconnections", () => {
	const second = { ...phone, deviceId: "phone-2" };
	const both = [phone, second];
	const firstNamed = updateMicrophoneName(phone, both, [], origin, "Left");
	const bothNamed = updateMicrophoneName(second, both, firstNamed, origin, "Right");
	expect(findMicrophoneName(second, bothNamed)?.name).toBe("Right");
	const returning = { ...phone, deviceId: "new-id" };
	expect(suggestMicrophoneName(returning, [returning], firstNamed, restarted)).toBeUndefined();
	expect(suggestMicrophoneName(returning, [second, returning], names, restarted)).toBeUndefined();
	expect(suggestMicrophoneName(returning, [returning], bothNamed, restarted)).toBeUndefined();
});

it("does not name system routes or inputs without a device label", () => {
	for (const deviceId of ["", "default", "communications"]) {
		expect(canNameMicrophone({ ...phone, deviceId })).toBe(false);
	}
	expect(canNameMicrophone({ ...phone, labelUnavailable: true })).toBe(false);
});

it("reads old profiles and discards invalid entries without hiding valid names", () => {
	vi.mocked(readAppSetting).mockReturnValueOnce({ found: false, value: null });
	expect(loadMicrophoneNames()).toEqual([]);
	vi.mocked(readAppSetting).mockReturnValueOnce({
		found: true,
		value: [null, "old", { id: 3 }, ...names],
	});
	expect(loadMicrophoneNames()).toEqual(names);
});

it("distinguishes a failed reload after a rename from a confirmed removal", () => {
	vi.mocked(readAppSetting)
		.mockReturnValueOnce({ found: true, value: names })
		.mockReturnValueOnce(undefined)
		.mockReturnValueOnce(undefined)
		.mockReturnValueOnce({ found: false, value: null });
	expect(loadMicrophoneNames()).toEqual(names);
	expect(saveMicrophoneName(laptop, inputs, origin, "Desk")).toBeUndefined();
	expect(loadMicrophoneNames()).toBeUndefined();
	expect(loadMicrophoneNames()).toEqual([]);
});

it("does not replace aliases after an unavailable or incomplete read", () => {
	vi.mocked(saveAppSetting).mockClear();
	vi.mocked(readAppSetting)
		.mockReturnValueOnce(undefined)
		.mockReturnValueOnce({ found: true, value: [...names, null] });
	for (let i = 0; i < 2; i++)
		expect(saveMicrophoneName(laptop, inputs, origin, "Desk")).toBeUndefined();
	expect(saveAppSetting).not.toHaveBeenCalled();
});

it("guards the save with the exact profile and never retries a conflict blindly", () => {
	const profile = { found: true, value: names };
	vi.mocked(readAppSetting).mockReturnValue(profile);
	vi.mocked(saveAppSetting).mockClear().mockReturnValueOnce(false);
	expect(saveMicrophoneName(laptop, inputs, origin, "Desk")).toBeUndefined();
	expect(saveAppSetting).toHaveBeenCalledExactlyOnceWith(
		MICROPHONE_NAMES_KEY,
		[...names, expect.objectContaining({ name: "Desk" })],
		profile,
	);
});

it("allows a first alias when the store confirms a missing profile", () => {
	vi.mocked(readAppSetting).mockReturnValue({ found: false, value: null });
	vi.mocked(saveAppSetting).mockReturnValueOnce(true);
	expect(saveMicrophoneName(phone, inputs, origin, "Clip mic")).toEqual(names);
});
