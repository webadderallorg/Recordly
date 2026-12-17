import { expect, type Locator, type Page, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

const clip = (page: Page) => page.locator('[data-variant="clip"]').first();
const spanFor = async (item: Locator) => ({
	start: Number(await item.getAttribute("data-start-ms")),
	end: Number(await item.getAttribute("data-end-ms")),
});
const playheadMs = (page: Page) =>
	page
		.locator('video[aria-hidden="true"]')
		.evaluate((video: HTMLVideoElement) => Math.round(video.currentTime * 1000));

async function seekTo(page: Page, fraction: number) {
	const box = (await clip(page).locator(".timeline-block").boundingBox())!;
	const cap = page.getByTestId("playhead-cap");
	await cap.hover();
	const start = (await cap.boundingBox())!;
	const y = start.y + start.height / 2;
	await page.mouse.move(start.x + start.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * fraction, y, { steps: 6 });
	await page.mouse.up();
	await expect.poll(() => playheadMs(page)).toBeGreaterThan(0);
	return playheadMs(page);
}

test.beforeEach(async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(clip(page)).toHaveAttribute("data-end-ms", "6000", { timeout: 20000 });
});

test("the ghost head curves below the playhead without shifting the hover time", async ({
	page,
}) => {
	await seekTo(page, 0.5);
	const cap = page.getByTestId("playhead-cap");
	const ghost = page.getByTestId("timeline-ghost-playhead");
	await page.mouse.move(0, 0);
	await expect(cap).toHaveCSS("width", "16px");
	const box = (await cap.boundingBox())!;
	const center = box.x + box.width / 2;
	for (const dx of [-30, -24, -21, -16, -8, 0, 8, 16, 21, 24, 30]) {
		await page.mouse.move(center + dx, box.y + 45);
		await expect(ghost).toBeVisible();
		await expect
			.poll(async () => Math.abs((await ghost.boundingBox())!.x + 0.5 - center - dx))
			.toBeLessThan(2);
		const head = (await ghost.locator("div").first().boundingBox())!;
		expect(head.width).toBe(box.width);
		expect(head.height).toBe(box.height);
		const horizontal = Math.abs(head.x - box.x);
		const drop = head.y - box.y;
		if (horizontal >= 28) {
			expect(drop).toBe(0);
		} else if (horizontal > box.width + 3) {
			expect(drop).toBeGreaterThan(0);
			expect(drop).toBeLessThan(horizontal > 22 ? 1 : 3);
			expect(Math.hypot(horizontal, drop) - box.width).toBeGreaterThan(3);
		} else {
			expect(drop).toBeGreaterThan(0);
			expect(Math.hypot(horizontal, drop) - box.width).toBeCloseTo(3, 1);
		}
	}
});

