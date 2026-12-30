import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportBranchContext } from "./exportBranchContext";
import { runGifExport } from "./runGifExport";

const mocks = vi.hoisted(() => ({
	exportGif: vi.fn(),
	saveBlob: vi.fn(),
	streamBlob: vi.fn(),
	warn: vi.fn(),
	blurFails: false,
}));
vi.mock("@/lib/exporter/gifExporter", () => ({
	GifExporter: class {
		constructor(private readonly config: { onWebcamBackgroundBlurWarning?: () => void }) {}
		async export() {
			if (mocks.blurFails) {
				try {
					this.config.onWebcamBackgroundBlurWarning?.();
				} catch (error) {
					return { success: false, error: (error as Error).message };
				}
			}
			return mocks.exportGif();
		}
		cancel() {}
	},
}));
vi.mock("./buildExportRenderOptions", () => ({ buildExportRenderOptions: () => ({}) }));
vi.mock("./exportPersistence", () => ({
	saveExportBlob: mocks.saveBlob,
	streamExportBlobToTempFile: mocks.streamBlob,
}));
vi.mock("@/components/ui/toast", () => ({
	toast: { info: vi.fn(), error: vi.fn(), warning: mocks.warn },
}));
vi.mock("@/i18n/runtime", () => ({ translate: (_key: string, fallback: string) => fallback }));

function context() {
	const session = {
		setExportProgress: vi.fn(),
		setExportError: vi.fn(),
		setExportedFilePath: vi.fn(),
		setHasPendingExportSave: vi.fn(),
		exporterRef: { current: null },
		pendingExportSaveRef: { current: null },
	};
	const discard = vi.fn();
	const value = {
		input: {
			projectName: "Walkthrough",
			videoPath: "file:///recording.mp4",
			appearance: {},
			timeline: {},
			exportSession: session,
			smokeExportConfig: { enabled: false },
		},
		settings: {
			format: "gif",
			gifConfig: { width: 320, height: 180, frameRate: 15, loop: true, sizePreset: "medium" },
		},
		options: { destination: "download" },
		diagnostics: { record: vi.fn(), result: vi.fn(), stage: vi.fn(), beginAttempt: vi.fn() },
		exportWasCancelled: () => false,
		discardCancelledTemp: discard,
	};
	return { value: value as unknown as ExportBranchContext, session, discard };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.blurFails = false;
	mocks.streamBlob.mockResolvedValue("/tmp/share.gif");
	mocks.exportGif.mockResolvedValue({ success: true, blob: new Blob(["gif"]) });
});

describe("GIF webcam blur", () => {
	it.each(["share", "agent"])("blocks unblurred GIF output for %s", async (destination) => {
		const { value, session } = context();
		value.options =
			destination === "share" ? { destination } : { agentOutputPath: "/tmp/agent.gif" };
		mocks.blurFails = true;
		await expect(runGifExport(value)).resolves.toEqual({ exit: false });
		expect(session.setExportError).toHaveBeenCalledWith(
			expect.stringContaining("Background blur is unavailable."),
		);
		expect(mocks.streamBlob).not.toHaveBeenCalled();
		expect(mocks.saveBlob).not.toHaveBeenCalled();
		expect(mocks.warn).not.toHaveBeenCalled();
	});
	it("still prepares a shared GIF when blur succeeds", async () => {
		const { value } = context();
		value.options = { destination: "share" };
		await expect(runGifExport(value)).resolves.toEqual({ exit: true, path: "/tmp/share.gif" });
		expect(mocks.streamBlob).toHaveBeenCalledOnce();
		expect(mocks.warn).not.toHaveBeenCalled();
	});
	it("warns and keeps a local GIF when blur is unavailable", async () => {
		const { value, session } = context();
		mocks.blurFails = true;
		value.recordSuccessfulExport = vi.fn();
		value.smokeExportStartedAt = null;
		mocks.saveBlob.mockResolvedValueOnce({
			saveResult: { success: true, path: "/tmp/local.gif" },
			pendingSave: { fileName: "local.gif" },
		});
		await runGifExport(value);
		expect(mocks.warn).toHaveBeenCalledOnce();
		expect(session.setExportedFilePath).toHaveBeenCalledWith("/tmp/local.gif");
		expect(mocks.streamBlob).not.toHaveBeenCalled();
	});
});
describe("GIF save and failure recovery", () => {
	it("returns the agent path after saving directly and recording export history", async () => {
		const { value, session } = context();
		const path = "/tmp/unique.gif";
		value.options = { agentOutputPath: path };
		value.recordSuccessfulExport = vi.fn();
		value.smokeExportStartedAt = null;
		mocks.saveBlob.mockResolvedValue({
			saveResult: { success: true, path },
			pendingSave: { fileName: "Walkthrough.gif" },
		});
		await expect(runGifExport(value)).resolves.toEqual({ exit: true, path });
		expect(mocks.saveBlob.mock.calls[0][2]).toBe(path);
		expect(value.recordSuccessfulExport).toHaveBeenCalledOnce();
		expect(session.setExportedFilePath).toHaveBeenCalledWith(path);
	});

	it.each([
		{ fileName: "Walkthrough.gif", tempFilePath: "/tmp/finished.gif" },
		{ fileName: "Walkthrough.gif", arrayBuffer: new ArrayBuffer(3) },
	])("retains a finished GIF after a failed save: %o", async (pendingSave) => {
		const { value, session } = context();
		mocks.saveBlob.mockResolvedValue({
			saveResult: { success: false, message: "Disk full" },
			pendingSave,
		});
		await expect(runGifExport(value)).resolves.toEqual({ exit: false });
		expect(session.pendingExportSaveRef.current).toBe(pendingSave);
		expect(session.setHasPendingExportSave).toHaveBeenCalledWith(true);
		expect(session.setExportError).toHaveBeenCalledWith("Failed to save GIF: Disk full");
		expect(mocks.exportGif).toHaveBeenCalledOnce();
	});

	it("keeps render failures visible without offering a nonexistent saved render", async () => {
		const { value, session } = context();
		mocks.exportGif.mockResolvedValue({ success: false, error: "Decoder unavailable" });
		await runGifExport(value);
		expect(session.setExportError).toHaveBeenCalledWith(
			"GIF export failed: Decoder unavailable",
		);
		expect(session.setHasPendingExportSave).not.toHaveBeenCalled();
		expect(mocks.saveBlob).not.toHaveBeenCalled();
	});

	it("discards a finished GIF if the export is canceled while saving", async () => {
		const { value, session, discard } = context();
		const pendingSave = { fileName: "Walkthrough.gif", tempFilePath: "/tmp/finished.gif" };
		let canceled = false;
		value.exportWasCancelled = () => canceled;
		mocks.saveBlob.mockImplementation(async () => {
			canceled = true;
			return { saveResult: { success: false, message: "Disk full" }, pendingSave };
		});
		await expect(runGifExport(value)).resolves.toEqual({ exit: true });
		expect(discard).toHaveBeenCalledWith(pendingSave);
		expect(session.setHasPendingExportSave).not.toHaveBeenCalled();
	});
});
