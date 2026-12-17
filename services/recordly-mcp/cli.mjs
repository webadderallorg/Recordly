import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Use a dedicated revocable grant. Keep the token out of shell history and process arguments.
async function main([directory, command = "doctor", ...args]) {
	if (!directory || directory === "--help" || command === "--help") {
		console.log(
			"recordly-mcp <agent-directory> doctor | list | describe TOOL | call TOOL [JSON or - for stdin] | serve",
		);
		return;
	}
	const grants = JSON.parse(await readFile(join(directory, "clients.json"), "utf8"));
	const connection = grants.cli?.connection;
	if (!connection) throw Error("Connect CLI in Recordly Settings first.");
	const server = join(import.meta.dirname, "server.mjs");
	const [configuredServer, ...serverArgs] = connection.args;
	if (
		connection.command !== process.execPath ||
		!isAbsolute(configuredServer) ||
		(await realpath(configuredServer).catch(() => null)) !== server
	)
		throw Error("Reconnect CLI after moving or updating Recordly.");
	// Launch the verified runtime directly even if a config symlink changes later.
	const runtime = [server, ...serverArgs];
	const hash = grants.cli.hash;
	if (!/^[0-9a-f]{64}$/.test(hash)) throw Error("Invalid CLI credential");
	// Accept an existing pre-migration configuration until the desktop restarts.
	const token =
		connection.env.RECORDLY_AGENT_TOKEN ??
		(await readFile(join(directory, "cli-" + hash + ".token"), "utf8"));
	if (createHash("sha256").update(token).digest("hex") !== hash)
		throw Error("Invalid CLI credential");
	connection.env.RECORDLY_AGENT_TOKEN = token;
	const env = { ...process.env, ...connection.env };
	if (command === "serve") {
		Object.assign(process.env, connection.env);
		process.argv = [process.execPath, ...runtime];
		await import("./server.mjs");
		return;
	}
	const client = new Client({ name: "recordly-cli", version: "1.0.0" });
	try {
		await client.connect(
			new StdioClientTransport({ command: process.execPath, args: runtime, env }),
		);
		const { tools } = await client.listTools();
		if (command === "list") return console.log(tools.map((t) => t.name).join("\n"));
		const name = command === "doctor" ? "doctor" : args[0];
		const tool = tools.find((t) => t.name === name);
		if (!tool)
			throw Error("Unknown or unavailable tool. Run list to see this CLI's permissions.");
		if (command === "describe") return console.log(JSON.stringify(tool, null, 2));
		if (!["doctor", "call"].includes(command)) throw Error("Unknown command. See --help.");
		const input = command === "doctor" ? "{}" : (args[1] ?? "{}");
		let value = input;
		if (input === "-") {
			value = "";
			process.stdin.setEncoding("utf8");
			for await (const chunk of process.stdin) {
				value += chunk;
				if (value.length > 24 * 1024 * 1024) throw Error("Input too large");
			}
		}
		const result = await client.callTool({ name, arguments: JSON.parse(value) }, undefined, {
			timeout: 900000,
		});
		if (result.isError) process.exitCode = 1;
		const [first] = result.content;
		console.log(
			result.content.length === 1 && first.type === "text"
				? first.text
				: JSON.stringify(result.content),
		);
	} finally {
		await client.close();
	}
}
main(process.argv.slice(2)).catch((error) => {
	console.error(
		error.code === "ENOENT"
			? "No CLI configuration. Connect CLI in Recordly Settings."
			: error.message,
	);
	process.exitCode = 1;
});
