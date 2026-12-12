import { expect, it, vi } from "vitest";
import {
	EXPORT_LOADING_MESSAGES,
	getExportLoadingMessages,
	SENSIBLE_EXPORT_LOADING_MESSAGES,
	SILLY_EXPORT_LOADING_MESSAGES,
	shuffleExportLoadingMessages,
} from "./exportLoadingMessages";

it("keeps most loading lines focused on export progress", () => {
	const sensible = SENSIBLE_EXPORT_LOADING_MESSAGES.flat().length;
	const silly = SILLY_EXPORT_LOADING_MESSAGES.flat().length;
	expect(sensible).toBeGreaterThan(silly);
});

it("omits the updater sequence for exports under five minutes or with an unknown duration", () => {
	const otherMessages = EXPORT_LOADING_MESSAGES.flat().filter(
		(message) =>
			!["Updating Updater...", "Downloading Downloader...", "Debugging Debugger..."].includes(
				message,
			),
	);
	expect(getExportLoadingMessages(299.999).flat()).toEqual(otherMessages);
	expect(getExportLoadingMessages(null).flat()).toEqual(otherMessages);
	expect(getExportLoadingMessages(300)).toEqual(EXPORT_LOADING_MESSAGES);
});

it("shuffles the loading lines without splitting the updater sequence", () => {
	const random = vi.spyOn(Math, "random").mockReturnValue(0);
	try {
		const order = shuffleExportLoadingMessages(EXPORT_LOADING_MESSAGES);
		const original = EXPORT_LOADING_MESSAGES.flat();
		const updater = order.indexOf("Updating Updater...");
		expect(order).not.toEqual(original);
		expect([...order].sort()).toEqual([...original].sort());
		expect(order.slice(updater, updater + 3)).toEqual([
			"Updating Updater...",
			"Downloading Downloader...",
			"Debugging Debugger...",
		]);
	} finally {
		random.mockRestore();
	}
});
