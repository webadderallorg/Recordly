import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PlaybackView, type PlaybackViewInput } from "./PlaybackView";

vi.mock("./PlaybackAnnotations", () => ({ PlaybackAnnotations: () => null }));
vi.mock("./PlaybackCaptions", () => ({ PlaybackCaptions: () => null }));
vi.mock("@/components/webcam/WebcamBackgroundBlurPreview", () => ({
	WebcamBackgroundBlurPreview: ({
		backgroundBlur,
	}: {
		backgroundBlur: { enabled: boolean; amount: number };
	}) => <span>{backgroundBlur.enabled ? `blur-${backgroundBlur.amount}` : "blur-off"}</span>,
}));

it("suspends blur for a hidden webcam without losing its strength when shown", () => {
	const backgroundBlur = { enabled: true, amount: 17 };
	const render = (enabled: boolean) => {
		const props = {
			aspectRatio: "16:9",
			sceneEffects: { backgroundBlurPx: 0 },
			overlayRef: { current: null },
			videoPath: "screen.mp4",
			webcamVideoPath: "camera.mp4",
			webcam: { enabled, backgroundBlur },
			annotationRegions: [],
			pixiReady: true,
			videoReady: true,
			currentTime: 0,
			timelineTime: 0,
		} as unknown as PlaybackViewInput;
		return renderToStaticMarkup(<PlaybackView {...props} />);
	};
	expect(render(false)).toContain("blur-off");
	expect(render(true)).toContain("blur-17");
});