test("the expanded playhead pill stays attached at both timeline edges", async ({ page }) => {
	const cap = page.getByTestId("playhead-cap");
	const line = page.getByTestId("timeline-playhead").locator(":scope > div");
	const ghost = page.getByTestId("timeline-ghost-playhead");
	const ruler = page.getByTestId("timeline-ruler");
	const expectAttached = async () => {
		await cap.hover();
		await expect(cap).toHaveCSS("width", "68px");
		await expect(ruler).toHaveCSS("opacity", "1");
		await expect(ghost).toHaveCSS("display", "none");
		const pill = (await cap.boundingBox())!;
		const stroke = (await line.boundingBox())!;
		expect(stroke.x + stroke.width / 2 - pill.x).toBeGreaterThanOrEqual(7);
		expect(pill.x + pill.width - stroke.x - stroke.width / 2).toBeGreaterThanOrEqual(7);
		expect(stroke.y).toBeCloseTo(pill.y + pill.height / 2, 0);
		const firstTick = (await ruler.locator("span").first().boundingBox())!;
		const zero = ruler.getByText(/^0:00(?:\.0+)?$/);
		const zeroBounds = (await zero.boundingBox())!;
		const end = ruler.getByText(/^0:06(?:\.0+)?$/);
		const endBounds = (await end.boundingBox())!;
		const rulerBounds = (await ruler.boundingBox())!;
		const scrollBounds = (await page.getByTestId("timeline-scroll").boundingBox())!;
		expect(firstTick.x + firstTick.width / 2).toBeCloseTo(rulerBounds.x, 0);
		expect(zeroBounds.x + zeroBounds.width / 2).toBeCloseTo(
			Math.max(rulerBounds.x, scrollBounds.x + zeroBounds.width / 2),
			0,
		);
		expect(endBounds.x + endBounds.width / 2).toBeCloseTo(
			Math.min(
				rulerBounds.x + rulerBounds.width,
				scrollBounds.x + scrollBounds.width - endBounds.width / 2,
			),
			0,
		);
		expect(zeroBounds.x).toBeGreaterThanOrEqual(scrollBounds.x);
		expect(endBounds.x + endBounds.width).toBeLessThanOrEqual(
			scrollBounds.x + scrollBounds.width,
		);
		await expect(zero).toHaveCSS("clip-path", "none");
		await expect(end).toHaveCSS("clip-path", "none");
		expect(pill.y).toBeCloseTo(rulerBounds.y, 0);
		expect(firstTick.y - rulerBounds.y).toBeCloseTo(8, 0);
		expect(zeroBounds.y - rulerBounds.y).toBeCloseTo(14, 0);
	};

	await expect(cap).toHaveAttribute("aria-label", "Playhead 0.0s");
	await expectAttached();
	await seekTo(page, 1);
	await expect(cap).toHaveAttribute("aria-label", "Playhead 6.0s");
	await expectAttached();
	await page.locator('[data-timeline-row="row-clip"]').hover();
	await expect(ghost).toHaveCSS("display", "block");
});

test("Q and W trim the clip to the playhead and undo restores it", async ({ page }) => {
	const startCut = await seekTo(page, 1 / 3);
	await page.keyboard.press("q");
	await expect.poll(async () => (await spanFor(clip(page))).end).toBe(6000 - startCut);
	expect((await spanFor(clip(page))).start).toBe(0);
	await expect(page.getByTestId("playhead-cap")).toHaveAttribute("aria-label", "Playhead 0.0s");
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(clip(page)).toHaveAttribute("data-end-ms", "6000");

	const endCut = await seekTo(page, 0.5);
	await page.keyboard.press("w");
	await expect(clip(page)).toHaveAttribute("data-end-ms", String(endCut));
	await expect(page.getByRole("button", { name: /Trim (Start|End) to Playhead/ })).toHaveCount(0);
});

test("the visible grip starts a trim and an edge snaps to the playhead", async ({ page }) => {
	const cut = await seekTo(page, 0.5);
	const block = (await clip(page).locator(".timeline-block").boundingBox())!;
	const y = block.y + block.height / 2;
	const playheadX = block.x + (block.width * cut) / 6000;
	await page.mouse.move(block.x - 9, y);
	await page.mouse.down();
	await page.mouse.move(playheadX, y, { steps: 12 });
	await page.mouse.up();
	await expect.poll(async () => (await spanFor(clip(page))).end).toBe(6000 - cut);
});

test("a narrow clip still moves when its longer neighbor is selected", async ({ page }) => {
	const cut = await seekTo(page, 0.002);
	await page.getByRole("button", { name: /^Split Clip \(/ }).click();
	const clips = page.locator('[data-variant="clip"]');
	await expect(clips).toHaveCount(2);
	await clips.last().click();
	await expect(clips.last()).toHaveAttribute("data-selected", "true");
	const first = (await clips.first().boundingBox())!;
	const second = (await clips.last().boundingBox())!;
	expect(first.width).toBeLessThanOrEqual(8);

	const y = first.y + first.height / 2;
	await page.mouse.move(first.x + first.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(second.x + second.width - 8, y, { steps: 16 });
	await page.mouse.up();

	await expect(clips.first()).toHaveAttribute("data-end-ms", String(6000 - cut));
	await expect(clips.last()).toHaveAttribute("data-end-ms", "6000");
});
