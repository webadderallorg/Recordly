export const FRAME_WIDTH = 160;
export const FRAME_HEIGHT = 90;
export const FRAME_QUALITY = 0.7;

// Keep the bounded cache self-contained. No blob URL can outlive its owner
// or be revoked while a mounted clip is still displaying it.
export function readFrame(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}
