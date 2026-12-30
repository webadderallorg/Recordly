import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { BrowserWindow } from "electron";

const execFileAsync = promisify(execFile);
const WDA_EXCLUDEFROMCAPTURE = 0x11;
const WDA_NONE = 0;

const script = [
	"$ErrorActionPreference = 'Stop'",
	'Add-Type -TypeDefinition @"',
	"using System; using System.Runtime.InteropServices;",
	"public static class RecordlyDisplayAffinity {",
	'  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);',
	"}",
	'"@',
	"$hwnd = [IntPtr][Int64]$env:RECORDLY_WINDOW_ID",
	"$affinity = [UInt32]0",
	"if (-not [RecordlyDisplayAffinity]::GetWindowDisplayAffinity($hwnd, [ref]$affinity)) { exit 1 }",
	"Write-Output $affinity",
].join("\n");

// Electron's Windows isContentProtected() only returns the last requested value.
export async function confirmWindowsDisplayAffinity(
	hud: Pick<BrowserWindow, "getNativeWindowHandle" | "isDestroyed">,
	protectedFromCapture: boolean,
): Promise<boolean> {
	try {
		const root = process.env.SystemRoot;
		if (!root || !/^[a-z]:[\\/]/i.test(root) || hud.isDestroyed()) return false;
		const handle = hud.getNativeWindowHandle();
		if (handle.length !== 4 && handle.length !== 8) return false;
		const id = handle.length === 8 ? handle.readBigInt64LE() : BigInt(handle.readInt32LE());
		if (id === 0n) return false;
		const powershell = path.win32.join(
			root,
			"System32",
			"WindowsPowerShell",
			"v1.0",
			"powershell.exe",
		);
		const { stdout } = await execFileAsync(
			powershell,
			["-NoProfile", "-NonInteractive", "-Command", script],
			{
				env: { ...process.env, RECORDLY_WINDOW_ID: id.toString() },
				// Allow a cold PowerShell launch and Add-Type compilation on slower PCs.
				timeout: 15_000,
				maxBuffer: 16 * 1024,
				windowsHide: true,
			},
		);
		const expected = protectedFromCapture ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE;
		return (
			stdout.trim() === String(expected) &&
			!hud.isDestroyed() &&
			hud.getNativeWindowHandle().equals(handle)
		);
	} catch (error) {
		console.warn("Could not confirm Windows HUD display affinity:", error);
		return false;
	}
}
