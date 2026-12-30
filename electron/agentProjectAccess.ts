import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
export function isAgentProjectName(name: unknown): name is string {
	return typeof name === "string" && /^[^/\\:\p{Cc}]+\.recordly$/iu.test(name);
}

// Interactive project loading allows links. Both MCP open routes have the
// narrower authority to select regular files directly inside the library.
export async function checkAgentProject(
	library: string,
	request: { kind: string; name?: unknown; edit?: { action?: unknown; name?: unknown } },
	current: string | null,
) {
	const direct = request.kind === "open";
	const alternate = request.kind === "edit" && request.edit?.action === "open";
	if (direct || alternate) {
		const name = direct ? request.name : request.edit?.name;
		if (!isAgentProjectName(name)) return false;
		return (await lstat(path.join(library, name))).isFile();
	}
	if (!current || !["edit", "inspect", "export", "preview"].includes(request.kind)) return true;
	return (
		path.resolve(path.dirname(current)) === path.resolve(library) &&
		isAgentProjectName(path.basename(current)) &&
		(await lstat(current)).isFile()
	);
}

// Run inside the project queue after any renderer prompts. The earlier
// socket check cannot protect a later pathname-based read.
export async function readAgentProjectFile(file: string) {
	const entry = await lstat(file, { bigint: true });
	if (!entry.isFile()) throw Error("Expected a regular project file.");
	const handle = await open(
		file,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const actual = await handle.stat({ bigint: true });
		if (!actual.isFile() || actual.ino !== entry.ino || actual.dev !== entry.dev)
			throw Error("Project replaced while opening.");
		return await handle.readFile("utf8");
	} finally {
		await handle.close();
	}
}
