import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("library search reverses cleanly and respects reduced motion", async ({ page }) => {
	await installDesktopBridge(page);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	const trigger = home.getByRole("button", { name: "Search projects", exact: true });
	const field = home.getByRole("textbox", { name: "Search projects" });
	const shell = trigger.locator("..");
	const closed = (await shell.boundingBox())!.width;
	// Seek within the opening transition before a slow test runner can miss it.
	const width = await trigger.evaluate(async (button) => {
		const container = button.parentElement!;
		button.click();
		await new Promise(requestAnimationFrame);
		const transition = container
			.getAnimations()
			.find(
				(animation) =>
					animation instanceof CSSTransition && animation.transitionProperty === "width",
			)!;
		transition.pause();
		transition.currentTime = Number(transition.effect!.getTiming().duration) / 3;
		return container.getBoundingClientRect().width;
	});
	await expect(field).toBeFocused();
	expect(width).toBeGreaterThan(closed);
	await field.press("Escape");
	await expect(trigger).toBeFocused();
	await expect.poll(async () => (await shell.boundingBox())!.width).toBe(closed);

	await page.emulateMedia({ reducedMotion: "reduce" });
	await trigger.click();
	await expect(field).toBeFocused();
	const opened = await field.evaluate((input) => ({
		width: input.parentElement!.getBoundingClientRect().width,
		animations: input.parentElement!.getAnimations().length,
	}));
	// A third of the way through, the spring has already covered most of the distance.
	expect((width - closed) / (opened.width - closed)).toBeGreaterThan(0.6);
	expect(opened.width).toBeGreaterThan(width);
	expect(opened.animations).toBe(0);
});
