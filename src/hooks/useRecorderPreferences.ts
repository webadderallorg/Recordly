import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { loadAppSetting } from "@/lib/appSettings";
import { hasSkippedOnboardingSignIn } from "@/lib/auth/onboardingSignIn";
import { hasRecordlySession } from "@/lib/auth/recordlyAuth";
import {
	hasRequiredRecordingPermissions,
	requestMissingRecordingPermissions,
} from "@/lib/recordingPermissions";
import { hasCompletedOnboarding } from "@/shared/onboarding";
import {
	type BrowserMicrophoneProfile,
	DEFAULT_BROWSER_MICROPHONE_PROFILE,
	normalizeBrowserMicrophoneProfile,
} from "./recordingMicrophoneFallback";
import {
	listMediaDevices,
	readMediaDeviceLabel,
	resolveSavedMediaDevice,
} from "./savedMediaDevice";
export function useRecorderPreferences() {
	const [isMacOS, setIsMacOS] = useState(false);

	const [microphoneEnabled, setMicrophoneEnabledState] = useState(false);

	const [microphoneDeviceId, setMicrophoneDeviceId] = useState<string | undefined>(undefined);

	const [systemAudioEnabled, setSystemAudioEnabled] = useState(false);

	const [webcamEnabled, setWebcamEnabled] = useState(false);

	const [webcamDeviceId, setWebcamDeviceId] = useState<string | undefined>(undefined);

	const [countdownDelay, setCountdownDelayState] = useState(3);

	const countdownDelayLoaded = useRef(false);

	const recordingPrefsLoaded = useRef(false);

	const browserMicrophoneProfile = useRef<BrowserMicrophoneProfile>(
		DEFAULT_BROWSER_MICROPHONE_PROFILE,
	);

	const requestedBrowserMicrophoneProfile = useRef<string | null>(null);
	const edited = useRef({
		microphoneEnabled: false,
		microphoneDeviceId: false,
		systemAudioEnabled: false,
		webcamEnabled: false,
		webcamDeviceId: false,
		countdownDelay: false,
	});

	const preparePermissions = useCallback(async () => {
		if (
			!import.meta.env.DEV &&
			!hasCompletedOnboarding(loadAppSetting) &&
			!hasSkippedOnboardingSignIn() &&
			!(await hasRecordlySession().catch(() => false))
		) {
			await window.electronAPI.showProjectDashboard();
			return false;
		}
		if (await hasRequiredRecordingPermissions()) return true;
		// Dev has no onboarding permissions page, so ask macOS directly from the Record click.
		if (import.meta.env.DEV) {
			await requestMissingRecordingPermissions().catch((error) => {
				console.warn("Failed to request recording permissions:", error);
				toast.error(translate("onboarding.openSettingsFailed"));
			});
			return false;
		}
		await window.electronAPI.showRecordingPermissions();
		return false;
	}, []);

	useEffect(() => {
		void (async () => {
			const platform = await window.electronAPI.getPlatform();
			setIsMacOS(platform === "darwin");
		})();
	}, []);

	useEffect(() => {
		if (typeof window.electronAPI?.getRecordingAudioLabConfig !== "function") {
			return;
		}

		void (async () => {
			const result = await window.electronAPI.getRecordingAudioLabConfig();
			browserMicrophoneProfile.current = normalizeBrowserMicrophoneProfile(
				result.browserMicrophoneProfile,
			);
			requestedBrowserMicrophoneProfile.current =
				result.requestedBrowserMicrophoneProfile ?? null;
			console.info("Browser microphone profile:", browserMicrophoneProfile.current);
		})();
	}, []);

	useEffect(() => {
		if (countdownDelayLoaded.current) return;
		countdownDelayLoaded.current = true;

		void (async () => {
			const result = await window.electronAPI.getCountdownDelay();
			if (
				!edited.current.countdownDelay &&
				result.success &&
				typeof result.delay === "number"
			) {
				setCountdownDelayState(result.delay);
			}
		})();
	}, []);

	const setCountdownDelay = useCallback((delay: number) => {
		edited.current.countdownDelay = true;
		setCountdownDelayState(delay);
		void window.electronAPI.setCountdownDelay(delay);
	}, []);

	useEffect(() => {
		if (recordingPrefsLoaded.current) return;
		recordingPrefsLoaded.current = true;

		void (async () => {
			const result = await window.electronAPI.getRecordingPreferences();
			if (result.success) {
				if (!edited.current.microphoneEnabled)
					setMicrophoneEnabledState(result.microphoneEnabled);
				if (!edited.current.microphoneDeviceId && result.microphoneDeviceId) {
					const resolved = resolveSavedMediaDevice(
						{
							deviceId: result.microphoneDeviceId,
							label: result.microphoneDeviceLabel,
						},
						await listMediaDevices("audioinput"),
					);
					if (!edited.current.microphoneDeviceId) {
						setMicrophoneDeviceId(resolved.deviceId);
						if (resolved.changed) {
							void window.electronAPI.setRecordingPreferences({
								microphoneDeviceId: resolved.deviceId,
							});
						}
					}
				}
				if (!edited.current.systemAudioEnabled)
					setSystemAudioEnabled(result.systemAudioEnabled);
				if (!edited.current.webcamEnabled) setWebcamEnabled(result.webcamEnabled);
				if (!edited.current.webcamDeviceId && result.webcamDeviceId) {
					const resolved = resolveSavedMediaDevice(
						{ deviceId: result.webcamDeviceId, label: result.webcamDeviceLabel },
						await listMediaDevices("videoinput"),
					);
					if (!edited.current.webcamDeviceId) {
						setWebcamDeviceId(resolved.deviceId);
						if (resolved.changed) {
							void window.electronAPI.setRecordingPreferences({
								webcamDeviceId: resolved.deviceId,
							});
						}
					}
				}
			}
		})();
	}, []);

	const setMicrophoneEnabled = useCallback((enabled: boolean) => {
		edited.current.microphoneEnabled = true;
		setMicrophoneEnabledState(enabled);
	}, []);

	const persistMicrophoneEnabled = useCallback(
		(enabled: boolean) => {
			setMicrophoneEnabled(enabled);
			void window.electronAPI.setRecordingPreferences({ microphoneEnabled: enabled });
		},
		[setMicrophoneEnabled],
	);

	const persistMicrophoneDeviceId = useCallback((deviceId: string | undefined) => {
		edited.current.microphoneDeviceId = true;
		setMicrophoneDeviceId(deviceId);
		void (async () => {
			const microphoneDeviceLabel = await readMediaDeviceLabel("audioinput", deviceId);
			void window.electronAPI.setRecordingPreferences({
				microphoneDeviceId: deviceId,
				microphoneDeviceLabel,
			});
		})();
	}, []);

	const persistSystemAudioEnabled = useCallback((enabled: boolean) => {
		edited.current.systemAudioEnabled = true;
		setSystemAudioEnabled(enabled);
		void window.electronAPI.setRecordingPreferences({ systemAudioEnabled: enabled });
	}, []);

	const persistWebcamEnabled = useCallback((enabled: boolean) => {
		edited.current.webcamEnabled = true;
		setWebcamEnabled(enabled);
		void window.electronAPI.setRecordingPreferences({ webcamEnabled: enabled });
	}, []);

	const persistWebcamDeviceId = useCallback((deviceId: string | undefined) => {
		edited.current.webcamDeviceId = true;
		setWebcamDeviceId(deviceId);
		void (async () => {
			const webcamDeviceLabel = await readMediaDeviceLabel("videoinput", deviceId);
			void window.electronAPI.setRecordingPreferences({
				webcamDeviceId: deviceId,
				webcamDeviceLabel,
			});
		})();
	}, []);
	return {
		isMacOS,
		microphoneEnabled,
		setMicrophoneEnabled,
		microphoneDeviceId,
		systemAudioEnabled,
		webcamEnabled,
		webcamDeviceId,
		countdownDelay,
		browserMicrophoneProfile,
		requestedBrowserMicrophoneProfile,
		preparePermissions,
		setCountdownDelay,
		persistMicrophoneEnabled,
		persistMicrophoneDeviceId,
		persistSystemAudioEnabled,
		persistWebcamEnabled,
		persistWebcamDeviceId,
	};
}
