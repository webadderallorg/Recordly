import { convertPreviewProxy } from "./convert";
import type { ProxyEvent, ProxyJob } from "./transcode";

const send = (message: ProxyEvent) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ProxyJob>) => {
	try {
		let lastPercent = -1;
		let nextUpdate = 0;
		const metadata = await convertPreviewProxy(data, (fraction) => {
			const percent = Math.min(99, Math.floor(fraction * 100));
			const now = performance.now();
			if (percent > lastPercent && now >= nextUpdate) {
				nextUpdate = now + 250;
				lastPercent = percent;
				send({ type: "progress", fraction: percent / 100 });
			}
		});
		send({ type: "done", metadata });
	} catch (error) {
		send({
			type: "error",
			name: error instanceof Error ? error.name : "Error",
			message: error instanceof Error ? error.message : "Preview proxy conversion failed",
		});
	}
};
