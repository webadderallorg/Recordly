export function createInputDeviceLister(kind: "audioinput" | "videoinput") {
	let attempted = false;
	let pending:
		| { waiters: Set<() => boolean>; result: Promise<MediaDeviceInfo[] | undefined> }
		| undefined;
	const listInputs = async () =>
		(await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === kind);

	return async function listWithLabels(
		isCurrent: () => boolean,
		requestAccess: (stillRequested: () => boolean) => Promise<(() => void) | undefined>,
	): Promise<MediaDeviceInfo[]> {
		const inputs = await listInputs();
		if (!isCurrent() || inputs.some((device) => device.label.trim())) return inputs;
		if (pending) {
			pending.waiters.add(isCurrent);
			const result = await pending.result;
			return result ?? listWithLabels(isCurrent, requestAccess);
		}
		if (attempted) return inputs;
		attempted = true;
		const waiters = new Set([isCurrent]);
		const stillRequested = () => Array.from(waiters).some((current) => current());
		const result = (async () => {
			let release: (() => void) | undefined;
			try {
				release = await requestAccess(stillRequested);
				if (!release) {
					attempted = false;
					return undefined;
				}
				return await listInputs();
			} catch (error) {
				// An abandoned camera startup never used its recovery attempt.
				if (
					kind === "videoinput" &&
					!stillRequested() &&
					error instanceof DOMException &&
					["AbortError", "NotReadableError", "OverconstrainedError"].includes(error.name)
				) {
					attempted = false;
					return undefined;
				}
				if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
				attempted = false;
				return await listInputs();
			} finally {
				release?.();
			}
		})().finally(() => {
			pending = undefined;
		});
		pending = { waiters, result };
		return (await result) ?? inputs;
	};
}
