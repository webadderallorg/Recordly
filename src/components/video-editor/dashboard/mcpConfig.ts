import { stringify } from "smol-toml";
import type { Connection } from "@/shared/editorAgent";

export const formats = {
	json: "JSON · mcpServers",
	servers: "JSON · servers",
	toml: "TOML · mcp_servers",
	server: "JSON · single server",
	command: "Command",
	args: "Arguments · JSON array",
	env: "Environment · JSON object",
};
export type ConfigFormat = keyof typeof formats;

export function formatConnection(connection: Connection, format: ConfigFormat) {
	const stdio = { type: "stdio", ...connection };
	switch (format) {
		case "json":
			return JSON.stringify({ mcpServers: { recordly: connection } }, null, 2);
		case "servers":
			return JSON.stringify({ servers: { recordly: stdio } }, null, 2);
		case "toml":
			return stringify({
				mcp_servers: { recordly: { ...connection, tool_timeout_sec: 900 } },
			});
		case "server":
			return JSON.stringify(stdio, null, 2);
		case "command":
			return connection.command;
		case "args":
		case "env":
			return JSON.stringify(connection[format], null, 2);
	}
}
