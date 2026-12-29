/** Blur a viewport-sized background using reflected pixels beyond the frame. */
export function drawBlurredBackground(
	target: CanvasRenderingContext2D,
	source: HTMLCanvasElement,
	blurPx: number,
	scratch?: HTMLCanvasElement,
): void {
	const { width, height } = source;
	if (width === 0 || height === 0) return;
	if (!(blurPx > 0) || !Number.isFinite(blurPx)) {
		target.drawImage(source, 0, 0);
		return;
	}

	scratch ??= document.createElement("canvas");
	const padding = Math.ceil(blurPx * 3);
	const paddedWidth = width + padding * 2;
	const paddedHeight = height + padding * 2;
	if (scratch.width !== paddedWidth) scratch.width = paddedWidth;
	if (scratch.height !== paddedHeight) scratch.height = paddedHeight;

	const ctx = scratch.getContext("2d");
	if (!ctx) {
		target.drawImage(source, 0, 0);
		return;
	}

	ctx.clearRect(0, 0, paddedWidth, paddedHeight);
	const columns = Math.ceil(padding / width);
	const rows = Math.ceil(padding / height);
	ctx.save();
	for (let row = -rows; row <= rows; row++) {
		const flipY = row % 2 !== 0;
		for (let column = -columns; column <= columns; column++) {
			const flipX = column % 2 !== 0;
			ctx.setTransform(
				flipX ? -1 : 1,
				0,
				0,
				flipY ? -1 : 1,
				padding + (column + Number(flipX)) * width,
				padding + (row + Number(flipY)) * height,
			);
			ctx.drawImage(source, 0, 0);
		}
	}
	ctx.restore();

	target.save();
	target.filter = `blur(${blurPx}px)`;
	target.drawImage(scratch, -padding, -padding);
	target.restore();
}
