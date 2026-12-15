import fs from "node:fs/promises";

/** Publish without replacing an existing file. The caller retains the source until success. */
export async function linkOrCopyExclusive(source: string, target: string) {
	try {
		await fs.link(source, target);
	} catch (error) {
		// Some external and cloud-backed volumes allow ordinary files but no hard links.
		// Keep the exclusive create guarantee even if another writer wins this name.
		const { code } = error as NodeJS.ErrnoException;
		if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV", "EISDIR"].includes(code ?? "")) {
			throw error;
		}
		// copyFile would dereference a symlink, unlike link.
		if (!(await fs.lstat(source)).isFile()) throw error;
		await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
	}
}
