import { afterEach, expect, it, vi } from "vitest";
import { dismissAnnouncements } from "@/lib/announcementState";
import { applyFocusMode } from "@/lib/focusModeSync";
import { LiveAnnouncementNotifications } from "./LiveAnnouncementNotifications";

const native = vi.hoisted(() =>
	Object.assign(
		vi.fn((_title: unknown, _options: { onClose: () => void }) => "notice"),
		{ close: vi.fn(), update: vi.fn() },
	),
);
vi.mock("@heroui/react", () => ({ toast: native }));
vi.mock("@/components/feedback/ErrorReportButton", () => ({ ErrorReportButton: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: () => "" }) }));
let session: { current: unknown } | undefined;
vi.mock("react", async (original) => {
	const react = await original<typeof import("react")>();
	// Re-render the same mounted notification feed as Focus mode changes.
	return {
		...react,
		useRef: (initial: unknown) => {
			session ??= { current: initial };
			return session;
		},
		useSyncExternalStore: (_: unknown, snapshot: () => boolean) => snapshot(),
		useEffect: (run: () => void) => run(),
	};
});
afterEach(() => {
	session = undefined;
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

it.each([
	"on close",
	"during recovery",
])("resumes an interrupted notification unless dismissed %s", async (when) => {
	const settings = new Map<string, unknown>();
	const getAnnouncements = vi.fn(async () => ({
		announcements: [
			{
				id: "one",
				title: "Release",
				body: "Available",
				presentation: "notification",
				audience: "editor",
				maxImpressions: 1,
			},
		],
	}));
	vi.stubGlobal("window", {
		electronAPI: {
			getAppSetting: (key: string) => settings.get(key),
			setAppSetting: (key: string, value: unknown) => settings.set(key, value),
			getAppVersion: async () => "1.0.0",
			getAnnouncements,
		},
	});
	const render = async (enabled: boolean) => {
		applyFocusMode(enabled);
		LiveAnnouncementNotifications({ audience: "editor" });
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	await render(false);
	expect(native).toHaveBeenCalledOnce();
	await render(true);
	expect(native.close).toHaveBeenCalledExactlyOnceWith("notice");
	native.mock.calls[0][1].onClose();
	expect(settings.has("dismissedAnnouncementIds")).toBe(false);
	await render(false);
	expect(native).toHaveBeenCalledTimes(2);
	expect(settings.get("announcementImpressionCounts")).toEqual({ one: 1 });
	if (when === "on close") native.mock.calls[1][1].onClose();
	await render(true);
	if (when === "during recovery") native.mock.calls[1][1].onClose();
	const recovery = render(false);
	// An earlier action can finish while the recovery feed is still loading.
	if (when === "during recovery") dismissAnnouncements(["one"]);
	await recovery;
	expect(settings.get("dismissedAnnouncementIds")).toEqual(["one"]);
	expect(native).toHaveBeenCalledTimes(2);
});
