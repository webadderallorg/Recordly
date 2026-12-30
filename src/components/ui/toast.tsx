import { toast as heroToast, Toast } from "@heroui/react";
import { isValidElement, type ReactNode } from "react";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { Button } from "@/components/ui/button";
import { translate } from "@/contexts/I18nContext";
import { copyTextToClipboard } from "@/lib/clipboard";
import { isFocusModeEnabled } from "@/lib/focusMode";

import { subscribeToFocusMode } from "@/lib/focusModeSync";

type Options = {
	id?: string | number;
	description?: ReactNode;
	duration?: number;
	action?: { label: ReactNode; onClick: () => void };
	onDismiss?: () => void;
	onSilenced?: () => void;
	copyable?: boolean;
};
type Variant = "default" | "accent" | "success" | "warning" | "danger";
const ids = new Map<string | number, string>();

function canSilence(variant: Variant) {
	return variant !== "warning" && variant !== "danger";
}

// Closing via HeroUI invokes onClose. A focus change must not persist a dismissal.
const silencedOnFocus = new Map<
	string,
	{ hidden: boolean; onSilenced?: () => void; id?: string | number }
>();
subscribeToFocusMode(() => {
	if (!isFocusModeEnabled()) return;
	for (const [key, entry] of silencedOnFocus) {
		entry.hidden = true;
		silencedOnFocus.delete(key);
		if (entry.id !== undefined && ids.get(entry.id) === key) ids.delete(entry.id);
		entry.onSilenced?.();
		heroToast.close(key);
	}
});

function plainText(value: ReactNode): string {
	if (typeof value === "string" || typeof value === "number") return String(value);
	if (Array.isArray(value)) return value.map(plainText).join("");
	if (isValidElement<{ children?: ReactNode }>(value)) return plainText(value.props.children);
	return "";
}

export const SUPPRESSED_TOAST = "focus-mode-suppressed";

