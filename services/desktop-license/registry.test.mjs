import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
	renameSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createLicenseClient } from "../../electron/desktopLicense.ts";
import { openRegistry } from "./registry.mjs";

function setup(t, devices = 1, amountCents = 6900) {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const root = mkdtempSync(join(tmpdir(), "recordly-license-"));
	let clock = Date.now();
	const db = openRegistry(join(root, "test.db"), privateKey, () => clock);
	const handles = [db];
	const rotate = (key, previous = []) => {
		const next = openRegistry(join(root, "test.db"), key, () => clock, previous);
		handles.push(next);
		return next;
	};
	t.after(() => {
		for (const handle of handles) handle.close();
		rmSync(root, { recursive: true, force: true });
	});
	const account = "account-A";
	const order = {
		payment: "payment_1",
		account,
		devices,
		amountCents,
		currency: "usd",
		paidAt: Date.UTC(2024, 1, 29) / 1000,
	};
	db.issue(order);
	const serve = async (_url, options) => {
		const body = JSON.parse(options.body);
		assert.ok(!("account" in body));
		return Response.json(db.request(options.headers.Authorization.slice(7), body));
	};
	const client = (dir, featureAt = Date.UTC(2025, 1, 27) / 1000, request = serve) => {
		const call = createLicenseClient(
			{
				directory: join(root, dir),
				endpoint: "https://example.invalid",
				publicKey: publicKey.export({ format: "pem", type: "spki" }),
				featureAt,
			},
			request,
		);
		return (action, other = account, transferId) =>
			call({ action, account: other, token: other, transferId });
	};
	const receipt = (dir, folder = "receipts") =>
		join(root, dir, folder, createHash("sha256").update(account).digest("hex") + ".sqlite");
	return {
		client,
		db,
		order,
		root,
		rotate,
		receipt,
		privateKey,
		publicKey,
		advance: () => {
			clock += 60000;
		},
	};
}

test("validates the price and device count and deduplicates payment retries", (t) => {
	const { db, order } = setup(t);
	assert.equal(db.issue(order), false);
	assert.throws(() => db.issue({ ...order, account: "another" }), /Conflicting/);
	for (const change of [
		{ devices: 0 },
		{ devices: 2 },
		{ devices: 1.5 },
		{ amountCents: 6899 },
		{ currency: "eur" },
	])
		assert.throws(
			() => db.issue({ ...order, payment: "other", account: "other", ...change }),
			/Invalid order|Invalid Desktop/,
		);
});
test("first sync activates automatically for the purchasing account only", async (t) => {
	const { client } = setup(t);
	const a = client("a");
	assert.equal((await a("sync", "stranger")).state, "inactive");
	assert.equal((await a("sync")).state, "active");
	assert.equal((await a("read", "stranger")).state, "inactive");
	assert.equal((await a("sync")).state, "active");
});
test("only an explicit, current transfer can move a seat, even with the old device offline", async (t) => {
	const { client } = setup(t);
	const a = client("a"),
		b = client("b"),
		c = client("c");
	const first = await a("sync");
	const [second, third] = await Promise.all([b("sync"), c("sync")]);
	assert.equal(first.state, "active");
	assert.equal(second.state, "elsewhere");
	assert.equal(third.state, "elsewhere");
	assert.equal((await b("transfer")).error, "invalid");
	assert.equal((await b("transfer", undefined, second.transfers[0].id)).state, "active");
	assert.equal((await c("transfer", undefined, third.transfers[0].id)).state, "elsewhere");
	assert.equal((await a("read")).state, "active");
	assert.equal((await a("sync")).state, "elsewhere");
	assert.equal((await a("read")).state, "inactive");
	assert.equal((await b("sync")).state, "active");
});
test("offline access survives restart. The exact release cutoff excludes newer features", async (t) => {
	const { client } = setup(t);
	const issued = await client("a")("sync");
	assert.equal(issued.updatesBefore, Date.UTC(2025, 1, 28) / 1000);
	const offline = client("a", undefined, async () => {
		throw Error("offline");
	});
	assert.deepEqual(await offline("read"), issued);
	assert.deepEqual(await offline("sync"), { ...issued, error: "unavailable" });
	assert.equal((await client("a", issued.updatesBefore)("read")).state, "uncovered");
});
test("copied and modified signed receipts do not grant access", async (t) => {
	const { client, receipt } = setup(t);
	await client("a")("sync");
	const other = await client("b")("sync");
	await client("b")("transfer", undefined, other.transfers[0].id);
	const saved = new DatabaseSync(receipt("a"));
	const record = saved.prepare("SELECT decision FROM license").get().decision;
	saved.close();
	const replace = (dir, value) => {
		for (const folder of ["receipts", "locks", "transactions"]) {
			const copy = new DatabaseSync(receipt(dir, folder));
			copy.prepare("UPDATE license SET decision=?").run(value);
			copy.close();
		}
	};
	replace("b", record);
	assert.equal((await client("b")("read")).state, "inactive");
	const [body, sig] = record.split(".");
	const fake = JSON.parse(Buffer.from(body, "base64url"));
	fake.devices = 10;
	replace("a", Buffer.from(JSON.stringify(fake)).toString("base64url") + "." + sig);
	assert.equal((await client("a")("read")).state, "inactive");
});

