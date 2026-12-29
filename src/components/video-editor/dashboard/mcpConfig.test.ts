import { parse } from "smol-toml";
import { expect, it } from "vitest";
import { formatConnection } from "./mcpConfig";

it("preserves the same local launch settings in each client format", () => {
	const connection = {
		command: "C:\\Program Files\\Recordly.exe",
		args: ["server.mjs", "My Projects", "動画"],
		env: { RECORDLY_AGENT_TOKEN: "test", RECORDLY_AGENT_DIR: 'a "quoted" path' },
	};
	const stdio = { type: "stdio", ...connection };
	expect(JSON.parse(formatConnection(connection, "json")).mcpServers.recordly).toEqual(
		connection,
	);
	expect(JSON.parse(formatConnection(connection, "servers")).servers.recordly).toEqual(stdio);
	expect(parse(formatConnection(connection, "toml"))).toMatchObject({
		mcp_servers: { recordly: connection },
	});
	expect(JSON.parse(formatConnection(connection, "server"))).toEqual(stdio);
	expect(formatConnection(connection, "command")).toBe(connection.command);
	for (const field of ["args", "env"] as const) {
		expect(JSON.parse(formatConnection(connection, field))).toEqual(connection[field]);
	}
});
