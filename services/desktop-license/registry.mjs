import { createHash, createPublicKey, randomBytes, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { desktopQuote } from "../../src/components/billing/pricingOffer.ts";

function validId(value) {
	return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function digest(value) {
	return createHash("sha256").update(value).digest("hex");
}

// Only the payment reconciler can issue orders or change their state.
export function openRegistry(file, signingKey, now = Date.now, previousKeys = []) {
	const keys = [signingKey, ...previousKeys];
	if (keys.length > 8) throw Error("Too many desktop signers");
	const signers = new Map();
	for (const key of keys) {
		if (key.type !== "private" || key.asymmetricKeyType !== "ed25519")
			throw Error("An Ed25519 signing key is required");
		const id = digest(createPublicKey(key).export({ type: "spki", format: "der" }));
		signers.set(id, key);
	}
	const db = new DatabaseSync(file);
	db.exec(`
		PRAGMA foreign_keys = ON;
		PRAGMA busy_timeout = 5000;
		CREATE TABLE IF NOT EXISTS orders (
			payment TEXT PRIMARY KEY, buyer TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10),
			paid_at INTEGER NOT NULL CHECK(paid_at > 0),
			updates_before INTEGER GENERATED ALWAYS AS
				(unixepoch(paid_at, 'unixepoch', '+1 year', 'floor')) STORED NOT NULL,
			state TEXT NOT NULL DEFAULT 'paid' CHECK(state IN ('paid','disputed','refunded')),
			emailed INTEGER NOT NULL DEFAULT 0
		) STRICT;
		CREATE TABLE IF NOT EXISTS deliveries (
			payment TEXT PRIMARY KEY REFERENCES orders(payment), retry_at INTEGER NOT NULL, attempt TEXT NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS gift_batches (
			payment TEXT PRIMARY KEY REFERENCES orders(payment), recipient TEXT, nonce TEXT
		) STRICT;
		CREATE TABLE IF NOT EXISTS seats (
			payment TEXT NOT NULL REFERENCES orders(payment), position INTEGER NOT NULL,
			owner TEXT, gift_hash TEXT UNIQUE, device TEXT, platform TEXT, transfer_id TEXT UNIQUE,
			PRIMARY KEY(payment,position)
		) STRICT;
		CREATE INDEX IF NOT EXISTS owned ON seats(owner,device);
	`);
	function transaction(work) {
		db.exec("BEGIN IMMEDIATE");
		try {
			const result = work();
			db.exec("COMMIT");
			return result;
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	}
	// Deterministic Ed25519 signatures let the delivery job retry without storing bearer links.
	function giftToken(payment, position, key = signingKey, nonce) {
		const fields = nonce
			? ["recordly.gift.v2", payment, position, nonce]
			: ["recordly.gift.v1", payment, position];
		return digest(sign(null, Buffer.from(JSON.stringify(fields)), key));
	}
	function replaceLinks(payment, recipient) {
		const nonce = randomBytes(32).toString("hex");
		const seats = db
			.prepare("SELECT position FROM seats WHERE payment=? AND owner IS NULL")
			.all(payment);
		if (!seats.length) return 0;
		db.prepare("INSERT OR REPLACE INTO gift_batches VALUES (?,?,?)").run(
			payment,
			recipient,
			nonce,
		);
		const replace = db.prepare("UPDATE seats SET gift_hash=? WHERE payment=? AND position=?");
		for (const { position } of seats)
			replace.run(digest(giftToken(payment, position, signingKey, nonce)), payment, position);
		return seats.length;
	}
	function batch(payment) {
		return db.prepare("SELECT recipient,nonce FROM gift_batches WHERE payment=?").get(payment);
	}
	return {
		close: () => db.close(),
		issue({ payment, account, devices, paidAt, amountCents, currency }) {
			if (
				!validId(payment) ||
				!validId(account) ||
				currency !== "usd" ||
				!Number.isSafeInteger(paidAt) ||
				paidAt <= 0 ||
				paidAt > Math.floor(Date.now() / 1000) ||
				desktopQuote(6900, devices).totalCents !== amountCents
			)
				throw Error("Invalid order");
			return transaction(() => {
				const existing = db.prepare("SELECT * FROM orders WHERE payment=?").get(payment);
				if (existing) {
					if (
						account !== existing.buyer ||
						devices !== existing.quantity ||
						paidAt !== existing.paid_at
					)
						throw Error("Conflicting payment data");
					return false;
				}
				db.prepare(
					"INSERT INTO orders(payment,buyer,quantity,paid_at) VALUES(?,?,?,?)",
				).run(payment, account, devices, paidAt);
				const add = db.prepare(
					"INSERT INTO seats(payment,position,owner,gift_hash) VALUES(?,?,?,?)",
				);
				add.run(payment, 1, account, null);
				for (let i = 2; i <= devices; i++)
					add.run(payment, i, null, digest(giftToken(payment, i)));
				return true;
			});
		},
		// Private payment reconciliation only. After emergency key retirement,
		// replace outstanding links without trusting the compromised key again.
		giftGeneration(payment) {
			return batch(payment)?.nonce ?? "original";
		},
		reissuePendingGifts(payment, { generation, includeDelivered = false } = {}) {
			if (!generation) throw Error("Expected gift generation required");
			return transaction(() => {
				if (generation !== (batch(payment)?.nonce ?? "original")) return 0;
				const order = db
					.prepare(`SELECT emailed FROM orders LEFT JOIN deliveries USING(payment)
					WHERE payment=? AND state!='refunded' AND (retry_at IS NULL OR retry_at<=?)`)
					.get(payment, now());
				if (!order || (order.emailed && !includeDelivered))
					throw Error("Order unavailable or delivery in progress");
				const count = replaceLinks(payment, null);
				if (count) {
					db.prepare("UPDATE orders SET emailed=0 WHERE payment=?").run(payment);
					db.prepare("DELETE FROM deliveries WHERE payment=?").run(payment);
				}
				return count;
			});
		},
		// Private outbox. Resolve the buyer's verified email server-side, never from checkout input.
		async deliverNext(send, verifiedEmail) {
			const attempt = randomBytes(16).toString("hex");
			const order = transaction(() => {
				const at = now();
				const next = db
					.prepare(`SELECT orders.* FROM orders LEFT JOIN deliveries USING(payment)
					WHERE emailed=0 AND state='paid' AND (retry_at IS NULL OR retry_at<=?)
					ORDER BY COALESCE(retry_at, paid_at * 1000), paid_at, payment LIMIT 1`)
					.get(at);
				if (next)
					db.prepare(
						"INSERT OR REPLACE INTO deliveries(payment,retry_at,attempt) VALUES(?,?,?)",
					).run(next.payment, at + 60000, attempt);
				return next;
			});
			if (!order) return false;
			const eligible = () =>
				Boolean(
					db
						.prepare(
							"SELECT 1 FROM orders JOIN deliveries USING(payment) WHERE payment=? AND attempt=? AND state='paid' AND emailed=0",
						)
						.get(order.payment, attempt),
				);
			let to;
			if (verifiedEmail) {
				to = await verifiedEmail(order.buyer);
				if (typeof to !== "string" || !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to))
					throw Error("Missing verified buyer email");
				if (
					!transaction(() => {
						if (!eligible()) return false;
						const recipient = digest(to);
						const prior = batch(order.payment);
						if (prior?.recipient && prior.recipient !== recipient)
							replaceLinks(order.payment, recipient);
						else
							db.prepare(`INSERT INTO gift_batches(payment,recipient) VALUES(?,?)
						ON CONFLICT(payment) DO UPDATE SET recipient=excluded.recipient`).run(
								order.payment,
								recipient,
							);
						return true;
					})
				)
					return false;
			}
			const nonce = batch(order.payment)?.nonce;
			const gifts = db
				.prepare(
					"SELECT position,gift_hash FROM seats WHERE payment=? AND owner IS NULL ORDER BY position",
				)
				.all(order.payment)
				.map(({ position, gift_hash }) => {
					// Existing orders predate key IDs. The stored hash identifies the
					// exact token even across multiple rotations and retries.
					for (const key of signers.values()) {
						const token = giftToken(order.payment, position, key, nonce);
						if (digest(token) === gift_hash) return token;
					}
					throw Error("Use the original gift signer");
				});
			const delivered = await send({
				eligible,
				buyer: order.buyer,
				to,
				idempotencyKey: "desktop-" + order.payment,
				gifts,
				updatesBefore: order.updates_before,
			});
			if (delivered === false) return false;
			// A successful send can outlive the verified address. Invalidate
			// outstanding links before retrying against the new recipient.
			const confirmed = verifiedEmail ? await verifiedEmail(order.buyer) : to;
			return transaction(() => {
				if (!eligible()) return false;
				if (confirmed !== to) {
					replaceLinks(order.payment, null);
					return false;
				}
				db.prepare("UPDATE orders SET emailed=1 WHERE payment=?").run(order.payment);
				db.prepare("DELETE FROM deliveries WHERE payment=?").run(order.payment);
				return true;
			});
		},
		setState(payment, state) {
			transaction(() => {
				if (
					!db
						.prepare("UPDATE orders SET state=? WHERE payment=? AND state!='refunded'")
						.run(state, payment).changes
				)
					throw Error("Unknown or refunded order");
				if (state !== "paid")
					db.prepare("DELETE FROM deliveries WHERE payment=?").run(payment);
				else
					db.prepare(`UPDATE seats AS restored SET device=NULL,platform=NULL,transfer_id=NULL
					WHERE restored.payment=? AND restored.device IS NOT NULL AND EXISTS (
						SELECT 1 FROM seats AS other JOIN orders USING(payment)
					WHERE other.payment!=restored.payment AND state='paid'
						AND other.owner=restored.owner AND other.device=restored.device)`).run(
						payment,
					);
			});
		},
		// account comes from the verified session. A preview never consumes the gift.
		gift(account, { action, token }) {
			if (
				!validId(account) ||
				typeof token !== "string" ||
				!/^[a-f0-9]{64}$/.test(token) ||
				!["preview", "redeem"].includes(action)
			)
				return { state: "invalid" };
			return transaction(() => {
				const hash = digest(token);
				// A cancelled or superseded send must never activate a new link.
				// Already claimed gifts remain visible while replacements are sent.
				const seat = db
					.prepare(
						"SELECT owner,updates_before FROM seats JOIN orders USING(payment) WHERE gift_hash=? AND state='paid' AND (emailed=1 OR owner IS NOT NULL)",
					)
					.get(hash);
				if (!seat || (seat.owner && seat.owner !== account))
					return { state: "unavailable" };
				if (action === "redeem" && !seat.owner)
					db.prepare("UPDATE seats SET owner=? WHERE gift_hash=? AND owner IS NULL").run(
						account,
						hash,
					);
				return {
					state: seat.owner || action === "redeem" ? "redeemed" : "available",
					updatesBefore: seat.updates_before,
				};
			});
		},
		request(
			account,
			{
				action,
				device,
				transferId,
				platform,
				featureAt,
				expectedAccount,
				signingKeyId: clientKey,
			},
		) {
			if (
				!validId(account) ||
				typeof clientKey !== "string" ||
				!/^[a-f0-9]{64}$/.test(clientKey) ||
				!Number.isSafeInteger(featureAt) ||
				featureAt <= 0 ||
				account !== expectedAccount ||
				typeof device !== "string" ||
				!/^[a-f0-9]{64}$/.test(device) ||
				!["sync", "status", "transfer", "checkout"].includes(action)
			)
				return { error: "invalid" };
			return transaction(() => {
				const seats = db
					.prepare(`SELECT payment,position,device,platform,transfer_id,updates_before FROM seats JOIN orders USING(payment)
					WHERE owner=? AND state='paid' ORDER BY updates_before DESC,payment,position`)
					.all(account);
				const current = seats.find((s) => s.device === device);
				// Unknown signers can learn about revocations but cannot change seats.
				const signer = signers.get(clientKey);
				if (!signer)
					return (action === "sync" || action === "status") && !current
						? { account, state: "inactive" }
						: { error: "invalid" };
				// A read-only profile may check its assignment but cannot claim one.
				if (action === "status" && !current) return { account, state: "inactive" };
				const proof = () =>
					sign(
						null,
						Buffer.from("recordly.desktop.checkout.v1:" + account + ":" + device),
						signer,
					).toString("base64url");
				if (action === "checkout") return { account, proof: proof() };
				// One installation consumes at most one seat. Never move a seat on background sync.
				// The build date guides seat selection only. The client still checks the signed cutoff.
				const available = action === "status" ? undefined : seats.find((s) => !s.device);
				const covers = (s) => s.updates_before > featureAt;
				const uncovered = current && !covers(current);
				const sources = seats.filter(
					(s) => s.device && s.device !== device && (!current || uncovered) && covers(s),
				);
				const transfers = sources.map((s) => ({
					id: s.transfer_id,
					device: s.device.slice(0, 8),
					platform: s.platform,
					updatesBefore: s.updates_before,
				}));
				const selected = sources.find((s) => s.transfer_id === transferId);
				const seat =
					action === "transfer"
						? (selected ?? current)
						: uncovered && available && covers(available)
							? available
							: (current ?? available);
				if (!seat && !sources.length)
					return action === "transfer"
						? { account, error: "stale" }
						: { account, state: "inactive", proof: proof() };
				if (!seat)
					return {
						account,
						state: "elsewhere",
						transfers,
						proof: proof(),
						...(action === "transfer" ? { stale: true } : {}),
					};
				if (seat !== current) {
					// Release the prior seat when upgrading this installation.
					db.prepare(
						"UPDATE seats SET device=NULL,platform=NULL,transfer_id=NULL WHERE owner=? AND device=? AND payment IN (SELECT payment FROM orders WHERE state='paid')",
					).run(account, device);
					db.prepare(
						"UPDATE seats SET device=?,platform=?,transfer_id=? WHERE payment=? AND position=?",
					).run(
						device,
						["macOS", "Windows", "Linux"].includes(platform) ? platform : null,
						randomBytes(16).toString("hex"),
						seat.payment,
						seat.position,
					);
				}
				const payload = Buffer.from(
					JSON.stringify({
						type: "recordly.desktop.v1",
						account,
						device,
						devices: 1,
						updatesBefore: seat.updates_before,
					}),
				).toString("base64url");
				return {
					state: "active",
					...(action === "transfer" && !selected ? { stale: true } : {}),
					...(seat === current && transfers.length ? { transfers } : {}),
					// A single shared receipt must remain usable after a rollback.
					receipt: [
						payload,
						...Array.from(signers.values(), (key) =>
							sign(null, Buffer.from(payload), key).toString("base64url"),
						),
					].join("."),
				};
			});
		},
	};
}
