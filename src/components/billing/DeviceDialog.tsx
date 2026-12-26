import { Button, Modal } from "@heroui/react";
import {
	CaretDown,
	CheckCircle,
	Copy,
	Desktop,
	LinkSimple,
	Minus,
	Plus,
} from "@phosphor-icons/react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { MotionReveal } from "@/components/ui/MotionReveal";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { type CloudBillingResult, verifiedDesktopPrice } from "@/types/cloudBilling";
import type { DesktopDevices, DesktopPurchase, DeviceRequest } from "@/types/desktopDevices";
import { BillingLogo } from "./BillingLogo";
import { useBilling } from "./BillingProvider";
import { formatPrice } from "./formatBillingValues";
import { canBuyDesktop, desktopQuote, MAX_PREVIEW_LICENSES } from "./pricingOffer";

function Quantity({
	value,
	min,
	max,
	change,
	label,
	disabled = false,
}: {
	value: number;
	min: number;
	max: number;
	change: (n: number) => void;
	label: string;
	disabled?: boolean;
}) {
	const t = useScopedT("billing");
	return (
		<div
			role="group"
			aria-label={label}
			className="flex items-center gap-1 rounded-xl bg-default p-1"
		>
			<Button
				isIconOnly
				size="sm"
				variant="ghost"
				aria-label={t("decreaseQuantity", "Decrease {{label}}", { label })}
				isDisabled={disabled || value <= min}
				onPress={() => change(value - 1)}
			>
				<Minus size={15} />
			</Button>
			<output className="w-6 text-center text-sm font-semibold tabular-nums">{value}</output>
			<Button
				isIconOnly
				size="sm"
				variant="ghost"
				aria-label={t("increaseQuantity", "Increase {{label}}", { label })}
				isDisabled={disabled || value >= max}
				onPress={() => change(value + 1)}
			>
				<Plus size={15} />
			</Button>
		</div>
	);
}

