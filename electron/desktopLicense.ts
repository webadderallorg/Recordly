import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { LicenseInput, LicenseResult, LicenseStatus } from "../src/types/desktopLicense";

type ClientInput = Omit<LicenseInput, "action"> & { action: LicenseInput["action"] | "checkout" };
interface LicenseConfig {
	pending?: Map<string, Promise<LicenseResult>>;
	directory: string;
	publicKey: string;
	featureAt: number;
	endpoint: string;
	devSecret?: string;
	storage?: { encryptString(value: string): Buffer; decryptString(value: Buffer): string };
}

interface LicenseTransaction {
	decision?: string;
	next?: string;
	writable: boolean;
	uncertain: boolean;
	preserveExisting?: boolean;
}

async function executeWithRetry(store: DatabaseSync, sql: string) {
	const deadline = performance.now() + 12000;
	for (;;) {
		try {
			store.exec(sql);
			return;
		} catch (error) {
			// SQLITE_BUSY can also occur during COMMIT while a reader finishes.
			if ((error as { errcode?: number }).errcode !== 5 || performance.now() >= deadline)
				throw error;
			await delay(25);
		}
	}
}

// Each account has three tiny copies of one decision. A writer locks at
// least two before contacting the service, so any two writers intersect.
// Reads of two populated copies always see at least one copy of the latest
// acknowledged revision. An absent copy is never treated as a fresh decision.
async function withLicenseStore(
	directory: string,
	account: string,
	work: (transaction: LicenseTransaction) => Promise<LicenseResult>,
	blocked: Set<string>,
): Promise<LicenseResult> {
	const writers: DatabaseSync[] = [];
	const rows: { revision: number; decision: string; published: boolean }[] = [];
	const name = hash(account) + ".sqlite";
	try {
		// Use the same lock order everywhere. SQLite releases locks on exit.
		for (const folder of ["locks", "transactions", "receipts"]) {
			const parent = join(directory, folder);
			const path = join(parent, name);
			let db: DatabaseSync | undefined;
			try {
				try {
					mkdirSync(parent, { recursive: true, mode: 0o700 });
					db = new DatabaseSync(path);
					await executeWithRetry(db, "BEGIN IMMEDIATE");
					db.exec(
						"CREATE TABLE IF NOT EXISTS license (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, decision TEXT NOT NULL) STRICT",
					);
					db.exec("INSERT OR IGNORE INTO license VALUES (1, 0, '')");
				} catch {
					db?.close();
					db = undefined;
					db = new DatabaseSync(path, { readOnly: true });
				}
				const row = db
					.prepare(`SELECT revision,decision,EXISTS (
					SELECT 1 FROM license AS proof WHERE proof.id=2 AND proof.revision=current.revision
					AND proof.decision=current.decision) AS published FROM license AS current WHERE id=1`)
					.get();
				if (
					row &&
					typeof row.revision === "number" &&
					Number.isSafeInteger(row.revision) &&
					row.revision > 0 &&
					typeof row.decision === "string"
				)
					rows.push({
						revision: row.revision,
						decision: row.decision,
						published: row.published === 1,
					});
				if (db.isTransaction) {
					// Roll back on a read or network failure. The final decision
					// replaces this provisional value before commit.
					db.exec("UPDATE license SET decision='checking' WHERE id=1");
					writers.push(db);
					db = undefined;
				}
			} catch {
				// A damaged or inaccessible replica cannot participate.
			} finally {
				db?.close();
			}
		}

		rows.sort((a, b) => b.revision - a.revision);
		const latest = rows[0];
		const conflict = rows.some(
			(row) => row.revision === latest.revision && row.decision !== latest.decision,
		);
		// A single unconfirmed write must never count as a completed sync.
		// A matching peer or a durable publication record confirms the revision.
		const confirmed =
			rows.length >= 2 &&
			!conflict &&
			(latest.published || rows[1].revision === latest.revision);
		const transaction: LicenseTransaction = {
			decision: confirmed ? latest.decision : undefined,
			uncertain: rows.length > 0 && !confirmed,
			writable: writers.length >= 2,
		};
		const result = await work(transaction);
		if (transaction.next === undefined) return result;
		const committed: DatabaseSync[] = [];
		if (transaction.writable) {
			const revision = (latest?.revision ?? 0) + 1;
			for (const writer of writers) {
				try {
					writer
						.prepare("UPDATE license SET revision=?,decision=? WHERE id=1")
						.run(revision, transaction.next);
					await executeWithRetry(writer, "COMMIT");
					committed.push(writer);
				} catch {
					// Continue through the remaining copies before reporting failure.
				}
			}
		}
		if (committed.length >= 2) {
			blocked.delete(account);
			// If a copy later disappears, a surviving peer can prove publication.
			// The conditional insert cannot certify a newer concurrent decision.
			for (const writer of committed) {
				try {
					writer
						.prepare(`INSERT OR REPLACE INTO license (id,revision,decision)
						SELECT 2,revision,decision FROM license WHERE id=1 AND revision=? AND decision=?`)
						.run((latest?.revision ?? 0) + 1, transaction.next);
				} catch {
					// Two matching decisions remain sufficient while both are readable.
				}
			}
		} else if (!transaction.preserveExisting) blocked.add(account);
		return committed.length === 3 ? result : { ...result, error: "storage" };
	} finally {
		for (const writer of writers) writer.close();
	}
}

