import { isEmailAddress, type WelcomeRecipient, welcomeMessage } from "./message.ts";

export interface GmailConfig {
	from: string;
	clientId: string;
	clientSecret: string;
	refreshToken: string;
}

export type Delivery =
	| { status: "sent"; gmailMessageId: string | null }
	| { status: "pending" | "failed" | "uncertain"; httpStatus?: number };

export function gmailConfig(env: (name: string) => string | undefined): GmailConfig {
	const from = env("WELCOME_GMAIL_FROM")?.trim();
	const clientId = env("WELCOME_GMAIL_CLIENT_ID")?.trim();
	const clientSecret = env("WELCOME_GMAIL_CLIENT_SECRET")?.trim();
	const refreshToken = env("WELCOME_GMAIL_REFRESH_TOKEN")?.trim();
	if (
		!from ||
		!isEmailAddress(from) ||
		!from.toLowerCase().endsWith("@gmail.com") ||
		!clientId ||
		!clientSecret ||
		!refreshToken
	) {
		throw new Error("Welcome email Gmail configuration is missing or invalid");
	}
	return { from, clientId, clientSecret, refreshToken };
}

export async function gmailAccessToken(
	config: GmailConfig,
	send: typeof fetch = fetch,
): Promise<string> {
	const response = await send("https://oauth2.googleapis.com/token", {
		method: "POST",
		body: new URLSearchParams({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			refresh_token: config.refreshToken,
			grant_type: "refresh_token",
		}),
		redirect: "error",
		signal: AbortSignal.timeout(6000),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Welcome email Google token request returned HTTP ${response.status}`);
	}
	const token = await response.json().catch(() => null);
	if (typeof token?.access_token !== "string" || !token.access_token)
		throw new Error("Missing Google access token");
	return token.access_token;
}

export async function deliverWelcome(
	recipient: WelcomeRecipient,
	config: GmailConfig,
	accessToken: string,
	send: typeof fetch = fetch,
): Promise<Delivery> {
	if (!isEmailAddress(recipient.email)) return { status: "failed" };
	const raw = welcomeMessage(recipient, config.from);
	let response: Response;
	try {
		response = await send("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
			method: "POST",
			headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ raw }),
			redirect: "error",
			signal: AbortSignal.timeout(6000),
		});
	} catch {
		return { status: "uncertain" };
	}
	if (response.ok) {
		const message = await response.json().catch(() => null);
		return {
			status: "sent",
			gmailMessageId: typeof message?.id === "string" ? message.id : null,
		};
	}
	await response.body?.cancel().catch(() => undefined);
	const httpStatus = response.status;
	if ([401, 403, 429].includes(httpStatus)) return { status: "pending", httpStatus };
	// Gmail's send API cannot deduplicate a retry after an ambiguous response.
	if (httpStatus === 408 || httpStatus >= 500) return { status: "uncertain", httpStatus };
	return { status: "failed", httpStatus };
}
