import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasOtherLiveInstance, reserveInstanceSession } from "./instanceSession";

const roots: string[] = [];
const releases: Array<() => void> = [];
function setup() {
	const root = mkdtempSync(path.join(os.tmpdir(), "recordly-session-test-"));
	roots.push(root);
	const userData = path.join(root, "userData");
	const primary = path.join(userData, "session");
	mkdirSync(primary, { recursive: true });
	return { userData, primary };
}
function reserve(userData: string, primary: string) {
	const reservation = reserveInstanceSession(userData, primary);
	releases.push(reservation.release);
	return reservation;
}
afterEach(() => {
	for (const release of releases.splice(0).reverse()) release();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("persistent instance sessions", () => {
	it("preserves existing primary storage across launches", () => {
		const { userData, primary } = setup();
		const saved = path.join(primary, "saved-browser-data");
		writeFileSync(saved, "existing folders and preferences");
		const first = reserve(userData, primary);
		expect(first.sessionPath).toBe(primary);
		expect(readFileSync(saved, "utf8")).toBe("existing folders and preferences");
		first.release();
		const next = reserve(userData, primary);
		expect(next.sessionPath).toBe(primary);
		expect(readFileSync(saved, "utf8")).toBe("existing folders and preferences");
	});

	it("keeps concurrent profiles separate and reuses durable secondary storage", () => {
		const { userData, primary } = setup();
		const first = reserve(userData, primary);
		const second = reserve(userData, primary);
		expect(second.sessionPath).toBe(path.join(userData, "instance-sessions", "slot-1"));
		const saved = path.join(second.sessionPath, "secondary-preferences");
		writeFileSync(saved, "saved");
		expect(first.sessionPath).toBe(primary);
		second.release();
		const replacement = reserve(userData, primary);
		expect(replacement.sessionPath).toBe(second.sessionPath);
		expect(readFileSync(saved, "utf8")).toBe("saved");
	});

	it("does not steal a live profile after its heartbeat ages during sleep", () => {
		const { userData, primary } = setup();
		reserve(userData, primary);
		const lockPath = path.join(userData, "instance-sessions", ".locks", "primary.lock");
		const old = new Date(Date.now() - 60_000);
		utimesSync(lockPath, old, old);
		expect(reserve(userData, primary).sessionPath).not.toBe(primary);
	});

	it("recovers a stale crashed primary without deleting saved profile data", () => {
		const { userData, primary } = setup();
		const locks = path.join(userData, "instance-sessions", ".locks");
		const lockPath = path.join(locks, "primary.lock");
		mkdirSync(lockPath, { recursive: true });
		const child = spawnSync(
			process.execPath,
			["-e", "process.stdout.write(String(process.pid))"],
			{
				encoding: "utf8",
			},
		);
		expect(child.status).toBe(0);
		writeFileSync(
			path.join(locks, "primary.owner.json"),
			JSON.stringify({ pid: Number(child.stdout) }),
		);
		const old = new Date(Date.now() - 60_000);
		utimesSync(lockPath, old, old);
		const saved = path.join(primary, "saved-data");
		writeFileSync(saved, "preserved");
		expect(reserve(userData, primary).sessionPath).toBe(primary);
		expect(readFileSync(saved, "utf8")).toBe("preserved");
	});

	it("uses another profile while a crashed lease is still fresh", () => {
		const { userData, primary } = setup();
		mkdirSync(path.join(userData, "instance-sessions", ".locks", "primary.lock"), {
			recursive: true,
		});
		expect(reserve(userData, primary).sessionPath).not.toBe(primary);
	});
});

it("counts other live profile owners but ignores this process and released slots", () => {
	const { userData, primary } = setup();
	reserve(userData, primary);
	expect(hasOtherLiveInstance(userData)).toBe(false);
	const peer = path.join(userData, "instance-sessions", ".locks", "slot-1.owner.json");
	writeFileSync(peer, JSON.stringify({ pid: process.ppid }));
	expect(hasOtherLiveInstance(userData)).toBe(true);
	rmSync(peer);
	expect(hasOtherLiveInstance(userData)).toBe(false);
});

it.skipIf(process.platform !== "darwin")(
	"ignores a PID reused since the owner marker was written",
	() => {
		const { userData, primary } = setup();
		const session = reserve(userData, primary);
		const peer = path.join(userData, "instance-sessions", ".locks", "slot-1.owner.json");
		writeFileSync(
			peer,
			JSON.stringify({ pid: process.ppid, started: "Sat Jan 1 00:00:00 2000" }),
		);
		expect(session.beginUpdate()).toBe(true);
		session.cancelUpdate();
	},
);

it("publishes an update reservation until cancellation or exit", () => {
	const { userData, primary } = setup();
	const session = reserve(userData, primary);
	const marker = path.join(userData, "instance-sessions", ".locks", "primary.owner.json");
	const updating = () => JSON.parse(readFileSync(marker, "utf8")).updating;
	expect(session.beginUpdate()).toBe(true);
	expect(updating()).toBe(true);
	session.cancelUpdate();
	expect(updating()).toBe(false);
	const peer = path.join(userData, "instance-sessions", ".locks", "slot-1.owner.json");
	writeFileSync(peer, JSON.stringify({ pid: process.ppid, updating: true }));
	expect(hasOtherLiveInstance(userData, "updates")).toBe(true);
	expect(session.beginUpdate()).toBe(false);
	expect(updating()).toBe(false);
});

it("keeps an existing reservation when a callback launcher blocks a retry", () => {
	const { userData, primary } = setup();
	const session = reserve(userData, primary);
	const locks = path.join(userData, "instance-sessions", ".locks");
	expect(session.beginUpdate()).toBe(true);
	writeFileSync(path.join(locks, "slot-1.owner.json"), JSON.stringify({ pid: process.ppid }));
	expect(session.beginUpdate()).toBe(false);
	expect(JSON.parse(readFileSync(path.join(locks, "primary.owner.json"), "utf8")).updating).toBe(
		true,
	);
});

it("ignores an abandoned partial owner only after both marker and lock are stale", () => {
	const { userData, primary } = setup();
	reserve(userData, primary);
	const slot = path.join(userData, "instance-sessions", ".locks", "slot-1");
	writeFileSync(slot + ".owner.json", "{");
	expect(hasOtherLiveInstance(userData)).toBe(true);
	const old = new Date(Date.now() - 60000);
	utimesSync(slot + ".owner.json", old, old);
	mkdirSync(slot + ".lock");
	expect(hasOtherLiveInstance(userData)).toBe(true);
	utimesSync(slot + ".lock", old, old);
	expect(hasOtherLiveInstance(userData)).toBe(false);
});
