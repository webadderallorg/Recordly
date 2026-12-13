import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename } from "node:path";
// Windows lacks O_NOFOLLOW. Check the directory entry before opening, then
// confirm the opened handle still refers to that regular file on every OS.
export async function openLocalFile(path) {
	if (basename(path).includes(":")) throw Error("Invalid filename");
	const entry = await lstat(path);
	if (!entry.isFile()) throw Error("Expected a regular file");
	const handle = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const actual = await handle.stat();
		if (!actual.isFile() || entry.ino !== actual.ino || entry.dev !== actual.dev)
			throw Error("File replaced");
		return handle;
	} catch (error) {
		await handle.close();
		throw error;
	}
}
