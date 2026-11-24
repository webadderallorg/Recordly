/**
 * Only one shortcut field may listen for keys at a time. The recording shortcut and the
 * editor shortcuts are separate components on the same settings page, so starting one
 * capture tells the others to stop.
 */
const CAPTURE_START_EVENT = "recordly:shortcut-capture-start";

export function claimShortcutCapture(owner: string, onOtherCapture: () => void): () => void {
	const handleStart = (event: Event) => {
		if ((event as CustomEvent<string>).detail !== owner) onOtherCapture();
	};
	window.dispatchEvent(new CustomEvent(CAPTURE_START_EVENT, { detail: owner }));
	window.addEventListener(CAPTURE_START_EVENT, handleStart);
	return () => window.removeEventListener(CAPTURE_START_EVENT, handleStart);
}
