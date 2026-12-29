import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SystemAudioPopover } from "./SystemAudioPopover";

vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));
vi.mock("@/hooks/audioOutputDevices", () => ({
	useAudioOutputDevices: () => ({
		devices: [
			{ deviceId: "usb", label: "USB" },
			{ deviceId: "default", label: "Default" },
		],
		selectedDeviceId: "usb",
	}),
}));
vi.mock("@/hooks/useAudioOutputLevels", () => ({
	useAudioOutputLevels: () => ({ usb: 50, default: 0 }),
}));
vi.mock("./PopoverScaffold", () => ({
	DropdownItem: ({
		children,
		selected,
		trailing,
	}: {
		children: string;
		selected: boolean;
		trailing: ReactNode;
	}) => (
		<button type="button" aria-pressed={selected}>
			{children}
			{trailing}
		</button>
	),
}));

it("highlights just the selected audio output in the audio menu", () => {
	const html = renderToStaticMarkup(
		<SystemAudioPopover systemAudioEnabled onSelectDevice={() => undefined} />,
	);
	expect(html).toContain('aria-pressed="true">USB');
	expect(html).toContain('aria-pressed="false">Default');
});

it("names each playback meter after its output device", () => {
	const html = renderToStaticMarkup(
		<SystemAudioPopover systemAudioEnabled onSelectDevice={() => undefined} />,
	);
	expect(html).toContain('aria-label="USB"');
	expect(html).toContain('aria-label="Default"');
	expect(html).not.toContain('aria-label="microphoneLevel"');
});
