import { type ReactElement, useCallback, useEffect, useRef } from "react";
import {
	Eye,
	EyeSlash as EyeOff,
	VideoCamera as Video,
	VideoCameraSlash as VideoOff,
} from "@/components/ui/icons";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { WebcamBackgroundBlurPreview } from "@/components/webcam/WebcamBackgroundBlurPreview";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { useWebcamBackgroundBlurStatus } from "@/hooks/useWebcamBackgroundBlurStatus";
import type { WebcamBackgroundBlurSettings } from "@/lib/webcamBackgroundBlur";
import type { WebcamShape } from "../../video-editor/types";
import { getWebcamClipPath } from "../../video-editor/webcamOverlay";
import { WebcamUnavailable } from "../WebcamUnavailable";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import type { DeviceOption } from "./launchPopoverTypes";
import { DropdownItem, HudPopover } from "./PopoverScaffold";

const POPOVER_ID = "webcam";

export function WebcamPopover({
	trigger,
	disabled,
	cameraPermission,
	webcamEnabled,
	onDisableWebcam,
	canToggleFloatingPreview,
	showFloatingWebcamPreview,
	onToggleFloatingPreview,
	showWebcamControls,
	previewError,
	roundness,
	shape,
	setWebcamPreviewNode,
	videoDevices,
	webcamDeviceId,
	selectedVideoDeviceId,
	onSelectVideoDevice,
	backgroundBlur,
	onBackgroundBlurChange,
}: {
	trigger: ReactElement;
	disabled?: boolean;
	cameraPermission: string;
	webcamEnabled: boolean;
	onDisableWebcam: () => void;
	canToggleFloatingPreview: boolean;
	showFloatingWebcamPreview: boolean;
	onToggleFloatingPreview: () => void;
	showWebcamControls: boolean;
	previewError: string | null;
	roundness: number;
	shape?: WebcamShape;
	setWebcamPreviewNode: (node: HTMLVideoElement | null) => void;
	videoDevices: DeviceOption[];
	webcamDeviceId?: string;
	selectedVideoDeviceId?: string;
	onSelectVideoDevice: (deviceId: string) => void;
	backgroundBlur: WebcamBackgroundBlurSettings;
	onBackgroundBlurChange: (
		settings: WebcamBackgroundBlurSettings,
		phase?: "preview" | "commit",
	) => void;
}) {
	const t = useScopedT("launch");
	const { t: appT } = useI18n();
	const blurStatus = useWebcamBackgroundBlurStatus();
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const open = isOpen(POPOVER_ID);
	const pendingBlur = useRef<WebcamBackgroundBlurSettings | null>(null);
	const commitBlur = useCallback(() => {
		const pending = pendingBlur.current;
		pendingBlur.current = null;
		if (pending) onBackgroundBlurChange(pending);
	}, [onBackgroundBlurChange]);
	// Closing the popover during a drag may unmount the slider before change-end.
	useEffect(() => {
		if (!open) return;
		return commitBlur;
	}, [open, commitBlur]);
	const cameraAllowed = cameraPermission === "granted";
	const cameraState = t(webcamEnabled ? "recording.on" : "recording.off");
	const tooltip = t("recording.settingValue", "{{setting}}: {{value}}", {
		setting: t("recording.cameraSettings", "Camera settings"),
		value: cameraState,
	});

	return (
		<HudPopover
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					requestClose(POPOVER_ID);
					return;
				}
				if (disabled) {
					return;
				}
				requestOpen(POPOVER_ID);
			}}
			trigger={trigger}
			align="center"
			label={t("recording.cameraSettings", "Camera settings")}
			tooltip={tooltip}
			description={cameraState}
		>
			<div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--launch-label)]">
				{t("recording.webcam")}
			</div>
			{webcamEnabled && (
				<>
					<DropdownItem
						icon={<VideoOff size={16} />}
						onClick={() => {
							onDisableWebcam();
							requestClose(POPOVER_ID);
						}}
					>
						{t("recording.turnOffWebcam")}
					</DropdownItem>
					{canToggleFloatingPreview ? (
						<DropdownItem
							icon={
								showFloatingWebcamPreview ? <EyeOff size={16} /> : <Eye size={16} />
							}
							selected={showFloatingWebcamPreview}
							onClick={onToggleFloatingPreview}
						>
							{showFloatingWebcamPreview
								? t("recording.hideFloatingWebcamPreview")
								: t("recording.showFloatingWebcamPreview")}
						</DropdownItem>
					) : null}
					<div className="mx-2 my-1 rounded-lg bg-[var(--launch-hover)] px-2.5 py-2">
						<div className="flex items-center justify-between gap-3">
							<span className="text-xs text-[var(--launch-text)]">
								{t("recording.blurWebcamBackground")}
							</span>
							<Switch
								checked={backgroundBlur.enabled}
								onCheckedChange={(enabled) => {
									pendingBlur.current = null;
									onBackgroundBlurChange({ ...backgroundBlur, enabled });
								}}
								aria-label={t("recording.blurWebcamBackground")}
							/>
						</div>
						{backgroundBlur.enabled ? (
							<div className="mt-2">
								<div className="mb-1 flex items-center justify-between text-[10px] text-[var(--launch-text-muted)]">
									<span>{t("recording.backgroundBlurStrength")}</span>
									<span>{backgroundBlur.amount}</span>
								</div>
								<Slider
									aria-label={t("recording.backgroundBlurStrength")}
									min={1}
									max={20}
									step={1}
									value={[backgroundBlur.amount]}
									onValueChange={([amount]) => {
										if (amount === undefined) return;
										const next = { ...backgroundBlur, amount };
										pendingBlur.current = next;
										onBackgroundBlurChange(next, "preview");
									}}
									onValueCommit={commitBlur}
								/>
								{blurStatus.status === "loading" ? (
									<p className="mt-1.5 text-[10px] text-[var(--launch-text-muted)]">
										{t("recording.backgroundBlurLoading")}
									</p>
								) : null}
								{blurStatus.status === "error" ? (
									<div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-amber-500">
										<span>{t("recording.backgroundBlurUnavailable")}</span>
										<button
											type="button"
											className="underline"
											onClick={blurStatus.retry}
										>
											{t("recording.retryBackgroundBlur")}
										</button>
									</div>
								) : null}
							</div>
						) : null}
					</div>
				</>
			)}
			{cameraAllowed && !webcamEnabled && (
				<div className="px-3 py-2 text-xs text-[var(--launch-text-muted)]">
					{t("recording.selectWebcamToEnable")}
				</div>
			)}
			{showWebcamControls && (
				<div className="flex justify-center px-3 py-2">
					{previewError ? (
						<WebcamUnavailable error={previewError} />
					) : (
						<div className="relative h-24 w-24">
							<WebcamBackgroundBlurPreview
								backgroundBlur={backgroundBlur}
								sourceKey={`popover:${webcamDeviceId ?? "default"}`}
								ref={setWebcamPreviewNode}
								className="h-full w-full object-cover bg-[var(--launch-hover)]"
								muted
								playsInline
								style={{
									transform: "scaleX(-1)",
									clipPath: getWebcamClipPath(roundness, 96, 96, shape),
								}}
							/>
						</div>
					)}
				</div>
			)}
			{cameraAllowed &&
				videoDevices.map((device) => (
					<DropdownItem
						key={device.deviceId}
						icon={
							webcamEnabled &&
							(webcamDeviceId === device.deviceId ||
								selectedVideoDeviceId === device.deviceId) ? (
								<Video size={16} />
							) : (
								<VideoOff size={16} />
							)
						}
						selected={
							webcamEnabled &&
							(webcamDeviceId === device.deviceId ||
								selectedVideoDeviceId === device.deviceId)
						}
						onClick={() => onSelectVideoDevice(device.deviceId)}
					>
						{device.label}
					</DropdownItem>
				))}
			{cameraAllowed && videoDevices.length === 0 && (
				<div className="text-center text-xs text-[var(--launch-text-muted)] py-4">
					{t("recording.noWebcamsFound")}
				</div>
			)}
			{cameraPermission === "checking" && (
				<p role="status" className="px-3 py-2 text-xs text-[var(--launch-text-muted)]">
					{appT("settings.permissions.checking")}
				</p>
			)}
			{!cameraAllowed && cameraPermission !== "checking" && (
				<DropdownItem
					icon={<VideoOff size={16} />}
					onClick={() => void window.electronAPI.openMediaPermissionPreferences("camera")}
				>
					{appT("settings.permissions.openSystemSettings")}
				</DropdownItem>
			)}
		</HudPopover>
	);
}
