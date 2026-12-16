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
	const installation = deviceId(directory, config.storage);
	const pending = config.pending ?? new Map<string, Promise<LicenseResult>>();
	const unsaved = new Map<string, { status: LicenseStatus; receipt?: string }>();
	async function run(input: ClientInput): Promise<LicenseResult> {
		const { account, action, transferId, token } = input;
		const device = hash(installation + ":" + account);
		const file = join(directory, hash(account) + ".receipt");
		const revoked = file + ".revoked";
		function inspect(receipt: string): LicenseStatus {
			if (receipt.length > 4096 || !/^[\w-]+\.[\w-]+$/.test(receipt))
				throw Error("Invalid receipt");
			const [payload, signature] = receipt.split(".");
			if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url")))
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
		// A verified response supersedes disk state even if persistence fails.
		function persist(status: LicenseStatus, receipt?: string): LicenseResult {
			try {
				if (receipt) {
					const temp = file + "." + randomBytes(16).toString("hex");
					try {
						writeFileSync(temp, receipt, { mode: 0o600, flag: "wx" });
						renameSync(temp, file);
					} finally {
						rmSync(temp, { force: true });
					}
					rmSync(revoked, { force: true });
				} else {
					// If the receipt is locked, a separate marker blocks offline reuse on restart.
					try {
						rmSync(file, { force: true });
					} catch (error) {
						try {
							writeFileSync(revoked, "revoked", { mode: 0o600, flush: true });
						} catch {
							// A full volume may still allow invalidating the existing file.
							truncateSync(file, 0);
						}
						throw error;
					}
					rmSync(revoked, { force: true });
				}
				unsaved.delete(account);
				return status;
			} catch {
				unsaved.set(account, { status, receipt });
				return { ...status, error: "storage" };
			}
		}
		const retry = unsaved.get(account);
		let cached: LicenseResult = { state: "inactive" };
		if (retry) cached = persist(retry.status, retry.receipt);
		else
			try {
				cached = statSync(revoked, { throwIfNoEntry: false })
					? persist({ state: "inactive" })
					: inspect(readFileSync(file, "utf8"));
			} catch {
				/* No valid grant on this installation. */
			}
		if (action === "read") return cached;
		if (!devSecret && !token) return { ...cached, error: cached.error ?? "unavailable" };
		try {
			const response = await request(endpoint, {
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(8000),
				headers: {
					Authorization: "Bearer " + (devSecret ?? token),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					action,
					device,
					featureAt,
					platform:
						process.platform === "darwin"
							? "macOS"
							: process.platform === "win32"
								? "Windows"
								: "Linux",
					transferId: action === "transfer" ? transferId : undefined,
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
				return {
					...persist({ state: "elsewhere", transfers: result.transfers }),
					...capability,
				};
			}
			if (result.state === "inactive") {
				const cleared = persist({ state: "inactive" });
				return cleared.error ? cleared : { ...cleared, ...capability };
			}
			if (result.state !== "active" || typeof result.receipt !== "string")
				throw Error("Unexpected reply");
			const verified = inspect(result.receipt);
			const saved = persist(verified, result.receipt);
			if (saved.state === "uncovered" && validTransfers)
				return {
					...saved,
					transfers: result.transfers.filter(
						(item: { updatesBefore: number }) => item.updatesBefore > featureAt,
					),
				};
			return saved;
		} catch {
			return { ...cached, error: cached.error ?? "unavailable" };
		}
	}
	return async (input: ClientInput): Promise<LicenseResult> => {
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
		const previous = pending.get(input.account);

		const job = (previous ?? Promise.resolve()).then(() => run(input));
		pending.set(input.account, job);
		try {
			return await job;
		} finally {
			if (pending.get(input.account) === job) pending.delete(input.account);
		}
	};
}