function hash(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

function deviceId(directory: string, storage: LicenseConfig["storage"]) {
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
			writeFileSync(temp, storage ? storage.encryptString(secret) : secret, {
				mode: 0o600,
				flag: "wx",
			});
			try {
				linkSync(temp, file);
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

export function createLicenseClient(config: LicenseConfig, request = fetch) {
	const { directory, featureAt, endpoint, devSecret } = config;
	const publicKey = createPublicKey(config.publicKey);
	if (
		publicKey.asymmetricKeyType !== "ed25519" ||
		!Number.isSafeInteger(featureAt) ||
		featureAt <= 0
	)
		throw Error("Invalid license configuration");
	const signingKeyId = createHash("sha256")
		.update(publicKey.export({ format: "der", type: "spki" }))
		.digest("hex");
	const installation = deviceId(directory, config.storage);
	// A negative decision that could not reach disk still overrides this
	// process's cached grant until a fresh service decision is persisted.
	const blocked = new Set<string>();
	const pending = config.pending ?? new Map<string, Promise<LicenseResult>>();

	async function run(
		input: ClientInput,
		signal?: AbortSignal,
		transaction?: LicenseTransaction,
	): Promise<LicenseResult> {
		const { account, action, transferId, token } = input;
		const device = hash(installation + ":" + account);
		function inspect(receipt: string): LicenseStatus {
			if (receipt.length > 4096 || !/^[\w-]+(?:\.[\w-]{86}){1,8}$/.test(receipt))
				throw Error("Invalid receipt");
			const [payload, ...signatures] = receipt.split(".");
			if (
				!signatures.some((signature) =>
					verify(
						null,
						Buffer.from(payload),
						publicKey,
						Buffer.from(signature, "base64url"),
					),
				)
			)
				throw Error("Invalid signature");
			const data = JSON.parse(Buffer.from(payload, "base64url").toString());
			if (
				data.type !== "recordly.desktop.v1" ||
				data.account !== account ||
				data.device !== device ||
				!Number.isSafeInteger(data.updatesBefore) ||
				data.updatesBefore <= 0 ||
				data.devices !== 1
			)
				throw Error("Invalid receipt");
			return {
				state: featureAt < data.updatesBefore ? "active" : "uncovered",
				updatesBefore: data.updatesBefore,
				installation: device.slice(0, 8),
			};
		}
		function persist(status: LicenseStatus, receipt?: string): LicenseResult {
			if (transaction) {
				transaction.next = receipt ?? "revoked";
				transaction.preserveExisting =
					"updatesBefore" in status &&
					"updatesBefore" in cached &&
					cached.updatesBefore <= status.updatesBefore;
			}
			return status;
		}

		let cached: LicenseResult = { state: "inactive" };
		if (action !== "checkout") {
			if (blocked.has(account) || transaction?.uncertain)
				cached = { state: "inactive", error: "storage" };
			else if (transaction?.decision && transaction.decision !== "revoked") {
				try {
					cached = inspect(transaction.decision);
				} catch {
					// Invalid signatures, accounts or installations never grant access.
				}
			}
			if (action === "read") return cached;
			if (!transaction?.writable && action === "transfer")
				return { ...cached, error: "storage" };
		}
		if (!devSecret && !token) return { ...cached, error: cached.error ?? "unavailable" };
		try {
			const response = await request(endpoint, {
				method: "POST",
				redirect: "error",
				signal: signal
					? AbortSignal.any([signal, AbortSignal.timeout(8000)])
					: AbortSignal.timeout(8000),
				headers: {
					Authorization: "Bearer " + (devSecret ?? token),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					action: action === "sync" && !transaction?.writable ? "status" : action,
					device,
					featureAt,
					platform:
						process.platform === "darwin"
							? "macOS"
							: process.platform === "win32"
								? "Windows"
								: "Linux",
					transferId: action === "transfer" ? transferId : undefined,
					signingKeyId,
					expectedAccount: account,
					account: devSecret ? account : undefined,
				}),
			});
			if (!response.ok) throw Error("Unavailable");
			const result = await response.json();
			// Active grants bind the account in the signed receipt. A negative response
			// must identify the authenticated owner before it can invalidate a local file.
			if (result.error === "invalid") return { ...cached, error: "invalid" };
			if ((result.state !== "active" || result.error) && result.account !== account)
				throw Error("Wrong license account");
			const capability =
				typeof result.proof === "string" &&
				result.proof.length === 86 &&
				verify(
					null,
					Buffer.from("recordly.desktop.checkout.v1:" + account + ":" + device),
					publicKey,
					Buffer.from(result.proof, "base64url"),
				)
					? { checkoutReady: true }
					: {};
			if (action === "checkout") {
				if (result.error || result.account !== account)
					throw Error("Invalid checkout proof");
				return { state: "inactive", ...capability };
			}
			if (result.error === "stale" && action === "transfer") {
				const cleared = persist({ state: "inactive" });
				return { ...cleared, error: cleared.error ?? "stale" };
			}
			if (result.error) throw Error("Unexpected license error");
			const validTransfers =
				Array.isArray(result.transfers) &&
				result.transfers.length &&
				result.transfers.every((item: unknown) => {
					if (!item || typeof item !== "object") return false;
					return (
						"id" in item &&
						typeof item.id === "string" &&
						/^[a-f0-9]{32}$/.test(item.id) &&
						"device" in item &&
						typeof item.device === "string" &&
						/^[a-f0-9]{8}$/.test(item.device) &&
						(!("platform" in item) ||
							item.platform == null ||
							item.platform === "macOS" ||
							item.platform === "Windows" ||
							item.platform === "Linux") &&
						"updatesBefore" in item &&
						typeof item.updatesBefore === "number" &&
						item.updatesBefore > 0 &&
						Number.isSafeInteger(item.updatesBefore)
					);
				});
			if (result.state === "elsewhere" && validTransfers) {
				const moved = persist({ state: "elsewhere", transfers: result.transfers });
				if (moved.error) return moved;
				if (action === "transfer" && result.stale === true)
					return { ...moved, error: "stale" };
				return { ...moved, ...capability };
			}
			if (result.state === "inactive") {
				const cleared = persist({ state: "inactive" });
				return cleared.error ? cleared : { ...cleared, ...capability };
			}
			if (result.state !== "active" || typeof result.receipt !== "string")
				throw Error("Unexpected reply");
			const verified = inspect(result.receipt);
			const saved = persist(verified, result.receipt);
			if (action === "transfer" && result.stale === true && !saved.error)
				saved.error = "stale";
			if (saved.state === "uncovered" && validTransfers)
				return {
					...saved,
					transfers: result.transfers.filter(
						(item: { updatesBefore: number }) => item.updatesBefore > featureAt,
					),
				};
			return saved;
		} catch {
			if (blocked.has(account)) return { state: "inactive", error: "storage" };
			return { ...cached, error: cached.error ?? "unavailable" };
		}
	}
	return async (input: ClientInput, signal?: AbortSignal): Promise<LicenseResult> => {
		if (
			!input ||
			typeof input.account !== "string" ||
			!/^[\w-]{1,128}$/.test(input.account) ||
			!["read", "sync", "transfer", "checkout"].includes(input.action) ||
			(input.action === "transfer" &&
				(typeof input.transferId !== "string" ||
					!/^[a-f0-9]{32}$/.test(input.transferId))) ||
			(input.token !== undefined &&
				(typeof input.token !== "string" || input.token.length > 16384))
		)
			return { state: "inactive", error: "invalid" };
		// Verification is read-only and must not wait behind an earlier account sync.
		if (input.action === "checkout") return run(input, signal);
		const previous = pending.get(input.account);

		const job = (previous ?? Promise.resolve())
			.then(() =>
				withLicenseStore(
					directory,
					input.account,
					(transaction) => run(input, signal, transaction),
					blocked,
				),
			)
			.catch((): LicenseResult => ({ state: "inactive", error: "storage" }));
		pending.set(input.account, job);
		try {
			return await job;
		} finally {
			if (pending.get(input.account) === job) pending.delete(input.account);
		}
	};
}
