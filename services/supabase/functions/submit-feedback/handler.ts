import type { FeedbackNotification } from "./notification.ts";

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_BYTES + 1024 * 1024;
const headers = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
	"Access-Control-Allow-Methods": "POST, OPTIONS",
	"Content-Type": "application/json",
};
export type FeedbackAccount = { id: string; email?: string };

export interface FeedbackBackend {
	authenticate(token: string): Promise<FeedbackAccount | null>;
	reserve(userId: string, files: number, bytes: number): Promise<boolean>;
	upload(path: string, file: File): Promise<void>;
	insert(report: Record<string, unknown>): Promise<void>;
	remove(paths: string[]): Promise<void>;
	notify?(report: FeedbackNotification): Promise<void>;
}
export const feedbackJson = (status: number, payload: object) =>
	new Response(JSON.stringify(payload), { status, headers });
const reply = (status: number, code: string) => feedbackJson(status, { code });

export const feedbackReceipt = (replyEmail?: string | null) => ({
	success: true,
	...(replyEmail ? { replyEmail } : {}),
});

// Bound the actual body, not just the caller's Content-Length header.
export async function readBoundedBody(request: Request, limit: number) {
	const reader = request.body?.getReader();
	if (!reader) throw new Error("Missing body");
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > limit) throw new Error("Body too large");
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
	const body = new Uint8Array(bytes);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
}

async function readForm(request: Request) {
	return new Response(await readBoundedBody(request, MAX_REQUEST_BYTES), {
		headers: { "Content-Type": request.headers.get("Content-Type") ?? "" },
	}).formData();
}

export function feedbackPayload(title: unknown, message: unknown, subject: unknown, logs: unknown) {
	if (
		typeof title !== "string" ||
		!title.trim() ||
		title.trim().length > 160 ||
		typeof message !== "string" ||
		!message.trim() ||
		message.trim().length > 10000 ||
		typeof subject !== "string" ||
		!["bug", "idea", "question", "other"].includes(subject) ||
		(logs !== null &&
			(typeof logs !== "string" || new TextEncoder().encode(logs).length > 300000))
	)
		return null;
	return { title: title.trim(), message: message.trim(), subject, logs };
}

export async function notifySavedFeedback(
	notify: FeedbackBackend["notify"],
	id: string,
	{ title, subject, message }: Omit<FeedbackNotification, "id" | "replyEmail">,
	replyEmail?: string,
) {
	try {
		await notify?.({ id, title, subject, message, ...(replyEmail ? { replyEmail } : {}) });
	} catch (error) {
		console.error(
			"Feedback notification failed",
			id,
			error instanceof Error ? error.message : "Unknown notification error",
		);
	}
}

export function feedbackHandler(backend: FeedbackBackend) {
	return async (request: Request): Promise<Response> => {
		if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
		if (request.method !== "POST") return reply(405, "METHOD_NOT_ALLOWED");
		const token = request.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1];
		if (!token) return reply(401, "SIGN_IN_REQUIRED");
		const uploaded: string[] = [];
		try {
			const account = await backend.authenticate(token);
			if (!account) return reply(401, "SIGN_IN_REQUIRED");
			const userId = account.id;
			let form: FormData;
			try {
				form = await readForm(request);
			} catch {
				return reply(400, "INVALID_FEEDBACK");
			}
			const payload = feedbackPayload(
				form.get("title"),
				form.get("message"),
				form.get("subject"),
				form.get("logs"),
			);
			const files = form.getAll("files");
			if (!payload) return reply(400, "INVALID_FEEDBACK");
			if (
				files.length > MAX_FILES ||
				files.some((file) => typeof file === "string" || file.size === 0)
			) {
				return reply(400, "INVALID_ATTACHMENTS");
			}
			const attachments = files as File[];
			const bytes = attachments.reduce((total, file) => total + file.size, 0);
			if (bytes > MAX_BYTES) return reply(400, "INVALID_ATTACHMENTS");
			if (!(await backend.reserve(userId, attachments.length, bytes)))
				return reply(429, "FEEDBACK_LIMIT");
			const id = crypto.randomUUID();
			const metadata = [];
			for (const file of attachments) {
				const path = `${userId}/${id}/${crypto.randomUUID()}`;
				await backend.upload(path, file);
				uploaded.push(path);
				metadata.push({ path, name: file.name, size: file.size, type: file.type });
			}
			const replyEmail = form.get("replyForAccountId") === userId ? account.email : undefined;
			await backend.insert({
				id,
				user_id: userId,
				...payload,
				attachments: metadata,
				...(replyEmail ? { reply_email: replyEmail } : {}),
			});
			await notifySavedFeedback(backend.notify, id, payload, replyEmail);
			return feedbackJson(200, feedbackReceipt(replyEmail));
		} catch {
			if (uploaded.length) await backend.remove(uploaded).catch(() => undefined);
			return reply(500, "SUBMISSION_FAILED");
		}
	};
}
