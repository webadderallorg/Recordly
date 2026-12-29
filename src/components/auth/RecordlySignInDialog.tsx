import { Alert, Button, Description, Modal } from "@heroui/react";
import { ArrowLeft, X } from "@phosphor-icons/react";
import type { User } from "@supabase/supabase-js";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { LegalLinks } from "@/components/billing/LegalLinks";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { Check, Copy, SignOut } from "@/components/ui/icons";
import { RecordlyDemoVideo } from "@/components/ui/RecordlyDemoVideo";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { diskFullErrorCode } from "@/hooks/recordingError";
import { captureAuthFailure, recordAuthEvent, type SignInAction } from "@/lib/auth/authDiagnostics";
import {
	getEnabledSignInProviders,
	type RecordlyOAuthProvider,
	SignInBrowserError,
	sendSignInCode,
	signInWithEmail,
	signInWithSocial,
	signOutRecordly,
	verifySignInCode,
} from "@/lib/auth/recordlyAuth";
import { SAVED_SIGN_IN_LOCKED, SESSION_SAVE_FAILED } from "@/lib/auth/savedSignIn";
import { copyTextToClipboard } from "@/lib/clipboard";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { uiEntrance } from "@/lib/uiSpring";
import { isMac } from "@/utils/platformUtils";
import {
	OnboardingBody,
	OnboardingFooter,
	OnboardingHeader,
	OnboardingHeroTitle,
	OnboardingLayout,
	OnboardingPrimaryAction,
	type OnboardingStage,
} from "./OnboardingLayout";
import { OnboardingPermissions } from "./OnboardingPermissions";
import { useOnboardingSoundtrack } from "./OnboardingSoundtrack";
import { RecordlySignInFields, SIGN_IN_PROVIDER_CHECK_TIMEOUT_MS } from "./RecordlySignInFields";

const MotionDialog = motion.create(Modal.Dialog);
const pageIndex: Record<OnboardingStage, number> = { account: 0, permissions: 1 };

export type SignInReason = "account" | "share" | "reauthenticate";

type Props = {
	variant?: "compact" | "wide";
	onboarding?: boolean;
	preview?: boolean;
	startWithPermissions?: boolean;
	signInSkipped?: boolean;
	onContinueAsGuest?: () => boolean;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	reason?: SignInReason;
	authenticationVersion?: number;
	user: User | null;
	configured: boolean;
	callbackError?: string;
	onAuthenticated: () => void;
	finishDisabled?: boolean;
	onWindowClose?: () => void;
	onUnlockSavedSignIn?: () => void;
};

function friendlyAuthError(
	error: unknown,
	action: string,
	t: ReturnType<typeof useI18n>["t"],
	ot: ReturnType<typeof useScopedT>,
): string {
	const message = error instanceof Error ? error.message : String(error);
	if (diskFullErrorCode(message)) return t("notifications.diskFull");
	if (
		(error as { code?: string } | null)?.code === "secure_storage_unavailable" ||
		message.includes("code: secure_storage_unavailable")
	)
		return ot("secureStorageUnavailable");
	if (message.includes(SESSION_SAVE_FAILED)) return ot("sessionSaveFailed");
	if (message.includes(SAVED_SIGN_IN_LOCKED)) return ot("unlockSavedSignInHelp");
	if (action === "verify") return ot("invalidCode");
	if (/unsupported provider|provider is not enabled/i.test(message)) {
		if (action === "google") {
			return t("editor.cloud.googleUnavailable");
		}
		if (action === "azure")
			return ot("providerUnavailable", undefined, { provider: "Microsoft" });
		if (action === "apple") return ot("providerUnavailable", undefined, { provider: "Apple" });
		return t("editor.cloud.providerUnavailable");
	}
	return ot("signInFailed");
}