test("disputes suspend, reversal restores, and refunds revoke on next sync", async (t) => {
	const { client, order, db } = setup(t);
	const a = client("a");
	await a("sync");
	db.setState(order.payment, "disputed");
	assert.equal((await a("sync")).state, "inactive");
	db.setState(order.payment, "paid");
	assert.equal((await a("sync")).state, "active");
	db.setState(order.payment, "refunded");
	assert.equal((await a("sync")).state, "inactive");
	assert.equal((await a("read")).state, "inactive");
	assert.equal((await a("sync")).state, "inactive");
	assert.throws(() => db.setState(order.payment, "paid"));
});

test("verified buyer gets one retry-safe email, gifts can be kept or given away permanently", async (t) => {
	const { db, client, order, advance } = setup(t, 3, 12834);
	const { deliverPurchase, handleDesktopRequest } = await import("./gifts.mjs");
	const lookup = async (id) => {
		assert.equal(id, order.account);
		return "buyer@example.invalid";
	};
	let first;
	await assert.rejects(
		deliverPurchase(db, lookup, async (mail) => {
			first = mail;
			throw Error("offline");
		}),
		/offline/,
	);
	advance();
	let sent;
	await deliverPurchase(db, lookup, async (mail) => {
		sent = mail;
	});
	assert.deepEqual(first, sent);
	assert.equal(sent.to, "buyer@example.invalid");
	assert.equal(db.issue(order), false);
	assert.equal(await deliverPurchase(db, lookup, assert.fail), false);
	const tokens = Array.from(sent.text.matchAll(/#gift=([a-f0-9]{64})/g), (m) => m[1]);
	assert.equal(tokens.length, 2);
	assert.notEqual(tokens[0], tokens[1]);
	const buyer = client("buyer"),
		second = client("second"),
		recipient = client("recipient");
	assert.equal((await buyer("sync")).state, "active");
	assert.equal((await second("sync")).state, "elsewhere");
	const post = (id, action, token = tokens[0]) =>
		handleDesktopRequest(
			new Request("https://example.invalid/api/billing/desktop/gift", {
				method: "POST",
				body: JSON.stringify({ token, action, account: "spoof" }),
			}),
			db,
			async () => (id ? { id, email_confirmed_at: "confirmed" } : null),
		);
	assert.equal((await post(null, "redeem")).status, 401);
	assert.equal((await (await post("recipient", "preview")).json()).state, "available");
	assert.equal((await recipient("sync", "recipient")).state, "inactive");
	const results = await Promise.all(
		["recipient", "competitor"].map(
			async (id) => (await (await post(id, "redeem")).json()).state,
		),
	);
	assert.deepEqual(results, ["redeemed", "unavailable"]);
	assert.equal((await (await post("recipient", "redeem")).json()).state, "redeemed");
	assert.equal((await (await post(order.account, "redeem")).json()).state, "unavailable");
	assert.equal((await recipient("sync", "recipient")).state, "active");
	assert.equal((await recipient("sync", "spoof")).state, "inactive");
	assert.equal((await (await post(order.account, "redeem", tokens[1])).json()).state, "redeemed");
	assert.equal((await buyer("sync")).state, "active");
	assert.equal((await second("sync")).state, "active");
	const extra = client("extra");
	const seats = await extra("sync");
	assert.equal(seats.transfers.length, 2);
	assert.equal((await extra("transfer", undefined, seats.transfers[0].id)).state, "active");
	assert.equal((await recipient("sync", "recipient")).state, "active");
	db.setState(order.payment, "refunded");
	assert.equal((await recipient("sync", "recipient")).state, "inactive");
	assert.equal((await second("sync")).state, "inactive");
	assert.equal((await (await post("recipient", "preview")).json()).state, "unavailable");
});

test("ten seats produce nine links and disputed orders cannot give away seats", async (t) => {
	const { db, order } = setup(t, 10, 29670);
	let gifts;
	await db.deliverNext(async (job) => {
		gifts = job.gifts;
	});
	assert.equal(new Set(gifts).size, 9);
	db.setState(order.payment, "disputed");
	const claim = () => db.gift("friend", { action: "redeem", token: gifts[0] });
	assert.equal(claim().state, "unavailable");
	db.setState(order.payment, "paid");
	assert.equal(claim().state, "redeemed");
});

test("a newer purchase covers this installation without consuming its old seat too", async (t) => {
	const { db, client, order } = setup(t);
	const first = client("one", Date.UTC(2025, 3, 1) / 1000);
	assert.equal((await first("sync")).state, "uncovered");
	db.issue({ ...order, payment: "later", paidAt: Date.UTC(2025, 2, 1) / 1000 });
	assert.equal((await first("sync")).state, "active");
	assert.equal((await client("two")("sync")).state, "active");
	assert.equal((await client("three")("sync")).state, "elsewhere");
});

test("a failed delivery does not block the next buyer", async (t) => {
	const { db, order, advance } = setup(t);
	const { deliverPurchase } = await import("./gifts.mjs");
	db.issue({ ...order, payment: "payment_2", account: "other" });
	await assert.rejects(
		deliverPurchase(db, async () => null, assert.fail),
		/verified/,
	);
	const delivered = [];
	const run = () =>
		deliverPurchase(
			db,
			async (id) => id + "@example.invalid",
			async (mail) => delivered.push(mail.to),
		);
	assert.equal(await run(), true);
	assert.equal(await run(), false);
	advance();
	assert.equal(await run(), true);
	assert.deepEqual(delivered, ["other@example.invalid", "account-A@example.invalid"]);
});
test("a dispute during email lookup pauses delivery until reinstatement", async (t) => {
	const { db, order } = setup(t);
	const { deliverPurchase } = await import("./gifts.mjs");
	const lookup = async () => {
		db.setState(order.payment, "disputed");
		return "buyer@example.invalid";
	};
	assert.equal(await deliverPurchase(db, lookup, assert.fail), false);
	db.setState(order.payment, "paid");
	assert.equal(
		await deliverPurchase(
			db,
			async () => "buyer@example.invalid",
			async () => undefined,
		),
		true,
	);
});
test("reinstatement frees a duplicate seat and preserves the replacement", async (t) => {
	const { db, order, client } = setup(t);
	const a = client("one");
	await a("sync");
	db.setState(order.payment, "disputed");
	db.issue({ ...order, payment: "replacement", paidAt: order.paidAt + 60 });
	const replacement = await a("sync");
	db.setState(order.payment, "paid");
	assert.deepEqual(await a("sync"), replacement);
	assert.equal((await client("two")("sync")).updatesBefore, replacement.updatesBefore - 60);
});
test("a stale transfer cannot consume an unrelated available seat", async (t) => {
	const { db, order, client } = setup(t);
	await client("one")("sync");
	const b = client("two");
	const id = (await b("sync")).transfers[0].id;
	db.issue({ ...order, payment: "other" });
	db.setState(order.payment, "refunded");
	assert.deepEqual(await b("transfer", undefined, id), { state: "inactive", error: "stale" });
	assert.equal((await client("three")("sync")).state, "active");
});
test("a revoked receipt remains invalid while disk cleanup retries", async (t) => {
	const { db, order, client, receipt } = setup(t);
	const a = client("one");
	await a("sync");
	const file = receipt("one");
	const old = readFileSync(file);
	rmSync(file);
	mkdirSync(file);
	db.setState(order.payment, "refunded");
	assert.equal((await a("sync")).state, "inactive");
	rmSync(file, { recursive: true });
	writeFileSync(file, old);
	assert.deepEqual(await client("one")("read"), { state: "inactive" });
});
test("a transferred grant stays active even if caching temporarily fails", async (t) => {
	const { client, receipt } = setup(t);
	await client("one")("sync");
	const b = client("two");
	const id = (await b("sync")).transfers[0].id;
	const file = receipt("two");
	rmSync(file);
	mkdirSync(file);
	const result = await b("transfer", undefined, id);
	assert.equal(result.state, "active");
	assert.equal(result.error, "storage");
	rmSync(file, { recursive: true });
	assert.equal((await b("sync")).error, undefined);
	assert.equal((await client("two")("read")).state, "active");
});

test("only a proof signed for the current buyer and device enables checkout", async (t) => {
	const { privateKey, client, order } = setup(t);
	let account = order.account;
	const app = client("checkout", undefined, async (_url, options) => {
		const { device } = JSON.parse(options.body);
		const proof = sign(
			null,
			Buffer.from("recordly.desktop.checkout.v1:" + account + ":" + device),
			privateKey,
		).toString("base64url");
		return Response.json({ account: order.account, state: "inactive", proof });
	});
	assert.deepEqual(await app("sync"), { state: "inactive", checkoutReady: true });
	assert.deepEqual(await app("read"), { state: "inactive" });
	account = "a-different-buyer";
	assert.deepEqual(await app("sync"), { state: "inactive" });
	assert.deepEqual(await app("checkout"), { state: "inactive" });
});

test("an uncovered installation can explicitly replace its old seat", async (t) => {
	const { client, order, db } = setup(t);
	const target = client("old", Date.UTC(2025, 3, 1) / 1000);
	assert.equal((await target("sync")).state, "uncovered");
	db.issue({ ...order, payment: "later", paidAt: Date.UTC(2025, 2, 1) / 1000 });
	const source = client("new");
	await source("sync");
	const options = await target("sync");
	assert.equal(options.state, "uncovered");
	assert.equal(options.transfers.length, 1);
	assert.equal((await source("read")).state, "active");
	assert.equal((await target("transfer", undefined, options.transfers[0].id)).state, "active");
	assert.equal((await target("read")).state, "active");
	assert.equal((await client("third")("sync")).state, "active");
	assert.equal((await source("sync")).state, "elsewhere");
});
test("a different authenticated account cannot clear a cached receipt", async (t) => {
	const { client } = setup(t);
	await client("local")("sync");
	for (const reply of [
		{ state: "inactive" },
		{ state: "elsewhere", transfers: [] },
		{ error: "stale" },
	]) {
		const wrong = client("local", undefined, async () =>
			Response.json({ ...reply, account: "other" }),
		);
		const result = await wrong(reply.error ? "transfer" : "sync", undefined, "a".repeat(32));
		assert.equal(result.error, "unavailable");
		assert.equal((await client("local")("read")).state, "active");
	}
});
test("checkout verifies signing compatibility without assigning a seat", async (t) => {
	const { client } = setup(t);
	assert.equal((await client("buyer")("checkout")).checkoutReady, true);
	assert.equal((await client("other")("sync")).state, "active");
});

test("mismatched account requests cannot claim or transfer a seat", async (t) => {
	const { db, client, order, publicKey } = setup(t);
	const body = {
		device: "a".repeat(64),
		expectedAccount: "another",
		featureAt: 1,
		signingKeyId: createHash("sha256")
			.update(publicKey.export({ type: "spki", format: "der" }))
			.digest("hex"),
	};
	assert.equal(db.request(order.account, { ...body, action: "sync" }).error, "invalid");
	assert.equal((await client("owner")("sync")).state, "active");
	const next = client("other");
	const transferId = (await next("sync")).transfers[0].id;
	assert.equal(
		db.request(order.account, { ...body, action: "transfer", transferId }).error,
		"invalid",
	);
	assert.equal((await next("sync")).transfers[0].id, transferId);
});

test("an interrupted downgrade cannot restore the refunded grant on offline restart", async (t) => {
	const { client, order, db, receipt } = setup(t);
	const feature = Date.UTC(2025, 3, 1) / 1000;
	db.issue({ ...order, payment: "later", paidAt: Date.UTC(2025, 2, 1) / 1000 });
	const app = client("old", feature);
	assert.equal((await app("sync")).state, "active");
	const file = receipt("old");
	const old = readFileSync(file);
	rmSync(file);
	mkdirSync(file);
	db.setState("later", "refunded");
	const result = await app("sync");
	assert.equal(result.state, "uncovered");
	assert.equal(result.error, "storage");
	rmSync(file, { recursive: true });
	writeFileSync(file, old);
	const restarted = client("old", feature);
	assert.equal((await restarted("read")).state, "uncovered");
	assert.equal((await restarted("sync")).state, "uncovered");
});
test("a stale upgrade preserves the original grant and refreshes the transfer choice", async (t) => {
	const { client, db, order } = setup(t);
	const feature = Date.UTC(2025, 3, 1) / 1000;
	const target = client("first", feature);
	await target("sync");
	db.issue({ ...order, payment: "later", paidAt: Date.UTC(2025, 2, 1) / 1000 });
	await client("second")("sync");
	const id = (await target("sync")).transfers[0].id;
	await client("third")("transfer", undefined, id);
	const result = await target("transfer", undefined, id);
	assert.equal(result.error, "stale");
	assert.equal(result.state, "uncovered");
	assert.notEqual(result.transfers[0].id, id);
	assert.equal((await client("first", feature)("read")).state, "uncovered");
});

test("independent clients sharing a profile cannot persist a late grant after a refund", async (t) => {
	const { db, client, order } = setup(t);
	const requested = Promise.withResolvers();
	const release = Promise.withResolvers();
	const slow = client("shared", undefined, async (_url, options) => {
		const decision = db.request(order.account, JSON.parse(options.body));
		requested.resolve();
		await release.promise;
		return Response.json(decision);
	});
	const first = slow("sync");
	await requested.promise;
	db.setState(order.payment, "refunded");
	const second = client("shared")("sync");
	try {
		// The second client must not complete a network round trip while
		// the first decision is still awaiting publication.
		assert.equal(
			await Promise.race([
				second.then(() => "finished"),
				new Promise((resolve) => setTimeout(() => resolve("waiting"), 100)),
			]),
			"waiting",
		);
	} finally {
		release.resolve();
	}
	assert.equal((await first).state, "active");
	assert.equal((await second).state, "inactive");
	assert.equal((await client("shared")("read")).state, "inactive");
});

test("a failed write in another client cannot replay an old receipt on read", async (t) => {
	const { db, client, order, receipt } = setup(t);
	const a = client("shared");
	await a("sync");
	const file = receipt("shared");
	rmSync(file);
	mkdirSync(file);
	assert.equal((await a("sync")).error, "storage");
	rmSync(file, { recursive: true });
	db.setState(order.payment, "refunded");
	assert.equal((await client("shared")("sync")).state, "inactive");
	assert.equal((await a("read")).state, "inactive");
});

test("restoration by another client clears a durable revocation for both", async (t) => {
	const { db, order, client, receipt } = setup(t);
	const first = client("shared");
	await first("sync");
	const file = receipt("shared");
	rmSync(file);
	mkdirSync(file);
	db.setState(order.payment, "disputed");
	assert.equal((await first("sync")).error, "storage");
	rmSync(file, { recursive: true });
	db.setState(order.payment, "paid");
	assert.equal((await client("shared")("sync")).state, "active");
	assert.equal((await first("read")).state, "active");
});
test("a covering renewal does not revoke a temporarily inaccessible valid grant", async (t) => {
	const { client, receipt } = setup(t);
	const app = client("shared");
	await app("sync");
	const file = receipt("shared");
	const original = readFileSync(file);
	rmSync(file);
	mkdirSync(file);
	assert.equal((await app("sync")).error, "storage");
	rmSync(file, { recursive: true });
	writeFileSync(file, original);
	assert.equal((await app("read")).state, "active");
	assert.equal((await client("shared")("read")).state, "active");
});

test("a failed replacement keeps the reduced signed cutoff even for a covered build", async (t) => {
	const { client, order, db, receipt } = setup(t);
	db.issue({ ...order, payment: "later", paidAt: Date.UTC(2025, 2, 1) / 1000 });
	const app = client("first");
	const original = await app("sync");
	const file = receipt("first");
	const old = readFileSync(file);
	rmSync(file);
	mkdirSync(file);
	db.setState("later", "refunded");
	const reduced = await app("sync");
	assert.equal(reduced.state, "active");
	assert.ok(reduced.updatesBefore < original.updatesBefore);
	rmSync(file, { recursive: true });
	writeFileSync(file, old);
	assert.equal((await client("first")("read")).updatesBefore, reduced.updatesBefore);
	assert.equal((await client("first", reduced.updatesBefore)("read")).state, "uncovered");
	db.setState(order.payment, "refunded");
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await client("first")("read")).state, "inactive");
});

