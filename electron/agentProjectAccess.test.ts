import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkAgentProject } from "./agentProjectAccess";

it("enforces the same library boundary for both MCP open routes and the active editor", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-project-access-"));
	t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
	const root = join(dir, "library");
	await mkdir(root);
	const regular = join(root, "Demo.recordly");
	const outside = join(dir, "Other.recordly");
	await writeFile(regular, "{}");
	await writeFile(outside, "{}");
	const routes = (name: string) => [
		{ kind: "open", name },
		{ kind: "edit", edit: { action: "open", name } },
	];
	for (const request of routes("Demo.recordly"))
		expect(await checkAgentProject(root, request, null)).toBe(true);
	for (const request of routes("../Other.recordly"))
		expect(await checkAgentProject(root, request, null)).toBe(false);
	expect(await checkAgentProject(root, { kind: "inspect" }, outside)).toBe(false);
	expect(await checkAgentProject(root, { kind: "inspect" }, regular)).toBe(true);
	const linked = join(root, "Linked.recordly");
	try {
		await symlink(outside, linked);
	} catch (error) {
		if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
			return;
		throw error;
	}
	for (const request of routes("Linked.recordly"))
		expect(await checkAgentProject(root, request, null)).toBe(false);
	for (const kind of ["inspect", "edit", "export", "preview"])
		expect(await checkAgentProject(root, { kind }, linked)).toBe(false);
});
