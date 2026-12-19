import { Button, Card } from "@heroui/react";
import { CheckCircle, Desktop } from "@phosphor-icons/react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { useBilling } from "./BillingProvider";

export function DesktopLicenseCard() {
	const { desktopLicense, manageDevices } = useBilling();
	const { locale } = useI18n();
	const t = useScopedT("billing");
	const result = desktopLicense?.result;
	if (
		!desktopLicense ||
		!result ||
		result.state === "unconfigured" ||
		(result.state === "inactive" && !result.error)
	)
		return null;
	const { busy, run } = desktopLicense;
	function updates(seconds: number) {
		return t("keyUpdates", "Updates before {{date}}", {
			date: new Date(seconds * 1000).toLocaleString(locale, {
				dateStyle: "long",
				timeStyle: "long",
				timeZone: "UTC",
			}),
		});
	}
	return (
		<Card className="w-full gap-3 rounded-lg border border-separator p-4 shadow-none">
			<Card.Header>
				<Card.Title className="flex items-center gap-2">
					<Desktop size={20} />
					{t("desktopLicense", "Desktop license")}
				</Card.Title>
			</Card.Header>
			<Card.Content className="gap-2 text-xs text-muted">
				{"installation" in result && (
					<>
						<p
							role="status"
							className="flex items-center gap-1 text-sm text-foreground"
						>
							{result.state === "active" && (
								<CheckCircle weight="fill" className="text-success" size={17} />
							)}
							{result.state === "active"
								? t("keyActive", "Active on this device")
								: t("keyUncovered", "This version is outside your license.")}{" "}
							· {result.installation}
						</p>
						<p>{updates(result.updatesBefore)}</p>
					</>
				)}
				{result.transfers && result.transfers.length > 0 && (
					<>
						<p>
							{t(
								"transferNotice",
								"Transferring moves a license from another computer to this one.",
							)}
						</p>
						{result.transfers.map(({ id, device, platform, updatesBefore }) => (
							<div
								className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-default/50 p-3"
								key={id}
							>
								<div>
									<strong className="text-sm text-foreground">
										{platform && platform + " · "}
										{device}
									</strong>
									<p>{updates(updatesBefore)}</p>
								</div>
								<Button
									size="sm"
									variant="primary"
									isDisabled={busy}
									onPress={() => void run("transfer", id)}
								>
									{t("transferHere", "Transfer to this device")}
								</Button>
							</div>
						))}
					</>
				)}
				{result.error && (
					<p role="alert">
						{result.error === "storage"
							? t("keyStorage", "Couldn’t save the license status on this device.")
							: result.error === "stale"
								? t("keyStale", "That license is no longer available for transfer.")
								: t("keyOffline", "Couldn’t reach the license service.")}
					</p>
				)}
				{result.error && (
					<Button
						size="sm"
						variant="ghost"
						className="self-start"
						isDisabled={busy}
						onPress={() => void run("sync")}
					>
						{t("keyRestore", "Restore purchase")}
					</Button>
				)}
				{result.state !== "inactive" && manageDevices && (
					<Button
						size="sm"
						variant="secondary"
						className="self-start"
						onPress={manageDevices}
					>
						{t("manageDevices", "Manage devices")}
					</Button>
				)}
			</Card.Content>
		</Card>
	);
}
