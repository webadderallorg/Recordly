import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type InstallationStorage = {
	encryptString(value: string): Buffer;
	decryptString(value: Buffer): string;
};

export function readInstallationId(directory: string, storage?: InstallationStorage) {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const file = join(directory, "installation");
	let bytes: Buffer;
	try {
		bytes = readFileSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const secret = randomBytes(32).toString("hex");
		const temp = file + "." + randomBytes(16).toString("hex");
		try {
			const contents = storage ? storage.encryptString(secret) : secret;
			writeFileSync(temp, contents, { mode: 0o600, flag: "wx" });
			try {
				try {
					linkSync(temp, file);
				} catch (error) {
					const code = (error as NodeJS.ErrnoException).code ?? "";
					if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(code)) throw error;
					// Some network and removable volumes do not support hard links.
					try {
						writeFileSync(file, contents, { mode: 0o600, flag: "wx" });
					} catch (error) {
						// Do not leave a partial ID behind, but keep one another process created.
						if ((error as NodeJS.ErrnoException).code !== "EEXIST")
							rmSync(file, { force: true });
						throw error;
					}
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		} finally {
			rmSync(temp, { force: true });
		}
		bytes = readFileSync(file);
	}
	const id = storage ? storage.decryptString(bytes) : bytes.toString("utf8");
	if (!/^[a-f0-9]{64}$/.test(id)) throw Error("Invalid installation");
	return id;
}
