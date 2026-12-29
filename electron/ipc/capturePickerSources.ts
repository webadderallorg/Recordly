import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { systemPreferences } from "electron";
import { getNativeMacWindowsFrontToBack } from "./cursor/bounds";
import { getDesktopSources } from "./register/sources";
import type { CapturePickerWindow, SelectedSource } from "./types";
import { getScreen, parseWindowId } from "./utils";
import { readWindowsWindowGeometry } from "./windowsWindowGeometry";

const exec = promisify(execFile);

// GetTopWindow/GetWindow walks front to back. Restrict the result to Electron's
// capturable sources rather than inventing source IDs or changing capture routes.
// Skip click-through layered windows and cloaked windows: GPU overlays such as
// NVIDIA's keep one over the whole screen, which otherwise wins every hit test.
const WINDOWS_SCRIPT = `Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class RecordlyPickerWindows {
 const long ClickThroughStyles = 0x80000 | 0x20; // WS_EX_LAYERED | WS_EX_TRANSPARENT
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
 [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint command);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT rect);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint processId);
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT rect, int size);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
 [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
 public class Entry { public long id; public uint ownerPid; public int x, y, width, height; }
 public static Entry[] List() {
  SetThreadDpiAwarenessContext(new IntPtr(-4));
  var list = new List<Entry>(); var seen = new HashSet<long>();
  for (var h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero && seen.Add(h.ToInt64()); h = GetWindow(h, 2)) {
   if (!IsWindowVisible(h) || IsIconic(h)) continue;
   if ((GetWindowLongPtr(h, -20).ToInt64() & ClickThroughStyles) == ClickThroughStyles) continue;
   int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) continue;
   uint ownerPid; GetWindowThreadProcessId(h, out ownerPid);
   RECT rect;
   if (DwmGetWindowAttribute(h, 9, out rect, Marshal.SizeOf(typeof(RECT))) != 0 && !GetWindowRect(h, out rect)) continue;
   if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) continue;
   list.Add(new Entry { id = h.ToInt64(), ownerPid = ownerPid, x = rect.Left, y = rect.Top, width = rect.Right - rect.Left, height = rect.Bottom - rect.Top });
  }
  return list.ToArray();
 }
}
"@
ConvertTo-Json -InputObject @([RecordlyPickerWindows]::List()) -Compress`;

export async function listCapturePickerWindows(): Promise<CapturePickerWindow[]> {
	if (process.platform === "darwin") {
		if (systemPreferences.getMediaAccessStatus("screen") !== "granted")
			throw new Error("Allow screen recording in System Settings before picking a window.");
		const entries = await getNativeMacWindowsFrontToBack({ strict: true });
		return entries
			.filter(
				(entry) =>
					entry.ownerPid !== process.pid &&
					[entry.x, entry.y, entry.width, entry.height].every(Number.isFinite) &&
					(entry.width ?? 0) > 0 &&
					(entry.height ?? 0) > 0,
			)
			.map((entry) => ({
				id: entry.id,
				appName: entry.appName ?? "",
				title: entry.windowTitle ?? entry.name,
				display_id: entry.display_id,
				x: entry.x!,
				y: entry.y!,
				width: entry.width!,
				height: entry.height!,
			}));
	}
	if (process.platform !== "win32") throw new Error("Use the source list on Linux.");
	const sources = await getDesktopSources(
		{
			types: ["window"],
			thumbnailSize: { width: 0, height: 0 },
			fetchWindowIcons: false,
		},
		{ strict: true },
	);
	const capturable = sources.filter(
		(source): source is SelectedSource & { id: string } =>
			typeof source.id === "string" && source.id.startsWith("window:"),
	);
	const byId = new Map(capturable.map((source) => [parseWindowId(source.id), source]));
	let entries: unknown;
	try {
		entries = await readWindowsWindowGeometry(["--list-windows"]);
	} catch {
		// Keep selection working with older packaged helper binaries.
		const { stdout } = await exec(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
			{ timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
		);
		entries = JSON.parse(stdout);
	}
	if (!Array.isArray(entries)) throw new Error("Unable to read window positions.");
	return entries.flatMap((entry) => {
		const source = byId.get(entry.id);
		if (
			!source ||
			// The transparent fullscreen HUD sits above other apps. Never let it
			// (or another Recordly window) mask the windows underneath in hit tests.
			entry.ownerPid === process.pid ||
			![entry.x, entry.y, entry.width, entry.height].every(Number.isFinite) ||
			entry.width <= 0 ||
			entry.height <= 0
		)
			return [];
		const bounds = getScreen().screenToDipRect(null, entry);
		return [
			{
				...bounds,
				id: source.id,
				appName: "",
				title: source.name,
				display_id: source.display_id,
			},
		];
	});
}
