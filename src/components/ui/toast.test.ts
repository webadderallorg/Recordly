import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() =>
	Object.assign(
		vi.fn(() => "toast-key"),
		{
			success: vi.fn(),
			danger: vi.fn(),
			update: vi.fn(() => "toast-key"),
			clear: vi.fn(),
			close: vi.fn(),
		},
	),
);
vi.mock("@heroui/react", () => ({ Toast: { Provider: () => null }, toast: native }));

import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { setFocusModeEnabledRef, setFocusModeInitialized } from "@/lib/focusMode";
import { applyFocusMode } from "@/lib/focusModeSync";
import { toast } from "./toast";

function errorPresentation() {
	const [, options] = native.mock.calls[0] as unknown as [
		unknown,
		{
			variant: string;
			timeout: number;
			actionProps?: unknown;
			description: ReactElement<{
				children: [
					ReactElement<{ children: string; className: string; tabIndex: number }>,
					ReactElement<{
						children: [
							ReactElement<{ error: string }>,
							ReactElement<{ children: string; onPress: () => void }> | undefined,
						];
					}>,
				];
			}>;
		},
	];
	const [diagnostic, actions] = options.description.props.children;
	const [report, action] = actions.props.children;
	return { options, report, action, diagnostic };
}

afterEach(() => {
	toast.dismiss();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});
it("copies the error title and details from the shared action row", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	toast.error("Export failed", { description: "Encoder unavailable" });
	const { options, report, action } = errorPresentation();
	expect(options.variant).toBe("danger");
	expect(options.actionProps).toBeUndefined();
	expect(report.type).toBe(ErrorReportButton);
	expect(action?.props.children).toBe("Copy");
	action?.props.onPress();
	await vi.waitFor(() =>
		expect(native).toHaveBeenCalledWith(
			"Error copied",
			expect.objectContaining({ variant: "success" }),
		),
	);
	expect(writeText).toHaveBeenCalledWith("Export failed\n\nEncoder unavailable");
});
it("preserves explicit actions and updates named notifications", () => {
	const onClick = vi.fn();
	toast.error("Retry", { id: "job", action: { label: "Retry", onClick } });
	const { action } = errorPresentation();
	expect(action?.props.children).toBe("Retry");
	action?.props.onPress();
	expect(onClick).toHaveBeenCalledOnce();
	toast.success("Done", { id: "job" });
	expect(native.update).toHaveBeenCalledWith(
		"toast-key",
		"Done",
		expect.objectContaining({ variant: "success" }),
	);
});

it("does not offer error copying when the message is a manual-copy fallback", () => {
	toast.error("Select the link and copy it manually.", { copyable: false });
	const { report, action } = errorPresentation();
	expect(report.type).toBe(ErrorReportButton);
	expect(action).toBeUndefined();
});

it("localizes copy notifications using the saved language", async () => {
	vi.stubGlobal("window", { localStorage: { getItem: () => "es" } });
	vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => undefined) } });
	toast.error("Error");
	const { action } = errorPresentation();
	expect(action?.props.children).toBe("Copiar");
	action?.props.onPress();
	await vi.waitFor(() =>
		expect(native).toHaveBeenCalledWith(
			"Error copiado",
			expect.objectContaining({ variant: "success" }),
		),
	);
});

it("offers reporting even when an error has its own retry action", () => {
	toast.error("Disk failed", {
		description: "EIO",
		action: { label: "Retry", onClick: () => {} },
	});
	const { report } = errorPresentation();
	expect(report.type).toBe(ErrorReportButton);
	expect(report.props.error).toBe("Disk failed\n\nEIO");
});

it("keeps an error available for reporting until it is dismissed", () => {
	toast.error("Disk failed");
	expect(native).toHaveBeenCalledWith("Disk failed", expect.objectContaining({ timeout: 0 }));
});

it("keeps the action row below bounded diagnostics while copying the complete failure", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const details = Array.from(
		{ length: 80 },
		(_, index) => `Native encoder diagnostic ${index}`,
	).join("\r\n");
	const title = "Lightning MP4 export failed";
	toast.error(title, { description: details });
	const { options, report, action, diagnostic } = errorPresentation();
	expect(native).toHaveBeenCalledWith(title, expect.anything());
	expect(options.timeout).toBe(0);
	expect(report.type).toBe(ErrorReportButton);
	expect(report.props.error).toBe(`${title}\n\n${details}`);
	expect(diagnostic.props.children).toBe(details);
	expect(diagnostic.props).toHaveProperty("data-log", true);
	expect(diagnostic.props.className).toContain("overflow-y-auto");
	expect(diagnostic.props.className).toContain("max-h-");
	expect(diagnostic.props.tabIndex).toBe(0);
	action?.props.onPress();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`${title}\n\n${details}`));
});

