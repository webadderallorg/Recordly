import {
	type CSSProperties,
	forwardRef,
	type MutableRefObject,
	type Ref,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
	type VideoHTMLAttributes,
} from "react";
import type { WebcamBackgroundBlurSettings } from "@/lib/webcamBackgroundBlur";
import { getSharedWebcamBackgroundBlurEngine } from "@/lib/webcamBackgroundBlurEngine";

const INTERACTIVE_BLUR_FPS = 15;
const INTERACTIVE_BLUR_INTERVAL_MS = 1_000 / INTERACTIVE_BLUR_FPS;

type VideoWithFrameCallback = HTMLVideoElement & {
	requestVideoFrameCallback?: (
		callback: (now: number, metadata: { mediaTime?: number }) => void,
	) => number;
	cancelVideoFrameCallback?: (handle: number) => void;
};

export function getInteractiveBlurFrameKey(sourceKey: string, mediaTimeSeconds: number): string {
	const frameIndex = Math.max(0, Math.floor(mediaTimeSeconds * INTERACTIVE_BLUR_FPS));
	return `${sourceKey}:${frameIndex}`;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
	if (typeof ref === "function") ref(value);
	else if (ref) (ref as MutableRefObject<T | null>).current = value;
}

export interface WebcamBackgroundBlurPreviewProps
	extends Omit<VideoHTMLAttributes<HTMLVideoElement>, "ref"> {
	backgroundBlur: WebcamBackgroundBlurSettings;
	sourceKey: string;
	containerClassName?: string;
	videoRef?: Ref<HTMLVideoElement>;
	onBlurFrame?: (canvas: HTMLCanvasElement | null) => void;
}

export const WebcamBackgroundBlurPreview = forwardRef<
	HTMLVideoElement,
	WebcamBackgroundBlurPreviewProps
>(function WebcamBackgroundBlurPreview(
	{
		backgroundBlur,
		sourceKey,
		containerClassName = "relative h-full w-full overflow-hidden",
		className,
		style,
		videoRef,
		onBlurFrame,
		...videoProps
	},
	forwardedRef,
) {
	const localVideoRef = useRef<HTMLVideoElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const [canvasReady, setCanvasReady] = useState(false);
	const setVideoNode = useCallback(
		(node: HTMLVideoElement | null) => {
			localVideoRef.current = node;
			assignRef(videoRef, node);
			assignRef(forwardedRef, node);
		},
		[forwardedRef, videoRef],
	);

	const frameListener = useRef(onBlurFrame);
	const previewSource = useRef<string | null>(null);
	useLayoutEffect(() => {
		frameListener.current = onBlurFrame;
	}, [onBlurFrame]);
	useLayoutEffect(() => {
		if (!backgroundBlur.enabled || previewSource.current !== sourceKey) {
			previewSource.current = sourceKey;
			setCanvasReady(false);
			frameListener.current?.(null);
		}
		if (!backgroundBlur.enabled) return;

		const video = localVideoRef.current as VideoWithFrameCallback | null;
		if (!video) return;
		const canvas = canvasRef.current;
		if (!canvas) return;
		return startBlurPreview(video, canvas, backgroundBlur.amount, sourceKey, (frame) => {
			setCanvasReady(Boolean(frame));
			frameListener.current?.(frame);
		});
	}, [backgroundBlur.amount, backgroundBlur.enabled, sourceKey]);

	const mediaStyle: CSSProperties = { ...style };
	return (
		<div className={containerClassName}>
			<video {...videoProps} ref={setVideoNode} className={className} style={mediaStyle} />
			<canvas
				ref={canvasRef}
				aria-hidden
				className={`${className ?? ""} pointer-events-none absolute inset-0`}
				style={{ ...mediaStyle, opacity: backgroundBlur.enabled && canvasReady ? 1 : 0 }}
			/>
		</div>
	);
});

/** Keep forced refreshes (seeks and retries) even while segmentation is busy. */
export function startBlurPreview(
	video: VideoWithFrameCallback,
	canvas: HTMLCanvasElement,
	amount: number,
	sourceKey: string,
	publish: (canvas: HTMLCanvasElement | null) => void,
) {
	const engine = getSharedWebcamBackgroundBlurEngine();
	// Keep the model shared, but cancel only this preview's queued or in-flight frame.
	let playback = new AbortController();
	let pendingRefresh = false;
	let disposed = false;
	let processing = false;
	let lastProcessAt = Number.NEGATIVE_INFINITY;
	let videoFrameHandle: number | null = null;
	let animationFrameHandle: number | null = null;

	const processFrame = async (now: number, mediaTime = video.currentTime) => {
		if (
			disposed ||
			processing ||
			video.seeking ||
			video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
			now - lastProcessAt < INTERACTIVE_BLUR_INTERVAL_MS
		) {
			return;
		}
		processing = true;
		lastProcessAt = now;
		const processed = await engine.processFrame(video, {
			amount,
			signal: playback.signal,
			frameKey: getInteractiveBlurFrameKey(sourceKey, mediaTime),
		});
		processing = false;
		if (disposed) return;
		if (pendingRefresh) {
			pendingRefresh = false;
			void processFrame(performance.now());
			return;
		}
		if (!processed || video.seeking) {
			if (engine.getSnapshot().status === "error") publish(null);
			return;
		}
		if (canvas.width !== processed.width) canvas.width = processed.width;
		if (canvas.height !== processed.height) canvas.height = processed.height;
		const context = canvas.getContext("2d");
		if (!context) return;
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.drawImage(processed, 0, 0, canvas.width, canvas.height);
		publish(canvas);
	};

	const scheduleNextFrame = () => {
		if (disposed) return;
		if (typeof video.requestVideoFrameCallback === "function") {
			videoFrameHandle = video.requestVideoFrameCallback((now, metadata) => {
				void processFrame(now, metadata.mediaTime ?? video.currentTime);
				scheduleNextFrame();
			});
		} else {
			animationFrameHandle = requestAnimationFrame((now) => {
				void processFrame(now);
				scheduleNextFrame();
			});
		}
	};
	const processEventFrame = () => void processFrame(performance.now(), video.currentTime);
	// Keep the last blurred frame during same-source seeks and pauses.
	// Publishing null here would expose the raw video until inference finishes.
	const refresh = () => {
		lastProcessAt = Number.NEGATIVE_INFINITY;
		if (processing) pendingRefresh = true;
		else processEventFrame();
	};
	const processResetFrame = () => {
		playback.abort();
		playback = new AbortController();
		refresh();
	};
	const clearSource = () => {
		playback.abort();
		pendingRefresh = false;
		publish(null);
	};
	const unsubscribe = engine.subscribe(() => {
		if (engine.getSnapshot().status === "idle") refresh();
	});
	video.addEventListener("emptied", clearSource);
	video.addEventListener("loadeddata", processResetFrame);
	video.addEventListener("seeked", processResetFrame);
	video.addEventListener("pause", processResetFrame);
	video.addEventListener("timeupdate", processEventFrame);
	refresh();
	scheduleNextFrame();

	return () => {
		disposed = true;
		playback.abort();
		unsubscribe();
		video.removeEventListener("emptied", clearSource);
		video.removeEventListener("loadeddata", processResetFrame);
		video.removeEventListener("seeked", processResetFrame);
		video.removeEventListener("pause", processResetFrame);
		video.removeEventListener("timeupdate", processEventFrame);
		if (videoFrameHandle !== null) video.cancelVideoFrameCallback?.(videoFrameHandle);
		if (animationFrameHandle !== null) cancelAnimationFrame(animationFrameHandle);
	};
}
