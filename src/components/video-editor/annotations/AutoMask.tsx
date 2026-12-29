import { Checkbox, Label, Modal } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useScopedT } from "@/contexts/I18nContext";
import type { ClipRegion, CropRegion } from "../types";
import { type DetectionMode, type MaskMatch, type ScanProgress, scanRecording } from "./detection";
import { MaskPicker } from "./MaskPicker";

export function AutoMask({
	video,
	durationMs,
	clips,
	path,
	crop,
	scanAccess,
	onUpgrade,
	onClose,
	onAdd,
}: {
	video: HTMLVideoElement;
	durationMs: number;
	clips: ClipRegion[];
	path: string;
	crop: CropRegion;
	scanAccess: "allowed" | "checking" | "upgrade";
	onUpgrade: () => void;
	onClose: () => void;
	onAdd: (matches: MaskMatch[]) => void;
}) {
	const t = useScopedT("editing");
	const [modes, setModes] = useState<DetectionMode[]>([]);
	const [progress, setProgress] = useState<ScanProgress | null>(null);
	const pending = progress !== null;
	const [message, setMessage] = useState("");
	const [result, setResult] = useState<MaskMatch[]>();
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);
	const seconds = progress?.remainingSeconds;
	const estimate =
		seconds == null
			? ""
			: seconds >= 60
				? t("autoMask.minutes", "About {{minutes}} min left", {
						minutes: Math.round(seconds / 60),
					})
				: t("autoMask.seconds", "About {{seconds}} s left", { seconds });
	const status = !progress
		? message
		: progress.percent === 0
			? t("autoMask.scanPending", "Scanning...")
			: t("autoMask.scanning", "Scanning… {{percent}}%", {
					percent: progress.percent < 1 ? "<1" : Math.floor(progress.percent),
				});
	const options = [
		["sensitive", t("autoMask.sensitive", "Emails and phone numbers")],
		["faces", t("autoMask.faces", "Faces")],
		["text", t("autoMask.text", "All text")],
	] as const;
	async function scan() {
		if (scanAccess !== "allowed" || request.current || !modes.length) return;
		const controller = new AbortController();
		request.current = controller;
		controller.signal.addEventListener(
			"abort",
			() => {
				void window.electronAPI.cancelMaskTracking().catch(() => undefined);
			},
			{ once: true },
		);
		setProgress({ percent: 0 });
		setMessage("");
		try {
			const matches = await scanRecording(
				{ path, crop, modes },
				durationMs,
				clips,
				controller.signal,
				setProgress,
			);
			if (controller.signal.aborted) return;
			if (!matches.length) setMessage(t("autoMask.empty", "No sensitive info was detected."));
			else setResult(matches);
		} catch {
			if (!controller.signal.aborted)
				setMessage(
					t(
						"autoMask.failed",
						"The recording scan couldn’t finish. No masks were added. Try again.",
					),
				);
		} finally {
			request.current = null;
			if (!controller.signal.aborted) setProgress(null);
		}
	}
	if (result)
		return (
			<MaskPicker
				source={video.currentSrc || video.src}
				crop={crop}
				matches={result}
				onCancel={onClose}
				onApply={(indices) => {
					onAdd(indices.map((i) => result[i]));
					onClose();
				}}
			/>
		);
	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<Modal.Backdrop isDismissable={!pending}>
				<Modal.Container placement="center" size="sm">
					<Modal.Dialog className="gap-4 p-5">
						<Modal.Header className="gap-1">
							<Modal.Heading>
								{t("autoMask.select", "Select what to mask")}
							</Modal.Heading>
							<p className="text-sm text-muted-foreground">
								{t(
									"autoMask.description",
									"Recordly can scan and apply masks to sensitive information in your recordings. Accuracy is not 100%",
								)}
							</p>
						</Modal.Header>
						<Modal.Body className="gap-2">
							{options.map(([mode, label]) => (
								<Checkbox
									key={mode}
									aria-label={label}
									isDisabled={
										pending || (mode === "sensitive" && modes.includes("text"))
									}
									isSelected={
										modes.includes(mode) ||
										(mode === "sensitive" && modes.includes("text"))
									}
									className="w-full rounded-lg px-2 py-2 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-foreground/5"
									onChange={(checked) => {
										setMessage("");
										setModes((current) =>
											checked
												? [...current, mode]
												: current.filter((item) => item !== mode),
										);
									}}
								>
									<Checkbox.Content className="w-full items-center gap-3">
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
										<Label className="text-sm">{label}</Label>
									</Checkbox.Content>
								</Checkbox>
							))}
							<div className="flex min-h-8 flex-col justify-center gap-1 text-sm text-muted-foreground tabular-nums">
								<div role="status" className="flex justify-between gap-2">
									<span>{status}</span>
									{estimate && <span>{estimate}</span>}
								</div>
								{progress && (
									<progress
										aria-label={t("autoMask.progress", "Recording scan")}
										className="h-1 w-full accent-accent"
										max={100}
										value={progress.percent || undefined}
									/>
								)}
							</div>
						</Modal.Body>
						<Modal.Footer>
							<Button variant="ghost" className="text-danger" onPress={onClose}>
								{t("maskPicker.cancel", "Cancel")}
							</Button>
							{!pending && scanAccess === "upgrade" ? (
								<Button
									variant="ghost"
									aria-haspopup="dialog"
									className="h-auto min-h-9 min-w-0 whitespace-normal py-2"
									onPress={onUpgrade}
								>
									{t(
										"autoMask.upgrade",
										"Upgrade to automatically redact sensitive data",
									)}
								</Button>
							) : (
								<Button
									disabled={pending || !modes.length || scanAccess !== "allowed"}
									onPress={() => void scan()}
								>
									{t("autoMask.scan", "Scan recording")}
								</Button>
							)}
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
