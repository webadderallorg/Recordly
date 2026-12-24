import { Checkbox, Input, Label, TextField } from "@heroui/react";
import type { User } from "@supabase/supabase-js";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { AccountPlanCard } from "@/components/billing/AccountPlanCard";
import { useBilling } from "@/components/billing/BillingProvider";
import { CloudUsageCard } from "@/components/billing/CloudUsageCard";
import { DesktopLicenseCard } from "@/components/billing/DesktopLicenseCard";
import { PlusBadge } from "@/components/billing/PlusBadge";
import { ErrorReportButton } from "@/components/feedback/ErrorReportButton";
import { AccountAvatar, getAccountProfile } from "@/components/ui/account-avatar";
import { Button } from "@/components/ui/button";
import { Check } from "@/components/ui/icons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/contexts/I18nContext";
import {
	requestAccountEmailChange,
	signOutRecordly,
	updateAccountName,
	updateMarketingEmailPreference,
	updateRecordlyPassword,
} from "@/lib/auth/recordlyAuth";
import { MARKETING_CONSENT_LABEL, marketingEmailsEnabled } from "@/lib/auth/signupConsent";
import { RecordlyPasswordForm } from "./RecordlyPasswordForm";
import "./AccountSettings.css";

type AccountAction = "name" | "email" | "marketing" | "signout";
type ActionFeedback = { message?: string; error?: string; details?: string };

const providerNames: Record<string, string> = {
	google: "Google",
	azure: "Microsoft",
	github: "GitHub",
	apple: "Apple",
};

function profileName(user: User | null): string {
	const name = user?.user_metadata?.full_name ?? user?.user_metadata?.name;
	return typeof name === "string" ? name : "";
}

