import { expect, it, vi } from "vitest";
import { publishAgentChange, subscribeAgentForm } from "./agentSetup";

it("replaces revoked manual credentials in every mounted form without caching them", () => {
	const settings = vi.fn(),
		dialog = vi.fn();
	const closeSettings = subscribeAgentForm(settings);
	const closeDialog = subscribeAgentForm(dialog);
	try {
		const status = { clients: {}, captureSupported: true };
		publishAgentChange(status);
		expect(settings).toHaveBeenCalledWith(status);
		expect(dialog).toHaveBeenCalledWith(status);
		closeDialog();
		publishAgentChange({ ...status, clients: { other: "read" } });
		expect(dialog).toHaveBeenCalledOnce();
		expect(settings).toHaveBeenCalledTimes(2);
		const late = vi.fn();
		const close = subscribeAgentForm(late);
		close();
		expect(late).not.toHaveBeenCalled();
	} finally {
		closeDialog();
		closeSettings();
	}
});
