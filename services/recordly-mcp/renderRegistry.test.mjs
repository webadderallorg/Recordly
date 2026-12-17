import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderRegistry } from "./renderRegistry.mjs";

test(
	"export IDs require a private directory and private regular marker",
	{ skip: process.platform === "win32" },
	async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "registry-"));
		t.after(() => rm(dir, { recursive: true, force: true }));
		const before = process.env.RECORDLY_AGENT_DIR;
		process.env.RECORDLY_AGENT_DIR = dir;
		const { rememberExport, resolveExport } = renderRegistry(dir, Error);
		if (before === undefined) delete process.env.RECORDLY_AGENT_DIR;
		else process.env.RECORDLY_AGENT_DIR = before;
		const file = join(dir, "video.mp4");
		await writeFile(file, "media");
		const poll = () =>
			Promise.all(
				Array.from({ length: 16 }, async () => {
					const id = await rememberExport(file);
					assert.equal(await resolveExport(id), file);
					return id;
				}),
			);
		const ids = await poll();
		const id = ids[0];
		assert.ok(ids.every((value) => value === id));
		assert.equal(await rememberExport(file), id);
		assert.equal(await resolveExport(id), file);
		const folder = join(
			dir,
			(await readdir(dir)).find((name) => name.startsWith("renders-")),
		);
		const marker = join(folder, id);
		await writeFile(marker, file.slice(0, 3));
		await assert.rejects(resolveExport(id));
		assert.ok((await poll()).every((value) => value === id));
		assert.equal(await resolveExport(id), file);
		assert.deepEqual(await readdir(folder), [id]);
		for (const [entry, mode] of [
			[folder, 0o700],
			[marker, 0o600],
		]) {
			await chmod(entry, mode | 0o020);
			await assert.rejects(resolveExport(id), /private/);
			await assert.rejects(rememberExport(file), /private/);
			await chmod(entry, mode);
		}
		await rename(marker, marker + ".old");
		await symlink(marker + ".old", marker);
		await assert.rejects(resolveExport(id), /regular file/);
		await assert.rejects(rememberExport(file), /regular file/);
	},
);
