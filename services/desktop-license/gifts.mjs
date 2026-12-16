import { createHash } from "node:crypto";

// Inject the hosted service's verified account lookup and transactional mail sender.
export function deliverPurchase(registry, verifiedEmail, send) {
	return registry.deliverNext(
		async ({ eligible, buyer, idempotencyKey, gifts, updatesBefore }) => {
			const to = await verifiedEmail(buyer);
			if (typeof to !== "string" || !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to))
				throw Error("Missing verified buyer email");
			const date = new Date(updatesBefore * 1000).toLocaleString("en-US", {
				dateStyle: "long",
				timeStyle: "long",
				timeZone: "UTC",
			});
			const title = "Your desktop license is ready";
			const activate =
				"Sign in to Recordly with your purchase account to activate one device automatically.";
			const updates = "Keep every version released before " + date + ".";
			const sharing =
				"Use a link for another computer or send it to a friend. Each gift is permanent. Share just the link you want them to use.";
			const links = gifts.map((token, index) => ({
				title: "Gift link " + (index + 1),
				url: "https://videos.recordly.dev/library#gift=" + token,
			}));
			const lines = [title, activate, updates];
			if (links.length)
				lines.push(sharing, ...links.map((link) => link.title + " · " + link.url));
			const html = `<!doctype html><html lang="en"><body style="background:#f4f5f7;padding:28px 12px;font:15px/1.55 -apple-system,BlinkMacSystemFont,Arial,sans-serif;color:#202124">
<div style="max-width:490px;margin:auto;border:1px solid #e3e6ea;border-radius:20px;background:white;padding:28px">
<strong style="font-size:18px;letter-spacing:-.6px">Recordly</strong>
<h1 style="font-size:25px;line-height:1.18;letter-spacing:-.8px;margin:24px 0 12px">${title}</h1>
<p>${activate}</p><p style="color:#62666f;font-size:14px">${updates}</p>
${
	gifts.length
		? `<hr style="border:none;border-top:1px solid #e3e6ea;margin:22px 0"><h2 style="font-size:18px;margin-bottom:8px">Your gift links</h2>
<p style="margin-top:0">${sharing}</p>
${links.map((link) => `<p style="padding:14px 16px;background:#f2f6fe;border-radius:12px;margin:8px 0"><a style="color:#0061cb;font-weight:600" href="${link.url}">${link.title}</a> &nbsp;·&nbsp; 1 device</p>`).join("")}
<p style="font-size:13px;color:#62666f">Right-click or press and hold a link to copy it.</p>`
		: ""
}
</div></body></html>`;
			if (!eligible()) return false;
			await send({
				html,
				to,
				idempotencyKey:
					"desktop-" +
					createHash("sha256")
						.update(JSON.stringify([idempotencyKey, to, gifts, updatesBefore]))
						.digest("hex"),
				subject: "Your Recordly desktop purchase",
				text: lines.join("\n\n"),
			});
		},
	);
}

export async function handleDesktopRequest(request, registry, authenticate) {
	const path = new URL(request.url).pathname;
	if (
		request.method !== "POST" ||
		!["/api/billing/desktop/gift", "/api/billing/desktop/license"].includes(path)
	)
		return new Response(null, { status: 404 });
	const user = await authenticate(request.headers.get("Authorization"));
	if (!user?.id || !user.email_confirmed_at || user.is_anonymous)
		return new Response(null, { status: 401 });
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object") return new Response(null, { status: 400 });
	const result = path.endsWith("/gift")
		? registry.gift(user.id, body)
		: registry.request(user.id, body);
	return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
