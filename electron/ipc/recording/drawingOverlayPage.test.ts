import { describe, expect, it } from "vitest";
import { buildDrawingOverlayHtml } from "./drawingOverlayPage";

describe("buildDrawingOverlayHtml", () => {
	it("embeds a script that parses and exposes the snapshot hook", () => {
		const html = buildDrawingOverlayHtml();
		const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
		expect(script).toBeTruthy();
		expect(() => new Function(script as string)).not.toThrow();
		expect(script).toContain("__recordlyDraw");
		expect(html).toContain('id="board"');
	});
});