export function AccountSettings({
	user,
	layout = "page",
}: {
	user: User | null;
	layout?: "page" | "modal";
}) {
	const [section, setSection] = useState("profile");
	const { t } = useI18n();
	const { status } = useBilling();
	const [name, setName] = useState(() => profileName(user));
	const [email, setEmail] = useState(user?.email ?? "");
	const savedMarketingEmails = marketingEmailsEnabled(user);
	const [marketingEmails, setMarketingEmails] = useState(savedMarketingEmails);
	useEffect(() => setMarketingEmails(savedMarketingEmails), [savedMarketingEmails]);
	const [busy, setBusy] = useState<AccountAction>();
	const [feedback, setFeedback] = useState<Partial<Record<AccountAction, ActionFeedback>>>({});
	const submittedForm = useRef<HTMLFormElement | null>(null);
	useEffect(() => {
		if (busy || !submittedForm.current) return;
		const form = submittedForm.current;
		submittedForm.current = null;
		// Disabling a submit button can leave focus on the document body.
		if (document.activeElement === document.body)
			form.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
	}, [busy]);
	const savedName = profileName(user);
	useEffect(() => setName(savedName), [savedName]);
	useEffect(() => setEmail(user?.email ?? ""), [user?.email]);

	const run = async (action: AccountAction, work: () => Promise<string | void>) => {
		if (busy) return;
		setBusy(action);
		setFeedback((current) => ({ ...current, [action]: undefined }));
		try {
			const message = await work();
			if (message) setFeedback((current) => ({ ...current, [action]: { message } }));
		} catch (error) {
			setFeedback((current) => ({
				...current,
				[action]: {
					error: t(
						action === "signout" ? "support.signOutFailure" : "support.accountFailure",
					),
					details: error instanceof Error ? error.message : String(error),
				},
			}));
		} finally {
			setBusy(undefined);
		}
	};
	const submitName = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy) return;
		submittedForm.current = event.currentTarget;
		void run("name", async () => {
			await updateAccountName(name);
			return t("settings.account.profileSaved", "Profile saved.");
		});
	};
	const submitEmail = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy) return;
		submittedForm.current = event.currentTarget;
		void run("email", async () => {
			const updated = await requestAccountEmailChange(email);
			return updated.email?.toLowerCase() === email.trim().toLowerCase()
				? t("settings.account.emailUpdated", "Email address updated.")
				: t(
						"settings.account.confirmInboxes",
						"Check your current and new inboxes for confirmation instructions.",
					);
		});
	};

	const actionFeedback = (action: AccountAction) => {
		const result = feedback[action];
		if (!result) return null;
		return result.error ? (
			<div role="alert" className="account-settings-feedback text-danger">
				{result.error} <ErrorReportButton error={result.details ?? result.error} />
				{result.details && (
					<details>
						<summary>{t("support.diagnostics")}</summary>
						{result.details}
					</details>
				)}
			</div>
		) : (
			<p role="status" className="account-settings-feedback text-success">
				{result.message}
			</p>
		);
	};

	if (!user)
		return (
			<p className="text-sm text-muted">
				{t("settings.account.signIn", "Sign in to manage your account.")}
			</p>
		);
	const profile = getAccountProfile(user);
	const providers = [
		...new Set([
			...(user.identities?.map((identity) => identity.provider) ?? []),
			...(Array.isArray(user.app_metadata.providers) ? user.app_metadata.providers : []),
		]),
	].filter((provider): provider is string => typeof provider === "string");
	const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
	const profileSection = (
		<form
			onSubmit={submitName}
			className="account-settings-section account-settings-form"
			aria-label={t("settings.account.profileSettings", "Profile settings")}
		>
			<h3>{t("settings.account.profileHeading", "Profile")}</h3>
			<div className="settings-group">
				<TextField
					name="displayName"
					value={name}
					onChange={setName}
					isRequired
					isDisabled={Boolean(busy)}
					className="account-field-row"
				>
					<Label>{t("settings.account.displayName", "Display name")}</Label>
					<Input variant="secondary" maxLength={80} autoComplete="name" />
				</TextField>
			</div>
			<div className="account-settings-actions">
				<Button
					type="submit"
					variant="secondary"
					size="sm"
					disabled={Boolean(busy) || !name.trim() || name.trim() === profileName(user)}
				>
					{busy === "name"
						? t("settings.account.saving", "Saving…")
						: t("settings.account.saveProfile", "Save profile")}
				</Button>
			</div>
			{actionFeedback("name")}
		</form>
	);
	const emailSection = (
		<form
			onSubmit={submitEmail}
			className="account-settings-section account-settings-form"
			aria-label={t("settings.account.emailSettings", "Email settings")}
		>
			<h3>{t("settings.account.signInEmailHeading", "Sign-in email")}</h3>
			<div className="settings-group">
				<TextField
					name="email"
					type="email"
					value={email}
					onChange={setEmail}
					isRequired
					isDisabled={Boolean(busy)}
					className="account-field-row"
				>
					<Label>{t("settings.account.email", "Email address")}</Label>
					<Input variant="secondary" autoComplete="email" />
				</TextField>
			</div>
			{user.new_email && user.new_email !== user.email && (
				<p role="status" className="account-settings-pending break-words text-xs">
					{t(
						"settings.account.awaitingConfirmation",
						"Awaiting confirmation: {{email}}",
						{ email: user.new_email },
					)}
				</p>
			)}
			<div className="account-settings-actions">
				<p>
					{t(
						"settings.account.confirmEmail",
						"Confirm your new address by email before using it to sign in.",
					)}
				</p>
				<Button
					type="submit"
					variant="secondary"
					size="sm"
					disabled={
						Boolean(busy) ||
						!validEmail ||
						email.trim().toLowerCase() === user.email?.toLowerCase() ||
						email.trim() === user.new_email
					}
				>
					{busy === "email"
						? t("settings.account.sending", "Sending…")
						: t("settings.account.changeEmail", "Change email")}
				</Button>
			</div>
			{actionFeedback("email")}
		</form>
	);
	const passwordSection = (
		<section className="account-settings-section account-settings-password">
			<RecordlyPasswordForm
				onSave={updateRecordlyPassword}
				labels={{
					passwordHeading: t("settings.account.passwordHeading"),
					passwordDescription: t("settings.account.passwordDescription"),
					newPassword: t("settings.account.newPassword"),
					confirmPassword: t("settings.account.confirmPassword"),
					savePassword: t("settings.account.savePassword"),
					passwordSaved: t("settings.account.passwordSaved"),
					passwordMinimum: t("settings.account.passwordMinimum"),
					passwordMismatch: t("settings.account.passwordMismatch"),
					savingPassword: t("settings.account.savingPassword"),
					failure: t("support.accountFailure"),
				}}
			/>
		</section>
	);
	const preferencesSection = (
		<section
			className="account-settings-section"
			aria-label={t("settings.account.emailPreferences", "Email preferences")}
		>
			<h3>{t("settings.account.emailUpdates", "Email updates")}</h3>
			<div className="settings-group">
				<Checkbox
					className="account-check-row"
					variant="secondary"
					isSelected={marketingEmails}
					isDisabled={Boolean(busy)}
					onChange={(enabled) => {
						void run("marketing", async () => {
							await updateMarketingEmailPreference(enabled);
							setMarketingEmails(enabled);
							return t(
								"settings.account.emailPreferencesSaved",
								"Email preferences saved.",
							);
						});
					}}
				>
					<Checkbox.Content>
						<Checkbox.Control>
							<Checkbox.Indicator />
						</Checkbox.Control>
						<Label>
							{t("settings.account.marketingConsent", MARKETING_CONSENT_LABEL)}
						</Label>
					</Checkbox.Content>
				</Checkbox>
			</div>
			{actionFeedback("marketing")}
		</section>
	);
	const cloudSection = (
		<section
			className="account-settings-section account-settings-cloud"
			aria-label={t("billing.accountPlan", "Plan & billing")}
		>
			<DesktopLicenseCard key={user.id} />
			<AccountPlanCard />
			<CloudUsageCard showUpgrade={false} />
		</section>
	);
	const providersSection = (
		<section
			className="account-settings-section"
			aria-label={t("settings.account.signInMethods", "Sign-in methods")}
		>
			<h3>{t("settings.account.signInMethods", "Sign-in methods")}</h3>
			<ul
				className="settings-group account-provider-list"
				aria-label={t("settings.account.connectedMethods", "Connected sign-in methods")}
			>
				{providers.map((provider) => (
					<li key={provider}>
						{provider === "email"
							? t("settings.account.emailCode", "Email code")
							: (providerNames[provider] ?? provider)}
						<Check weight="bold" size={14} aria-hidden="true" />
					</li>
				))}
			</ul>
			<p className="account-settings-note">
				{t(
					"settings.account.signInMethodsDescription",
					"Methods connected to your account.",
				)}
			</p>
		</section>
	);
	const sessionsSection = (
		<section
			className="account-settings-section"
			aria-label={t("settings.account.sessionsHeading", "Account sessions")}
		>
			<h3>{t("settings.account.sessionsHeading", "Account sessions")}</h3>
			<div className="settings-group">
				<div className="account-button-row">
					<p>
						{t(
							"settings.account.signOutDescription",
							"Sign out of Recordly on all devices. Local projects stay on this computer.",
						)}
					</p>
					<Button
						variant="destructive-soft"
						size="sm"
						disabled={Boolean(busy)}
						onClick={() => void run("signout", () => signOutRecordly("global"))}
					>
						{busy === "signout"
							? t("editor.cloud.signingOut", "Signing out…")
							: t("settings.account.signOutAllDevices", "Sign out of all devices")}
					</Button>
				</div>
			</div>
			{actionFeedback("signout")}
		</section>
	);
	return (
		<div
			className={
				layout === "modal" ? "account-settings account-settings--modal" : "account-settings"
			}
		>
			<div className="account-settings-identity">
				<AccountAvatar user={user} className="account-settings-avatar" />
				<div className="account-settings-identity-copy">
					<div className="account-settings-identity-name">
						<p>{profile.name}</p>
						{status?.billing.plan === "pro" && <PlusBadge />}
					</div>
					<p className="account-settings-identity-email">{user.email}</p>
				</div>
			</div>
			{layout === "modal" ? (
				<Tabs
					value={section}
					onValueChange={setSection}
					variant="secondary"
					className="account-settings-tabs"
				>
					<TabsList aria-label={t("settings.account.settingsLabel", "Account settings")}>
						<TabsTrigger value="profile">
							{t("settings.account.profileHeading", "Profile")}
						</TabsTrigger>
						<TabsTrigger value="signin">
							{t("settings.account.signInMethods", "Sign-in methods")}
						</TabsTrigger>
						<TabsTrigger value="cloud">
							{t("billing.accountPlan", "Plan & billing")}
						</TabsTrigger>
					</TabsList>
					<TabsContent value={section} className="account-settings-tab-panel">
						<div
							hidden={section !== "profile"}
							className="account-settings-tab-content"
						>
							{profileSection}
							{preferencesSection}
						</div>
						<div hidden={section !== "signin"} className="account-settings-tab-content">
							{emailSection}
							{passwordSection}
							{providersSection}
							{sessionsSection}
						</div>
						<div hidden={section !== "cloud"} className="account-settings-tab-content">
							{cloudSection}
						</div>
					</TabsContent>
				</Tabs>
			) : (
				<>
					{profileSection}
					{emailSection}
					{passwordSection}
					{preferencesSection}
					{cloudSection}
					{providersSection}
					{sessionsSection}
				</>
			)}
		</div>
	);
}
