import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import type { Session } from "electron";
import { DemoError } from "./agentDemoScript";

const blocked = new BlockList();
for (const subnet of [
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.0.2.0/24",
	"192.88.99.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"198.51.100.0/24",
	"203.0.113.0/24",
	"224.0.0.0/3",
]) {
	const [ip, bits] = subnet.split("/");
	blocked.addSubnet(ip, Number(bits));
}
export function publicAddress(ip: string) {
	return isIP(ip) === 4 && !blocked.check(ip);
}
export function demoURL(value: string) {
	const url = new URL(value);
	if (
		url.protocol !== "https:" ||
		url.port ||
		url.username ||
		url.password ||
		isIP(url.hostname) ||
		!url.hostname.includes(".") ||
		/\.(local|internal|localhost|home|lan|arpa|onion|test|invalid)\.?$/i.test(url.hostname)
	)
		throw new DemoError("Use a public HTTPS site with a DNS hostname.");
	return url;
}

// Keep the request and DNS check on the same address. Automatic redirects would
// defeat this guarantee, so let Chromium request each subsequent URL separately.
async function readPublic(req: Request, signal: AbortSignal) {
	const url = demoURL(req.url);
	if (req.method !== "GET" && req.method !== "HEAD") return Response.error();
	const { address } = await lookup(url.hostname, { family: 4 });
	if (!publicAddress(address)) return Response.error();
	const headers: Record<string, string> = { host: url.hostname, "accept-encoding": "identity" };
	for (const key of ["accept", "accept-language", "user-agent", "origin", "range"]) {
		const value = req.headers.get(key);
		if (value) headers[key] = value;
	}
	return new Promise<Response>((resolve, reject) => {
		const upstream = request(
			{
				method: req.method,
				hostname: address,
				port: 443,
				servername: url.hostname,
				path: url.pathname + url.search,
				headers,
				signal,
				agent: false,
				timeout: 15000,
			},
			(res) => {
				try {
					const status = res.statusCode ?? 502;
					const filtered = new Headers();
					for (const [key, value] of Object.entries(res.headers)) {
						if (
							typeof value === "string" &&
							![
								"set-cookie",
								"transfer-encoding",
								"connection",
								"alt-svc",
								"report-to",
								"nel",
							].includes(key)
						)
							filtered.set(key, value);
					}
					const empty = req.method === "HEAD" || [204, 205, 304].includes(status);
					if (empty) res.resume();
					const body = empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
					resolve(new Response(body, { status, headers: filtered }));
				} catch (e) {
					res.destroy();
					reject(e);
				}
			},
		);
		upstream.on("error", reject);
		upstream.on("timeout", () => upstream.destroy(Error("Site response timed out")));
		upstream.end();
	});
}
export function restrictDemo(session: Session, initial: string, signal: AbortSignal) {
	const offline = initial === "recordly:demo";
	const origin = offline ? null : demoURL(initial).origin;
	session.setPermissionRequestHandler((_win, _permission, reply) => reply(false));
	session.setPermissionCheckHandler(() => false);
	session.setDisplayMediaRequestHandler((_request, reply) => reply({}));
	session.on("will-download", (event) => event.preventDefault());
	session.webRequest.onBeforeRequest((details, done) => {
		let allow = false;
		try {
			if (offline)
				allow =
					details.url.startsWith("data:text/html") &&
					details.resourceType === "mainFrame";
			else if (
				details.resourceType !== "webSocket" &&
				details.resourceType !== "subFrame" &&
				["GET", "HEAD"].includes(details.method)
			) {
				allow =
					(details.url.startsWith("data:") && details.resourceType === "image") ||
					demoURL(details.url).origin === origin ||
					details.resourceType !== "mainFrame";
			}
		} catch {
			allow = false;
		}
		done({ cancel: !allow });
	});
	session.protocol.handle("https", (req) =>
		offline ? Response.error() : readPublic(req, signal).catch(() => Response.error()),
	);
	return (value: string) => {
		if (offline) return value.startsWith("data:text/html");
		try {
			return demoURL(value).origin === origin;
		} catch {
			return false;
		}
	};
}
