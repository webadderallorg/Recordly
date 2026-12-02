import { createClient } from "npm:@supabase/supabase-js@2.116.0";
import { deliverWelcome, gmailAccessToken, gmailConfig } from "./gmail.ts";
import type { WelcomeRecipient } from "./message.ts";

const client = createClient(
	Deno.env.get("SUPABASE_URL")!,
	Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
	{ auth: { persistSession: false, autoRefreshToken: false } },
);

Deno.serve(async (request) => {
	if (request.method !== "POST") return new Response(null, { status: 405 });
	const secret = Deno.env.get("WELCOME_EMAIL_SCHEDULER_SECRET");
	if (!secret || request.headers.get("Authorization") !== `Bearer ${secret}`) {
		return new Response(null, { status: 401 });
	}

	try {
		const config = gmailConfig((name) => Deno.env.get(name));
		const accessToken = await gmailAccessToken(config);
		for (let index = 0; index < 5; index++) {
			const { data, error } = await client
				.rpc("claim_recordly_welcome_email")
				.maybeSingle<WelcomeRecipient>();
			if (error) throw new Error(`Welcome email claim failed (${error.code})`);
			if (!data) break;

			const delivery = await deliverWelcome(data, config, accessToken);
			const now = Date.now();
			const { error: updateError } = await client
				.from("recordly_welcome_emails")
				.update({
					status: delivery.status,
					updated_at: new Date(now).toISOString(),
					...(delivery.status === "sent" && {
						gmail_message_id: delivery.gmailMessageId,
					}),
					...(delivery.status === "pending" && {
						next_attempt_at: new Date(now + 3_600_000).toISOString(),
					}),
				})
				.eq("user_id", data.user_id)
				.eq("status", "sending");
			if (updateError)
				throw new Error(`Welcome email status update failed (${updateError.code})`);
			if (delivery.status !== "sent") console.warn("Welcome email delivery", delivery);
			if (delivery.status === "pending") break;
		}
		return new Response(null, { status: 204 });
	} catch (error) {
		console.error(
			"Welcome email job failed",
			error instanceof Error ? error.message : "Unexpected error",
		);
		return new Response(null, { status: 502 });
	}
});
