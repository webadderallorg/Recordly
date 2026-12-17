import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { detectAgents } from "./detectAgents";

vi.mock("node:fs/promises", () => ({
	access: async (path: string) => {
		if (!path.startsWith(join(process.cwd(), "test-bin")) || path.endsWith("codex")) {
			throw new Error("Inaccessible");
		}
	},
	stat: async (path: string) => ({
		isFile: () =>
			path.endsWith("codex") || path.endsWith("opencode") || path.endsWith("opencode.exe"),
	}),
}));

it("ignores inaccessible tools and directories, returning only agent IDs", async () => {
	vi.stubEnv("PATH", join(process.cwd(), "test-bin"));
	try {
		expect(await detectAgents(process.cwd())).toEqual(["opencode"]);
	} finally {
		vi.unstubAllEnvs();
	}
});
