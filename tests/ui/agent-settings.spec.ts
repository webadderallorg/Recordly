import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("Agents has its own pane and keeps setup inside Settings", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.agentSettings = async () => ({ clients: {}, captureSupported: true });
		window.electronAPI.detectAgents = async () => [
			"claude",
			"codex",
			"opencode",
			"antigravity",
			"vscode",
		];
	});
	await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Settings", exact: true });
	const search = settings.getByPlaceholder("Search agents");
	await expect(search).toBeHidden();
	await settings.getByRole("tab", { name: "Agents", exact: true }).click();
	const list = settings.getByRole("listbox", { name: "Agents" });
	await expect(list.getByText("VS Code", { exact: true })).toBeVisible();
	const panel = settings.getByRole("tabpanel");
	await expect(settings).not.toHaveAttribute("data-entering");
	const bounds = (await panel.boundingBox())!;
	expect((await list.boundingBox())!.width).toBeGreaterThan(bounds.width * 0.8);
	expect((await list.boundingBox())!.height).toBeGreaterThan(bounds.height * 0.65);
	await settings.screenshot({ path: test.info().outputPath("agents.png") });
	await search.fill("codex");
	await search.press("Enter");
	await expect(settings.getByRole("button", { name: "Connect Codex" })).toBeVisible();
	await settings.screenshot({ path: test.info().outputPath("permissions.png") });
	await settings.getByRole("button", { name: "All agents" }).click();
	await expect(search).toBeVisible();
	await page.setViewportSize({ width: 420, height: 720 });
	await expect(list).toBeVisible();
	await expect(settings.getByRole("tab", { name: "Agents" })).toBeInViewport();
	expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
	await settings.screenshot({ path: test.info().outputPath("agents-narrow.png") });
});
