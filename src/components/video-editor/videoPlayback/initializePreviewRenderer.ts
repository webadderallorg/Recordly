import { Application, isWebGLSupported } from "pixi.js";
import {
	destroyPixiApplication,
	initializePixiApplicationWithTimeout,
} from "@/lib/pixiApplicationLifecycle";
import {
	enableExperimentalVideoUpload,
	registerExperimentalVideoUpload,
} from "./previewVideoUpload";

type PixiPreviewBackend = "webgpu" | "webgl";
type PixiRendererAttempt = {
	backend: PixiPreviewBackend;
	message: string;
};
const PIXI_RENDERER_INIT_TIMEOUT_MS = 8_000;
export function toRendererErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error ?? "Unknown renderer init error");
}
export function summarizeRendererAttempts(attempts: readonly PixiRendererAttempt[]): string {
	const details = attempts.map((attempt) => `${attempt.backend}: ${attempt.message}`).join(" | ");
	return `No supported Pixi preview renderer was available. Attempted: ${details}`;
}
export const initializePixiRenderer = async (container: HTMLDivElement): Promise<Application> => {
	const attempts: PixiRendererAttempt[] = [];
	// Pixi probes a plain stencil context. A driver can pass that probe but
	// refuse multisampling. Share the WebGL timeout across both modes.
	const webglAvailable = isWebGLSupported(false);
	const webglDeadline = performance.now() + PIXI_RENDERER_INIT_TIMEOUT_MS;
	if (!webglAvailable) {
		attempts.push({ backend: "webgl", message: "WebGL context probe failed." });
	}

	for (const { backend, antialias } of [
		{ backend: "webgl", antialias: true },
		{ backend: "webgl", antialias: false },
		{ backend: "webgpu", antialias: true },
	] as const) {
		let timeout = PIXI_RENDERER_INIT_TIMEOUT_MS;
		if (backend === "webgl") {
			timeout = Math.ceil(webglDeadline - performance.now());
			if (!webglAvailable || timeout <= 0) continue;
		}
		if (backend === "webgpu" && !(typeof navigator !== "undefined" && "gpu" in navigator)) {
			attempts.push({
				backend,
				message: "WebGPU runtime is unavailable in this browser.",
			});
			continue;
		}

		const experimentalVideoUpload = backend === "webgl" && registerExperimentalVideoUpload();
		const rendererApp = new Application();
		const initStarted = performance.now();
		try {
			await initializePixiApplicationWithTimeout(
				rendererApp,
				{
					width: container.clientWidth,
					height: container.clientHeight,
					backgroundAlpha: 0,
					antialias,
					failIfMajorPerformanceCaveat: false,
					resolution: window.devicePixelRatio || 1,
					autoDensity: true,
					preference: backend,
					autoStart: false,
					sharedTicker: false,
				},
				timeout,
				backend,
			);
			if (experimentalVideoUpload) enableExperimentalVideoUpload(rendererApp.renderer);
			return rendererApp;
		} catch (error) {
			const elapsed = Math.round(performance.now() - initStarted);
			attempts.push({
				backend,
				message: `${antialias ? "" : "without antialiasing: "}${toRendererErrorMessage(error)} (after ${elapsed}ms)`,
			});

			destroyPixiApplication(rendererApp, `${backend} preview renderer initialization`);
		}
	}

	throw new Error(summarizeRendererAttempts(attempts));
};
