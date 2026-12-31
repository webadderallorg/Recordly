import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { linkOrCopyExclusive } from "../linkOrCopyExclusive";

/** Publish a new project without overwriting a concurrent or existing save. */
export async function createUntitledProject(directory: string, contents: string) {
	await fs.mkdir(directory, { recursive: true });
	const temporary = path.join(directory, `.recordly-new-${randomUUID()}.tmp`);
	try {
		const file = await fs.open(temporary, "wx");
		try {
			await file.writeFile(contents, "utf8");
			await file.sync();
		} finally {
			await file.close();
		}
		for (let suffix = 0; ; suffix++) {
			const target = path.join(
				directory,
				`Untitled Project${suffix ? ` ${suffix}` : ""}.recordly`,
			);
			try {
				await linkOrCopyExclusive(temporary, target);
				return target;
			} catch (error) {
				const { code } = error as NodeJS.ErrnoException;
				if (code === "EEXIST") continue;
				// Windows reports EPERM for an exclusive copy onto a directory.
				if (code === "EISDIR" || code === "EPERM") {
					const occupied = await fs.lstat(target).catch(() => null);
					if (occupied?.isDirectory()) continue;
				}
				throw error;
			}
		}
	} finally {
		await fs.rm(temporary, { force: true });
	}
}