test("an incompatible signer cannot claim or move a paid seat", async (t) => {
	const { db, client, order, root } = setup(t);
	const wrong = generateKeyPairSync("ed25519").publicKey;
	const request = createLicenseClient(
		{
			directory: join(root, "wrong"),
			featureAt: 1,
			endpoint: "https://example.invalid",
			publicKey: wrong.export({ format: "pem", type: "spki" }),
		},
		async (_url, options) => Response.json(db.request(order.account, JSON.parse(options.body))),
	);
	const input = { account: order.account, token: "test" };
	assert.equal((await request({ ...input, action: "sync" })).state, "inactive");
	const owner = client("owner");
	assert.equal((await owner("sync")).state, "active");
	const transferId = (await client("target")("sync")).transfers[0].id;
	assert.equal((await request({ ...input, action: "transfer", transferId })).error, "invalid");
	assert.equal((await owner("sync")).state, "active");
});

test("a seat expiring at the destination build cannot be offered or moved", async (t) => {
	const { client } = setup(t);
	const owner = client("owner");
	const { updatesBefore } = await owner("sync");
	const id = (await client("target")("sync")).transfers[0].id;
	const newer = client("target", updatesBefore);
	const result = await newer("sync");
	assert.equal(result.state, "inactive");
	assert.equal(result.transfers, undefined);
	assert.equal((await newer("transfer", undefined, id)).error, "stale");
	assert.equal((await owner("sync")).state, "active");
});

