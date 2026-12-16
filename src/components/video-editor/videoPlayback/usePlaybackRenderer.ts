import { Application, Container } from "pixi.js";
import { useEffect, useRef } from "react";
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
		const cursorListeners = new AbortController();
		const operation = beginAppOperation("editor.preview-open");

		(async () => {
			let cursorOverlayEnabled = true;
			try {
				operation.step("cursor-assets");
				await preloadCursorAssets();
			} catch (error) {
				cursorOverlayEnabled = false;
				console.warn(
					"Native cursor assets are unavailable in preview; continuing without cursor overlay.",
					error,
				);
			}

			// Hover previews may leave while shared cursor assets are still loading.
			// Do not allocate a GPU context for an already detached preview.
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
			app.stage.addChild(cameraContainer);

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

			// Cursor overlay - rendered above the masked video so it can sit in front
			// of the content without getting clipped.
			if (cursorOverlayEnabled) {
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
			} else {
				cursorOverlayRef.current = null;
			}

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
			cursorListeners.abort();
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
		cursorOverlayRef,
		setPixiReady,
		setBasicPreview,
		videoSpriteRef,
	]);
	return {};
}
