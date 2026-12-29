import { execFile } from "node:child_process";
import { screen } from "electron";

/**
 * Represents a Windows monitor handle and its physical desktop coordinates.
 */
export interface WinMonitorHandle {
	handle: number;
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * Retrieves raw HMONITOR handles from the Windows OS using a PowerShell bridge.
 * This is necessary because Electron's display IDs are often internal hashes that
 * cannot be used directly with native Windows APIs like Graphics Capture (WGC).
 *
 * The bridge compiles C# on every run, so it runs off the main thread and the
 * result is reused until the display layout changes.
 */
export async function getMonitorHandles(): Promise<WinMonitorHandle[]> {
	if (process.platform !== "win32") return [];

	const signature = getMonitorLayoutKey();
	if (cached?.signature === signature) return cached.handles;
	if (inflight?.signature === signature) return inflight.promise;

	const promise = queryMonitorHandles()
		.catch(() => [])
		.then((handles) => {
			const layoutUnchanged = getMonitorLayoutKey() === signature;
			if (layoutUnchanged && handles.length > 0 && inflight?.promise === promise) {
				cached = { signature, handles };
			}
			return layoutUnchanged ? handles : [];
		})
		.finally(() => {
			if (inflight?.promise === promise) inflight = null;
		});
	inflight = { signature, promise };
	return promise;
}

/** Warm the cache ahead of the first Windows capture so starting a recording does not wait on it. */
export function prewarmMonitorHandles(): void {
	void getMonitorHandles().catch(() => undefined);
}

let cached: { signature: string; handles: WinMonitorHandle[] } | null = null;
let inflight: { signature: string; promise: Promise<WinMonitorHandle[]> } | null = null;

let displayLayoutRevision = 0;
let observingDisplayLayout = false;

export function getMonitorLayoutKey(): string {
	if (!observingDisplayLayout) {
		observingDisplayLayout = true;
		const invalidate = () => {
			displayLayoutRevision++;
			cached = null;
		};
		screen.on("display-added", invalidate);
		screen.on("display-removed", invalidate);
		screen.on("display-metrics-changed", (_event, _display, changedMetrics) => {
			if (changedMetrics.some((metric) => metric !== "workArea")) invalidate();
		});
	}

	const displays = screen
		.getAllDisplays()
		.map(({ id, bounds, scaleFactor, rotation }) =>
			[id, bounds.x, bounds.y, bounds.width, bounds.height, scaleFactor, rotation].join(":"),
		)
		.sort();
	// Geometry catches a layout change before Electron's event arrives. The revision
	// also catches a display disconnect and reconnect that restores the same geometry.
	return [displayLayoutRevision, ...displays].join("|");
}

function queryMonitorHandles(): Promise<WinMonitorHandle[]> {
	// PowerShell snippet that uses P/Invoke to call EnumDisplayMonitors and return raw handles + bounds.
	const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;

public class MonitorHelper {
    [DllImport("user32.dll")]
    public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);

    public delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref Rect lprcMonitor, IntPtr dwData);

    [StructLayout(LayoutKind.Sequential)]
    public struct Rect {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    public static List<string> GetMonitors() {
        List<string> result = new List<string>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMonitor, IntPtr hdcMonitor, ref Rect lprcMonitor, IntPtr dwData) => {
            result.Add(string.Format("{0}|{1}|{2}|{3}|{4}", hMonitor.ToInt64(), lprcMonitor.left, lprcMonitor.top, lprcMonitor.right - lprcMonitor.left, lprcMonitor.bottom - lprcMonitor.top));
            return true;
        }, IntPtr.Zero);
        return result;
    }
}
"@
[MonitorHelper]::GetMonitors()
`.trim();

	return new Promise((resolve) => {
		execFile(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", psScript],
			{ encoding: "utf-8", timeout: 5000, windowsHide: true },
			(error, stdout) => {
				if (error) {
					// Silent failure is preferred; the caller will fall back to coordinate-based matching.
					resolve([]);
					return;
				}
				resolve(
					stdout
						.split("\n")
						.map((line) => line.trim())
						.filter((line) => line.length > 0)
						.map((line) => {
							const [handle, x, y, width, height] = line.split("|").map(Number);
							return { handle, x, y, width, height };
						}),
				);
			},
		);
	});
}
