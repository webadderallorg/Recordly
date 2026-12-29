import { useEffect, useRef, useState } from "react";
import {
	extractFilmstripPoster,
	peekFilmstripPoster,
} from "../timeline/components/filmstrip/frameCache";
import type { ProxySourceId } from "./useEditorPreviewProxy";

type SourceDetails = { image?: string; width?: number; height?: number };

export function useProxySourceDetails(
	open: boolean,
	screenPath: string | null,
	webcamPath: string | null,
	screenDurationMs?: number,
): Partial<Record<ProxySourceId, SourceDetails>> {
	const cache = useRef(new Map<string, SourceDetails>());
	const [, refresh] = useState(0);

	useEffect(() => {
		if (!open) return;
		const controller = new AbortController();
		const save = (path: string, details: SourceDetails) => {
			if (controller.signal.aborted) return;
			cache.current.set(path, { ...cache.current.get(path), ...details });
			if (cache.current.size > 12) {
				const oldest = cache.current.keys().next().value;
				if (oldest) cache.current.delete(oldest);
			}
			refresh((value) => value + 1);
		};
		// Defer to the next paint. Thumbnails never seek the active playback
		// element, and the shared filmstrip decoder serializes uncached frames.
		const timer = setTimeout(() => {
			for (const path of new Set([screenPath, webcamPath])) {
				const durationMs = path === screenPath ? screenDurationMs : undefined;
				if (
					!path ||
					cache.current.get(path)?.image ||
					peekFilmstripPoster(path, durationMs)
				)
					continue;
				void extractFilmstripPoster(path, controller.signal, durationMs)
					.then((image) => {
						if (image) save(path, { image });
					})
					.catch(() => undefined);
			}
			if (webcamPath && !cache.current.get(webcamPath)?.width) {
				void window.electronAPI
					?.probeNativeVideoMetadata?.(webcamPath)
					.then((result) => {
						const metadata = result.metadata;
						if (result.success && metadata?.width && metadata.height) {
							save(webcamPath, { width: metadata.width, height: metadata.height });
						}
					})
					.catch(() => undefined);
			}
		}, 150);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [open, screenPath, webcamPath, screenDurationMs]);

	const lookup = (path: string | null, durationMs?: number): SourceDetails | undefined =>
		open && path
			? {
					...cache.current.get(path),
					image: cache.current.get(path)?.image ?? peekFilmstripPoster(path, durationMs),
				}
			: undefined;
	return { screen: lookup(screenPath, screenDurationMs), webcam: lookup(webcamPath) };
}
