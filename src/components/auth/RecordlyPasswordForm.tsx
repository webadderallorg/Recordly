import { Button, Input, Label, TextField } from "@heroui/react";
import { useState } from "react";

export type PasswordFormLabels = {
	passwordHeading: string;
	passwordDescription: string;
	newPassword: string;
	confirmPassword: string;
	savePassword: string;
	passwordSaved: string;
	passwordMinimum: string;
	passwordMismatch: string;
	savingPassword: string;
	failure: string;
};

/** Optional credentials after sign-in; passwords never enter persistent client state. */
export function RecordlyPasswordForm({
	labels,
	onSave,
}: {
	labels: PasswordFormLabels;
	onSave: (password: string) => Promise<void>;
}) {
	const [password, setPassword] = useState("");
	const [confirmation, setConfirmation] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [saved, setSaved] = useState(false);
	return (
		<form
			aria-label={labels.passwordHeading}
			className="account-settings-password-form"
			onSubmit={async (event) => {
				event.preventDefault();
				if (pending) return;
				setError("");
				setSaved(false);
				if (password.length < 12) {
					setError(labels.passwordMinimum);
					return;
				}
				if (password !== confirmation) {
					setError(labels.passwordMismatch);
					return;
				}
				setPending(true);
				try {
					await onSave(password);
					setPassword("");
					setConfirmation("");
					setSaved(true);
				} catch {
					setError(labels.failure);
				} finally {
					setPending(false);
				}
			}}
		>
			<h3>{labels.passwordHeading}</h3>
			<div className="settings-group">
				<TextField
					name="newPassword"
					value={password}
					onChange={(value) => {
						setPassword(value);
						setSaved(false);
						setError("");
					}}
					isRequired
					isDisabled={pending}
					className="account-field-row"
				>
					<Label>{labels.newPassword}</Label>
					<Input
						variant="secondary"
						type="password"
						autoComplete="new-password"
						minLength={12}
					/>
				</TextField>
				<TextField
					name="confirmPassword"
					value={confirmation}
					onChange={(value) => {
						setConfirmation(value);
						setSaved(false);
						setError("");
					}}
					isRequired
					isDisabled={pending}
					className="account-field-row"
				>
					<Label>{labels.confirmPassword}</Label>
					<Input
						variant="secondary"
						type="password"
						autoComplete="new-password"
						minLength={12}
					/>
				</TextField>
			</div>
			<div className="account-settings-actions">
				<p>
					{labels.passwordDescription} {labels.passwordMinimum}
				</p>
				<Button
					type="submit"
					variant="secondary"
					size="sm"
					isDisabled={pending || password.length < 12 || !confirmation}
				>
					{pending ? labels.savingPassword : labels.savePassword}
				</Button>
			</div>
			{error && (
				<p role="alert" className="account-settings-feedback text-danger">
					{error}
				</p>
			)}
			{saved && (
				<p role="status" className="account-settings-feedback text-success">
					{labels.passwordSaved}
				</p>
			)}
		</form>
	);
}
