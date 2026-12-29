import { useCallback, useState, useRef, useEffect } from "react";
import { DeviceMobileIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { useScopedT } from "@/contexts/I18nContext";
import { useIOSPreview, type useIOSDeviceRecorder } from "@/hooks/useIOSDeviceRecorder";
import type { IOSRecordingOptions } from "@/shared/iosCapture";
import { IOSDevicePanel } from "../ios/IOSDevicePanel";
import { HudPopover } from "./PopoverScaffold";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
export function IOSDevicePopover({
	ios,
	disabled,
}: {
	ios: ReturnType<typeof useIOSDeviceRecorder>;
	disabled: boolean;
}) {
	const t = useScopedT("launch");
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const deviceVisible = isOpen("ios");
	const [deviceError, setDeviceError] = useState(false);
	const [discoveryError, setDiscoveryError] = useState(false);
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
	}, [ios.enabled]);
	useEffect(() => {
		if (
			!ios.snapshot.error &&
			(ios.snapshot.phase === "idle" || ios.snapshot.devices.length > 0)
		)
			setDiscoveryError(false);
	}, [ios.snapshot.phase, ios.snapshot.error, ios.snapshot.devices]);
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
	}, []);
	const previousSessionId = useRef(ios.snapshot.sessionId);
	useEffect(() => {
		const released = previousSessionId.current && !ios.snapshot.sessionId;
		previousSessionId.current = ios.snapshot.sessionId;
		if (ios.enabled && released && ["idle", "cancelled"].includes(ios.snapshot.phase))
			void refreshDevices();
	}, [ios.enabled, ios.snapshot.sessionId, ios.snapshot.phase, refreshDevices]);
	return (
		<HudPopover
			open={deviceVisible}
			label={t("ios.category")}
			onOpenChange={(open) => (open ? requestOpen("ios") : requestClose("ios"))}
			trigger={
				<Button variant="ghost" disabled={disabled} aria-label={t("ios.category")}>
					<DeviceMobileIcon size={20} />
					{ios.snapshot.source?.displayName}
				</Button>
			}
		>
			<div className="w-80 max-h-80 overflow-y-auto">
				<IOSDevicePanel
					snapshot={ios.snapshot}
					previewUrl={previewUrl}
					refreshing={refreshingDevices || ios.snapshot.phase === "discovering"}
					onSelectDevice={(source) => {
						setDeviceError(false);
						void (async () => {
							await ios.prepare(source, {
								deviceAudio:
									deviceOptions.deviceAudio &&
									source.deviceAudio !== "unavailable",
								microphoneToken: ios.snapshot.microphones.some(
									(mic) => mic.token === deviceOptions.microphoneToken,
								)
									? deviceOptions.microphoneToken
									: null,
							});
						})().catch(() => setDeviceError(true));
					}}
					onOptionsChange={(options) => {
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
							void ios
								.prepare(
									ios.snapshot.devices.find(
										(device) => device.id === ios.snapshot.source?.id,
									) ?? ios.snapshot.source,
									options,
								)
								.catch(() => setDeviceError(true));
					}}
					onRetry={() => void refreshDevices()}
					onRelease={() => void ios.release().catch(() => setDeviceError(true))}
				/>
				{(discoveryError || deviceError) && <p role="alert">{t("ios.actionFailed")}</p>}
			</div>
		</HudPopover>
	);
}