it("bounds an error passed entirely as the title without losing report or copy data", async () => {
	const message = `Native export failed\n${"FFmpeg diagnostic\n".repeat(80)}`;
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	toast.error(message);
	const [title] = native.mock.calls[0] as unknown as [
		ReactElement<{ children: string; className: string; tabIndex: number }>,
	];
	const { report, action } = errorPresentation();
	expect(title.props.children).toBe(message);
	expect(title.props.className).toContain("max-h-16");
	expect(title.props.tabIndex).toBe(0);
	expect(report.props.error).toBe(message);
	action?.props.onPress();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(message));
});

it("keeps warnings, errors and dismissal available while focus mode silences other notifications", () => {
	setFocusModeInitialized();
	setFocusModeEnabledRef(true);
	try {
		for (const notify of [toast, toast.success, toast.info]) {
			expect(notify("quiet")).toBe("focus-mode-suppressed");
		}
		expect(native).not.toHaveBeenCalled();
		toast.dismiss("previous");
		expect(native.close).toHaveBeenCalledWith("previous");
		toast.warning("Webcam unavailable", { duration: Infinity });
		expect(native).toHaveBeenCalledWith(
			"Webcam unavailable",
			expect.objectContaining({ variant: "warning", timeout: 0 }),
		);
		toast.error("Failed to save recording");
		expect(native).toHaveBeenCalledTimes(2);
	} finally {
		setFocusModeEnabledRef(false);
	}
	toast("visible");
	expect(native).toHaveBeenCalledTimes(3);
});

it("hides queued announcements without dismissing them or hiding degraded output", () => {
	const onDismiss = vi.fn();
	native
		.mockReturnValueOnce("announcement")
		.mockReturnValueOnce("export")
		.mockReturnValueOnce("error");
	toast("Update", { id: "live-announcement:one", onDismiss });
	toast.warning("Missing captions");
	toast.error("Save failed");
	const [, options] = native.mock.calls[0] as unknown as [unknown, { onClose: () => void }];
	try {
		applyFocusMode(true);
		expect(native.close).toHaveBeenCalledExactlyOnceWith("announcement");
	} finally {
		applyFocusMode(false);
	}
	options.onClose();
	expect(onDismiss).not.toHaveBeenCalled();
	toast("Update", { id: "live-announcement:one", onDismiss });
	expect(native.update).not.toHaveBeenCalled();
});
it("keeps a named toast when its progress was replaced by an error", () => {
	toast.info("Exporting", { id: "job" });
	toast.error("Export failed", { id: "job" });
	try {
		applyFocusMode(true);
		expect(native.close).not.toHaveBeenCalled();
	} finally {
		applyFocusMode(false);
	}
});

it("copies error details without a success notification in Focus mode", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	applyFocusMode(true);
	try {
		toast.error("Export failed");
		errorPresentation().action?.props.onPress();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(writeText).toHaveBeenCalledWith("Export failed");
		expect(native).toHaveBeenCalledOnce();
		expect(native.success).not.toHaveBeenCalled();
	} finally {
		applyFocusMode(false);
	}
});

it("shortens a long filename for display but reports and copies the original", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const detail = "Missing file: RecordlyDemo" + "Session".repeat(20) + ".mp4";
	toast.error("Cannot open recording", { description: detail });
	const { report, action, diagnostic } = errorPresentation();
	const markup = renderToStaticMarkup(diagnostic.props.children);
	expect(markup).toContain("Missing file:");
	expect(markup).toContain(detail.slice("Missing file: ".length));
	expect(markup).not.toContain("title=");
	const full = "Cannot open recording\n\n" + detail;
	expect(report.props.error).toBe(full);
	action?.props.onPress();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(full));
});

it("keeps the URL origin separate from the scrolling path and copies the unabridged URL", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const origin = "https://example.invalid";
	const path = "/recordings/" + "session".repeat(15) + "?view=preview";
	toast.error("Share failed", { description: origin + path });
	const { report, action, diagnostic } = errorPresentation();
	const markup = renderToStaticMarkup(diagnostic.props.children);
	expect(markup).toContain(">" + origin + "</span>");
	expect(markup).toContain(path);
	const full = "Share failed\n\n" + origin + path;
	expect(report.props.error).toBe(full);
	action?.props.onPress();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(full));
});
it("leaves a manual-copy link fully visible", () => {
	const link = "https://example.invalid/recordings/" + "session".repeat(15);
	toast.error("Copy this link", { description: link, copyable: false });
	expect(errorPresentation().diagnostic.props.children).toBe(link);
});

it("bounds a long URL title when reduced motion lets it wrap", () => {
	const link = "https://example.invalid/recordings/" + "session".repeat(100);
	toast.error(link);
	const [title] = native.mock.calls[0] as unknown as [
		ReactElement<{ className: string; tabIndex: number }>,
	];
	expect(title.props.className).toContain("max-h-16");
	expect(title.props.tabIndex).toBe(0);
	expect(errorPresentation().report.props.error).toBe(link);
});
