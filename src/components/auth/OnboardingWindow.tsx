import { useCallback, useEffect, useRef, useState } from "react";
import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { LOCAL_MODE } from "@/lib/localMode";
import { hasRequiredRecordingPermissions } from "@/lib/recordingPermissions";
import { OnboardingController } from "./OnboardingController";
import { RecordingPermissionsDialog } from "./RecordingPermissionsDialog";
import { useRecordlyAuth } from "./useRecordlyAuth";

function useFinishStartup(isCallbackPending: () => boolean) {
	const finishing = useRef(false);
	return useCallback(async () => {
		if (finishing.current || isCallbackPending()) return false;
		finishing.current = true;
		const pendingKey = "recordly.onboarding.permissionsRequested";
		const permissionsRequested = loadAppSetting<boolean>(pendingKey) === true;
		if (permissionsRequested) saveAppSetting(pendingKey, false);
		try {
			if (await window.electronAPI.resolveStartupOnboarding("continue")) return true;
		} catch (error) {
			console.error("[onboarding] Could not open the recording HUD.", error);
		}
		if (permissionsRequested) saveAppSetting(pendingKey, true);
		finishing.current = false;
		return false;
	}, [isCallbackPending]);
}

function AccountOnboarding({ startup, withIntro }: { startup: boolean; withIntro: boolean }) {
	const auth = useRecordlyAuth();
	const [showOnboarding, setShowOnboarding] = useState(!startup || withIntro);
	const finishStartup = useFinishStartup(auth.isCallbackPending);

	useEffect(() => {
		if (!showOnboarding && !auth.loading && !auth.callbackActivity.pending)
			setShowOnboarding(true);
	}, [showOnboarding, auth.loading, auth.callbackActivity.pending]);

	useEffect(() => {
		if (startup && !withIntro && showOnboarding)
			void window.electronAPI.resolveStartupOnboarding("show");
	}, [startup, withIntro, showOnboarding]);

	if (!showOnboarding) return null;
	return (
		<OnboardingController
			requestNonce={0}
			ready={!auth.loading}
			user={auth.user}
			configured={auth.configured}
			callbackError={auth.callbackError}
			authenticationVersion={auth.callbackVersion}
			authCallbackPending={auth.callbackActivity.pending}
			finishStartup={startup ? finishStartup : undefined}
			onUnlockSavedSignIn={
				!import.meta.env.DEV && auth.savedSignInLocked
					? () => void window.electronAPI.resolveStartupOnboarding("restart")
					: undefined
			}
			standalone
		/>
	);
}

function StartupPermissions() {
	const { callbackActivity, isCallbackPending } = useRecordlyAuth();
	const finishStartup = useFinishStartup(isCallbackPending);
	const [showPermissions, setShowPermissions] = useState(false);

	useEffect(() => {
		if (showPermissions || callbackActivity.pending) return;
		let cancelled = false;
		void hasRequiredRecordingPermissions()
			.catch(() => false)
			.then(async (granted) => {
				if (cancelled || isCallbackPending()) return;
				if (granted && (await finishStartup())) return;
				if (!cancelled && !isCallbackPending()) setShowPermissions(true);
			});
		return () => {
			cancelled = true;
		};
	}, [showPermissions, callbackActivity, finishStartup, isCallbackPending]);

	useEffect(() => {
		if (showPermissions) void window.electronAPI.resolveStartupOnboarding("show");
	}, [showPermissions]);

	if (!showPermissions) return null;
	return (
		<RecordingPermissionsDialog
			open
			standalone
			persistRequest={false}
			finishDisabled={callbackActivity.pending}
			onClose={() => void window.electronAPI.closeOnboardingWindow()}
			onFinish={() => void finishStartup()}
		/>
	);
}

export default function OnboardingWindow() {
	const query = new URLSearchParams(window.location.search);
	const startup = query.get("startup") === "1";
	const permissionsOnly = query.get("permissionsOnly") === "1";
	const withIntro = query.get("welcomeSoundtrack") === "intro";
	const close = () => void window.electronAPI.closeOnboardingWindow();
	return (
		<div className="relative h-screen w-screen overflow-hidden bg-editor-bg text-foreground">
			{(LOCAL_MODE || permissionsOnly) && startup ? (
				<StartupPermissions />
			) : LOCAL_MODE || permissionsOnly ? (
				<RecordingPermissionsDialog
					open
					standalone
					persistRequest={false}
					onClose={close}
					onFinish={close}
				/>
			) : (
				<AccountOnboarding startup={startup} withIntro={withIntro} />
			)}
		</div>
	);
}