test("a retired signer can still learn about a refund without moving a seat", async (t) => {
	const { client, db, order } = setup(t);
	await client("owner")("sync");
	const older = client("owner", undefined, async (_url, options) => {
		const body = JSON.parse(options.body);
		body.signingKeyId = "0".repeat(64);
		return Response.json(db.request(order.account, body));
	});
	assert.equal((await older("sync")).state, "active");
	db.setState(order.payment, "refunded");
	assert.equal((await older("sync")).state, "inactive");
	assert.equal((await client("owner")("read")).state, "inactive");
});

test("an expired retry does not jump ahead of waiting buyers after restart", async (t) => {
	const { db, order, advance } = setup(t);
	db.issue({ ...order, payment: "payment_2", account: "other" });
	const attempted = [];
	const attempt = () =>
		db.deliverNext(async ({ buyer }) => {
			attempted.push(buyer);
			if (buyer === order.account) throw Error("lookup failed");
			return true;
		});
	await assert.rejects(attempt(), /lookup failed/);
	advance();
	assert.equal(await attempt(), true);
	await assert.rejects(attempt(), /lookup failed/);
	assert.deepEqual(attempted, [order.account, "other", order.account]);
});

test("both builds can roll back offline and sync after a signer rotation", async (t) => {
	const { client, root, order, privateKey, rotate } = setup(t);
	const original = client("shared");
	assert.equal((await original("sync")).state, "active");
	const next = generateKeyPairSync("ed25519");
	const rotated = rotate(next.privateKey, [privateKey]);
	const serve = async (_url, options) =>
		Response.json(rotated.request(order.account, JSON.parse(options.body)));
	const current = createLicenseClient(
		{
			directory: join(root, "shared"),
			publicKey: next.publicKey.export({ type: "spki", format: "pem" }),
			featureAt: 1,
			endpoint: "https://example.invalid",
		},
		serve,
	);
	const input = { account: order.account, token: "test" };
	assert.equal((await current({ ...input, action: "sync" })).state, "active");
	assert.equal((await original("read")).state, "active");
	const rollback = client("shared", undefined, serve);
	assert.equal((await rollback("sync")).state, "active");
	assert.equal((await current({ ...input, action: "read" })).state, "active");
	rotated.setState(order.payment, "refunded");
	assert.equal((await rollback("sync")).state, "inactive");
	assert.equal((await current({ ...input, action: "read" })).state, "inactive");
});

