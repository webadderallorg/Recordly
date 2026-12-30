import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { createIOSRecorderAdapter, EMPTY_IOS_SNAPSHOT } from "@/hooks/useIOSDeviceRecorder";
import { IOSDevicePopover } from "./IOSDevicePopover";
import { LaunchPopoverCoordinatorProvider } from "./LaunchPopoverCoordinator";

vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));
afterEach(() => {
	vi.unstubAllGlobals();
});

function renderEmptyPrompt(discoveryError: boolean) {
	vi.stubGlobal("window", {});
	return renderToStaticMarkup(
		<LaunchPopoverCoordinatorProvider>
			<IOSDevicePopover
				ios={{
					...createIOSRecorderAdapter(undefined),
					enabled: true,
					snapshot: EMPTY_IOS_SNAPSHOT,
				}}
				disabled={false}
				promptDevices={[]}
				discoveryError={discoveryError}
				setDiscoveryError={vi.fn()}
				onDismiss={vi.fn()}
			/>
		</LaunchPopoverCoordinatorProvider>,
	);
}

it("offers an accessible retry and dismissal when discovery fails without a device", () => {
	const html = renderEmptyPrompt(true);
	expect(html).toContain('role="alert"');
	expect(html).toContain("ios.refresh");
	expect(html).toContain('aria-label="ios.dismiss"');
	expect(html).not.toContain("ios.useAsSource");
});

it("keeps the empty HUD clear when discovery succeeds or the error is dismissed", () => {
	expect(renderEmptyPrompt(false)).toBe("");
});
