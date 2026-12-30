import { mountCamera3D } from "@/components/video-editor/videoPlayback/camera3d";
import { Application, Container } from "pixi.js";
import { useEffect, useRef, useState } from "react";
import { createVideoBlurFilters } from "@/lib/exporter/videoBlurFilters";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { destroyPixiApplication } from "@/lib/pixiApplicationLifecycle";
import { DEFAULT_CURSOR_CONFIG, PixiCursorOverlay, preloadCursorAssets } from "./cursorRenderer";
import { initializePixiRenderer, toRendererErrorMessage } from "./initializePreviewRenderer";
import type { PlaybackProps } from "./playbackProps";
import type { usePlaybackLayout } from "./usePlaybackLayout";
import type { usePlaybackState } from "./usePlaybackState";
export type usePlaybackRendererInput = Pick<
	ReturnType<typeof usePlaybackState> & ReturnType<typeof usePlaybackLayout> & PlaybackProps,
	| "containerRef"
	| "appRef"
	| "cameraContainerRef"
	| "videoEffectsContainerRef"
	| "zoomBlurFilterRef"
	| "motionBlurFilterRef"
	| "syncPreviewMotionBlurQuality"
	| "videoContainerRef"
	| "cursorContainerRef"
	| "cursorOverlayRef"
	| "setPixiReady"
	| "setBasicPreview"
	| "onError"
	| "videoSpriteRef"
>;
export function usePlaybackRenderer(input: usePlaybackRendererInput) {
	const {
		containerRef,
		appRef,
		cameraContainerRef,
		videoEffectsContainerRef,
		zoomBlurFilterRef,
		motionBlurFilterRef,
		syncPreviewMotionBlurQuality,
		videoContainerRef,
		cursorContainerRef,
		cursorOverlayRef,
		setPixiReady,
		setBasicPreview,
		onError,
		videoSpriteRef,
	} = input;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		let mounted = true;
		let app: Application | null = null;
		const operation = beginAppOperation("editor.preview-open");

		(async () => {
			// A briefly mounted hover preview can disappear before this microtask.
			await Promise.resolve();
			if (!mounted) return;
			operation.step("initialize-pixi");
			try {
				app = await initializePixiRenderer(container);
			} catch (error) {
				if (!mounted) return;
				console.warn("Using basic 2D recording preview:", error);
				operation.step("basic-preview");
				setBasicPreview(true);
				operation.finish("succeeded");
				return;
			}

			app.ticker.maxFPS = 60;

			if (!mounted) {
				destroyPixiApplication(app, "unmounted preview renderer");
				return;
			}

			appRef.current = app;
			operation.step("mount-scene");
			container.appendChild(app.canvas);

			// Camera container - this will be scaled/positioned for zoom
			const cameraContainer = new Container();
			cameraContainerRef.current = cameraContainer;
			mountCamera3D(app.stage, cameraContainer);

			// Match the export scene graph so zoom motion blur is applied to the
			// same layer in preview and export.
			const videoEffectsContainer = new Container();
			videoEffectsContainerRef.current = videoEffectsContainer;
			const blurFilters = createVideoBlurFilters();
			zoomBlurFilterRef.current = blurFilters.zoom;
			motionBlurFilterRef.current = blurFilters.motion;
			videoEffectsContainer.filters = [
				motionBlurFilterRef.current,
				zoomBlurFilterRef.current,
			];
			cameraContainer.addChild(videoEffectsContainer);
			syncPreviewMotionBlurQuality();

			// Video container - holds the masked video sprite
			const videoContainer = new Container();
			videoContainerRef.current = videoContainer;
			videoEffectsContainer.addChild(videoContainer);

			const cursorContainer = new Container();
			cursorContainerRef.current = cursorContainer;
			cameraContainer.addChild(cursorContainer);

			setPixiReady(true);
			operation.finish("succeeded");
		})().catch((error) => {
			operation.finish(mounted ? "failed" : "cancelled");
			if (!mounted) return;
			console.error("Failed to initialize preview renderer:", error);
			onErrorRef.current(toRendererErrorMessage(error));
		});

		return () => {
			mounted = false;
			operation.finish("cancelled");
			setPixiReady(false);
			setBasicPreview(false);
			if (cursorOverlayRef.current) {
				cursorOverlayRef.current.destroy();
				cursorOverlayRef.current = null;
			}
			if (videoEffectsContainerRef.current) {
				videoEffectsContainerRef.current.filters = null;
			}
			zoomBlurFilterRef.current?.destroy();
			motionBlurFilterRef.current?.destroy();
			zoomBlurFilterRef.current = null;
			motionBlurFilterRef.current = null;
			if (app) {
				const cleanup = beginAppOperation("editor.preview-close");
				cleanup.step("destroy-pixi");
				try {
					destroyPixiApplication(app, "preview renderer");
					cleanup.finish("succeeded");
				} catch (error) {
					cleanup.finish("failed");
					throw error;
				}
			}
			appRef.current = null;
			cameraContainerRef.current = null;
			videoEffectsContainerRef.current = null;
			videoContainerRef.current = null;
			cursorContainerRef.current = null;
			videoSpriteRef.current = null;
		};
	}, [
		syncPreviewMotionBlurQuality,
		containerRef,
		appRef,
		cameraContainerRef,
		videoEffectsContainerRef,
		zoomBlurFilterRef,
		motionBlurFilterRef,
		videoContainerRef,
		cursorContainerRef,
		cursorOverlayRef,
		setPixiReady,
		setBasicPreview,
		videoSpriteRef,
	]);
	return {};
}

