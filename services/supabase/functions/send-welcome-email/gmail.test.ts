import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { deliverWelcome, gmailAccessToken, gmailConfig } from "./gmail.ts";
import { welcomeMessage } from "./message.ts";

const env: Record<string, string> = {
	WELCOME_GMAIL_FROM: "sender@gmail.com",
	WELCOME_GMAIL_CLIENT_ID: "client-id",
	WELCOME_GMAIL_CLIENT_SECRET: "client-secret",
	WELCOME_GMAIL_REFRESH_TOKEN: "refresh-token",
};
const config = gmailConfig((name) => env[name]);
const recipient = {
	user_id: "00000000-0000-4000-8000-000000000000",
	email: "customer@example.com",
	name_metadata: { given_name: "Élodie", full_name: "Other Name" },
};

function decodeMessage(raw: string) {
	const mime = Buffer.from(raw, "base64url").toString();
	const [text, html, logo, signature] = mime
		.split(/Content-Transfer-Encoding: base64\r\n\r\n/)
		.slice(1)
		.map((part) => Buffer.from(part.split("\r\n--")[0], "base64"));
	return { mime, text: text.toString(), html: html.toString(), logo, signature };
}

Deno.test("welcome email preserves the copy and includes the attached PNG inline below the sender's name", () => {
	const { mime, text, html, logo, signature } = decodeMessage(welcomeMessage(recipient, config.from));
	assert.match(
		mime,
		/^From: Young from Recordly <sender@gmail.com>\r\nTo: <customer@example.com>\r\nReply-To: support@recordly\.dev\r\nSubject: Hi from Young\r\n/,
	);
	assert.equal(
		text,
		"Hey Élodie! I noticed you signed up to Recordly. " +
			"If you need something, just reply to this email. " +
			"I hope you find Recordly as delightful as it was for me to design it.\r\n\r\n" +
			"Cheers!\r\nYoung",
	);
	assert.match(html, /If you need something, just reply to this email\./);
	assert.match(html, /^<p><img src="cid:recordly-logo@recordly\.dev" alt="Recordly"/);
	assert.match(
		mime,
		/Content-Type: image\/png\r\nContent-ID: <recordly-logo@recordly\.dev>\r\nContent-Disposition: inline/,
	);
	assert.deepEqual(
		logo,
		Buffer.from(Deno.readFileSync(new URL("./recordly-128.png", import.meta.url))),
	);
	assert.doesNotMatch(html, /book a quick call|calendly\.com/);
	assert.match(
		html,
		/Cheers!<br>Young<br><img src="cid:young-signature@recordly\.dev"[^>]+>/,
	);
	assert.match(mime, /Content-Type: multipart\/related; type="text\/html"/);
	assert.match(
		mime,
		/Content-Type: image\/png\r\nContent-ID: <young-signature@recordly\.dev>\r\nContent-Disposition: inline/,
	);
	assert.deepEqual(
		signature,
		Buffer.from(Deno.readFileSync(new URL("./signature.png", import.meta.url))),
	);
});

Deno.test("missing or invalid names use a neutral greeting", () => {
	const noName = { ...recipient, name_metadata: { name: "<img src=other>" } };
	const { text, html } = decodeMessage(welcomeMessage(noName, config.from));
	assert.match(text, /^Hey there!/);
	assert.doesNotMatch(html, /src=other/);
	assert.match(
		decodeMessage(
			welcomeMessage(
				{ ...recipient, name_metadata: { full_name: "Ana María" } },
				config.from,
			),
		).text,
		/^Hey Ana!/,
	);
});

Deno.test("the sender uses a Gmail OAuth refresh token and sends from the authorized mailbox", async () => {
	const token = await gmailAccessToken(config, (url, request) => {
		assert.equal(url, "https://oauth2.googleapis.com/token");
		assert.equal((request?.body as URLSearchParams).get("refresh_token"), "refresh-token");
		return Promise.resolve(Response.json({ access_token: "test-access" }));
	});
	const result = await deliverWelcome(recipient, config, token, (url, request) => {
		assert.equal(url, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
		assert.equal(new Headers(request?.headers).get("Authorization"), "Bearer test-access");
		assert.match(
			decodeMessage(JSON.parse(String(request?.body)).raw).mime,
			/^From: Young from Recordly <sender@gmail.com>/,
		);
		return Promise.resolve(Response.json({ id: "gmail-id" }));
	});
	assert.deepEqual(result, { status: "sent", gmailMessageId: "gmail-id" });
});

Deno.test("rejects header injection and only retries definite access and rate-limit failures", async () => {
	const injected = { ...recipient, email: "customer@example.com\r\nBcc:other@example.com" };
	assert.deepEqual(
		await deliverWelcome(injected, config, "test", () => {
			assert.fail("invalid recipient reached Gmail");
		}),
		{ status: "failed" },
	);
	for (const [code, status] of [
		[400, "failed"],
		[429, "pending"],
		[408, "uncertain"],
		[503, "uncertain"],
	] as const) {
		assert.deepEqual(
			await deliverWelcome(recipient, config, "test", () =>
				Promise.resolve(new Response(null, { status: code })),
			),
			{ status, httpStatus: code },
		);
	}
	assert.deepEqual(
		await deliverWelcome(recipient, config, "test", () =>
			Promise.reject(new Error("connection closed")),
		),
		{ status: "uncertain" },
	);
});
