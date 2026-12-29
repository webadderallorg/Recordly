export function isChristmasIconSeason(now = new Date()) {
	return now.getMonth() === 11 && now.getDate() >= 20;
}

export function appIconFilename(platform: string, christmas: boolean, size: 32 | 128 | 512 = 512) {
	if (christmas) {
		const variant = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
		return `recordly-december-${variant}.png`;
	}
	return `${platform === "darwin" ? "recordlymac" : "recordly"}-${size}.png`;
}

// Always use local midnight. Recheck hourly in case the clock or time zone changes.
export function watchChristmasIcons(onChange: (christmas: boolean) => void) {
	let previous: boolean | undefined;
	let timer: ReturnType<typeof setTimeout>;
	function refresh() {
		clearTimeout(timer);
		const now = new Date();
		const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
		timer = setTimeout(refresh, Math.min(3_600_000, midnight.getTime() - now.getTime()));
		const christmas = isChristmasIconSeason(now);
		if (previous !== christmas) {
			previous = christmas;
			onChange(christmas);
		}
	}
	refresh();
	return { refresh, stop: () => clearTimeout(timer) };
}
