// Local simulator. No Stripe, real account credentials or production signing keys.
import {
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	randomBytes,
	randomUUID,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { desktopQuote } from "../../src/components/billing/pricingOffer.ts";
import { deliverPurchase } from "./gifts.mjs";
import { openRegistry } from "./registry.mjs";

process.umask(0o077);
const home = join(homedir(), ".config", "recordly-license-dev");
mkdirSync(home, { recursive: true, mode: 0o700 });
const path = (name) => join(home, name);
if (!existsSync(path("private.pem"))) {
	const { privateKey } = generateKeyPairSync("ed25519");
	writeFileSync(path("private.pem"), privateKey.export({ format: "pem", type: "pkcs8" }), {
		flag: "wx",
	});
}
const signer = createPrivateKey(readFileSync(path("private.pem")));
const db = openRegistry(path("gift-licenses.sqlite"), signer);
const [cmd, account, extra] = process.argv.slice(2);
if (cmd === "issue") {
	const devices = Number(extra ?? 1);
	db.issue({
		payment: randomUUID(),
		account,
		devices,
		amountCents: desktopQuote(6900, devices).totalCents,
		currency: "usd",
		paidAt: Math.floor(Date.now() / 1000),
	});
	while (
		await deliverPurchase(
			db,
			async () => "buyer@example.invalid",
			async (mail) => {
				writeFileSync(path(mail.idempotencyKey + ".html"), mail.html, { mode: 0o600 });
				writeFileSync(path(mail.idempotencyKey + ".txt"), mail.text, { mode: 0o600 });
			},
		)
	) {
		// Drain outstanding test messages, including interrupted deliveries.
	}
	console.log("Test purchase saved. Simulated mail is in the private dev directory.");
	db.close();
} else if (cmd === "redeem") {
	const token = extra?.split("#gift=")[1];
	console.log(db.gift(account, { action: "redeem", token }).state);
	db.close();
} else if (cmd === "serve") {
	const secret = randomBytes(32).toString("hex");
	const server = createServer(async (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		if (
			req.method !== "POST" ||
			req.url !== "/license" ||
			req.headers.authorization !== "Bearer " + secret ||
			req.headers.origin
		)
			return res.writeHead(403).end();
		try {
			let body = "";
			for await (const chunk of req) {
				body += chunk;
				if (body.length > 2048) return res.writeHead(413).end();
			}
			const input = JSON.parse(body);
			const result = db.request(input.account, input);
			res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
		} catch {
			res.writeHead(400).end();
		}
	});
	server.listen(0, "127.0.0.1", () => {
		const publicKey = createPublicKey(signer).export({ type: "spki", format: "pem" });
		writeFileSync(
			path("client.json"),
			JSON.stringify({ secret, publicKey, port: server.address().port }),
		);
		console.log("Recordly test licensing is listening on loopback.");
	});
} else
	throw Error("Use serve, issue <account UUID> [quantity] or redeem <account UUID> <test link>");
