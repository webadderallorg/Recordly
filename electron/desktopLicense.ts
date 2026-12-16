import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import {
	statSync,
	truncateSync,
	linkSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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
	saved: boolean;
	readOnly?: boolean;
	onRollback?: () => void;
	afterCommit?: () => void;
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
		store?: DatabaseSync,
		transaction?: LicenseTransaction,
	): Promise<LicenseResult> {
		const { account, action, transferId, token } = input;
		const device = hash(installation + ":" + account);
		const file = join(directory, hash(account) + ".receipt");
		// A failed primary write can leave a signed replacement or a revocation here.
		const fallback = file + ".revoked";
		// An absent database can later return with any revision. Keep the
		// authenticated result ahead of it until a new sync commits.
		const pendingPath = file + ".pending";
		let pendingDecision: string | undefined;
		if (action !== "checkout") {
			try {
				pendingDecision = readFileSync(pendingPath, "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") pendingDecision = "revoked";
			}
		}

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
		// Replace the authoritative path atomically. If a prior write failed,
		// the fallback takes precedence until it can be promoted in one rename.
		function publish(path: string, decision: string) {
			const temp = file + "." + randomBytes(16).toString("hex");
			try {
				writeFileSync(temp, decision, { mode: 0o600, flag: "wx", flush: true });
				renameSync(temp, path);
			} catch (error) {
				rmSync(temp, { force: true });
				throw error;
			}
		}
		const hasFallback = () => Boolean(statSync(fallback, { throwIfNoEntry: false }));
		// The sidecar is a replacement for one specific database revision.
		// Every committed database update retires all earlier sidecars, even
		// if their contents were inaccessible during that update.
		function unpack(value: string, legacy: number) {
			const split = value.indexOf("\n");
			if (split < 0) return { revision: "", generation: legacy, decision: value };
			const header = value.slice(0, split);
			const decision = value.slice(split + 1);
			if (/^v[23]:[a-f0-9]{32}$/.test(header))
				return { revision: header, generation: 0, decision };
			const generation = Number(header);
			if (!Number.isSafeInteger(generation) || generation < 2)
				throw Error("Invalid recovery generation");
			return { revision: "", generation, decision };
		}
		const row = store
			?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recovery'")
			.get()
			? store.prepare("SELECT decision FROM recovery WHERE id=1").get()
			: undefined;
		const database = row && unpack(String(row.decision), 0);
		// Scope the filename itself to the revision. Even a permanently
		// unreadable old file must not obscure a freshly committed grant.
		const override =
			file +
			".decision" +
			(database?.revision.startsWith("v3:") ? "." + database.revision.slice(3) : "");
		let sidecar: ReturnType<typeof unpack> | undefined;
		let unreadable = false;
		if (action !== "checkout") {
			try {
				sidecar = unpack(readFileSync(override, "utf8"), 1);
			} catch (error) {
				unreadable = (error as NodeJS.ErrnoException).code !== "ENOENT";
			}
		}
		const revision = database?.revision || "v2:" + "0".repeat(32);
		const currentSidecar = sidecar?.revision
			? sidecar.revision === revision
			: !database?.revision &&
				sidecar &&
				(!database || sidecar.generation > database.generation);
		const recovery = currentSidecar ? sidecar : database;
		let preserveExisting = false;

		function recover(decision: string) {
			if (!preserveExisting) blocked.add(account);
			function publishSidecar() {
				try {
					publish(override, revision + "\n" + decision);
					blocked.delete(account);
					return true;
				} catch {
					// Invalidate only after both destinations failed. Preserve an
					// existing renewal that cannot overstate coverage.
					if (!preserveExisting && !database) {
						for (const path of [override, fallback, file]) {
							try {
								truncateSync(path, 0);
							} catch {
								/* The process guard remains if every write is denied. */
							}
						}
					}
					return false;
				}
			}
			if (unreadable && publishSidecar()) return;
			if (store && transaction && !transaction.readOnly) {
				try {
					const record = "v3:" + randomBytes(16).toString("hex") + "\n" + decision;
					store.prepare("INSERT OR REPLACE INTO recovery VALUES (1, ?)").run(record);
					transaction.onRollback = publishSidecar;
					return;
				} catch {
					// The store may become read-only during the network request.
				}
			}
			if (unreadable || !publishSidecar()) throw Error("Cannot persist license decision");
		}
		function persist(status: LicenseStatus, receipt?: string): LicenseResult {
			// Without an exclusive transaction never publish a late positive
			// response over another process's revocation.
			preserveExisting =
				"updatesBefore" in status &&
				"updatesBefore" in cached &&
				cached.updatesBefore <= status.updatesBefore;
			if (!transaction) {
				// No cross-process lock. Never write a stale response to disk.
				if (!preserveExisting) blocked.add(account);
				return { ...status, error: "storage" };
			}
			if (!store || pendingDecision !== undefined) {
				try {
					publish(pendingPath, receipt ?? "revoked");
				} catch (error) {
					if (!preserveExisting) blocked.add(account);
					throw error;
				}
				transaction.saved = true;
				if (!store || transaction.readOnly) return { ...status, error: "storage" };
				// Keep the pending file through rollback or interruption. Once
				// committed both destinations have the same decision.
				recover(receipt ?? "revoked");
				transaction.afterCommit = () => rmSync(pendingPath, { force: true });
				return status;
			}
			const result = save(status, receipt);
			transaction.saved = true;
			return result;
		}
		function save(status: LicenseStatus, receipt?: string): LicenseResult {
			const decision = receipt ?? "revoked";
			if (unreadable || recovery) {
				recover(decision);
				return status;
			}
			let published = false;
			try {
				if (hasFallback()) {
					publish(fallback, decision);
					published = true;
					renameSync(fallback, file);
				} else if (receipt) publish(file, receipt);
				else rmSync(file, { force: true });
				return status;
			} catch {
				// A locked primary must not override a downgrade or refund. A failed
				// promotion already left the full replacement in the authoritative slot.
				if (!published) {
					try {
						publish(fallback, decision);
					} catch {
						// A narrower grant still covers older builds. Preserve its exact
						// signed cutoff even if neither file can be atomically replaced.
						recover(decision);
					}
				}

				return { ...status, error: "storage" };
			}
		}

		let cached: LicenseResult = { state: "inactive" };
		if (action !== "checkout") {
			try {
				if (blocked.has(account)) cached = { state: "inactive", error: "storage" };
				else if (pendingDecision !== undefined) cached = inspect(pendingDecision);
				else if (unreadable) cached = { state: "inactive", error: "storage" };
				else if (recovery) cached = inspect(String(recovery.decision));
				else {
					const readGrant = (path: string) => inspect(readFileSync(path, "utf8"));
					// Prefer the latest signed replacement. A revocation or a partial
					// fallback write fails verification and cannot expose the old grant.
					if (hasFallback()) cached = readGrant(fallback);
					else {
						const grant = readGrant(file);
						cached = hasFallback() ? readGrant(fallback) : grant;
					}
				}
			} catch {
				/* No valid grant on this installation. */
			}
			if (action === "read") return cached;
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
					action:
						action === "sync" && (!transaction || transaction.readOnly)
							? "status"
							: action,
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

		// SQLite releases its OS lock on process exit, even if a PID is reused.
		// Never hold up Electron's event loop waiting for another process.
		const folder = join(directory, "transactions");
		const path = join(folder, hash(input.account) + ".sqlite");
		const job = (previous ?? Promise.resolve()).then(async (): Promise<LicenseResult> => {
			let guard: DatabaseSync | undefined;
			// Normal writers hold both the guard and recovery database. If
			// either is unavailable, take a common fallback lock so every pair
			// of writers still has at least one lock in common.
			let alternate: DatabaseSync | undefined;
			async function lockAlternate() {
				alternate = new DatabaseSync(
					join(directory, hash(input.account) + ".fallback.sqlite"),
				);
				await executeWithRetry(alternate, "BEGIN IMMEDIATE");
			}
			let locked = false;
			let store: DatabaseSync | undefined;
			const transaction: LicenseTransaction = { saved: false };
			let started = false;
			try {
				// Keep the mutex independent of recovery storage. A read-only
				// recovery database must not bypass cross-process serialization.
				const locks = join(directory, "locks");
				try {
					mkdirSync(locks, { recursive: true, mode: 0o700 });
					guard = new DatabaseSync(join(locks, hash(input.account) + ".sqlite"));
					await executeWithRetry(guard, "BEGIN IMMEDIATE");
					locked = true;
				} catch (error) {
					if ((error as { errcode?: number }).errcode === 5) throw error;
					// A broken lock path can still use the recovery database.
					// EXCLUSIVE also excludes read-only status transactions.
				}
				mkdirSync(folder, { recursive: true, mode: 0o700 });
				store = new DatabaseSync(path);
				await executeWithRetry(store, locked ? "BEGIN IMMEDIATE" : "BEGIN EXCLUSIVE");
				if (!locked) await lockAlternate();
				store.exec(
					"CREATE TABLE IF NOT EXISTS recovery (id INTEGER PRIMARY KEY, decision TEXT NOT NULL)",
				);
				started = true;
				const result = await run(input, signal, store, transaction);
				await executeWithRetry(store, "COMMIT");
				if (transaction.saved) blocked.delete(input.account);
				try {
					transaction.afterCommit?.();
				} catch {
					return { ...result, error: "storage" };
				}
				return result;
			} catch (error) {
				transaction.onRollback?.();
				store?.close();
				store = undefined;
				try {
					if (statSync(path, { throwIfNoEntry: false }))
						store = new DatabaseSync(path, { readOnly: true });
					// A genuinely read-only store must still learn about refunds.
					// Never retry a mutation or bypass a live writer on contention.
					if (
						!started &&
						input.action === "sync" &&
						(error as { errcode?: number }).errcode !== 5
					) {
						// Hold a read transaction across the request to exclude a
						// fallback writer using BEGIN EXCLUSIVE.
						if (locked && store)
							store.exec("BEGIN; SELECT count(*) FROM sqlite_master");
						if (locked && !store) await lockAlternate();
						transaction.readOnly = true;
						const checked = await run(
							input,
							signal,
							store,
							locked && (store || alternate) ? transaction : undefined,
						);
						if (transaction.saved) blocked.delete(input.account);
						return { ...checked, error: "storage" };
					}
					const offline = await run({ ...input, action: "read" }, undefined, store);
					return input.action === "read" ? offline : { ...offline, error: "storage" };
				} catch {
					return { state: "inactive", error: "storage" };
				}
			} finally {
				alternate?.close();
				guard?.close();
				store?.close();
			}
		});
		pending.set(input.account, job);
		try {
			return await job;
		} finally {
			if (pending.get(input.account) === job) pending.delete(input.account);
		}
	};
}