test("a rotated delivery worker regenerates the original pending gift", async (t) => {
	const { rotate, advance, db, privateKey } = setup(t, 2, 9660);
	let token;
	await db.deliverNext(async ({ gifts }) => {
		token = gifts[0];
		return false;
	});
	const next = generateKeyPairSync("ed25519");
	advance();
	const rotated = rotate(next.privateKey, [privateKey]);
	assert.equal(
		await rotated.deliverNext(async ({ gifts }) => {
			assert.deepEqual(gifts, [token]);
			return true;
		}),
		true,
	);
	assert.equal(rotated.gift("friend", { action: "redeem", token }).state, "redeemed");
});

test("an abandoned ticket with a reused live PID cannot delay a refund", async (t) => {
	const { root, db, order, client } = setup(t);
	const app = client("shared");
	await app("sync");
	const queue = join(
		root,
		"shared",
		"transactions",
		createHash("sha256").update(order.account).digest("hex"),
	);
	mkdirSync(queue, { recursive: true });
	const nonce = "a".repeat(32);
	writeFileSync(
		join(queue, process.pid + "-" + nonce + ".ticket"),
		JSON.stringify({
			version: 1,
			pid: process.pid,
			nonce,
			phase: "ticket",
			number: 1,
		}),
	);
	db.setState(order.payment, "refunded");
	assert.equal((await app("sync")).state, "inactive");
});

