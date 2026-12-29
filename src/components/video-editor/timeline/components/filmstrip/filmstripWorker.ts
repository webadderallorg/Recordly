export interface FilmstripRequest {
	url: string;
	times: number[];
	toleranceMs: number | number[];
}

/** One job per worker. Termination also cancels outstanding range reads and decoder work. */
export async function decodeInWorker(
	request: FilmstripRequest,
	signal: AbortSignal,
	onFrame: (index: number, frame: string) => void,
) {
	if (
		signal.aborted ||
		typeof Worker === "undefined" ||
		typeof VideoDecoder === "undefined" ||
		typeof OffscreenCanvas === "undefined" ||
		!/^(https?:|blob:)/.test(request.url)
	)
		return;

	const worker = new Worker(new URL("./filmstrip.worker.ts", import.meta.url), {
		type: "module",
		name: "recordly-filmstrip",
	});
	try {
		await new Promise<void>((resolve) => {
			let index = 0;
			const finish = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", finish);
				worker.onmessage = worker.onerror = worker.onmessageerror = null;
				resolve();
			};
			let timer = setTimeout(finish, 4000);
			signal.addEventListener("abort", finish, { once: true });
			worker.onerror = (event) => {
				event.preventDefault();
				finish();
			};
			worker.onmessageerror = finish;
			worker.onmessage = ({ data }: MessageEvent<string | null>) => {
				if (!data || signal.aborted) return finish();
				onFrame(index++, data);
				if (index === request.times.length) return finish();
				clearTimeout(timer);
				timer = setTimeout(finish, 4000);
			};
			try {
				worker.postMessage(request);
			} catch {
				finish();
			}
		});
	} finally {
		worker.terminate();
	}
}
