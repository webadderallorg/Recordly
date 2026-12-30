export type GeneratedProjectThumbnail = { url: string; duration: number };

type ThumbnailJob = {
	controller: AbortController;
	task: Promise<GeneratedProjectThumbnail>;
	consumers: number;
};

// Reuse completed renders across cards/remounts and limit video/GPU work while scrolling.
const completed = new Map<string, GeneratedProjectThumbnail>();
const pending = new Map<string, ThumbnailJob>();
let queue = Promise.resolve();
const MAX_ENTRIES = 100;

export function peekProjectThumbnail(key: string) {
	return completed.get(key);
}

export function getOrCreateProjectThumbnail(
	key: string,
	create: (signal: AbortSignal) => Promise<GeneratedProjectThumbnail>,
	consumer?: AbortSignal,
): Promise<GeneratedProjectThumbnail> {
	if (consumer?.aborted) return Promise.reject(consumer.reason);
	const cached = completed.get(key);
	if (cached) {
		completed.delete(key);
		completed.set(key, cached);
		return Promise.resolve(cached);
	}
	let job = pending.get(key);
	if (!job || job.controller.signal.aborted) {
		const controller = new AbortController();
		const { signal } = controller;
		const task = queue
			.then(() => {
				signal.throwIfAborted();
				return create(signal);
			})
			.then((result) => {
				signal.throwIfAborted();
				completed.set(key, result);
				if (completed.size > MAX_ENTRIES) completed.delete(completed.keys().next().value!);
				return result;
			})
			.finally(() => {
				// Reopening Home can start a replacement for the same key during cleanup.
				if (pending.get(key)?.controller === controller) pending.delete(key);
			});
		job = { controller, task, consumers: 0 };
		pending.set(key, job);
		queue = task.then(
			() => undefined,
			() => undefined,
		);
	}
	// A card leaving the viewport must not cancel another card's render.
	const current = job;
	current.consumers++;
	if (consumer) {
		const release = () => {
			if (--current.consumers === 0) current.controller.abort();
		};
		consumer.addEventListener("abort", release, { once: true });
		const detach = () => consumer.removeEventListener("abort", release);
		void current.task.then(detach, detach);
	}
	return current.task;
}