test("the verified recipient is part of delivery idempotency", async (t) => {
	const { db, advance } = setup(t);
	const { deliverPurchase } = await import("./gifts.mjs");
	const attempts = [];
	const run = (to) =>
		deliverPurchase(
			db,
			async () => to,
			async (mail) => {
				attempts.push(mail.idempotencyKey);
				if (attempts.length < 3) throw Error("lost acknowledgement");
			},
		);
	await assert.rejects(run("first@example.invalid"));
	advance();
	await assert.rejects(run("first@example.invalid"));
	advance();
	assert.equal(await run("second@example.invalid"), true);
	assert.equal(attempts[0], attempts[1]);
	assert.notEqual(attempts[1], attempts[2]);
});

test("emergency retirement replaces pending gifts during a dispute without trusting the old key", async (t) => {
	const { db, order, rotate } = setup(t, 2, 9660);
	let original;
	await db.deliverNext(async ({ gifts }) => {
		original = gifts[0];
		return false;
	});
	const rotated = rotate(generateKeyPairSync("ed25519").privateKey);
	assert.throws(
		() => rotated.reissuePendingGifts(order.payment, { generation: "original" }),
		/in progress/,
	);
	db.setState(order.payment, "disputed");
	assert.equal(rotated.reissuePendingGifts(order.payment, { generation: "original" }), 1);
	rotated.setState(order.payment, "paid");
	let replacement;
	await rotated.deliverNext(async ({ gifts }) => {
		replacement = gifts[0];
		return true;
	});
	assert.notEqual(original, replacement);
	assert.equal(
		rotated.gift("friend", { action: "redeem", token: original }).state,
		"unavailable",
	);
	assert.equal(
		rotated.gift("friend", { action: "redeem", token: replacement }).state,
		"redeemed",
	);
	assert.equal(rotated.reissuePendingGifts(order.payment, { generation: "original" }), 0);
});

test("a read-only license store checks revocation without claiming a seat", async (t) => {
	const { client, db, order } = setup(t);
	const app = client("shared");
	await app("sync");
	let offline = false;
	const exec = DatabaseSync.prototype.exec;
	t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
		if (
			sql === "BEGIN IMMEDIATE" &&
			this.location()?.includes("shared") &&
			(offline || this.location()?.includes("transactions"))
		)
			throw Object.assign(Error("read only"), { errcode: 8 });
		return exec.call(this, sql);
	});
	db.setState(order.payment, "disputed");
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await client("shared")("read")).state, "inactive");
	db.setState(order.payment, "paid");
	const other = client("other");
	const transfers = (await other("sync")).transfers;
	await other("transfer", undefined, transfers[0].id);
	offline = true;
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await other("sync")).state, "active");
});

test("a busy recovery commit retries without a second seat decision", async (t) => {
	const { client, receipt, db, order } = setup(t);
	const app = client("busy");
	await app("sync");
	const file = receipt("busy");
	rmSync(file);
	mkdirSync(file);

	db.setState(order.payment, "refunded");
	const exec = DatabaseSync.prototype.exec;
	let commits = 0;
	t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
		// The first commit belongs to the registry, then the client publishes.
		if (sql === "COMMIT" && ++commits === 2)
			throw Object.assign(Error("reader busy"), { errcode: 5 });
		return exec.call(this, sql);
	});
	assert.equal((await app("sync")).state, "inactive");
	assert.equal(commits, 4);
	assert.equal((await client("busy")("read")).state, "inactive");
});

test("a read-only empty transaction database does not obscure an offline receipt", async (t) => {
	const { client, root } = setup(t);
	const app = client("empty");
	await app("sync");
	const dir = join(root, "empty", "transactions");
	const path = join(
		dir,
		readdirSync(dir).find((name) => name.endsWith(".sqlite")),
	);
	writeFileSync(path, "");
	const exec = DatabaseSync.prototype.exec;
	t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
		if (sql === "BEGIN IMMEDIATE") throw Object.assign(Error("read only"), { errcode: 8 });
		return exec.call(this, sql);
	});
	assert.equal((await app("read")).state, "active");
});

test("a changed address invalidates the earlier unclaimed links before retry", async (t) => {
	const { db, advance } = setup(t, 2, 9660);
	const { deliverPurchase } = await import("./gifts.mjs");
	let original, replacement;
	await assert.rejects(
		deliverPurchase(
			db,
			async () => "first@example.invalid",
			async (mail) => {
				original = mail.text.split("#gift=")[1];
				assert.equal(
					db.gift("first", { action: "preview", token: original }).state,
					"unavailable",
				);
				throw Error("lost acknowledgement");
			},
		),
		/lost acknowledgement/,
	);
	advance();
	await deliverPurchase(
		db,
		async () => "second@example.invalid",
		async (mail) => {
			replacement = mail.text.split("#gift=")[1];
			assert.equal(
				db.gift("first", { action: "redeem", token: original }).state,
				"unavailable",
			);
			assert.equal(
				db.gift("second", { action: "redeem", token: replacement }).state,
				"unavailable",
			);
		},
	);
	assert.equal(db.gift("second", { action: "redeem", token: replacement }).state, "redeemed");
});

