import { IOSAudioPopover } from "./IOSAudioPopover";
import { type ReactElement, useCallback, useState, useRef, useEffect } from "react";
import { DeviceMobileIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { useScopedT } from "@/contexts/I18nContext";
import { useIOSPreview, type useIOSDeviceRecorder } from "@/hooks/useIOSDeviceRecorder";
import type { IOSDeviceSource, IOSRecordingOptions } from "@/shared/iosCapture";
import styles from "../LaunchWindow.module.css";
import { MarqueeText } from "../MarqueeText";
import { IOSDevicePanel } from "../ios/IOSDevicePanel";
import { HudPopover } from "./PopoverScaffold";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
export function IOSDevicePopover({
	ios,
	disabled,
	promptDevices,
	discoveryError,
	setDiscoveryError,
	onDismiss,
	onPickDesktop,
	desktopTrigger,
}: {
	ios: ReturnType<typeof useIOSDeviceRecorder>;
	disabled: boolean;
	promptDevices: readonly IOSDeviceSource[];
	discoveryError: boolean;
	setDiscoveryError: (failed: boolean) => void;
	onDismiss: () => void;
	onPickDesktop: () => void;
	desktopTrigger?: ReactElement;
}) {
	const t = useScopedT("launch");
	const captureT = useScopedT("capture");
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const deviceVisible = isOpen("ios");
	const deviceName = ios.snapshot.source?.displayName ?? t("ios.category");
	const [deviceError, setDeviceError] = useState(false);
	const [refreshingDevices, setRefreshingDevices] = useState(false);
	const [deviceOptions, setDeviceOptions] = useState<IOSRecordingOptions>(() => {
		try {
			return {
				deviceAudio: localStorage.getItem("recordly.iosCapture.deviceAudio") !== "false",
				microphoneToken: null,
			};
		} catch {
			return { deviceAudio: true, microphoneToken: null };
		}
	});
	const previewUrl = useIOSPreview(ios.snapshot, deviceVisible && !!ios.snapshot.source);
	useEffect(() => {
		const api = window.electronAPI?.iosCapture;
		if (!api || !ios.enabled) return;
		let live = true;
		// Discovery is permission-free. Keep it warm while the launcher is mounted,
		// so closing the popover does not restart USB discovery on every open.
		void api
			.setDiscoveryActive(true)
			.then(async () => {
				if (!live) return;
				const state = await api.getSnapshot();
				if (
					live &&
					!["preparing", "starting", "recording", "stopping", "finalising"].includes(
						state.phase,
					)
				)
					await api.discover();
			})
			.catch(() => {
				if (live) setDiscoveryError(true);
			});
		return () => {
			live = false;
			void api.setDiscoveryActive(false).catch(() => undefined);
		};
	}, [ios.enabled, setDiscoveryError]);
	useEffect(() => {
		// The helper can also exit after the initial discovery request has resolved.
		if (!ios.snapshot.source && ios.snapshot.phase === "failed") setDiscoveryError(true);
		else if (ios.snapshot.phase === "idle" || ios.snapshot.devices.length > 0)
			setDiscoveryError(false);
	}, [ios.snapshot.phase, ios.snapshot.source, ios.snapshot.devices.length, setDiscoveryError]);
	const refreshDevices = useCallback(async () => {
		setDeviceError(false);
		setDiscoveryError(false);
		setRefreshingDevices(true);
		try {
			await window.electronAPI.iosCapture.discover();
		} catch {
			setDiscoveryError(true);
		} finally {
			setRefreshingDevices(false);
		}
	}, [setDiscoveryError]);
	const pendingPreparation = useRef<{ generation: number } | null>(null);
	const previousSessionId = useRef(ios.snapshot.sessionId);
	useEffect(() => {
		const released = previousSessionId.current && !ios.snapshot.sessionId;
		previousSessionId.current = ios.snapshot.sessionId;
		if (released && pendingPreparation.current?.generation !== ios.snapshot.generation)
			pendingPreparation.current = null;
		if (ios.enabled && released && ["idle", "cancelled"].includes(ios.snapshot.phase))
			void refreshDevices();
	}, [
		ios.enabled,
		ios.snapshot.sessionId,
		ios.snapshot.phase,
		ios.snapshot.generation,
		refreshDevices,
	]);
	useEffect(() => {
		if (!ios.snapshot.source && !desktopTrigger && deviceVisible) requestClose("ios");
	}, [deviceVisible, desktopTrigger, ios.snapshot.source, requestClose]);
	useEffect(
		() => () => {
			pendingPreparation.current = null;
		},
		[],
	);
	const prepareDevice = async (source: IOSDeviceSource, options: IOSRecordingOptions) => {
		if (disabled) return;
		// A new click can arrive before React observes the session release.
		const { generation, sessionId } = ios.getSnapshot();
		const pending = pendingPreparation.current;
		if (pending && (sessionId || pending.generation === generation)) return;
		setDeviceError(false);
		const request = { generation };
		pendingPreparation.current = request;
		try {
			await ios.prepare(source, options);
		} catch {
			if (pendingPreparation.current !== request) return;
			const current = ios.getSnapshot();
			const sameSession =
				current.sessionId === sessionId && current.generation === generation;
			const failedSelection =
				current.phase === "failed" &&
				current.source?.id === source.id &&
				current.source.generation === source.generation;
			if (!sameSession && !failedSelection) return;
			setDeviceError(true);
			if (current.source) requestOpen("ios");
		} finally {
			if (pendingPreparation.current === request) pendingPreparation.current = null;
		}
	};
	const selectDevice = (source: IOSDeviceSource) => {
		void prepareDevice(source, {
			deviceAudio: deviceOptions.deviceAudio && source.deviceAudio !== "unavailable",
			microphoneToken: ios.snapshot.microphones.some(
				(mic) => mic.token === deviceOptions.microphoneToken,
			)
				? deviceOptions.microphoneToken
				: null,
		});
	};
	const prompt =
		!ios.snapshot.source && (promptDevices.length > 0 || discoveryError) ? (
			<div
				data-hud-interactive=""
				className={styles.devicePrompt}
				role="group"
				aria-label={t("ios.category")}
			>
				<div className="min-w-0 flex-1 max-h-36 overflow-y-auto">
					{discoveryError && (
						<div className="flex items-center gap-2">
							<p role="alert" className="text-sm whitespace-normal">
								{t("ios.status.failed")}
							</p>
							<Button
								size="sm"
								onClick={() => void refreshDevices()}
								disabled={refreshingDevices}
							>
								{t("ios.refresh")}
							</Button>
						</div>
					)}
					{promptDevices.map((device, index, devices) => {
						const duplicate = devices.some(
							(item) =>
								item.id !== device.id && item.displayName === device.displayName,
						);
						const name = duplicate
							? `${device.displayName} (${index + 1})`
							: device.displayName;
						return (
							<div key={device.id} className="flex min-w-0 items-center gap-2">
								<DeviceMobileIcon
									className="size-5 shrink-0 text-accent"
									aria-hidden="true"
								/>
								<span
									role="status"
									className="min-w-0 flex-1 truncate text-sm font-medium"
									title={name}
								>
									{t("ios.connected", undefined, { device: name })}
								</span>
								<Button
									size="sm"
									className="shrink-0"
									aria-label={`${t("ios.useAsSource")} ${name}`}
									onClick={() => selectDevice(device)}
								>
									{t("ios.useAsSource")}
								</Button>
							</div>
						);
					})}
					{deviceError && (
						<p role="alert" className="text-xs whitespace-normal">
							{t("ios.actionFailed")}
						</p>
					)}
				</div>
				<Button
					variant="ghost"
					size="sm"
					isIconOnly
					aria-label={t("ios.dismiss")}
					onClick={onDismiss}
				>
					<XIcon />
				</Button>
			</div>
		) : null;
	if (!ios.snapshot.source && !desktopTrigger) return prompt;
	return (
		<>
			{prompt}
			<HudPopover
				open={deviceVisible}
				label={captureT("chooseSource")}
				tooltip={ios.snapshot.source ? deviceName : captureT("chooseSource")}
				description={ios.snapshot.source ? deviceName : undefined}
				onOpenChange={(open) => (open ? requestOpen("ios") : requestClose("ios"))}
				trigger={
					!ios.snapshot.source && desktopTrigger ? (
						desktopTrigger
					) : (
						<Button
							variant="ghost"
							size="lg"
							className={`${styles.electronNoDrag} ${styles.sourceControl} group gap-2`}
							disabled={disabled}
							aria-label={t("ios.category")}
						>
							<DeviceMobileIcon className="size-5 shrink-0" />
							<div className="min-w-0 overflow-hidden">
								<MarqueeText text={deviceName} />
							</div>
						</Button>
					)
				}
			>
				<div className="w-full">
					<IOSDevicePanel
						snapshot={ios.snapshot}
						previewUrl={previewUrl}
						refreshing={refreshingDevices || ios.snapshot.phase === "discovering"}
						onSelectDevice={(device) => {
							requestClose("ios");
							selectDevice(device);
						}}
						actionFailed={discoveryError || deviceError}
						onRetry={() => void refreshDevices()}
						onRelease={() => {
							requestClose("ios");
							if (!ios.snapshot.source) {
								onPickDesktop();
								return;
							}
							void ios
								.release()
								.then(onPickDesktop)
								.catch(() => {
									setDeviceError(true);
									if (ios.getSnapshot().source) requestOpen("ios");
								});
						}}
					/>
				</div>
			</HudPopover>
			{ios.snapshot.source && (
				<>
					<span aria-hidden="true" className={styles.sourceDivider} />
					<IOSAudioPopover
						snapshot={ios.snapshot}
						disabled={disabled || ios.snapshot.phase !== "ready"}
						onChange={(options) => {
							if (disabled || pendingPreparation.current) return;
							setDeviceOptions(options);
							try {
								localStorage.setItem(
									"recordly.iosCapture.deviceAudio",
									String(options.deviceAudio),
								);
							} catch {
								/* Keep session preference if storage is unavailable. */
							}
							if (ios.snapshot.source)
								void prepareDevice(
									ios.snapshot.devices.find(
										(device) => device.id === ios.snapshot.source?.id,
									) ?? ios.snapshot.source,
									options,
								);
						}}
					/>
				</>
			)}
		</>
	);
}
