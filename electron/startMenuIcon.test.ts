import { expect, it } from "vitest";
import { startMenuIconUpdate } from "./startMenuIcon";

const exe = "C:\\Apps\\Recordly\\Recordly.exe";
const icon = "C:\\Apps\\Recordly\\resources\\recordly-december.ico";
const shortcut = { target: exe, args: "--open", appUserModelId: "dev.recordly.app" };

it("changes only the icon on the existing shortcut and restores the executable icon", () => {
	const holiday = startMenuIconUpdate(shortcut, exe, icon, true);
	expect(holiday).toEqual({ ...shortcut, icon, iconIndex: 0 });
	expect(startMenuIconUpdate(holiday!, exe, icon, true)).toBeUndefined();
	const restored = startMenuIconUpdate(holiday!, exe, icon, false);
	expect(restored).toEqual({ ...shortcut, icon: exe, iconIndex: 0 });
	expect(startMenuIconUpdate(restored!, exe, icon, false)).toBeUndefined();
	expect(startMenuIconUpdate(restored!, exe.toUpperCase(), icon, true)).toEqual(holiday);
});

it.each([
	{ target: "D:\\Other\\Recordly.exe" },
	{ target: exe, icon: "D:\\Custom.ico" },
	{ target: exe, icon: exe, iconIndex: 2 },
])("preserves another install or custom artwork %o", (link) => {
	for (const december of [true, false]) {
		expect(startMenuIconUpdate(link, exe, icon, december)).toBeUndefined();
	}
});