// Keep the original text for reports, copying and assistive technology.
// Only scroll the path so the site or the filename label stays visible.
function pathPreview(value: ReactNode) {
	if (typeof value !== "string" || value.length <= 44 || /[\r\n]/.test(value)) return value;
	const url = value.match(/^https?:\/\/[^/?#\s@]+(?=[/?#])/i)?.[0];
	if (url) {
		// Avoid squeezing the path beside a long host or abbreviating prose.
		if (url.length > 36 || /\s/.test(value)) return value;
	} else if (value.includes("://") || !/\.[a-z0-9]{1,10}$/i.test(value)) return value;
	const prefix = url ?? value.match(/^[^/\\:：]{1,36}(?:：\s*|:\s+)/u)?.[0] ?? "";
	const name = value.slice(prefix.length);
	const chars = Array.from(name);
	if (chars.length <= 15) return value;
	return (
		<span
			className="toast-path"
			dir={url ? "ltr" : undefined}
			data-url={url ? true : undefined}
		>
			{prefix && <span>{prefix}</span>}
			<span className="toast-path-window" dir="ltr">
				<span className="toast-path-preview" aria-hidden="true">
					<span className="truncate">{url ? name : chars.slice(0, -15).join("")}</span>
					{!url && <span>{chars.slice(-15).join("")}</span>}
				</span>
				<span
					className="toast-path-name"
					style={{ animationDuration: `${Math.max(1, (chars.length - 32) / 9)}s` }}
				>
					{name}
				</span>
			</span>
		</span>
	);
}

// Keep existing callers compatible while HeroUI owns the queue and presentation.
function notify(title: ReactNode, options: Options = {}, variant: Variant = "default") {
	if (canSilence(variant) && isFocusModeEnabled()) return SUPPRESSED_TOAST;
	return presentToast(title, options, variant);
}

function presentToast(title: ReactNode, options: Options = {}, variant: Variant = "default") {
	const errorText = [plainText(title), plainText(options.description)]
		.filter(Boolean)
		.join("\n\n");
	const action = options.action;
	const reportable = variant === "danger" && Boolean(errorText);
	const actionProps = action
		? { children: action.label, onPress: action.onClick }
		: reportable && options.copyable !== false
			? {
					children: translate("common.clipboard.copy", "Copy"),
					onPress: () => {
						void copyTextToClipboard(errorText).then(
							() =>
								toast.success(
									translate("common.clipboard.errorCopied", "Error copied"),
								),
							() =>
								heroToast.danger(
									translate(
										"common.clipboard.errorCopyFailed",
										"Could not copy error",
									),
									{ description: errorText },
								),
						);
					},
				}
			: undefined;
	// Error diagnostics can contain dozens of lines. Keep the report action outside
	// their scroll area so it remains reachable on a small viewport.
	const preview = reportable && options.copyable !== false;
	const displayTitle = preview ? pathPreview(title) : title;
	const titleText = plainText(title);
	const boundTitle =
		variant === "danger" &&
		(displayTitle !== title || titleText.length > 160 || titleText.includes("\n"));
	const notificationTitle = boundTitle ? (
		<span
			className="block max-h-16 overflow-y-auto whitespace-pre-wrap break-words"
			tabIndex={0}
			data-error-title
		>
			{displayTitle}
		</span>
	) : (
		displayTitle
	);
	const entry = { hidden: false, id: options.id, onSilenced: options.onSilenced };
	const nativeOptions = {
		variant,
		description: reportable ? (
			<div className="flex flex-col items-start gap-3 pt-1.5">
				{options.description && (
					<div
						className="max-h-[min(10rem,30vh)] w-full overflow-y-auto whitespace-pre-wrap break-words"
						tabIndex={0}
						role="region"
						aria-label={translate("ui.technicalDetails", "Technical details")}
						data-error-diagnostics
						data-log={
							(typeof options.description === "string" &&
								/\n.+\r?\n/.test(options.description)) ||
							undefined
						}
					>
						{preview ? pathPreview(options.description) : options.description}
					</div>
				)}
				<div className="flex flex-wrap items-center gap-2" data-error-actions>
					<ErrorReportButton error={errorText} context="notification" compact />
					{actionProps && (
						<Button
							{...actionProps}
							variant={action ? "default" : "outline"}
							size="sm"
							className="h-7 min-h-7 shrink-0 px-2.5 text-xs"
						/>
					)}
				</div>
			</div>
		) : (
			options.description
		),
		timeout:
			options.duration === Infinity
				? 0
				: (options.duration ?? (variant === "danger" ? 0 : 4000)),
		onClose: () => {
			if (silencedOnFocus.get(key) === entry) silencedOnFocus.delete(key);
			if (options.id !== undefined && ids.get(options.id) === key) ids.delete(options.id);
			if (!entry.hidden) options.onDismiss?.();
		},
		actionProps: reportable ? undefined : actionProps,
	};
	const previous = options.id === undefined ? undefined : ids.get(options.id);
	const key = previous
		? heroToast.update(previous, notificationTitle, nativeOptions)
		: heroToast(notificationTitle, nativeOptions);
	if (previous) silencedOnFocus.delete(previous);
	if (canSilence(variant)) silencedOnFocus.set(key, entry);
	if (options.id !== undefined) ids.set(options.id, key);
	return key;
}
export const toast = Object.assign(notify, {
	success: (message: ReactNode, options?: Options) => notify(message, options, "success"),
	error: (message: ReactNode, options?: Options) => notify(message, options, "danger"),
	info: (message: ReactNode, options?: Options) => notify(message, options, "accent"),
	warning: (message: ReactNode, options?: Options) => notify(message, options, "warning"),
	dismiss: (id?: string | number) => {
		if (id === undefined) {
			heroToast.clear();
			silencedOnFocus.clear();
			ids.clear();
		} else heroToast.close(ids.get(id) ?? String(id));
	},
});
export function Toaster({ className }: { className?: string }) {
	return <Toast.Provider placement="bottom end" className={className} />;
}
