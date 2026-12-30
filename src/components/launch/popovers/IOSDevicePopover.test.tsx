import type { ButtonProps } from "@/components/ui/button";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { createIOSRecorderAdapter, EMPTY_IOS_SNAPSHOT } from "@/hooks/useIOSDeviceRecorder";
import { IOSDevicePopover } from "./IOSDevicePopover";
import { LaunchPopoverCoordinatorProvider } from "./LaunchPopoverCoordinator";

vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));
afterEach(() => {
	vi.unstubAllGlobals();
});

it("offers an accessible retry when discovery fails without a device", () => {
	const { html } = renderPrompt([], true);
	expect(html).toContain('role="alert"');
	expect(html).toContain("ios.refresh");
	expect(html).not.toContain("ios.dismiss");
	expect(html).not.toContain("ios.useAsSource");
});

it("shows only the source action for each connected device", () => {
	const { html } = renderPrompt(["Phone"]);
	expect(html).toContain("ios.useAsSource Phone");
	expect(html.match(/<button/g)).toHaveLength(1);
});

it("keeps the empty HUD clear when discovery succeeds or the error is dismissed", () => {
	expect(renderPrompt([]).html).toBe("");
});

const { choices, open } = vi.hoisted(() => ({
	choices: new Map<string, () => void>(),
	open: vi.fn(),
}));

vi.mock("@/components/ui/button", async (importOriginal) => {
	const ui = await importOriginal<typeof import("@/components/ui/button")>();
	return {
		Button: (props: Omit<ButtonProps, "onClick"> & { onClick?: () => void }) => {
			if (props["aria-label"] && props.onClick) {
				choices.set(props["aria-label"], props.onClick);
			}
			return <ui.Button {...props} />;
		},
	};
});
vi.mock("./LaunchPopoverCoordinator", async (importOriginal) => {
	const coordinator = await importOriginal<typeof import("./LaunchPopoverCoordinator")>();
	return {
		...coordinator,
		useLaunchPopoverCoordinator: () => ({
			...coordinator.useLaunchPopoverCoordinator(),
			requestOpen: open,
		}),
	};
});

function renderPrompt(names = ["Phone", "Tablet"], discoveryError = false) {
	vi.stubGlobal("window", {});
	choices.clear();
	open.mockClear();
	const devices = names.map((name) => ({
		id: "ios-device:" + name,
		displayName: name,
		deviceToken: name,
		generation: 1,
		sourceType: "ios-device" as const,
		deviceAudio: "available" as const,
	}));
	const adapter = createIOSRecorderAdapter(undefined);
	adapter.accept({ ...EMPTY_IOS_SNAPSHOT, devices, phase: "idle" });
	const prepare = vi.fn<typeof adapter.prepare>();
	const html = renderToStaticMarkup(
		<LaunchPopoverCoordinatorProvider>
			<IOSDevicePopover
				ios={{ ...adapter, enabled: true, snapshot: adapter.getSnapshot(), prepare }}
				disabled={false}
				promptDevices={devices}
				discoveryError={discoveryError}
				setDiscoveryError={vi.fn()}
				onPickDesktop={vi.fn()}
			/>
		</LaunchPopoverCoordinatorProvider>,
	);
	return { devices, prepare, adapter, html };
}

it("ignores additional choices until the current device has finished preparing", async () => {
	const { prepare, adapter } = renderPrompt();
	prepare.mockResolvedValue(adapter.getSnapshot());
	choices.get("ios.useAsSource Phone")!();
	choices.get("ios.useAsSource Tablet")!();
	expect(prepare).toHaveBeenCalledTimes(1);
	await prepare.mock.results[0].value;
	choices.get("ios.useAsSource Tablet")!();
	expect(prepare).toHaveBeenCalledTimes(2);
});

it.each([
	{ device: 0, phase: "failed", expected: 1 },
	{ device: 1, phase: "failed", expected: 0 },
	{ device: 0, phase: "ready", expected: 0 },
] as const)("handles rejection with device $device in $phase", async ({
	device,
	phase,
	expected,
}) => {
	const { prepare, adapter, devices } = renderPrompt();
	prepare.mockRejectedValue(new Error("DEVICE_BUSY"));
	choices.get("ios.useAsSource Phone")!();
	adapter.accept({
		...adapter.getSnapshot(),
		phase,
		source: devices[device],
		sessionId: "selection",
		generation: 1,
	});
	await expect(prepare.mock.results[0].value).rejects.toThrow("DEVICE_BUSY");
	expect(open).toHaveBeenCalledTimes(expected);
});

it("accepts another device after a cancelled quit while permission is pending", async () => {
	const { prepare, adapter, devices } = renderPrompt();
	const permission = Promise.withResolvers<ReturnType<typeof adapter.getSnapshot>>();
	const replacement = Promise.withResolvers<ReturnType<typeof adapter.getSnapshot>>();
	prepare.mockReturnValueOnce(permission.promise).mockReturnValueOnce(replacement.promise);
	choices.get("ios.useAsSource Phone")!();
	adapter.accept({
		...adapter.getSnapshot(),
		phase: "preparing",
		sessionId: "old",
		source: devices[0],
		generation: 1,
	});
	adapter.accept({ ...adapter.getSnapshot(), phase: "idle", sessionId: null, source: null });
	choices.get("ios.useAsSource Tablet")!();
	expect(prepare).toHaveBeenCalledTimes(2);
	expect(prepare.mock.calls[1][0]).toBe(devices[1]);

	permission.reject(new Error("INVALID_REQUEST"));
	await expect(permission.promise).rejects.toThrow("INVALID_REQUEST");
	choices.get("ios.useAsSource Phone")!();
	expect(prepare).toHaveBeenCalledTimes(2);
	expect(open).not.toHaveBeenCalled();
	replacement.resolve(adapter.getSnapshot());
});
