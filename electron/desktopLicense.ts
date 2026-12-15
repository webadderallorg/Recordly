import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LicenseInput, LicenseResult, LicenseStatus } from "../src/types/desktopLicense";

interface LicenseConfig {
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
	try {
		const secret = randomBytes(32).toString("hex");
		writeFileSync(file, storage ? storage.encryptString(secret) : secret, {
			flag: "wx",
			mode: 0o600,
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const bytes = readFileSync(file);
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
	const pending = new Map<string, Promise<LicenseResult>>();
	async function run(input: LicenseInput): Promise<LicenseResult> {
		const { account, action, transferId, token } = input;
		const device = hash(installation + ":" + account);
		const file = join(directory, hash(account) + ".receipt");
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
		let cached: LicenseStatus = { state: "inactive" };
		try {
			cached = inspect(readFileSync(file, "utf8"));
		} catch {
			/* No valid grant on this installation. */
		}
		if (action === "read") return cached;
		if (!devSecret && !token) return { ...cached, error: "unavailable" };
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
					platform:
						process.platform === "darwin"
							? "macOS"
							: process.platform === "win32"
								? "Windows"
								: "Linux",
					transferId: action === "transfer" ? transferId : undefined,
					account: devSecret ? account : undefined,
				}),
			});
			if (!response.ok) throw Error("Unavailable");
			const result = await response.json();
			if (result.error === "invalid") return { ...cached, error: "invalid" };
			if (
				result.state === "elsewhere" &&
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
						Number.isSafeInteger(item.updatesBefore)
					);
				})
			) {
				rmSync(file, { force: true });
				return { state: "elsewhere", transfers: result.transfers };
			}
			if (result.state === "inactive") {
				rmSync(file, { force: true });
				return { state: "inactive" };
			}
			if (result.state !== "active" || typeof result.receipt !== "string")
				throw Error("Unexpected reply");
			const verified = inspect(result.receipt);
			writeFileSync(file + ".tmp", result.receipt, { mode: 0o600 });
			renameSync(file + ".tmp", file);
			return verified;
		} catch {
			return { ...cached, error: "unavailable" };
		}
	}
	return async (input: LicenseInput): Promise<LicenseResult> => {
		if (
			!input ||
			typeof input.account !== "string" ||
			!/^[\w-]{1,128}$/.test(input.account) ||
			!["read", "sync", "transfer"].includes(input.action) ||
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
