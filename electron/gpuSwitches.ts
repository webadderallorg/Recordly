export interface GpuSwitches {
	useAngle?: string;
	useGl?: string;
	disableFeatures?: string[];
	/**
	 * Chromium 137+ no longer falls back to SwiftShader for WebGL on its own.
	 * Without this, a lost or refused GPU context leaves the preview and both
	 * export compositors with no renderer at all. Recordly only renders its own
	 * content, so the "unsafe" (untrusted-web) concern does not apply.
	 */
	enableSoftwareWebGl?: boolean;
	/**
	 * After a GPU reset Chromium refuses new WebGL contexts for the offending
	 * origin until restart, so a single driver hiccup makes every later preview
	 * and export fail instantly with "does not support WebGL". That guard
	 * protects the browser from hostile pages; Recordly only renders its own UI.
	 */
	allowWebGlAfterGpuReset: boolean;
}

// Let Chromium select its supported ANGLE/GL implementation by default. Forcing
// native EGL on X11 can make the GPU process exit before preview or export starts.
export function shouldForceLinuxEgl(env: NodeJS.ProcessEnv): boolean {
	const requested = env.RECORDLY_FORCE_EGL?.trim().toLowerCase();
	return requested === "1" || requested === "true";
}

/**
 * Chromium switches that override its GPU driver blocklist. They stay off by
 * default so known-bad drivers fall back to software rendering (SwiftShader,
 * enabled through GpuSwitches.enableSoftwareWebGl) instead of crashing; set
 * RECORDLY_IGNORE_GPU_BLOCKLIST=1 to force them for diagnosis.
 * Headless smoke-export runs (RECORDLY_SMOKE_EXPORT=1), which these switches were
 * first added for, keep them so benchmarks measure the GPU path.
 */
export function getGpuBlocklistOverrideSwitches(env: NodeJS.ProcessEnv = process.env): string[] {
	const requested = env.RECORDLY_IGNORE_GPU_BLOCKLIST?.trim().toLowerCase();
	return requested === "1" || requested === "true" || env.RECORDLY_SMOKE_EXPORT === "1"
		? ["ignore-gpu-blocklist", "enable-unsafe-webgpu", "enable-gpu-rasterization"]
		: [];
}

export function getGpuSwitches(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv = process.env,
): GpuSwitches {
	if (platform === "darwin") {
		return {
			useAngle: "metal",
			// Electron 43's separate audio service registers as a foreground app on
			// macOS, adding a Dock icon whenever audio starts. Keep audio in-process
			// until the upstream helper activation policy is fixed.
			disableFeatures: ["MacCatapLoopbackAudioForScreenShare", "AudioServiceOutOfProcess"],
			allowWebGlAfterGpuReset: true,
		};
	}

	if (platform === "win32") {
		// Let Chromium prefer D3D11 when available and honor driver workarounds
		// when selecting a fallback. An explicit D3D11 request bypasses that choice.
		return { enableSoftwareWebGl: true, allowWebGlAfterGpuReset: true };
	}

	if (platform === "linux") {
		return {
			useGl: shouldForceLinuxEgl(env) ? "egl" : undefined,
			disableFeatures: ["VaapiVideoDecoder", "VaapiVideoEncoder"],
			enableSoftwareWebGl: true,
			allowWebGlAfterGpuReset: true,
		};
	}

	return { allowWebGlAfterGpuReset: true };
}
