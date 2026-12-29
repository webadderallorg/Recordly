import { createExecutionContext, env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker, { expectedSessionToken } from "../src/index.js";
import { ensureSchema } from "../src/schema.js";

const base = "https://share.test";
const config = { ...env, OWNER_USER_ID: "test-owner", MCP_ORIGIN: base };
const resource = base + "/mcp";
const call = (path, init = {}, bindings = config) =>
	worker.fetch(new Request(base + path, init), bindings, createExecutionContext());
const post = (path, data, headers = {}) =>
	call(path, { method: "POST", body: new URLSearchParams(data), headers });
const rpc = async (token, method, params = {}) => {
	const r = await call("/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: "Bearer " + token,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	expect(r.status).toBe(200);
	const data = await r.json();
	expect(data.error).toBeUndefined();
	return data.result;
};

it("keeps MCP opt-in and rejects browser cookies, upload credentials, foreign origins and hosted mode", async () => {
	expect((await call("/mcp", {}, env)).status).toBe(404);
	expect((await call("/mcp", {}, { HOSTED_MODE: "true" })).status).toBe(503);
	expect((await call("/mcp", { headers: { Origin: "https://other.test" } })).status).toBe(403);
	const response = await call("/mcp", {
		headers: {
			Authorization: "Bearer test-secret",
			Cookie: "voom_session=" + (await expectedSessionToken(env)),
		},
	});
	expect(response.status).toBe(401);
	expect(response.headers.get("WWW-Authenticate")).toContain("resource_metadata");
	expect((await (await call("/.well-known/oauth-protected-resource/mcp")).json()).resource).toBe(
		resource,
	);
});

async function connect() {
	const redirect_uri = "https://agent.example/auth/callback";
	const registration = await call("/oauth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			redirect_uris: [redirect_uri],
			client_name: "Cloud <agent>",
			token_endpoint_auth_method: "none",
		}),
	});
	expect(registration.status).toBe(201);
	const { client_id } = await registration.json();
	const code_verifier = "abcd".repeat(16);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code_verifier));
	const code_challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
	const path =
		"/oauth/authorize?" +
		new URLSearchParams({
			client_id,
			redirect_uri,
			state: "nonce",
			response_type: "code",
			scope: "recordings:read",
			code_challenge_method: "S256",
			code_challenge,
			resource,
		});
	expect((await call(path)).status).toBe(401);
	const session = "voom_session=" + (await expectedSessionToken(config));
	const consent = await call(path, { headers: { Cookie: session } });
	expect(consent.status).toBe(200);
	const html = await consent.text();
	expect(html).toContain("Cloud &lt;agent&gt;");
	expect(html).toContain("agent.example");
	const handle = html.match(/name="handle" value="([^"]+)"/)[1];
	const cookie = consent.headers.get("Set-Cookie").split(";")[0];
	const approved = await post(
		"/oauth/authorize",
		{ handle, decision: "allow" },
		{ Cookie: session + "; " + cookie, Origin: base },
	);
	expect(approved.status).toBe(303);
	const redirect = new URL(approved.headers.get("Location"));
	expect(redirect.searchParams.get("state")).toBe("nonce");
	const exchange = () =>
		post("/oauth/token", {
			client_id,
			redirect_uri,
			code_verifier,
			code: redirect.searchParams.get("code"),
			grant_type: "authorization_code",
			resource,
		});
	const token = await exchange();
	expect(token.status).toBe(200);
	return { exchange, token: (await token.json()).access_token };
}

it("authorizes a scoped client through consent and serves only available owner data over MCP", async () => {
	const { token, exchange } = await connect();
	const init = await rpc(token, "initialize", {
		protocolVersion: "2025-11-25",
		capabilities: {},
		clientInfo: { name: "test", version: "1" },
	});
	expect(init.serverInfo.name).toBe("recordly-share");
	const { tools } = await rpc(token, "tools/list");
	expect(tools).toHaveLength(6);
	expect(tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
	await ensureSchema(config);
	for (const [code, owner, expires] of [
		["validmcp", null, "+1 day"],
		["foreignmcp", "another", "+1 day"],
		["expiredmcp", null, "-1 day"],
	]) {
		await env.DB.prepare(
			"INSERT INTO videos (title,share_code,owner_id,expires_at,upload_completed,view_count) VALUES ('MCP example',?,?,datetime('now',?),1,7)",
		)
			.bind(code, owner, expires)
			.run();
	}
	await env.DB.prepare(
		"INSERT INTO comments(video_id,text,author_name,client_ip,timestamp) SELECT id,'Great','Reviewer','private-ip',4 FROM videos WHERE share_code='validmcp'",
	).run();
	await env.DB.prepare(
		"INSERT INTO chapters(video_id,timestamp,title) SELECT id,2,'Welcome' FROM videos WHERE share_code='validmcp'",
	).run();
	await env.DB.prepare(
		"INSERT INTO transcript_segments(video_id,start_time,end_time,text) SELECT id,1,3,'MCP test transcript' FROM videos WHERE share_code='validmcp'",
	).run();
	const tool = async (name, args) =>
		(await rpc(token, "tools/call", { name, arguments: args })).structuredContent;
	const { results } = await tool("search", { query: "MCP example" });
	expect(results).toHaveLength(1);
	const { id } = results[0];
	expect(await tool("fetch", { id })).toMatchObject({
		title: "MCP example",
		url: base + "/s/validmcp",
	});
	expect((await tool("search", { query: "MCP test transcript" })).results).toEqual(results);
	expect((await tool("cloud_chapters", { id })).items).toEqual([
		{ timestamp: 2, title: "Welcome" },
	]);
	expect((await tool("cloud_transcript", { id })).items).toEqual([
		{ start_time: 1, end_time: 3, text: "MCP test transcript" },
	]);
	const comments = await tool("cloud_comments", { id });
	expect(comments.items[0]).toMatchObject({ text: "Great", author: "Reviewer", timestamp: 4 });
	expect(JSON.stringify(comments)).not.toContain("private-ip");
	expect(await tool("cloud_analytics", { id })).toMatchObject({
		views: 7,
		comments: 1,
		reactions: 0,
	});
	await env.DB.prepare(
		"INSERT INTO recording_controls(share_code,operator_blocked) VALUES ('validmcp',1)",
	).run();
	expect((await tool("cloud_comments", { id })).items).toEqual([]);
	expect((await tool("search", { query: "MCP example" })).results).toEqual([]);
	expect((await exchange()).status).toBe(400);
});
