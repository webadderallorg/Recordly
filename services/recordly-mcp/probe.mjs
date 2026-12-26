// Exercise the same executable, transport, token and tool discovery as a local client.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "recordly-settings", version: "1.0.0" });
try {
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: process.argv.slice(2),
			env: process.env,
			stderr: "ignore",
		}),
	);
	const { tools } = await client.listTools();
	console.log(JSON.stringify(tools.map((t) => t.name)));
} finally {
	await client.close();
}