// Cursor telemetry may arrive after the video. Don't delay the first frame or
// recreate the renderer when it does. Plain imports need no cursor assets at all.
type CursorOverlayInput = Pick<
	ReturnType<typeof usePlaybackState> & PlaybackProps,
	| "pixiReady"
	| "cursorTelemetry"
	| "appRef"
	| "cursorContainerRef"
	| "cursorOverlayRef"
	| "requestPausedFrameRefresh"
	| "cursorSizeRef"
	| "cursorStyleRef"
	| "cursorSmoothingRef"
	| "cursorSpringStiffnessMultiplierRef"
	| "cursorSpringDampingMultiplierRef"
	| "cursorSpringMassMultiplierRef"
	| "cursorMotionBlurRef"
	| "cursorClickEffectRef"
	| "cursorClickEffectColorRef"
	| "cursorPerButtonClickEffectsRef"
	| "cursorClickEffectScaleRef"
	| "cursorClickEffectOpacityRef"
	| "cursorClickEffectDurationMsRef"
	| "cursorClickBounceRef"
	| "cursorClickBounceDurationRef"
	| "cursorSwayRef"
>;
export function usePlaybackCursorOverlay(input: CursorOverlayInput) {
	const {
		pixiReady,
		cursorTelemetry,
		appRef,
		cursorContainerRef,
		cursorOverlayRef,
		requestPausedFrameRefresh,
		cursorSizeRef,
		cursorStyleRef,
		cursorSmoothingRef,
		cursorSpringStiffnessMultiplierRef,
		cursorSpringDampingMultiplierRef,
		cursorSpringMassMultiplierRef,
		cursorMotionBlurRef,
		cursorClickEffectRef,
		cursorClickEffectColorRef,
		cursorPerButtonClickEffectsRef,
		cursorClickEffectScaleRef,
		cursorClickEffectOpacityRef,
		cursorClickEffectDurationMsRef,
		cursorClickBounceRef,
		cursorClickBounceDurationRef,
		cursorSwayRef,
	} = input;
	const [cursorReady, setCursorReady] = useState(false);
	const hasTelemetry = cursorTelemetry.length > 0;
	useEffect(() => {
		const app = appRef.current;
		const cursorContainer = cursorContainerRef.current;
		if (!pixiReady || !app || !cursorContainer || !hasTelemetry) return;
		const cursorListeners = new AbortController();

		void preloadCursorAssets()
			.then(() => {
				if (
					cursorListeners.signal.aborted ||
					appRef.current !== app ||
					cursorContainerRef.current !== cursorContainer
				)
					return;
				const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
				const cursorOverlay = new PixiCursorOverlay({
					dotRadius: DEFAULT_CURSOR_CONFIG.dotRadius * cursorSizeRef.current,
					minViewportScale: 0,
					style: cursorStyleRef.current,
					reduceIdleMotion: reducedMotion.matches,
					smoothingFactor: cursorSmoothingRef.current,
					springTuning: {
						stiffnessMultiplier: cursorSpringStiffnessMultiplierRef.current,
						dampingMultiplier: cursorSpringDampingMultiplierRef.current,
						massMultiplier: cursorSpringMassMultiplierRef.current,
					},
					motionBlur: cursorMotionBlurRef.current,
					clickEffect: cursorClickEffectRef.current,
					clickEffectColor: cursorClickEffectColorRef.current,
					perButtonClickEffects: cursorPerButtonClickEffectsRef.current,
					clickEffectScale: cursorClickEffectScaleRef.current,
					clickEffectOpacity: cursorClickEffectOpacityRef.current,
					clickEffectDurationMs: cursorClickEffectDurationMsRef.current,
					clickBounce: cursorClickBounceRef.current,
					clickBounceDuration: cursorClickBounceDurationRef.current,
					sway: cursorSwayRef.current,
				});
				cursorOverlayRef.current = cursorOverlay;
				cursorOverlay.setFilterResolution(
					app.renderer.resolution || window.devicePixelRatio || 1,
				);
				cursorContainer.addChild(cursorOverlay.container);
				reducedMotion.addEventListener(
					"change",
					({ matches }) => {
						cursorOverlay.setReduceIdleMotion(matches);
						requestPausedFrameRefresh();
					},
					{ signal: cursorListeners.signal },
				);
				// Apply the latest settings and request a paused-frame refresh on attach.
				setCursorReady(true);
			})
			.catch((error) => {
				if (!cursorListeners.signal.aborted) {
					console.warn(
						"Native cursor assets are unavailable in preview; continuing without cursor overlay.",
						error,
					);
				}
			});
		return () => {
			cursorListeners.abort();
			setCursorReady(false);
			// On unmount the renderer may already have destroyed its children.
			cursorOverlayRef.current?.destroy();
			cursorOverlayRef.current = null;
		};
	}, [
		pixiReady,
		hasTelemetry,
		appRef,
		cursorContainerRef,
		cursorOverlayRef,
		requestPausedFrameRefresh,
		cursorSizeRef,
		cursorStyleRef,
		cursorSmoothingRef,
		cursorSpringStiffnessMultiplierRef,
		cursorSpringDampingMultiplierRef,
		cursorSpringMassMultiplierRef,
		cursorMotionBlurRef,
		cursorClickEffectRef,
		cursorClickEffectColorRef,
		cursorPerButtonClickEffectsRef,
		cursorClickEffectScaleRef,
		cursorClickEffectOpacityRef,
		cursorClickEffectDurationMsRef,
		cursorClickBounceRef,
		cursorClickBounceDurationRef,
		cursorSwayRef,
	]);
	return cursorReady;
}
