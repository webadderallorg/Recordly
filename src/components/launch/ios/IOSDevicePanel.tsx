import { ArrowClockwiseIcon, CheckIcon, DeviceMobileIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { DesktopIcon } from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import { getIOSCapturePresentation } from "@/lib/iosCapturePresentation";
import type { IOSCaptureSnapshot, IOSDeviceSource } from "@/shared/iosCapture";

export function IOSDevicePanel({
	snapshot,
	previewUrl,
	refreshing,
	actionFailed,
	onSelectDevice,
	onRetry,
	onRelease,
}: {
	snapshot: IOSCaptureSnapshot;
	previewUrl: string | null;
	refreshing?: boolean;
	actionFailed?: boolean;
	onSelectDevice: (source: IOSDeviceSource) => void;
	onRetry: () => void;
	onRelease: () => void;
}) {
	const t = useScopedT("launch");
	const { busy, canRecord, canRelease, errorKey, statusKey, warningKeys } =
		getIOSCapturePresentation(snapshot);
	const failed = errorKey || actionFailed || snapshot.phase === "failed";
	const devices =
		snapshot.source && !snapshot.devices.some((device) => device.id === snapshot.source?.id)
			? [snapshot.source, ...snapshot.devices]
			: snapshot.devices;
	return (
		<section aria-label={t("ios.category")} className="flex min-w-0 flex-col gap-0.5">
			{devices.map((device, index) => {
				const selected = device.id === snapshot.source?.id;
				const current = selected && canRecord && !failed;
				const duplicate = devices.some(
					(other) => other.id !== device.id && other.displayName === device.displayName,
				);
				const name = duplicate
					? `${device.displayName} (${index + 1})`
					: device.displayName;
				const row = (
					<>
						<span className="flex w-6 shrink-0 justify-center">
							{selected && previewUrl ? (
								<img
									src={previewUrl}
									alt={t("ios.previewAlt")}
									className="max-h-10 max-w-6 rounded-[4px] object-contain"
								/>
							) : (
								<DeviceMobileIcon size={18} />
							)}
						</span>
						<span className="min-w-0 flex-1 truncate text-left">{name}</span>
						{current && (
							<CheckIcon
								aria-hidden="true"
								className="shrink-0 text-accent"
								size={17}
								weight="bold"
							/>
						)}
					</>
				);
				return current ? (
					<div
						key={device.id}
						aria-current="true"
						className="flex min-h-12 items-center gap-2 px-3 text-sm font-medium"
					>
						{row}
					</div>
				) : (
					<Button
						key={device.id}
						variant="ghost"
						className="w-full justify-start gap-2 px-3"
						disabled={busy || refreshing}
						onClick={() => onSelectDevice(device)}
					>
						{row}
					</Button>
				);
			})}
			{busy && (
				<span className="sr-only" role="status">
					{t(statusKey)}
				</span>
			)}
			{failed && (
				<p role="alert" className="px-3 py-1 text-xs whitespace-normal">
					{t(errorKey ?? "ios.actionFailed")}
				</p>
			)}
			{warningKeys.length > 0 && (
				<div
					role="status"
					aria-live="polite"
					className="px-3 py-1 text-xs whitespace-normal"
				>
					{warningKeys.map((key) => (
						<p key={key}>{t(key)}</p>
					))}
				</div>
			)}
			{(failed || !devices.length) && (
				<Button
					variant="ghost"
					className="w-full justify-start gap-3"
					onClick={onRetry}
					disabled={busy || refreshing}
					aria-busy={refreshing}
				>
					<ArrowClockwiseIcon size={16} />
					{t("ios.refresh")}
				</Button>
			)}
			{(canRelease || !snapshot.source) && (
				<Button
					variant="ghost"
					className="w-full justify-start gap-2 px-3"
					onClick={onRelease}
				>
					<span className="flex w-6 shrink-0 justify-center">
						<DesktopIcon size={18} />
					</span>
					{t("ios.desktop")}
				</Button>
			)}
		</section>
	);
}
