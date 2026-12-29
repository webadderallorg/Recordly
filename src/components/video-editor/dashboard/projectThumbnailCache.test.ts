import { describe, expect, it, vi } from "vitest";
import { getOrCreateProjectThumbnail, peekProjectThumbnail } from "./projectThumbnailCache";

describe("project thumbnail cache", () => {
	it("shares an in-flight render, reuses it on return, and renders a new revision", async () => {
		let finish!: (value: { url: string; duration: number }) => void;
		const create = vi.fn(
			() =>
				new Promise<{ url: string; duration: number }>((resolve) => {
					finish = resolve;
				}),
		);
		const first = getOrCreateProjectThumbnail("project:1", create);
		expect(getOrCreateProjectThumbnail("project:1", create)).toBe(first);
		await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
		finish({ url: "first", duration: 4 });
		await first;
		await expect(getOrCreateProjectThumbnail("project:1", create)).resolves.toEqual({
			url: "first",
			duration: 4,
		});
		expect(create).toHaveBeenCalledOnce();
		expect(peekProjectThumbnail("project:1")?.url).toBe("first");
		await expect(
			getOrCreateProjectThumbnail("project:2", async () => ({ url: "edited", duration: 5 })),
		).resolves.toHaveProperty("url", "edited");
	});

	it("bounds decoder work and allows later renders after an unavailable source", async () => {
		let fail!: (error: Error) => void;
		const first = getOrCreateProjectThumbnail(
			"offline:1",
			() =>
				new Promise((_, reject) => {
					fail = reject;
				}),
		);
		const rejected = expect(first).rejects.toThrow("offline");
		const next = vi.fn(async () => ({ url: "next", duration: 1 }));
		const second = getOrCreateProjectThumbnail("next:1", next);
		await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
		expect(next).not.toHaveBeenCalled();
		fail(new Error("offline"));
		await rejected;
		await second;
		expect(next).toHaveBeenCalledOnce();
		expect(peekProjectThumbnail("offline:1")).toBeUndefined();
	});
});

it("cancels work only after the last card releases a shared render and permits an immediate retry", async () => {
	const a = new AbortController();
	const b = new AbortController();
	let finish!: () => void;
	const create = vi.fn(
		(_signal: AbortSignal) =>
			new Promise<{ url: string; duration: number }>((resolve) => {
				finish = () => resolve({ url: "stale", duration: 3 });
			}),
	);
	const first = getOrCreateProjectThumbnail("shared", create, a.signal);
	const second = getOrCreateProjectThumbnail("shared", create, b.signal);
	expect(first).toBe(second);
	const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
	await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
	const signal = create.mock.calls[0][0];
	a.abort();
	expect(signal.aborted).toBe(false);
	b.abort();
	expect(signal.aborted).toBe(true);
	let retry!: () => void;
	const fresh = getOrCreateProjectThumbnail(
		"shared",
		() =>
			new Promise((resolve) => {
				retry = () => resolve({ url: "fresh", duration: 8 });
			}),
	);
	finish();
	await rejected;
	await vi.waitFor(() => expect(retry).toBeTypeOf("function"));
	expect(peekProjectThumbnail("shared")).toBeUndefined();
	expect(getOrCreateProjectThumbnail("shared", create)).toBe(fresh);
	retry();
	await expect(fresh).resolves.toHaveProperty("url", "fresh");
	expect(peekProjectThumbnail("shared")?.url).toBe("fresh");
});

it("skips a queued revision after a source switch without blocking its replacement", async () => {
	const card = new AbortController();
	const retired = vi.fn(async () => ({ url: "old", duration: 5 }));
	const first = getOrCreateProjectThumbnail("source:1", retired, card.signal);
	const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
	card.abort();
	const replacement = getOrCreateProjectThumbnail("source:2", async () => ({
		url: "new",
		duration: 4,
	}));
	await rejected;
	await expect(replacement).resolves.toHaveProperty("url", "new");
	expect(retired).not.toHaveBeenCalled();
});
