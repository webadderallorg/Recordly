import { createHash } from "node:crypto";
import { ipcMain, systemPreferences } from "electron";
import { assertRegion } from "../src/shared/agentRegion";
import { listCapturePickerWindows } from "./ipc/capturePickerSources";
import { validateCaptureSource } from "./ipc/captureSelection";
import { stopWindowBoundsCapture } from "./ipc/cursor/bounds";
import { broadcastSelectedSourceChange, getDesktopSources } from "./ipc/register/sources";
import { createWindowSource, MIN_CAPTURE_AREA_SIZE } from "./ipc/sourceArea";
import * as state from "./ipc/state";
import type { SelectedSource } from "./ipc/types";
import { getScreen } from "./ipc/utils";

import { isTrustedRenderer } from "./trustedRenderer";
import { getHudOverlayWindow } from "./windows";

// The app destroys the HUD after completing webcam and audio work. Retain recent
// receipts across HUD replacements and concurrent client waits.
type Receipt = { recordingId: string; fileName: string };
const receipts = new Map<string, Receipt>();
let completed: Receipt | undefined;
export function registerCaptureReceipts() {
	ipcMain.on("agent-capture-receipt", (event, receipt) => {
		if (!isTrustedRenderer(event) || event.sender !== getHudOverlayWindow()?.webContents)
			return;
		if (
			typeof receipt?.recordingId !== "string" ||
			!/^[\da-f-]{36}$/i.test(receipt.recordingId) ||
			typeof receipt.fileName !== "string" ||
			!/^[^/\\\p{Cc}]{1,255}$/u.test(receipt.fileName)
		)
			return;
		completed = { recordingId: receipt.recordingId, fileName: receipt.fileName };
		receipts.set(completed.recordingId, completed);
		if (receipts.size > 100) receipts.delete(receipts.keys().next().value!);
	});
}

export function closedCaptureStatus(id?: unknown) {
	return { status: "closed", completed: typeof id === "string" ? receipts.get(id) : completed };
}

function checkIdle() {
	if (
		state.isCursorCaptureActive ||
		state.nativeScreenRecordingActive ||
		state.windowsNativeCaptureActive ||
		state.ffmpegScreenRecordingActive
	) {
		throw Error("A Recordly recording is already active.");
	}
}

async function availableSources() {
	const linux = process.platform === "linux";
	const [desktop, windows] = await Promise.all([
		getDesktopSources(
			{
				types: linux ? ["screen", "window"] : ["screen"],
				thumbnailSize: { width: 0, height: 0 },
				fetchWindowIcons: false,
			},
			{ strict: true },
		),
		linux ? [] : listCapturePickerWindows(),
	]);
	const displays = getScreen().getAllDisplays();
	return [...desktop, ...windows.map(createWindowSource)].map((source) => {
		const portal = source.id === "screen:linux-portal";
		const kind = portal ? "portal" : source.id?.startsWith("window:") ? "window" : "screen";
		const bounds =
			kind === "screen"
				? displays.find((d) => String(d.id) === source.display_id)?.bounds
				: undefined;
		const area =
			bounds && process.platform === "darwin"
				? { minimum: MIN_CAPTURE_AREA_SIZE, evenSizes: true }
				: undefined;
		const name = source.appName ? source.appName + " — " + source.name : source.name;
		// A recycled window id or changed display geometry invalidates a prior listing.
		const sourceId = createHash("sha256")
			.update(JSON.stringify([source.id, source.display_id, name, bounds]))
			.digest("hex");
		return {
			source,
			info: {
				sourceId,
				kind,
				name,
				bounds,
				area,
				region: kind !== "window" && process.platform !== "darwin",
			},
		};
	});
}

// Called only after connection scope, library, HUD and socket ownership checks.
export async function prepareAgentCapture(
	request: {
		op: string;
		sourceId?: string;
		area?: unknown;
		region?: unknown;
		sources?: unknown;
		selected?: unknown;
		lastReceipt?: unknown;
		recordingId?: unknown;
	},
	stillConnected: () => boolean = () => true,
) {
	if (request.op === "status") {
		request.lastReceipt = closedCaptureStatus(request.recordingId).completed;
		return;
	}
	if (["pause", "resume", "stop"].includes(request.op)) return;
	if (request.op !== "list" && request.op !== "start") throw Error("Unknown capture command");
	if (
		process.platform === "darwin" &&
		systemPreferences.getMediaAccessStatus("screen") !== "granted"
	)
		throw Error("Allow Recordly screen recording in System Settings first.");
	if (request.op === "start") checkIdle();
	const sources = await availableSources();
	if (request.op === "list") {
		request.sources = sources.map(({ info }) => info);
		return;
	}
	const match = sources.find(({ info }) => info.sourceId === request.sourceId);
	if (!match) throw Error("Source unavailable or changed. List capture sources again.");
	if (request.region !== undefined && !match.info.region)
		throw Error("Region requires a Windows or Linux desktop display.");
	if (request.region !== undefined) assertRegion(match.source.id, request.region);
	let source: SelectedSource = match.source;
	if (request.area !== undefined) {
		if (!match.info.area)
			throw Error("Areas require a supported Mac display. No recording started.");
		source = {
			id: "area:" + source.display_id,
			display_id: source.display_id,
			name: "Area",
			area: request.area as SelectedSource["area"],
		};
	}
	const validated = await validateCaptureSource(source);
	if (!validated) throw Error("Source or area unavailable. Refresh the source list.");
	checkIdle();
	if (!stillConnected()) throw Error("Capture client disconnected.");
	// Normal selector IPC raises the target window and steals focus. Keep HUD state
	// synchronized without activating either window.
	state.setSelectedSource(validated);
	broadcastSelectedSourceChange();
	stopWindowBoundsCapture();
	request.selected = validated;
}
