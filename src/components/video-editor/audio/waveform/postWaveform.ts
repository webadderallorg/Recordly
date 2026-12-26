export type WaveformWorkerRequest = {
	requestId: number;
	channels: Float32Array[];
	samples: number;
};

/** The decoded channel buffers are exclusively owned by this request. */
export function postWaveform(worker: Pick<Worker, "postMessage">, request: WaveformWorkerRequest) {
	const buffers = [...new Set(request.channels.map((channel) => channel.buffer))];
	try {
		worker.postMessage(request, buffers);
	} catch (error) {
		// If a Web Audio implementation does not allow detaching its channel
		// buffers, fall back to structured cloning rather than losing the peaks.
		if (!(error instanceof DOMException) || error.name !== "DataCloneError") throw error;
		worker.postMessage(request);
	}
}
