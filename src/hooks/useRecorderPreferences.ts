import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { saveWebcamBlurPreference } from "@/components/webcam/webcamBlurPreference";
import { translate } from "@/i18n/runtime";
import { loadAppSetting } from "@/lib/appSettings";
import { hasSkippedOnboardingSignIn } from "@/lib/auth/onboardingSignIn";
import { hasRecordlySession } from "@/lib/auth/recordlyAuth";
import {
	hasRequiredRecordingPermissions,
	requestMissingRecordingPermissions,
} from "@/lib/recordingPermissions";
import {
	DEFAULT_WEBCAM_BACKGROUND_BLUR,
	normalizeWebcamBackgroundBlurSettings,
	type WebcamBackgroundBlurSettings,
} from "@/lib/webcamBackgroundBlur";
import { hasCompletedOnboarding } from "@/shared/onboarding";
import {
	type BrowserMicrophoneProfile,
	DEFAULT_BROWSER_MICROPHONE_PROFILE,
	normalizeBrowserMicrophoneProfile,
} from "./recordingMicrophoneFallback";
export function useRecorderPreferences() {
	const [isMacOS, setIsMacOS] = useState(false);

	const [microphoneEnabled, setMicrophoneEnabledState] = useState(false);

	const [microphoneDeviceId, setMicrophoneDeviceId] = useState<string | undefined>(undefined);

	const [systemAudioEnabled, setSystemAudioEnabled] = useState(false);

	const [webcamEnabled, setWebcamEnabled] = useState(false);

	const [webcamBackgroundBlur, setWebcamBackgroundBlur] = useState<WebcamBackgroundBlurSettings>(
		DEFAULT_WEBCAM_BACKGROUND_BLUR,
	);
	const latestBlur = useRef(webcamBackgroundBlur);
	// Initial hydration is a fallback until a manual edit or a successful refresh.
	const blurRevision = useRef(0);
	const blurRequest = useRef(0);
	const hasUnsavedBlur = useRef(false);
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
					setMicrophoneDeviceId(result.microphoneDeviceId);
				}
				if (!edited.current.systemAudioEnabled)
					setSystemAudioEnabled(result.systemAudioEnabled);
				if (!edited.current.webcamEnabled) setWebcamEnabled(result.webcamEnabled);
				if (blurRevision.current === 0) {
					latestBlur.current = normalizeWebcamBackgroundBlurSettings(
						result.webcamBackgroundBlur,
					);
					setWebcamBackgroundBlur(latestBlur.current);
				}
				if (!edited.current.webcamDeviceId && result.webcamDeviceId) {
					setWebcamDeviceId(result.webcamDeviceId);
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
		void window.electronAPI.setRecordingPreferences({ microphoneDeviceId: deviceId });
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

	// The HUD can outlive the editor. Read its last saved change for each take,
	// without overwriting a newer manual choice made during the IPC call.
	const refreshWebcamBackgroundBlur = useCallback(async (signal?: AbortSignal) => {
		if (hasUnsavedBlur.current) return latestBlur.current;
		const request = ++blurRequest.current;
		const revision = blurRevision.current;
		try {
			const result = await window.electronAPI.getRecordingPreferences();
			if (
				result.success &&
				!signal?.aborted &&
				blurRequest.current === request &&
				blurRevision.current === revision
			) {
				blurRevision.current += 1;
				latestBlur.current = normalizeWebcamBackgroundBlurSettings(
					result.webcamBackgroundBlur,
				);
				setWebcamBackgroundBlur(latestBlur.current);
			}
		} catch (error) {
			console.warn("Could not refresh webcam blur preferences", error);
		}
		return latestBlur.current;
	}, []);
	const persistWebcamBackgroundBlur = useCallback(
		async (settings: WebcamBackgroundBlurSettings, phase: "preview" | "commit" = "commit") => {
			blurRevision.current += 1;
			const value = normalizeWebcamBackgroundBlurSettings(settings);
			latestBlur.current = value;
			setWebcamBackgroundBlur(value);
			hasUnsavedBlur.current = true;
			if (phase === "preview") return;
			await saveWebcamBlurPreference(
				value,
				() => latestBlur.current === value && hasUnsavedBlur.current,
				() => {
					hasUnsavedBlur.current = false;
				},
			);
		},
		[],
	);
	const persistWebcamDeviceId = useCallback((deviceId: string | undefined) => {
		edited.current.webcamDeviceId = true;
		setWebcamDeviceId(deviceId);
		void window.electronAPI.setRecordingPreferences({ webcamDeviceId: deviceId });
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
		webcamBackgroundBlur,
		refreshWebcamBackgroundBlur,
		persistWebcamBackgroundBlur,
		persistWebcamDeviceId,
	};
}

// The HUD can remain visible without gaining focus while the editor saves.
// Keep the current take's preview fixed and catch up when the HUD becomes idle.
export function useLaunchBlurSync(
	busy: boolean,
	refresh: (signal?: AbortSignal) => Promise<WebcamBackgroundBlurSettings>,
) {
	const deferred = useRef(false);
	useEffect(() => {
		let pending: AbortController | undefined;
		const update = async () => {
			deferred.current = true;
			if (busy) return;
			pending?.abort();
			const request = new AbortController();
			pending = request;
			await refresh(request.signal);
			if (!request.signal.aborted) deferred.current = false;
		};
		const unsubscribe = window.electronAPI?.onWebcamBlurPreferenceChanged?.(update);
		if (!busy && deferred.current) void update();
		return () => {
			pending?.abort();
			unsubscribe?.();
		};
	}, [busy, refresh]);
}