test("retirement can replace delivered links without moving an already redeemed seat", async (t) => {
	const { db, rotate, order } = setup(t, 3, 12834);
	let original;
	await db.deliverNext(async ({ gifts }) => {
		original = gifts;
	});
	db.gift("friend", { action: "redeem", token: original[0] });
	const next = rotate(generateKeyPairSync("ed25519").privateKey);
	const options = { generation: next.giftGeneration(order.payment), includeDelivered: true };
	assert.equal(next.reissuePendingGifts(order.payment, options), 1);
	assert.equal(next.gift("friend", { action: "preview", token: original[0] }).state, "redeemed");
	assert.equal(next.gift("other", { action: "redeem", token: original[1] }).state, "unavailable");
	let replacement;
	assert.equal(
		await next.deliverNext(async ({ gifts }) => {
			assert.equal(gifts.length, 1);
			replacement = gifts[0];
		}),
		true,
	);
	assert.equal(next.gift("other", { action: "redeem", token: replacement }).state, "redeemed");
	assert.equal(next.reissuePendingGifts(order.payment, options), 0);
	assert.equal(await next.deliverNext(assert.fail), false);
});

test("a read-only recovery row cannot restore a refunded grant or race a later sync", async (t) => {
	const { client, order, db } = setup(t);
	const app = client("shared");
	await app("sync");
	const exec = DatabaseSync.prototype.exec;
	const mock = t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
		if (sql === "BEGIN IMMEDIATE" && this.location()?.includes("transactions"))
			throw Object.assign(Error("read only"), { errcode: 8 });
		return exec.call(this, sql);
	});
	db.setState(order.payment, "disputed");
	const requested = Promise.withResolvers();
	const release = Promise.withResolvers();
	const slow = client("shared", undefined, async (_url, options) => {
		const body = JSON.parse(options.body);
		requested.resolve(body.action);
		const decision = db.request(order.account, body);
		await release.promise;
		return Response.json(decision);
	});
	const first = slow("sync");
	assert.equal(await requested.promise, "sync");
	mock.mock.restore();
	db.setState(order.payment, "paid");
	const second = app("sync");
	await new Promise((resolve) => setTimeout(resolve, 70));
	release.resolve();
	assert.equal((await first).state, "inactive");
	assert.equal((await second).state, "active");
	assert.equal((await client("shared")("read")).state, "active");
	db.setState(order.payment, "refunded");
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await client("shared")("read")).state, "inactive");
});

test("a damaged lock path still permits a serialized refund", async (t) => {
	const { root, client, order, db } = setup(t);
	const app = client("broken-lock");
	await app("sync");
	const locks = join(root, "broken-lock", "locks");
	rmSync(locks, { recursive: true });
	writeFileSync(locks, "not a directory");
	db.setState(order.payment, "refunded");
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await client("broken-lock")("read")).state, "inactive");
});

test("delivery cannot acknowledge an address that changed during send", async (t) => {
	const { db, advance } = setup(t, 2, 9660);
	const { deliverPurchase } = await import("./gifts.mjs");
	let address = "old@example.invalid";
	const lookup = async () => address;
	let token;
	assert.equal(
		await deliverPurchase(db, lookup, async (mail) => {
			token = mail.text.split("#gift=")[1];
			address = "current@example.invalid";
		}),
		false,
	);
	assert.equal(db.gift("other", { action: "redeem", token }).state, "unavailable");
	advance();
	assert.equal(
		await deliverPurchase(db, lookup, async (mail) => {
			assert.equal(mail.to, address);
			assert.notEqual(mail.text.split("#gift=")[1], token);
		}),
		true,
	);
});

test("writers missing different stores still serialize through the shared copy", async (t) => {
	const { client, root, db, order } = setup(t);
	await client("shared")("sync");
	const dir = join(root, "shared", "transactions");
	rmSync(dir, { recursive: true });
	writeFileSync(dir, "unavailable");
	db.setState(order.payment, "disputed");
	const requested = Promise.withResolvers();
	const release = Promise.withResolvers();
	const previous = client("shared", undefined, async (_url, options) => {
		const decision = db.request(order.account, JSON.parse(options.body));
		requested.resolve();
		await release.promise;
		return Response.json(decision);
	});
	const waiting = previous("sync");
	let next;
	await requested.promise;
	try {
		rmSync(dir);
		db.setState(order.payment, "paid");
		const exec = DatabaseSync.prototype.exec;
		t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
			if (this.location()?.includes("locks") && sql === "BEGIN IMMEDIATE")
				throw Object.assign(Error("read only"), { errcode: 8 });
			return exec.call(this, sql);
		});
		next = client("shared")("sync");
		await new Promise((resolve) => setTimeout(resolve, 70));
	} finally {
		release.resolve();
	}
	assert.equal((await waiting).state, "inactive");
	assert.equal((await next).state, "active");
	assert.equal((await client("shared")("read")).state, "active");
});

test("an unavailable transaction directory still allows a durable refund", async (t) => {
	const { client, root, order, db } = setup(t);
	const app = client("shared");
	await app("sync");
	const folder = join(root, "shared", "transactions");
	rmSync(folder, { recursive: true });
	writeFileSync(folder, "inaccessible");
	db.setState(order.payment, "refunded");
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await client("shared")("read")).state, "inactive");
});

