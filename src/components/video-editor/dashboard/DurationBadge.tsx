import { createPortal } from "react-dom";
import { useI18n } from "@/contexts/I18nContext";

export function formatThumbnailDuration(seconds: number | undefined): string | null {
	if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return null;
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor(total / 60) % 60;
	const remaining = String(total % 60).padStart(2, "0");
	return hours
		? `${hours}:${String(minutes).padStart(2, "0")}:${remaining}`
		: `${minutes}:${remaining}`;
}

export function DurationBadge({
	seconds,
	target,
}: {
	seconds: number | undefined;
	target?: HTMLElement | null;
}) {
	if (target !== undefined) {
		return target && seconds !== undefined && Number.isFinite(seconds) && seconds > 0
			? createPortal(<InlineDuration seconds={seconds} />, target)
			: null;
	}
	const duration = formatThumbnailDuration(seconds);
	if (!duration) return null;
	return (
		<span
			data-thumbnail-duration="badge"
			className="pointer-events-none absolute bottom-2 right-2 z-10 rounded bg-black/80 px-1.5 py-0.5 text-xs font-semibold leading-none text-white tabular-nums"
		>
			{duration}
		</span>
	);
}

function InlineDuration({ seconds }: { seconds: number }) {
	const { locale } = useI18n();
	const total = Math.floor(seconds);
	const units = [
		["hour", Math.floor(total / 3600)],
		["minute", Math.floor(total / 60) % 60],
		["second", total % 60],
	] as const;
	const duration = units
		.filter(([unit, value]) => value > 0 || (unit === "second" && total === 0))
		.map(([unit, value]) =>
			new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(
				value,
			),
		)
		.join("");
	return <span data-thumbnail-duration="inline">{duration}</span>;
}
