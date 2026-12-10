import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";
import {
	closePackagedRendererServer,
	ensurePackagedRendererServer,
	STABLE_RENDERER_PORT,
} from "../../electron/rendererServer";

// Custom fonts are still kept only in the renderer's localStorage (src/lib/customFonts.ts).
const CUSTOM_FONTS_KEY = "recordly_custom_fonts";
const CUSTOM_FONTS = JSON.stringify([
	{
		id: "inter",
		name: "Inter",
		fontFamily: "Inter",
		importUrl: "https://fonts.googleapis.com/css2?family=Inter",
	},
]);

test.describe("packaged renderer relaunch", () => {
	let root: string;

	test.beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-relaunch-"));
		await fs.mkdir(path.join(root, "dist"));
		await fs.mkdir(path.join(root, "assets"));
		await fs.writeFile(path.join(root, "dist", "index.html"), "<html>Recordly</html>");
	});

	test.afterEach(async () => {
		await closePackagedRendererServer();
		await fs.rm(root, { recursive: true, force: true });
	});

	/** One app launch: start the renderer server, open the same browser profile, run, quit. */
	async function launch<T>(run: (page: import("@playwright/test").Page) => Promise<T>) {
		const baseUrl = await ensurePackagedRendererServer(
			path.join(root, "dist"),
			path.join(root, "assets"),
		);
		// With another process on the stable port, each launch falls back to its own random
		// origin by design; electron/rendererServer.test.ts covers that path.
		test.skip(
			new URL(baseUrl).port !== String(STABLE_RENDERER_PORT),
			`port ${STABLE_RENDERER_PORT} is in use, so this launch used a fallback origin`,
		);
		const context = await chromium.launchPersistentContext(path.join(root, "profile"));
		try {
			const page = await context.newPage();
			await page.goto(baseUrl);
			return await run(page);
		} finally {
			await context.close();
			await closePackagedRendererServer();
		}
	}

	test("keeps custom fonts stored in localStorage after a relaunch", async () => {
		await launch((page) =>
			page.evaluate(([key, value]) => localStorage.setItem(key, value), [
				CUSTOM_FONTS_KEY,
				CUSTOM_FONTS,
			] as const),
		);

		const restored = await launch((page) =>
			page.evaluate((key) => localStorage.getItem(key), CUSTOM_FONTS_KEY),
		);

		expect(restored).toBe(CUSTOM_FONTS);
	});
});