export function DeviceDialog({
	purchase,
	request,
	close,
}: {
	purchase?: DesktopPurchase;
	request: (input: DeviceRequest) => Promise<CloudBillingResult>;
	close: () => void;
}) {
	const t = useScopedT("billing");
	const { locale } = useI18n();
	const { status, desktopLicense, officialRelease, busy, startBilling, error, catalog } =
		useBilling();
	const billing = status?.billing;
	const cents = verifiedDesktopPrice(billing);
	const ready =
		officialRelease &&
		cents &&
		canBuyDesktop(
			billing,
			desktopLicense?.result,
			billing?.desktopVariant ? cents : catalog?.licensePreviewUsdCents,
		);
	const [inventory, setInventory] = useState<DesktopDevices>();
	const [selection, setSelection] = useState(purchase);
	const [keep, setKeep] = useState(purchase?.remaining ?? 0);
	const [quantity, setQuantity] = useState(1);
	const [pending, setPending] = useState(false);
	const [failure, setFailure] = useState<"inventory" | "transfer" | null>(null);
	const [expanded, setExpanded] = useState<"links" | "purchase" | null>(null);
	const active = inventory?.installations.length ?? 0;
	const available = (inventory?.total ?? 0) - active;
	const links = inventory?.orders.reduce((sum, order) => sum + order.links.length, 0) ?? 0;
	const license = desktopLicense?.result;
	const currentDevice = license && "installation" in license ? license.installation : undefined;

	const initial =
		selection && selection === purchase && selection.remaining === selection.devices - 1;
	const mine = keep + (initial ? 1 : 0);
	const gifts = (selection?.remaining ?? 0) - keep;
	const confirmation =
		!initial && gifts > 0
			? t("keepCount", "Keep {{count}}", { count: mine })
			: gifts === 0
				? mine === 1
					? t("keepLicense", "Keep this license")
					: t("keepAll", "Keep all {{count}} licenses", { count: mine })
				: gifts === 1
					? t("confirmOneGift", "Keep {{mine}} and get 1 license link", { mine })
					: t("confirmSplit", "Keep {{mine}} and get {{gifts}} license links", {
							mine,
							gifts,
						});
	const purchaseLabel = t("buyMoreDevices", "Buy more devices");
	const buying = expanded === "purchase" && !selection;
	const title = buying
		? purchaseLabel
		: initial
			? t("licensesPurchased", "You bought {{count}} licenses", { count: selection.devices })
			: selection
				? t("claimDevices", "Keep for myself")
				: t("manageDevices", "Manage devices");
	useEffect(() => {
		if (selection || inventory || failure) return;
		let cancelled = false;
		request({ action: "devices" })
			.then(({ inventory }) => {
				if (!inventory) throw Error();
				if (!cancelled) setInventory(inventory);
			})
			.catch(() => {
				if (!cancelled) setFailure("inventory");
			});
		return () => {
			cancelled = true;
		};
	}, [selection, inventory, request, failure]);
	async function confirm() {
		if (!selection || pending) return;
		setPending(true);
		try {
			const result = await request({
				action: "allocate",
				order: selection.id,
				remaining: selection.remaining,
				keep,
			});
			if (!result.inventory) throw Error();
			setInventory(result.inventory);
			setExpanded(null);
			setSelection(undefined);
			void desktopLicense?.run("sync", undefined, false);
		} catch {
			setFailure("inventory");
		} finally {
			setPending(false);
		}
	}
	const accountLabel = t("yourAccount", "Your account");
	const giftLabel = t("licenseLinks", "License links");
	const disabled = pending || !!busy || !!desktopLicense?.busy;
	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open && !disabled) close();
			}}
		>
			<Modal.Backdrop variant="opaque" isDismissable={!disabled}>
				<Modal.Container size="sm" placement="center" scroll="inside">
					<Modal.Dialog
						aria-label={title}
						className="gap-2 p-6 max-sm:p-4 [@media(max-height:560px)]:gap-0"
					>
						{!disabled && (
							<Modal.CloseTrigger aria-label={t("closeDevices", "Close")} />
						)}
						<Modal.Header className="items-center gap-2 text-center [@media(max-height:560px)]:[&>img]:size-12">
							{!selection && <BillingLogo />}
							{initial && (
								<CheckCircle
									weight="fill"
									size={32}
									className="text-success [@media(max-height:560px)]:hidden"
								/>
							)}
							<Modal.Heading className="text-xl font-semibold max-sm:text-lg [@media(max-height:560px)]:px-5">
								{title}
							</Modal.Heading>
							{selection && (
								<p className="text-sm text-muted">
									{initial
										? t(
												"howAllocate",
												"Each license you keep permanently adds one device to your account. The first is already yours.",
											)
										: t(
												"allocateRemaining",
												"Each license you keep adds one device to your account.",
											)}
								</p>
							)}
							{!selection && inventory && (
								<p role="status" className="text-sm text-muted">
									{t("deviceUsage", "{{used}} of {{total}} devices active", {
										used: active,
										total: inventory.total,
									})}
								</p>
							)}
						</Modal.Header>
						<Modal.Body className="flex flex-col gap-3 [&>*]:shrink-0 [@media(max-height:560px)]:gap-1">
							{selection ? (
								<>
									<div className="divide-y divide-separator rounded-2xl border border-separator px-3 text-sm font-medium text-foreground">
										<div className="flex min-h-16 items-center justify-between gap-2">
											<span className="flex items-center gap-2">
												<Desktop
													aria-hidden
													size={18}
													className="shrink-0 text-muted"
												/>
												{accountLabel}
											</span>
											{initial ? (
												<output
													className="w-28 text-center font-semibold tabular-nums"
													aria-label={accountLabel}
												>
													{mine === 1
														? t("oneMoreDevice", "+1 device")
														: t("moreDevices", "+{{count}} devices", {
																count: mine,
															})}
												</output>
											) : (
												<Quantity
													label={accountLabel}
													disabled={disabled}
													min={0}
													max={selection.remaining}
													value={keep}
													change={setKeep}
												/>
											)}
										</div>
										<div className="flex min-h-16 items-center justify-between gap-2">
											<span className="flex items-center gap-2">
												<LinkSimple
													aria-hidden
													size={18}
													className="shrink-0 text-muted"
												/>
												{giftLabel}
											</span>
											{initial ? (
												<Quantity
													label={giftLabel}
													disabled={disabled}
													min={0}
													max={selection.remaining}
													value={gifts}
													change={(n) => setKeep(selection.remaining - n)}
												/>
											) : (
												<output
													className="w-28 text-center font-semibold tabular-nums"
													aria-label={giftLabel}
												>
													{gifts}
												</output>
											)}
										</div>
									</div>
									<p className="text-center text-xs leading-relaxed text-muted">
										{!initial
											? t(
													"existingGiftWarning",
													"Keeping a license permanently links it to your account and cancels its link.",
												)
											: t(
													"allocationHelp",
													"Only you receive the links. Redeem them on your other accounts or share them with someone you choose.",
												)}
									</p>
								</>
							) : inventory ? (
								<>
									<div>
										<MotionReveal open={buying}>
											<div className="rounded-2xl border border-separator p-3">
												<div className="flex items-center justify-between gap-2">
													<div>
														<p className="text-sm font-medium text-foreground">
															{t(
																"additionalDevices",
																"Additional devices",
															)}
														</p>
														<p className="text-xs text-muted">
															{t(
																"paymentCaption",
																"One-time payment",
															)}
														</p>
													</div>
													<Quantity
														label={t(
															"additionalDevices",
															"Additional devices",
														)}
														disabled={disabled}
														min={1}
														max={MAX_PREVIEW_LICENSES}
														value={quantity}
														change={setQuantity}
													/>
												</div>
											</div>
										</MotionReveal>
										<MotionReveal open={!buying}>
											<section className="divide-y divide-separator rounded-2xl border border-separator px-3">
												{inventory.installations.map(
													({ platform, device }) => {
														const transfer =
															desktopLicense?.result?.transfers?.find(
																(item) => item.device === device,
															);
														return (
															<div
																key={device}
																className="flex min-h-16 [@media(max-height:560px)]:min-h-12 flex-wrap items-center gap-2 py-2 text-sm text-foreground"
															>
																<Desktop
																	size={18}
																	className="text-muted"
																/>
																<span className="font-medium">
																	{platform ??
																		t("computer", "Computer")}
																</span>
																<span className="ml-auto text-xs text-muted">
																	{device === currentDevice
																		? t(
																				"currentDevice",
																				"This device",
																			)
																		: device}
																</span>
																{transfer && (
																	<Button
																		size="sm"
																		variant="secondary"
																		isDisabled={disabled}
																		onPress={async () => {
																			const result =
																				await desktopLicense?.run(
																					"transfer",
																					transfer.id,
																				);
																			if (
																				result?.state ===
																					"active" &&
																				!result.error
																			)
																				close();
																			else
																				setFailure(
																					"transfer",
																				);
																		}}
																	>
																		{t(
																			"transferHere",
																			"Transfer to this device",
																		)}
																	</Button>
																)}
															</div>
														);
													},
												)}
												{links > 0 && (
													<DeviceSection
														label={giftLabel}
														icon={<LinkSimple size={18} />}
														detail={t(
															"unclaimedCount",
															"{{count}} unclaimed",
															{
																count: links,
															},
														)}
														disabled={disabled}
														open={expanded === "links"}
														toggle={() =>
															setExpanded(
																expanded === "links"
																	? null
																	: "links",
															)
														}
													>
														<LicenseLinks
															orders={inventory.orders}
															onKeep={(order) => {
																setKeep(1);
																setSelection({
																	...order,
																	remaining: order.links.length,
																});
															}}
														/>
													</DeviceSection>
												)}
											</section>
											{available > 0 && (
												<MotionReveal open={expanded !== "links"}>
													<p className="pt-3 text-center text-xs leading-relaxed text-muted">
														{available === 1
															? t(
																	"activateOne",
																	"You can add 1 more device. Sign in on another computer to activate Recordly.",
																)
															: t(
																	"activateMore",
																	"You can add {{count}} more devices. Sign in on another computer to activate Recordly.",
																	{ count: available },
																)}
													</p>
												</MotionReveal>
											)}
										</MotionReveal>
									</div>
								</>
							) : (
								!failure && (
									<p role="status">{t("loadingDevices", "Loading devices…")}</p>
								)
							)}
							{failure && (
								<p role="alert" className="text-sm text-danger">
									{t(
										"devicesChanged",
										"Couldn’t verify your licenses. Refresh devices to see the latest status.",
									)}
								</p>
							)}
						</Modal.Body>
						{failure ? (
							<Button
								isDisabled={disabled}
								onPress={async () => {
									if (failure === "transfer") {
										const result = await desktopLicense?.run("sync");
										if (!result || result.error) return;
									}
									setInventory(undefined);
									setFailure(null);
									setSelection(undefined);
								}}
							>
								{t("refreshDevices", "Refresh devices")}
							</Button>
						) : selection ? (
							<Modal.Footer className="flex-col gap-1 [&>button]:w-full">
								<Button
									variant="primary"
									isPending={pending}
									isDisabled={disabled || (!initial && keep === 0)}
									onPress={() => void confirm()}
								>
									{confirmation}
								</Button>
								<Button variant="ghost" isDisabled={disabled} onPress={close}>
									{t("decideLater", "Decide later")}
								</Button>
							</Modal.Footer>
						) : inventory ? (
							<Modal.Footer className="flex-col gap-1 [&>button]:w-full">
								{buying ? (
									<>
										{ready && cents ? (
											<Button
												className="w-full"
												isPending={busy === "desktop"}
												isDisabled={disabled}
												onPress={() =>
													void startBilling(
														"desktop",
														undefined,
														quantity,
													)
												}
											>
												{t(
													"deviceCheckout",
													"Continue to checkout · {{price}}",
													{
														price: formatPrice(
															{
																currency: "usd",
																unitAmount: desktopQuote(
																	cents,
																	quantity,
																).totalCents,
															},
															locale,
														),
													},
												)}
											</Button>
										) : (
											<p className="text-xs text-muted">
												{t(
													"devicesUnavailable",
													"Desktop checkout is currently unavailable.",
												)}
											</p>
										)}
										{error && (
											<p role="alert" className="text-sm text-danger">
												{error}
											</p>
										)}
										<Button
											variant="ghost"
											isDisabled={disabled}
											onPress={() => setExpanded(null)}
										>
											{t("backDevices", "Back to devices")}
										</Button>
									</>
								) : (
									<>
										<Button
											variant="primary"
											isDisabled={disabled}
											onPress={() => setExpanded("purchase")}
										>
											{purchaseLabel}
										</Button>
										<Button
											variant="ghost"
											isDisabled={disabled}
											onPress={close}
										>
											{t("doneDevices", "Done")}
										</Button>
									</>
								)}
							</Modal.Footer>
						) : null}
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

