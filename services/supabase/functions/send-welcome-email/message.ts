const subject = "Hi from Young";
const senderName = "Young from Recordly";
const replyTo = "support@recordly.dev";
const signOff = "Young";
const alternatives = "recordly_welcome_alternative";
const related = "recordly_welcome_related";
const logoId = "recordly-logo@recordly.dev";
const signatureId = "young-signature@recordly.dev";
const logoPng = Deno.readFileSync(new URL("./recordly-128.png", import.meta.url));
const signaturePng = Deno.readFileSync(new URL("./signature.png", import.meta.url));
const encoder = new TextEncoder();

export function isEmailAddress(value: string): boolean {
	// A single bare address can go in a MIME header. Exclude header delimiters.
	return value.length <= 254 && /^[^\s\p{C}<>(),:;"\\@]+@[^\s\p{C}<>(),:;"\\@]+$/u.test(value);
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function firstName(metadata: Record<string, unknown> | null): string {
	for (const field of ["given_name", "full_name", "name"]) {
		const value = metadata?.[field];
		if (typeof value !== "string") continue;
		const candidate = value.trim().split(/\s+/u, 1)[0];
		if (candidate.length <= 60 && /^\p{L}[\p{L}\p{M}’'.\p{Pd}]*$/u.test(candidate))
			return candidate;
	}
	return "there";
}

function base64(bytes: Uint8Array): string {
	return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

function mimePart(headers: string[], content: Uint8Array): string[] {
	return [
		...headers,
		"Content-Transfer-Encoding: base64",
		"",
		...(base64(content).match(/.{1,76}/g) ?? []),
	];
}

function inlinePng(contentId: string, filename: string, content: Uint8Array): string[] {
	return mimePart(
		[
			"Content-Type: image/png",
			`Content-ID: <${contentId}>`,
			`Content-Disposition: inline; filename="${filename}"`,
		],
		content,
	);
}

export interface WelcomeRecipient {
	user_id: string;
	email: string;
	name_metadata: Record<string, unknown> | null;
}

export function welcomeMessage(recipient: WelcomeRecipient, from: string): string {
	const greeting = `Hey ${firstName(recipient.name_metadata)}!`;
	const paragraph =
		"I noticed you signed up to Recordly. " +
		"If you need something, just reply to this email. " +
		"I hope you find Recordly as delightful as it was for me to design it.";
	const text = `${greeting} ${paragraph}\r\n\r\nCheers!\r\n${signOff}`;
	const logo = `<img src="cid:${logoId}" alt="Recordly" width="36" height="36" style="vertical-align:middle">`;
	// Frame the ink within the PNG's wide transparent canvas.
	const signature = `<img src="cid:${signatureId}" alt="Young’s signature" width="37" style="height:48px;object-fit:cover;object-position:45% center;vertical-align:top">`;
	const html =
		`<p>${logo}</p>` +
		`<p>${escapeHtml(greeting)} ${paragraph}</p>` +
		`<p>Cheers!<br>${signOff}<br>${signature}</p>`;
	const mime = [
		`From: ${senderName} <${from}>`,
		`To: <${recipient.email}>`,
		`Reply-To: ${replyTo}`,
		`Subject: ${subject}`,
		`Message-ID: <welcome.${recipient.user_id}@recordly.dev>`,
		"MIME-Version: 1.0",
		`Content-Type: multipart/alternative; boundary="${alternatives}"`,
		"",
		`--${alternatives}`,
		...mimePart(["Content-Type: text/plain; charset=UTF-8"], encoder.encode(text)),
		`--${alternatives}`,
		`Content-Type: multipart/related; type="text/html"; boundary="${related}"`,
		"",
		`--${related}`,
		...mimePart(["Content-Type: text/html; charset=UTF-8"], encoder.encode(html)),
		`--${related}`,
		...inlinePng(logoId, "recordly-128.png", logoPng),
		`--${related}`,
		...inlinePng(signatureId, "signature.png", signaturePng),
		`--${related}--`,
		`--${alternatives}--`,
		"",
	].join("\r\n");
	return base64(encoder.encode(mime))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}