for (const folder of ["locks", "transactions", "receipts"]) {
	for (const recreate of [true, false]) {
		test(
			"a stale " +
				folder +
				" copy cannot undo a suspension after " +
				(recreate ? "recreation" : "an outage"),
			async (t) => {
				const { client, root, db, order } = setup(t);
				const app = client("shared");
				await app("sync");
				const dir = join(root, "shared", folder);
				renameSync(dir, dir + ".away");
				if (!recreate) writeFileSync(dir, "offline");
				db.setState(order.payment, "disputed");
				assert.equal((await app("sync")).state, "inactive");
				assert.equal((await client("shared")("read")).state, "inactive");
				rmSync(dir, { recursive: true, force: true });
				renameSync(dir + ".away", dir);
				assert.equal((await client("shared")("read")).state, "inactive");
				db.setState(order.payment, "paid");
				assert.equal((await app("sync")).state, "active");
				assert.equal((await client("shared")("read")).state, "active");
			},
		);
	}
	test("a committed refund survives loss of " + folder, async (t) => {
		const { client, root, db, order } = setup(t);
		const app = client("shared");
		await app("sync");
		db.setState(order.payment, "refunded");
		assert.equal((await app("sync")).state, "inactive");
		rmSync(join(root, "shared", folder), { recursive: true });
		assert.equal((await client("shared")("read")).state, "inactive");
	});
}
test("an old pending file cannot mask an authenticated grant or a refund", async (t) => {
	const { client, root, order, db } = setup(t);
	const app = client("shared");
	mkdirSync(
		join(
			root,
			"shared",
			createHash("sha256").update(order.account).digest("hex") + ".receipt.pending",
		),
	);
	assert.equal((await app("sync")).state, "active");
	assert.equal((await client("shared")("read")).state, "active");
	db.setState(order.payment, "refunded");
	assert.equal((await app("sync")).state, "inactive");
	assert.equal((await client("shared")("read")).state, "inactive");
});

test("a read-only refresh preserves a verified covering grant", async (t) => {
	const { client } = setup(t);
	const app = client("shared");
	await app("sync");
	const exec = DatabaseSync.prototype.exec;
	t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
		if (sql === "BEGIN IMMEDIATE" && this.location()?.includes("shared"))
			throw Object.assign(Error("read only"), { errcode: 8 });
		return exec.call(this, sql);
	});
	assert.equal((await app("sync")).state, "active");
	assert.equal((await app("read")).state, "active");
});

test("one writable copy can check status but cannot claim an unassigned seat", async (t) => {
	const { client, root, order, db } = setup(t);
	const actions = [];
	const app = client("limited", undefined, async (_url, options) => {
		const body = JSON.parse(options.body);
		actions.push(body.action);
		return Response.json(db.request(order.account, body));
	});
	for (const name of ["locks", "transactions"])
		writeFileSync(join(root, "limited", name), "offline");
	assert.equal((await app("sync")).state, "inactive");
	assert.deepEqual(actions, ["status"]);
	assert.equal((await client("other")("sync")).state, "active");
});

test("one populated copy reports uncertainty instead of a missing license", async (t) => {
	const { client, root } = setup(t);
	const app = client("limited");
	await app("sync");
	for (const name of ["locks", "transactions"])
		rmSync(join(root, "limited", name), { recursive: true });
	assert.deepEqual(await app("read"), { state: "inactive", error: "storage" });
	assert.equal((await app("sync")).state, "active");
});

test("a partial refund commit is not reported as a confirmed decision", async (t) => {
	const { client, db, order } = setup(t);
	const app = client("partial");
	await app("sync");
	db.setState(order.payment, "refunded");
	const exec = DatabaseSync.prototype.exec;
	const m = t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
		if (
			sql === "COMMIT" &&
			this.location()?.includes("partial") &&
			!this.location()?.includes("receipts")
		)
			throw Error("write failed");
		return exec.call(this, sql);
	});
	assert.equal((await app("sync")).error, "storage");
	m.mock.restore();
	const restarted = client("partial");
	assert.deepEqual(await restarted("read"), { state: "inactive", error: "storage" });
	assert.equal((await restarted("sync")).state, "inactive");
	assert.deepEqual(await restarted("read"), { state: "inactive" });
});

test("reinstatement cannot activate a gift from an interrupted send to a former address", async (t) => {
	const { db, order } = setup(t, 2, 9660);
	const { deliverPurchase } = await import("./gifts.mjs");
	let address = "original@example.invalid";
	const lookup = async () => address;
	let original, replacement;
	assert.equal(
		await deliverPurchase(db, lookup, async (mail) => {
			original = mail.text.split("#gift=")[1];
			db.setState(order.payment, "disputed");
			address = "current@example.invalid";
		}),
		false,
	);
	db.setState(order.payment, "paid");
	const claim = () => db.gift("former", { action: "redeem", token: original });
	assert.equal(claim().state, "unavailable");
	assert.equal(
		await deliverPurchase(db, lookup, async (mail) => {
			replacement = mail.text.split("#gift=")[1];
		}),
		true,
	);
	assert.notEqual(original, replacement);
	assert.equal(claim().state, "unavailable");
	assert.equal(db.gift("current", { action: "redeem", token: replacement }).state, "redeemed");
});
