import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { EMPTY_IOS_SNAPSHOT } from "@/hooks/useIOSDeviceRecorder";
import { IOSAudioPopover } from "./IOSAudioPopover";
import { LaunchPopoverCoordinatorProvider } from "./LaunchPopoverCoordinator";

vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));
const choices = new Map<string, () => void>();
vi.mock("./PopoverScaffold", () => ({
	HudPopover: ({ children }: { children: ReactNode }) => children,
	DropdownItem: ({ children, onClick }: { children: string; onClick: () => void }) => {
		choices.set(children, onClick);
		return <button type="button">{children}</button>;
	},
}));

function menu(microphoneToken: string | null, available = true) {
	choices.clear();
	const onChange = vi.fn();
	renderToStaticMarkup(
		<LaunchPopoverCoordinatorProvider>
			<IOSAudioPopover
				disabled={false}
				onChange={onChange}
				snapshot={{
					...EMPTY_IOS_SNAPSHOT,
					phase: "ready",
					source: {
						sourceType: "ios-device",
						id: "ios-device:p",
						deviceToken: "p",
						displayName: "Phone",
						generation: 1,
						deviceAudio: available ? "available" : "unavailable",
					},
					options: { deviceAudio: true, microphoneToken },
					microphones: [{ token: "mic", label: "Mac microphone" }],
				}}
			/>
		</LaunchPopoverCoordinatorProvider>,
	);
	return onChange;
}

it("keeps device audio when selecting or disabling narration", () => {
	const enable = menu(null);
	choices.get("Mac microphone")!();
	expect(enable).toHaveBeenCalledWith({ deviceAudio: true, microphoneToken: "mic" });
	const disable = menu("mic");
	choices.get("recording.turnOffMicrophone")!();
	expect(disable).toHaveBeenCalledWith({ deviceAudio: true, microphoneToken: null });
});

it("keeps the microphone when muting the phone", () => {
	const change = menu("mic");
	choices.get("ios.deviceAudio")!();
	expect(change).toHaveBeenCalledWith({ deviceAudio: false, microphoneToken: "mic" });
});

it("does not enable unavailable device audio when selecting a microphone", () => {
	const change = menu(null, false);
	expect(choices.has("ios.deviceAudio")).toBe(false);
	choices.get("Mac microphone")!();
	expect(change).toHaveBeenCalledWith({ deviceAudio: false, microphoneToken: "mic" });
});
