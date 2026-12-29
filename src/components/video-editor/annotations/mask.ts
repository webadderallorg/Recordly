export function isOpaqueHexColor(color: string | undefined): boolean {
	return (
		!!color &&
		(/^#[\da-f]{3}$/i.test(color) ||
			/^#[\da-f]{6}$/i.test(color) ||
			/^#[\da-f]{3}f$/i.test(color) ||
			/^#[\da-f]{6}ff$/i.test(color))
	);
}