export function RecordlySignInDialog({
	variant = "compact",
	onboarding = false,
	preview = false,
	startWithPermissions = false,
	signInSkipped = false,
	onContinueAsGuest,
	open,
	onOpenChange,
	user: signedInUser,
	reason = "account",
	authenticationVersion = 0,
	configured,
	callbackError,
	onAuthenticated,
	finishDisabled = false,
	onWindowClose,
	onUnlockSavedSignIn,
}: Props) {
	const { t } = useI18n();
	const ot = useScopedT("onboarding");
	const standalone = Boolean(onWindowClose);
	const soundtrack = useOnboardingSoundtrack(onboarding, open, standalone);
	const finishOnboarding = () => {
		// The HUD can start recording before the inline dialog unmounts. Only a
		// standalone window can have its fade interrupted by the main process.
		if (!standalone) soundtrack.stopImmediately();
		onAuthenticated();
	};
	const [tourSignIn, setTourSignIn] = useState<{
		returnTo: "permissions";
		authenticationVersion: number;
	}>();
	// A cached user or background refresh must not dismiss a requested sign-in.
	// Only a completed interactive sign-in can finish reauthentication.
	const reauthenticating = reason === "reauthenticate";
	const user = reauthenticating ? null : signedInUser;
	const [directSignInComplete, setDirectSignInComplete] = useState(false);
	const openedAuthenticationVersion = useRef<number | undefined>(undefined);
	useEffect(() => {
		if (!open) {
			openedAuthenticationVersion.current = undefined;
			return;
		}
		openedAuthenticationVersion.current ??= authenticationVersion;
		if (
			reason === "reauthenticate" &&
			signedInUser &&
			(authenticationVersion > openedAuthenticationVersion.current || directSignInComplete)
		)
			onAuthenticated();
	}, [open, reason, signedInUser, authenticationVersion, directSignInComplete, onAuthenticated]);
	const awaitingSignIn = useRef(false);
	const wide = onboarding || variant === "wide";
	const [{ page, direction }, setPage] = useState<{ page: OnboardingStage; direction: number }>({
		page: "account",
		direction: 1,
	});
	const switchingAccount =
		tourSignIn?.returnTo === "permissions" ||
		(preview && onboarding && page === "account" && Boolean(user));
	const showSignInForm = !user || switchingAccount;
	const goTo = useCallback((next: OnboardingStage) => {
		setPage((current) =>
			current.page === next
				? current
				: { page: next, direction: pageIndex[next] > pageIndex[current.page] ? 1 : -1 },
		);
	}, []);
	const navigateTo = (next: OnboardingStage) => {
		if (next === "account" && stage !== "account" && onboarding && !preview && user) {
			setEmail("");
			setDirectSignInComplete(false);
			setTourSignIn({ returnTo: "permissions", authenticationVersion });
		} else if (next !== "account") setTourSignIn(undefined);
		goTo(next);
	};
	const [permissionsReady, setPermissionsReady] = useState(false);
	const requiresSignIn = onboarding && !preview && !user;
	const opened = useRef(false);
	// Only macOS grants capture permissions up front; Windows and Linux skip that page.
	// Start from the user agent so Windows and Linux never render the page, then confirm.
	const [needsPermissions, setNeedsPermissions] = useState(() =>
		/Macintosh|Mac OS X/i.test(navigator.userAgent),
	);
	useEffect(() => {
		let active = true;
		void isMac().then((mac) => {
			if (active) setNeedsPermissions(mac);
		});
		return () => {
			active = false;
		};
	}, []);
	const canViewPermissions = onboarding && Boolean(user || preview || signInSkipped);
	// Windows and Linux have no permissions page, so their tour ends on the account page.
	const stage: OnboardingStage =
		canViewPermissions && page === "permissions" && needsPermissions
			? "permissions"
			: "account";
	const permissions = stage === "permissions";
	const [email, setEmail] = useState("");
	const consent = { legalAccepted: true };

	const [busy, setBusy] = useState<string>();
	const [message, setMessage] = useState<string>();
	const [reportDiagnostic, setReportDiagnostic] = useState<string>();
	const [linkSent, setLinkSent] = useState(false);
	const [providers, setProviders] = useState<RecordlyOAuthProvider[]>([]);
	const [providersKnown, setProvidersKnown] = useState(false);
	const [browserSignIn, setBrowserSignIn] = useState<{
		url: string;
		openFailed: boolean;
		copyStatus?: "copied" | "failed";
	}>();
	const signInAttempt = useRef<symbol | null>(null);

	useEffect(() => {
		if (!open || !configured || !showSignInForm || onUnlockSavedSignIn) return;
		const controller = new AbortController();
		const timeout = window.setTimeout(
			() => controller.abort(),
			SIGN_IN_PROVIDER_CHECK_TIMEOUT_MS,
		);
		setProvidersKnown(false);
		setProviders([]);
		void getEnabledSignInProviders(controller.signal)
			.then((enabled) => {
				if (!controller.signal.aborted) {
					setProviders(enabled);
					setProvidersKnown(true);
				}
			})
			.catch((error) => {
				// Allow sign-in attempts when provider availability could not be checked.
				if (!controller.signal.aborted) captureAuthFailure("provider-discovery", error);
			})
			.finally(() => {
				window.clearTimeout(timeout);
			});
		return () => {
			window.clearTimeout(timeout);
			controller.abort();
		};
	}, [open, configured, showSignInForm, onUnlockSavedSignIn]);

	useEffect(() => {
		if (open && callbackError) {
			setBrowserSignIn(undefined);
			setMessage(friendlyAuthError(callbackError, "callback", t, ot));
			setReportDiagnostic(callbackError);
			setLinkSent(false);
		}
	}, [open, callbackError, t, ot]);

	useEffect(() => {
		if (!open) {
			signInAttempt.current = null;
			opened.current = false;
			goTo("account");
			setPermissionsReady(false);
			awaitingSignIn.current = false;
			setTourSignIn(undefined);
			setDirectSignInComplete(false);
			setBusy(undefined);
			setMessage(undefined);
			setReportDiagnostic(undefined);
			setLinkSent(false);
			setBrowserSignIn(undefined);
		}
	}, [open, goTo]);

	useEffect(() => {
		if (!open || opened.current) return;
		opened.current = true;
		if (onboarding && user && !preview) goTo("permissions");
	}, [open, onboarding, user, preview, goTo]);

	useEffect(() => {
		if (open && startWithPermissions && canViewPermissions) goTo("permissions");
	}, [open, startWithPermissions, canViewPermissions, goTo]);

	useEffect(() => {
		if (!open || reauthenticating) return;
		if (user && !onboarding) {
			onAuthenticated();
			return;
		}
		if (!user) awaitingSignIn.current = true;
		else if (awaitingSignIn.current) {
			awaitingSignIn.current = false;
			setMessage(undefined);
			setReportDiagnostic(undefined);
			if (onboarding) {
				if (!preview) goTo("permissions");
			} else onAuthenticated();
		}
	}, [open, user, onAuthenticated, onboarding, preview, goTo, reauthenticating]);

	useEffect(() => {
		if (
			!open ||
			!tourSignIn ||
			!signedInUser ||
			(!directSignInComplete && authenticationVersion <= tourSignIn.authenticationVersion)
		)
			return;
		awaitingSignIn.current = false;
		setDirectSignInComplete(false);
		setTourSignIn(undefined);
		setMessage(undefined);
		setReportDiagnostic(undefined);
		goTo(tourSignIn.returnTo);
	}, [open, tourSignIn, signedInUser, directSignInComplete, authenticationVersion, goTo]);

	const run = async <T,>(
		label: SignInAction,
		action: () => Promise<T>,
		onSuccess?: (result: T) => void,
	) => {
		const attempt = Symbol();
		signInAttempt.current = attempt;
		const operation = beginAppOperation(`auth.sign-in-${label}`);
		setBusy(label);
		setMessage(undefined);
		setReportDiagnostic(undefined);
		setLinkSent(false);
		setBrowserSignIn(undefined);
		recordAuthEvent(`sign-in-${label}`, "started");
		try {
			const result = await action();
			operation.finish("succeeded");
			recordAuthEvent(`sign-in-${label}`, "succeeded");
			if (signInAttempt.current === attempt) onSuccess?.(result);
			return true;
		} catch (error) {
			operation.finish("failed");
			const diagnostic = captureAuthFailure(`sign-in-${label}`, error);
			if (signInAttempt.current === attempt) {
				if (error instanceof SignInBrowserError) {
					setBrowserSignIn({ url: error.url, openFailed: true });
				} else {
					setReportDiagnostic(diagnostic);
					setMessage(friendlyAuthError(error, label, t, ot));
				}
			}
			return false;
		} finally {
			if (signInAttempt.current === attempt) setBusy(undefined);
		}
	};

	const copySignInLink = async (url: string) => {
		let copyStatus: "copied" | "failed" = "copied";
		try {
			await copyTextToClipboard(url);
		} catch {
			copyStatus = "failed";
		}
		setBrowserSignIn((current) =>
			current?.url === url ? { ...current, copyStatus } : current,
		);
	};
	const browserWarning =
		browserSignIn?.copyStatus === "failed" ||
		(browserSignIn?.copyStatus !== "copied" && browserSignIn?.openFailed);
	const browserMessage = browserSignIn?.copyStatus
		? browserSignIn.copyStatus === "copied"
			? "signInLinkCopied"
			: "signInLinkCopyFailed"
		: browserSignIn?.openFailed
			? "signInBrowserOpenFailed"
			: "signInBrowserPending";

	const reduceMotion = useReducedMotion();
	const transition = reduceMotion ? { duration: 0 } : uiEntrance;
	const reveal = {
		initial: { opacity: reduceMotion ? 1 : 0, y: reduceMotion ? 0 : 10 },
		animate: { opacity: 1, y: 0 },
		transition,
	};
	const carouselMotion = {
		enter: (direction: number) => ({
			opacity: reduceMotion ? 1 : 0,
			x: reduceMotion ? 0 : direction * 32,
		}),
		center: { opacity: 1, x: 0 },
		exit: (direction: number) => ({
			opacity: reduceMotion ? 1 : 0,
			x: reduceMotion ? 0 : direction * -32,
			transition: { ...transition, duration: reduceMotion ? 0 : 0.18 },
		}),
	};
	const disabled = Boolean(busy);
	const SignInBody = onboarding ? OnboardingBody : Fragment;
	const signInContent = (
		<motion.div
			layout={onboarding ? false : "position"}
			transition={transition}
			className={
				onboarding
					? "recordly-signin-content flex shrink-0 flex-col"
					: `recordly-signin-content recordly-signin-content-popup flex shrink-0 flex-col justify-center ${wide ? "md:order-1 md:min-w-0" : ""}`
			}
		>
			<SignInBody>
				<div
					className={
						onboarding
							? "recordly-signin-controls @container"
							: "recordly-signin-controls w-full max-w-[420px] self-center @container"
					}
				>
					<motion.div
						{...reveal}
						transition={{ ...transition, delay: reduceMotion ? 0 : 0.1 }}
					>
						{onboarding ? (
							<OnboardingHeader
								centered={preview || showSignInForm}
								title={
									!showSignInForm && !preview ? (
										ot("yourAccount")
									) : (
										<OnboardingHeroTitle text={ot("welcomeTitle")} />
									)
								}
								description={
									user && !showSignInForm
										? user.email || ot("signedIn")
										: undefined
								}
							/>
						) : (
							<Modal.Header className="recordly-signin-header items-center gap-2 p-0 text-center">
								<Modal.Heading className="heading-display">
									<OnboardingHeroTitle text={ot("signInTitle")} />
								</Modal.Heading>
							</Modal.Header>
						)}
					</motion.div>
					{onUnlockSavedSignIn ? (
						<div className="flex flex-col gap-3">
							<Alert status="warning" role="alert">
								<Alert.Indicator />
								<Alert.Content>
									<Alert.Title>{ot("unlockSavedSignIn")}</Alert.Title>
									<Alert.Description>
										{ot("unlockSavedSignInHelp")}
									</Alert.Description>
								</Alert.Content>
							</Alert>
							<Button className="w-full" onPress={onUnlockSavedSignIn}>
								{ot("restartToUnlockSignIn")}
							</Button>
						</div>
					) : !showSignInForm && onboarding ? null : !showSignInForm ? (
						<Button
							variant="secondary"
							className="w-full"
							isDisabled={disabled}
							onPress={() =>
								void run("signout", async () => {
									await signOutRecordly();
									onOpenChange(false);
								})
							}
						>
							<SignOut className="size-4" />
							{busy === "signout"
								? t("editor.cloud.signingOut")
								: t("editor.cloud.signOut")}
						</Button>
					) : (
						<>
							<RecordlySignInFields
								email={email}
								onEmailChange={(value) => {
									setEmail(value);
									setLinkSent(false);
									setMessage(undefined);
								}}
								onRequestCode={async (captchaToken) => {
									let resendDelay = 0;
									const ready = await run("code", async () => {
										resendDelay = await sendSignInCode(
											email.trim(),
											consent,
											captchaToken,
										);
									});
									return ready && { resendDelay };
								}}
								onVerifyCode={(targetEmail, code) =>
									run("verify", async () => {
										await verifySignInCode(targetEmail, code);
										setDirectSignInComplete(true);
									})
								}
								onPasswordSignIn={(password, captchaToken) =>
									run("password", async () => {
										await signInWithEmail(email.trim(), password, captchaToken);
										setDirectSignInComplete(true);
									})
								}
								onProvider={(provider) =>
									void run(
										provider,
										() =>
											signInWithSocial(provider, consent, {
												selectAccount: switchingAccount,
											}),
										(url) => setBrowserSignIn({ url, openFailed: false }),
									)
								}
								providers={providers}
								providersKnown={providersKnown}
								configured={configured}
								busy={busy}
								compact={onboarding}
								hoverHighlight={
									onboarding ? (
										<SlidingHighlight items="button.button--ghost" />
									) : undefined
								}
								revealCodeButtonOnEmailInteraction={!onboarding}
								assetBase={import.meta.env.BASE_URL}
								labels={{
									checkInbox: ot("checkInbox"),
									code: ot("code"),
									verifyCode: ot("verifyCode"),
									verifyingCode: ot("verifyingCode"),
									resendCode: ot("resendCode"),
									resendIn: ot("resendIn"),
									changeEmail: ot("changeEmail"),
									usePassword: ot("usePassword"),
									usePasswordLink: ot("usePasswordLink"),
									useCode: ot("useCode"),
									password: ot("password"),
									signingIn: ot("signingIn"),
									passwordHelp: ot("passwordHelp"),
									botChecking: ot("botChecking"),
									botFailed: ot("botFailed"),
									botRetry: ot("botRetry"),
									botTitle: ot("botTitle"),
									continueWith: (provider) =>
										ot("continueWith", undefined, { provider }),
									providerDisabled: (provider) =>
										ot("providerDisabled", undefined, { provider }),
									continueEmail: ot("continueEmail"),
									email: ot("email"),
									emailPlaceholder: ot("emailPlaceholder"),
									invalidEmail: t("editor.cloud.enterEmail"),
									sendingLink: ot("sendingLink"),
									sendLink: ot("sendLink"),
								}}
							/>
						</>
					)}
					{browserSignIn && showSignInForm && (
						<div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg border border-border px-3 py-2">
							<p
								role={browserWarning ? "alert" : "status"}
								className={`min-w-0 flex-1 basis-36 text-xs leading-relaxed ${
									browserWarning ? "text-warning" : "text-muted"
								}`}
							>
								{ot(browserMessage)}
							</p>
							<Button
								size="sm"
								variant="ghost"
								className="h-8 shrink-0 gap-1.5 px-2"
								onPress={() => void copySignInLink(browserSignIn.url)}
							>
								{browserSignIn.copyStatus === "copied" ? (
									<Check size={14} aria-hidden="true" />
								) : (
									<Copy size={14} aria-hidden="true" />
								)}
								{ot("copySignInLink")}
							</Button>
						</div>
					)}
					{message ? (
						<Alert
							role={linkSent ? "status" : "alert"}
							status={linkSent ? "success" : "danger"}
						>
							<Alert.Indicator />
							<Alert.Content>
								<Alert.Description>{message}</Alert.Description>
								{!linkSent && (
									<ErrorReportButton
										error={reportDiagnostic ?? message}
										context="sign-in"
									/>
								)}
							</Alert.Content>
						</Alert>
					) : null}
					{!configured && !user && (!(onboarding && preview) || reauthenticating) && (
						<Description role="status">{t("editor.cloud.unavailable")}</Description>
					)}
				</div>
				<LegalLinks consent />
			</SignInBody>
		</motion.div>
	);
	const dialog = (
		<Modal
			isOpen={open}
			onOpenChange={(value) => {
				if (value || !requiresSignIn) onOpenChange(value);
			}}
		>
			<Modal.Backdrop
				variant="blur"
				isDismissable={!requiresSignIn}
				isKeyboardDismissDisabled={requiresSignIn}
			>
				<Modal.Container
					size="cover"
					placement="center"
					className={onboarding ? "p-0" : "p-4 sm:p-8"}
				>
					<MotionDialog
						layout={!onboarding}
						transition={transition}
						aria-label={onboarding ? ot("welcomeLabel") : ot("signInLabel")}
						data-onboarding-state={
							onboarding ? (stage === "account" ? "login" : stage) : undefined
						}
						className={
							onboarding
								? "relative h-full min-h-0 w-full max-w-none gap-0 overflow-hidden rounded-none p-0"
								: `recordly-signin-dialog h-auto min-h-0 w-full max-h-[calc(100dvh-32px)] gap-0 p-2 ${wide ? "recordly-signin-dialog-wide max-w-[1120px] md:grid md:grid-cols-2 md:aspect-[28/19]" : "max-w-[600px]"}`
						}
					>
						{onboarding && onWindowClose && (
							<div
								aria-hidden="true"
								data-onboarding-window-drag
								className="onboarding-window-drag absolute left-0 right-12 top-0 z-30 h-8"
							/>
						)}
						{onboarding ? (
							<OnboardingLayout
								stage={stage}
								canViewPermissions={canViewPermissions}
								showPermissions={needsPermissions}
								footer={
									<OnboardingFooter>
										<div
											className="flex min-w-0 flex-wrap items-center gap-1"
											data-onboarding-preview-actions={
												import.meta.env.DEV && preview ? "true" : undefined
											}
										>
											<Button
												variant="ghost"
												className={
													stage === "account" ? "invisible" : undefined
												}
												aria-hidden={stage === "account" || undefined}
												isDisabled={stage === "account"}
												aria-label={ot("backToAccount")}
												onPress={() => navigateTo("account")}
											>
												<ArrowLeft size={16} /> {ot("back")}
											</Button>
											{import.meta.env.DEV && preview && (
												<Button variant="ghost" onPress={finishOnboarding}>
													{ot("skipOnboarding", "Skip onboarding")}
												</Button>
											)}
										</div>
										{!permissions && !user && onContinueAsGuest ? (
											<Button
												variant="ghost"
												className="text-muted"
												isDisabled={disabled || finishDisabled}
												onPress={() => {
													setReportDiagnostic(undefined);
													if (!onContinueAsGuest()) {
														setMessage(
															t("notifications.unexpectedError"),
														);
														return;
													}
													setMessage(undefined);
													if (needsPermissions) navigateTo("permissions");
													else finishOnboarding();
												}}
											>
												{ot("continueAsGuest")}
											</Button>
										) : (
											<OnboardingPrimaryAction
												isDisabled={
													permissions || !needsPermissions
														? (permissions && !permissionsReady) ||
															finishDisabled ||
															disabled
														: disabled
												}
												onPress={() => {
													if (permissions || !needsPermissions) {
														if (
															(!permissions || permissionsReady) &&
															!finishDisabled
														)
															finishOnboarding();
													} else navigateTo("permissions");
												}}
											>
												{permissions || !needsPermissions
													? ot("startRecording")
													: ot("next", "Next")}
											</OnboardingPrimaryAction>
										)}
									</OnboardingFooter>
								}
								onStageChange={navigateTo}
							>
								<AnimatePresence
									initial={false}
									mode="popLayout"
									custom={direction}
								>
									<motion.div
										key={stage}
										custom={direction}
										variants={carouselMotion}
										initial="enter"
										animate="center"
										exit="exit"
										transition={transition}
										className={`col-start-1 row-start-1 flex min-h-0 flex-col ${stage !== "account" ? "h-full" : ""}`}
									>
										{permissions ? (
											<OnboardingPermissions
												showFooter={false}
												onReadyChange={setPermissionsReady}
												preview={preview}
											/>
										) : (
											signInContent
										)}
									</motion.div>
								</AnimatePresence>
							</OnboardingLayout>
						) : (
							<>
								<div
									className={`recordly-signin-artwork relative overflow-hidden rounded-2xl ${wide ? "md:order-2 md:h-full md:min-h-0" : "recordly-signin-artwork-compact"}`}
								>
									<RecordlyDemoVideo className="absolute inset-0" />
								</div>
								{signInContent}
							</>
						)}
						{onWindowClose ? (
							<Button
								isIconOnly
								variant="ghost"
								aria-label={ot("closeWindow")}
								onPress={onWindowClose}
								className="onboarding-window-close absolute end-2 top-2 z-40 size-8 min-w-0 rounded-full bg-background/80"
							>
								<X size={16} aria-hidden="true" />
							</Button>
						) : (
							!requiresSignIn && (
								<Modal.CloseTrigger
									aria-label={t("common.actions.close")}
									className={
										onboarding
											? "end-2 top-2 z-40 size-8 min-w-0 rounded-full bg-background/80"
											: "z-20"
									}
								/>
							)
						)}
						{soundtrack.control}
					</MotionDialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
	return (
		<>
			{/* Keep the audio mounted while the closed modal fades it out. */}
			{onboarding && soundtrack.audio}
			{dialog}
		</>
	);
}
