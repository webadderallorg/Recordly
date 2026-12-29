import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { computeDirectionalMotionBlur } from "@/components/video-editor/videoPlayback/cameraMotionBlur";
import { createFlight, type Rect } from "./flight";
import styles from "./skydive.module.css";

const CIRCLE_SIZE = 52;
const BLUR_AMOUNT = 0.16;
const MAX_BLUR = 7;
/** A slow frame pauses the flight instead of skipping through it. */
const MAX_FRAME_MS = 32;
/** Shows the panel anyway if the window never reports that it is on screen. */
const SHOW_DEADLINE_MS = 2500;

/**
 * Launches a panel out of the Dock when its window appears. A stand-in shell flies, so the
 * panel keeps its real layout, focus and click region from the first frame.
 */
export function useSkydive(getPanel: () => HTMLElement | null, enabled: boolean) {
	const getPanelRef = useRef(getPanel);
	getPanelRef.current = getPanel;
	const id = useId();
	const shellRef = useRef<HTMLDivElement>(null);
	const blurRef = useRef<SVGFEGaussianBlurElement>(null);
	const enabledRef = useRef(enabled);
	const stopRef = useRef<() => void>(undefined);
	const waitingRef = useRef(false);
	const [flying, setFlying] = useState(false);

	const land = useCallback(() => {
		waitingRef.current = false;
		stopRef.current?.();
		stopRef.current = undefined;
	}, []);

	const canFly = useCallback(
		() =>
			enabledRef.current &&
			Boolean(window.electronAPI?.onHudOverlayShown) &&
			!matchMedia("(prefers-reduced-motion: reduce)").matches,
		[],
	);

	/** Hides the panel until the window is next shown, so it never flashes in place first. */
	const prepare = useCallback(
		(deadlineMs?: number) => {
			const panel = getPanelRef.current();
			if (!panel || !canFly()) return;
			land();
			panel.style.opacity = "0";
			panel.dataset.skydive = "waiting";
			waitingRef.current = true;
			const deadline = deadlineMs ? setTimeout(land, deadlineMs) : undefined;
			stopRef.current = () => {
				clearTimeout(deadline);
				panel.style.opacity = "";
				delete panel.dataset.skydive;
			};
		},
		[canFly, land],
	);

	const fly = useCallback(
		(dockIcon: Rect | null) => {
			// The window also returns from update notices and the editor. Only a launch skydives.
			if (!waitingRef.current) return;
			const panel = getPanelRef.current();
			const content = panel?.firstElementChild as HTMLElement | null | undefined;
			const shell = shellRef.current;
			land();
			if (!panel || !content || !shell || !canFly()) return;

			const { left, top, width, height } = panel.getBoundingClientRect();
			const panelRadius = Number.parseFloat(getComputedStyle(panel).borderTopLeftRadius) || 0;
			const size = dockIcon ? Math.min(dockIcon.width, dockIcon.height) : CIRCLE_SIZE;
			// The window stops where the Dock starts. With no icon to leave from, rise past its edge.
			const from = {
				left: (dockIcon ? dockIcon.left + dockIcon.width / 2 : innerWidth / 2) - size / 2,
				top: dockIcon ? dockIcon.top + (dockIcon.height - size) / 2 : innerHeight,
				width: size,
				height: size,
			};
			const flight = createFlight(from, { left, top, width, height });
			let request = 0;
			let last = performance.now();
			let elapsed = 0;
			let previous = flight(0);

			const paint = (frame: typeof previous, deltaMs: number) => {
				const radius = Math.min(frame.height / 2, panelRadius);
				shell.style.width = `${frame.width}px`;
				shell.style.height = `${frame.height}px`;
				shell.style.borderRadius = `${radius}px`;
				shell.style.transform = `translate3d(${left + width / 2 + frame.x}px, ${top + height / 2 + frame.y}px, 0) translate(-50%, -50%)`;
				const { velocity, magnitude } = computeDirectionalMotionBlur(
					{ x: frame.x - previous.x, y: frame.y - previous.y },
					BLUR_AMOUNT,
					deltaMs / 1000,
				);
				const limit = Math.min(1, MAX_BLUR / (magnitude || 1));
				blurRef.current?.setAttribute(
					"stdDeviation",
					`${Math.abs(velocity.x) * limit} ${Math.abs(velocity.y) * limit}`,
				);
				shell.style.filter = magnitude > 0.3 ? `url("#${id}")` : "";
				const insetX = Math.max(0, (width - frame.width) / 2);
				const insetY = Math.max(0, (height - frame.height) / 2);
				content.style.opacity = String(frame.content);
				content.style.transform = `translate3d(${frame.x}px, ${frame.y}px, 0)`;
				content.style.clipPath =
					insetX || insetY ? `inset(${insetY}px ${insetX}px round ${radius}px)` : "";
				previous = frame;
			};
			const tick = (now: number) => {
				const deltaMs = Math.min(MAX_FRAME_MS, Math.max(1, now - last));
				last = now;
				elapsed += deltaMs;
				const frame = flight(elapsed);
				if (frame.done || !panel.isConnected) return land();
				paint(frame, deltaMs);
				request = requestAnimationFrame(tick);
			};

			panel.dataset.skydive = "flying";
			// After hiding, focus would otherwise still be on the hide button.
			panel.querySelector("textarea")?.focus();
			setFlying(true);
			stopRef.current = () => {
				cancelAnimationFrame(request);
				delete panel.dataset.skydive;
				for (const property of ["opacity", "transform", "clip-path"])
					content.style.removeProperty(property);
				setFlying(false);
			};
			paint(previous, 16);
			request = requestAnimationFrame(tick);
		},
		[canFly, land, id],
	);

	useLayoutEffect(() => {
		enabledRef.current = enabled;
		// Anything that replaces the panel mid-flight should appear at once.
		if (!enabled) land();
	}, [enabled, land]);

	useLayoutEffect(() => {
		prepare(SHOW_DEADLINE_MS);
		return land;
	}, [prepare, land]);

	useEffect(() => window.electronAPI?.onHudOverlayShown?.(fly), [fly]);

	return {
		prepare,
		land,
		skydiver: (
			<div aria-hidden="true" className="launch-theme">
				<svg width="0" height="0" aria-hidden="true" className="absolute">
					<filter id={id} x="-50%" y="-75%" width="200%" height="250%">
						<feGaussianBlur ref={blurRef} />
					</filter>
				</svg>
				<div ref={shellRef} className={styles.shell} hidden={!flying}></div>
			</div>
		),
	};
}