function DeviceSection({
	label,
	icon,
	detail,
	disabled,
	open,
	toggle,
	children,
}: {
	label: string;
	icon: ReactNode;
	detail?: string;
	disabled: boolean;
	open: boolean;
	toggle: () => void;
	children: ReactNode;
}) {
	const panelId = useId();
	return (
		<section className="-mx-2 py-1.5 [@media(max-height:560px)]:py-1">
			<Button
				variant="ghost"
				className="h-13 w-full justify-start gap-2 rounded-xl px-2 focus-visible:bg-default [@media(max-height:560px)]:h-10"
				aria-expanded={open}
				aria-controls={panelId}
				isDisabled={disabled}
				onPress={toggle}
			>
				<span className="text-muted">{icon}</span>
				{label}
				<span className="ml-auto text-xs font-normal text-muted">{detail}</span>
				<CaretDown size={15} className="motion-caret text-muted" />
			</Button>
			<MotionReveal id={panelId} open={open}>
				<div className="pt-2">{children}</div>
			</MotionReveal>
		</section>
	);
}

function LicenseLinks({
	orders,
	onKeep,
}: {
	orders: DesktopDevices["orders"];
	onKeep: (order: DesktopDevices["orders"][number]) => void;
}) {
	const { locale } = useI18n();
	const t = useScopedT("billing");
	const [copied, setCopied] = useState("");
	const [copyFailed, setCopyFailed] = useState(false);
	function copyButton(link: string) {
		return (
			<Button
				size="sm"
				variant="secondary"
				onPress={async () => {
					try {
						await navigator.clipboard.writeText(link);
						setCopied(link);
						setCopyFailed(false);
					} catch {
						setCopyFailed(true);
					}
				}}
			>
				<Copy size={15} />
				{copied === link ? t("giftCopied", "Copied") : t("copyGift", "Copy link")}
			</Button>
		);
	}
	return (
		<div className="space-y-3 px-2 pb-3 [@media(max-height:560px)]:pb-0">
			<p className="text-xs text-muted">
				{t(
					"licenseLinkHelp",
					"Anyone with a link can claim one license. Only share it with someone you trust.",
				)}
			</p>
			{orders.map((order) => (
				<section key={order.id} className="space-y-2">
					{orders.length > 1 && (
						<p className="text-xs text-muted">
							{new Date(order.created * 1000).toLocaleDateString(locale, {
								dateStyle: "medium",
							})}
						</p>
					)}
					<div className="flex flex-wrap items-center gap-2">
						{order.links.length === 1 && copyButton(order.links[0])}
						<Button size="sm" variant="ghost" onPress={() => onKeep(order)}>
							{t("claimDevices", "Keep for myself")}
						</Button>
					</div>
					{order.links.length > 1 &&
						order.links.map((link, i) => (
							<div
								key={link}
								className="flex items-center justify-between text-sm text-muted"
							>
								{t("unclaimedGift", "Link {{number}} · Unclaimed", {
									number: i + 1,
								})}
								{copyButton(link)}
							</div>
						))}
				</section>
			))}
			{copyFailed && (
				<p role="alert">
					{t("copyFailed", "Couldn’t copy the link. Check your purchase email.")}
				</p>
			)}
		</div>
	);
}
