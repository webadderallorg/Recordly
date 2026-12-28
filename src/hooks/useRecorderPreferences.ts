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
	type SavedMediaDeviceKind,
} from "./savedMediaDevice";

/**
 * Saves a device selection right away and attaches its label once enumeration
 * answers, so that closing the window mid-lookup cannot lose the selection and
 * an older lookup cannot label a newer one.
 */
function useSavedDeviceWriter(
	kind: SavedMediaDeviceKind,
	write: (deviceId: string | undefined, label: string | undefined) => void,
) {
	const saved = useRef<{ deviceId?: string; label?: string }>({});
	const generation = useRef(0);

	const remember = useCallback((deviceId: string | undefined, label: string | undefined) => {
		saved.current = { deviceId, label };
	}, []);

	const save = useCallback(
		(deviceId: string | undefined) => {
			const selection = ++generation.current;
			// Keep the label only while it still describes the selected device, so a
			// failed lookup cannot drop the label this device may be recovered by.
			const knownLabel =
				saved.current.deviceId === deviceId ? saved.current.label : undefined;
			remember(deviceId, knownLabel);
			write(deviceId, knownLabel);
			void (async () => {
				const label = await readMediaDeviceLabel(kind, deviceId);
				// A newer selection has already been saved, or there is nothing to add.
				if (generation.current !== selection || !label || label === knownLabel) return;
				remember(deviceId, label);
				write(deviceId, label);
			})();
		},
		[kind, write, remember],
	);

	return { save, remember };
}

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

	const writeMicrophoneDevice = useCallback(
		(deviceId: string | undefined, microphoneDeviceLabel: string | undefined) => {
			void window.electronAPI.setRecordingPreferences({
				microphoneDeviceId: deviceId,
				microphoneDeviceLabel,
			});
		},
		[],
	);
	const { save: saveMicrophoneDevice, remember: rememberMicrophoneDevice } = useSavedDeviceWriter(
		"audioinput",
		writeMicrophoneDevice,
	);

	const writeWebcamDevice = useCallback(
		(deviceId: string | undefined, webcamDeviceLabel: string | undefined) => {
			void window.electronAPI.setRecordingPreferences({
				webcamDeviceId: deviceId,
				webcamDeviceLabel,
			});
		},
		[],
	);
	const { save: saveWebcamDevice, remember: rememberWebcamDevice } = useSavedDeviceWriter(
		"videoinput",
		writeWebcamDevice,
	);

	useEffect(() => {
		if (recordingPrefsLoaded.current) return;
		recordingPrefsLoaded.current = true;

		void (async () => {
			const result = await window.electronAPI.getRecordingPreferences();
			if (!result.success) return;
			// Resolve both saved selections before publishing any of this state, so a
			// device is never enabled while its own ID is still unresolved.
			const microphone =
				!edited.current.microphoneDeviceId && result.microphoneDeviceId
					? resolveSavedMediaDevice(
							{
								deviceId: result.microphoneDeviceId,
								label: result.microphoneDeviceLabel,
							},
							await listMediaDevices("audioinput"),
						)
					: undefined;
			const webcam =
				!edited.current.webcamDeviceId && result.webcamDeviceId
					? resolveSavedMediaDevice(
							{ deviceId: result.webcamDeviceId, label: result.webcamDeviceLabel },
							await listMediaDevices("videoinput"),
						)
					: undefined;
			if (!edited.current.microphoneEnabled)
				setMicrophoneEnabledState(result.microphoneEnabled);
			if (microphone && !edited.current.microphoneDeviceId) {
				const label = microphone.deviceId ? result.microphoneDeviceLabel : undefined;
				setMicrophoneDeviceId(microphone.deviceId);
				rememberMicrophoneDevice(microphone.deviceId, label);
				// The label still describes this device, so it is rewritten with the
				// new ID rather than left behind for whatever is selected next.
				if (microphone.changed) writeMicrophoneDevice(microphone.deviceId, label);
			}
			if (!edited.current.systemAudioEnabled)
				setSystemAudioEnabled(result.systemAudioEnabled);
			if (!edited.current.webcamEnabled) setWebcamEnabled(result.webcamEnabled);
			if (webcam && !edited.current.webcamDeviceId) {
				const label = webcam.deviceId ? result.webcamDeviceLabel : undefined;
				setWebcamDeviceId(webcam.deviceId);
				rememberWebcamDevice(webcam.deviceId, label);
				if (webcam.changed) writeWebcamDevice(webcam.deviceId, label);
			}
		})();
	}, [rememberMicrophoneDevice, rememberWebcamDevice, writeMicrophoneDevice, writeWebcamDevice]);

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

	const persistMicrophoneDeviceId = useCallback(
		(deviceId: string | undefined) => {
			edited.current.microphoneDeviceId = true;
			setMicrophoneDeviceId(deviceId);
			saveMicrophoneDevice(deviceId);
		},
		[saveMicrophoneDevice],
	);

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

	const persistWebcamDeviceId = useCallback(
		(deviceId: string | undefined) => {
			edited.current.webcamDeviceId = true;
			setWebcamDeviceId(deviceId);
			saveWebcamDevice(deviceId);
		},
		[saveWebcamDevice],
	);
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
