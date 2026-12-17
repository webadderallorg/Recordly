import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { app, safeStorage } from "electron";
import { applyEdits, modify, type ParseError, parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type {
	AgentAction,
	AgentClient,
	AgentStatus,
	Connection,
	Scope,
} from "../src/shared/editorAgent";
import { getFfmpegBinaryPath } from "./ipc/ffmpeg/binary";
import { getProjectsDir } from "./ipc/project/manager";

type Grant = { hash: string; scope: Scope; connection: Connection; sealed?: string };
type Grants = Partial<Record<AgentClient, Grant>>;
const start = "# Recordly managed MCP begin",
	end = "# Recordly managed MCP end";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const execute = promisify(execFile);
function canSeal() {
	return (
		safeStorage.isEncryptionAvailable() &&
		(process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text")
	);
}
function cliTokenPath(dir: string, digest: string) {
	if (!/^[0-9a-f]{64}$/.test(digest)) throw Error("Invalid CLI credential");
	return path.join(dir, "cli-" + digest + ".token");
}
function withoutToken(connection: Connection) {
	const env = { ...connection.env };
	delete env.RECORDLY_AGENT_TOKEN;
	return { ...connection, env };
}
async function read(file: string) {
	try {
		if (!(await lstat(file)).isFile()) throw Error("Invalid configuration path");
		return await readFile(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw e;
	}
}
async function replace(file: string, original: string, next: string) {
	await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	const temp = file + "." + randomUUID();
	try {
		await writeFile(temp, next, { flag: "wx", mode: 0o600 });
		if ((await read(file)) !== original) throw Error("Configuration changed");
		await rename(temp, file);
	} finally {
		await rm(temp, { force: true });
	}
}
class ConfigConflict extends Error {}
function serversIn(client: AgentClient, original: string) {
	try {
		if (client === "codex") return parseToml(original).mcp_servers;
		if (client === "vscode") {
			const errors: ParseError[] = [];
			const obj = parseJsonc(original || "{}", errors, { allowTrailingComma: true });
			if (errors.length || !obj || typeof obj !== "object" || Array.isArray(obj))
				throw Error();
			return obj.servers;
		}
		return JSON.parse(original || "{}").mcpServers;
	} catch {
		throw new ConfigConflict("Check the syntax of your MCP settings.");
	}
}
export function matchesLaunch(client: AgentClient, original: string, saved: Connection) {
	const servers = serversIn(client, original);
	const entry = servers?.recordly;
	return (
		entry?.command === saved.command &&
		isDeepStrictEqual(entry.args, saved.args) &&
		isDeepStrictEqual({ ...entry.env }, saved.env) &&
		(client !== "vscode" || entry.type === "stdio")
	);
}
export function updateConfig(
	client: AgentClient,
	original: string,
	previous: Connection | undefined,
	next?: Connection,
	legacy = false,
) {
	const conflict = () => {
		throw new ConfigConflict(
			"Existing MCP settings need manual review. Use Other for manual setup.",
		);
	};
	if (client === "codex") {
		let text = original;
		const i = text.indexOf(start),
			j = text.indexOf(end);
		if (i >= 0 || j >= 0) {
			if (
				i < 0 ||
				j < i ||
				(!legacy &&
					(!previous || !text.slice(i, j).includes(previous.env.RECORDLY_AGENT_TOKEN)))
			)
				return conflict();
			text = text.slice(0, i) + text.slice(j + end.length).replace(/^\r?\n/, "");
		}
		const servers = serversIn(client, text);
		if (
			servers !== undefined &&
			(!servers ||
				typeof servers !== "object" ||
				Array.isArray(servers) ||
				"recordly" in servers)
		)
			return conflict();
		if (!next) return text;
		const result =
			text +
			(text && !text.endsWith("\n") ? "\n" : "") +
			[
				start,
				"[mcp_servers.recordly]",
				"command = " + JSON.stringify(next.command),
				"args = " + JSON.stringify(next.args),
				"tool_timeout_sec = 900",
				"[mcp_servers.recordly.env]",
				...Object.entries(next.env).map(([k, v]) => k + " = " + JSON.stringify(v)),
				end,
				"",
			].join("\n");
		// Inline tables are immutable, even if they only define other servers.
		if (!matchesLaunch(client, result, next)) return conflict();
		return result;
	}
	if (client === "vscode") {
		const servers = serversIn(client, original);
		if (
			servers !== undefined &&
			(!servers || typeof servers !== "object" || Array.isArray(servers))
		)
			return conflict();
		if (
			servers &&
			"recordly" in servers &&
			(!previous ||
				servers.recordly?.env?.RECORDLY_AGENT_TOKEN !== previous.env.RECORDLY_AGENT_TOKEN)
		)
			return conflict();
		if (!next && !servers?.recordly) return original;
		const text = original || "{}";
		return applyEdits(
			text,
			modify(
				text,
				["servers", "recordly"],
				next ? { type: "stdio", ...next } : undefined,
				{},
			),
		);
	}
	let json;
	try {
		json = JSON.parse(original || "{}");
	} catch {
		return conflict();
	}
	const key = "mcpServers";
	if (!json || typeof json !== "object" || Array.isArray(json)) return conflict();
	json[key] ??= {};
	const hosts = json[key];
	if (typeof hosts !== "object" || Array.isArray(hosts)) return conflict();
	if (
		"recordly" in hosts &&
		(!previous ||
			hosts.recordly?.env?.RECORDLY_AGENT_TOKEN !== previous.env.RECORDLY_AGENT_TOKEN)
	)
		return conflict();
	if (next) hosts.recordly = next;
	else delete hosts.recordly;
	return JSON.stringify(json, null, 2) + "\n";
}
export function cliCommand(command: string, cli: string, dir: string, packaged: boolean) {
	const windows = process.platform === "win32";
	const quote = (value: string) => "'" + value.split("'").join(windows ? "''" : "'\\''") + "'";
	const run = [command, cli, dir].map(quote).join(" ");
	if (!packaged) return (windows ? "& " : "") + run;
	if (!windows) return "ELECTRON_RUN_AS_NODE=1 " + run;
	return (
		"& { $prior=$env:ELECTRON_RUN_AS_NODE; try { $env:ELECTRON_RUN_AS_NODE='1'; & " +
		run +
		" @args } finally { $env:ELECTRON_RUN_AS_NODE=$prior } }"
	);
}
export function agentConnections(dir: string, listen: () => Promise<void>) {
	const media = path.join(app.getPath("videos"), "Recordly-Media");
	const socketPath =
		process.platform === "win32"
			? "\\\\.\\pipe\\recordly-mcp-" + hash(dir).slice(0, 16)
			: path.join(dir, "editor.sock");
	const runtime = app.isPackaged
		? path.join(process.resourcesPath, "recordly-mcp")
		: path.join(dir, "runtime");
	const registry = path.join(dir, "clients.json");
	const files = {
		codex: path.join(
			app.isPackaged
				? process.env.CODEX_HOME || path.join(app.getPath("home"), ".codex")
				: path.join(app.getAppPath(), ".codex"),
			"config.toml",
		),
		claude: path.join(app.getPath("appData"), "Claude", "claude_desktop_config.json"),
		cursor: path.join(app.getPath("home"), ".cursor", "mcp.json"),
		vscode: path.join(app.getPath("appData"), "Code", "User", "mcp.json"),
		other: "",
		cli: "",
	};
	let grants: Grants = {};
	let cleanup: Partial<Record<AgentClient, string[]>> = {};
	let manualToken: string | undefined;
	// Every managed service reads clients.json for authorization. Keep plaintext
	// credentials out of it, including interrupted connection and cleanup records.
	async function prepareCredential(client: AgentClient, grant: Grant) {
		const token = grant.connection.env.RECORDLY_AGENT_TOKEN;
		if (hash(token) !== grant.hash) throw Error("Invalid credential");
		grant.connection = withoutToken(grant.connection);
		if (client === "cli") {
			// A standalone Node CLI cannot use Electron's safeStorage. Stage its
			// private token before publishing the hash, so rotation is atomic.
			const file = cliTokenPath(dir, grant.hash);
			await replace(file, await read(file), token);
		} else if (client === "other") {
			try {
				if (canSeal()) grant.sealed = safeStorage.encryptString(token).toString("base64");
			} catch {
				console.warn("Manual MCP configuration will be available only for this session.");
			}
		}
	}
	async function commitRegistry(raw: string, active: Grants, revoked: typeof cleanup) {
		const serialized = JSON.stringify(
			Object.keys(revoked).length ? { ...active, cleanup: revoked } : active,
		);
		await replace(registry, raw, serialized);
		grants = active;
		cleanup = revoked;
		return serialized;
	}
	let changing = false;
	const captureSupported =
		process.platform === "linux" ||
		process.platform === "win32" ||
		(process.platform === "darwin" && Number(process.getSystemVersion().split(".")[0]) >= 15);
	function status(extra: Partial<AgentStatus> = {}): AgentStatus {
		return {
			captureSupported,
			clients: Object.fromEntries(Object.entries(grants).map(([k, g]) => [k, g.scope])),
			manual:
				grants.other && manualToken
					? {
							...grants.other.connection,
							env: {
								...grants.other.connection.env,
								RECORDLY_AGENT_TOKEN: manualToken,
							},
						}
					: undefined,
			cliCommand: grants.cli
				? cliCommand(
						grants.cli.connection.command,
						path.join(runtime, "cli.mjs"),
						dir,
						app.isPackaged,
					)
				: undefined,
			...(Object.keys(cleanup).length && {
				error:
					"Incomplete MCP setup. Reconnect these revoked clients: " +
					Object.keys(cleanup).join(", "),
			}),
			...extra,
		};
	}
	async function configure({ client, scope, op }: AgentAction, legacy = false) {
		if (
			!Object.keys(files).includes(client) ||
			!["read", "edit", "capture", "full"].includes(scope) ||
			!["connect", "disconnect", "test"].includes(op)
		)
			throw Error("Invalid action");
		const grant = grants[client];
		const file = files[client];
		if (op === "test") {
			if (!grant) throw Error("Missing client");
			const original = file ? await read(file) : "";
			const token = file
				? serversIn(client, original)?.recordly?.env?.RECORDLY_AGENT_TOKEN
				: client === "cli"
					? await read(cliTokenPath(dir, grant.hash))
					: manualToken;
			if (typeof token !== "string" || hash(token) !== grant.hash)
				return status({ error: "Reconnect this client to test the server." });
			const previous = {
				...grant.connection,
				env: { ...grant.connection.env, RECORDLY_AGENT_TOKEN: token },
			};
			const command = app.isPackaged ? process.execPath : process.env.npm_node_execpath;
			if (
				!command ||
				previous.command !== command ||
				previous.args[0] !== path.join(runtime, "server.mjs")
			)
				throw Error("Reconnect after changing runtime");
			if (file && !matchesLaunch(client, original, previous))
				throw Error("Configuration changed");
			const { stdout } = await execute(
				command,
				[path.join(runtime, "probe.mjs"), ...previous.args],
				{
					env: { ...process.env, ...previous.env },
					timeout: 15000,
				},
			);
			const names = JSON.parse(stdout);
			if (!Array.isArray(names) || !names.length || !serverConfigured())
				throw Error("Unavailable");
			return status({ tested: names.length });
		}
		let raw = await read(registry);
		const owned = grant ? [grant.hash] : (cleanup[client] ?? []);
		const remaining = { ...cleanup };
		delete remaining[client];
		const updated = { ...grants };
		let next: Connection | undefined;
		if (op === "connect") {
			if (scope === "capture" && !captureSupported) throw Error("Unavailable");
			const command = app.isPackaged ? process.execPath : process.env.npm_node_execpath;
			if (!command) throw Error("Start with npm run dev");
			await mkdir(media, { recursive: true });
			if (!app.isPackaged)
				await execute(
					command,
					[path.join(app.getAppPath(), "services/recordly-mcp/build.mjs"), runtime],
					{ timeout: 120000 },
				);
			const token = randomUUID();
			const env: Record<string, string> = {
				RECORDLY_AGENT_DIR: dir,
				RECORDLY_AGENT_TOKEN: token,
				RECORDLY_EDITOR_SOCKET: socketPath,
				RECORDLY_FFMPEG: await getFfmpegBinaryPath(),
			};
			if (app.isPackaged) env.ELECTRON_RUN_AS_NODE = "1";
			else env.RECORDLY_DEV_EXECUTABLE = process.execPath;
			next = {
				command,
				args: [
					path.join(runtime, "server.mjs"),
					await getProjectsDir(),
					media,
					...(captureSupported ? ["--capture"] : []),
				],
				env,
			};
			await listen();
			const replacement = { hash: hash(token), scope, connection: next };
			await prepareCredential(client, replacement);
			updated[client] = replacement;
		} else delete updated[client];
		if (!file) {
			try {
				await commitRegistry(raw, updated, remaining);
			} catch (error) {
				if (client === "cli" && updated.cli) {
					await rm(cliTokenPath(dir, updated.cli.hash), { force: true }).catch(() =>
						console.warn("Could not remove unused CLI token"),
					);
				}
				throw error;
			}
			if (client === "other") manualToken = next?.env.RECORDLY_AGENT_TOKEN;
			if (client === "cli" && grant)
				await rm(cliTokenPath(dir, grant.hash), { force: true }).catch(() =>
					console.warn("Could not remove revoked CLI token"),
				);
			return status();
		}
		// A file update spans two independent atomic renames. Revoke before
		// touching the client file, keeping both possible launch entries as
		// non-authorizing cleanup metadata. After a crash neither token works,
		// and the next attempt recognizes whichever entry made it to disk.
		const inactive = { ...grants };
		delete inactive[client];
		if (!next && owned.length)
			raw = await commitRegistry(raw, inactive, { ...remaining, [client]: owned });
		let staged = !next && owned.length > 0;
		try {
			const original = await read(file);
			const entry = serversIn(client, original)?.recordly;
			const token = entry?.env?.RECORDLY_AGENT_TOKEN;
			const previous =
				typeof token === "string" && owned.includes(hash(token)) ? entry : undefined;
			const content = updateConfig(client, original, previous, next, legacy);
			if (next) {
				raw = await commitRegistry(raw, inactive, {
					...remaining,
					[client]: [
						...(previous ? [hash(token)] : []),
						hash(next.env.RECORDLY_AGENT_TOKEN),
					],
				});
				staged = true;
			}
			if (original !== content && (next || original)) await replace(file, original, content);
			await commitRegistry(raw, updated, remaining);
		} catch (error) {
			if (staged)
				return status({
					error: "Access revoked. Reconnect to replace the stale client entry.",
				});
			throw error;
		}
		return status();
	}
	function serverConfigured() {
		return Object.keys(grants).length > 0;
	}
	async function init() {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const raw = await read(registry);
		const { cleanup: prior = {}, ...active } = JSON.parse(raw || "{}");
		let migrated = false;
		for (const client of Object.keys(files) as AgentClient[]) {
			const grant: Grant | undefined = active[client];
			const token = grant?.connection?.env?.RECORDLY_AGENT_TOKEN;
			if (grant && token) {
				if (client === "other") manualToken = token;
				await prepareCredential(client, grant);
				migrated = true;
			}
			if (prior[client])
				cleanup[client] = prior[client].map((item: Connection | string) => {
					if (typeof item === "string") return item;
					migrated = true;
					return hash(item.env.RECORDLY_AGENT_TOKEN);
				});
		}
		if (migrated) await commitRegistry(raw, active, cleanup);
		else grants = active;
		if (!manualToken && grants.other?.sealed) {
			try {
				const token = safeStorage.decryptString(Buffer.from(grants.other.sealed, "base64"));
				if (hash(token) === grants.other.hash) manualToken = token;
			} catch {
				// A locked keychain must not prevent other grants from starting.
				console.warn("Reconnect Other to copy its private MCP configuration.");
			}
		}
		if (serverConfigured()) await listen();
		else if (!app.isPackaged) {
			const text = await read(files.codex);
			if (
				text.startsWith(start) &&
				text.trimEnd().endsWith(end) &&
				text.includes(JSON.stringify(path.join(runtime, "server.mjs"))) &&
				!text.includes("RECORDLY_AGENT_TOKEN") &&
				(await read(path.join(dir, "enabled")))
			)
				await configure({ client: "codex", op: "connect", scope: "full" }, true);
		}
		await rm(path.join(dir, "enabled"), { force: true });
	}
	async function settings(action?: AgentAction) {
		if (!action) return status();
		if (changing)
			return status({
				error: "Wait for the current MCP operation to finish, then try again.",
			});
		changing = true;
		try {
			return await configure(action);
		} catch (e) {
			return status({
				error:
					e instanceof ConfigConflict
						? e.message
						: "Could not update or test MCP. Check file access and the Recordly runtime.",
			});
		} finally {
			changing = false;
		}
	}
	return {
		init,
		settings,
		media,
		socketPath,
		scopeFor: (token: string) =>
			Object.values(grants).find((g) => g.hash === hash(token))?.scope,
	};
}
