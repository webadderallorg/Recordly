import { useSyncExternalStore } from "react";
import { appIconFilename, isChristmasIconSeason, watchChristmasIcons } from "@/shared/appIcon";

export function iconUrl(christmas: boolean, size: 32 | 128 | 512) {
	const platform = /mac/i.test(navigator.platform)
		? "darwin"
		: /win/i.test(navigator.platform)
			? "win32"
			: "linux";
	// Preserve the existing glass artwork for the intro and billing outside the holiday period.
	const filename = appIconFilename(
		christmas || size === 32 ? platform : "darwin",
		christmas,
		size,
	);
	return `${import.meta.env.BASE_URL}app-icons/${filename}`;
}

export function installAppIcon() {
	const watcher = watchChristmasIcons((christmas) => {
		document.documentElement.toggleAttribute("data-christmas", christmas);
		const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
		if (favicon) favicon.href = iconUrl(christmas, 32);
		window.dispatchEvent(new Event("recordly-icon-change"));
	});
	window.addEventListener("focus", watcher.refresh);
	document.addEventListener("visibilitychange", watcher.refresh);
	if (import.meta.hot)
		import.meta.hot.dispose(() => {
			watcher.stop();
			window.removeEventListener("focus", watcher.refresh);
			document.removeEventListener("visibilitychange", watcher.refresh);
		});
}

function subscribe(listener: () => void) {
	window.addEventListener("recordly-icon-change", listener);
	return () => window.removeEventListener("recordly-icon-change", listener);
}

export function useAppIcon(size: 128 | 512 = 512) {
	return iconUrl(useSyncExternalStore(subscribe, isChristmasIconSeason), size);
}
