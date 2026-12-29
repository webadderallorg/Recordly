import { Modal } from "@heroui/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useScopedT } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import { formatPlayheadTime } from "../timeline/core/time";
import type { CropRegion } from "../types";
import type { MaskMatch } from "./detection";

interface MaskPickerProps {
	source: string;
	crop: CropRegion;
	matches: MaskMatch[];
	onCancel: () => void;
	onApply: (indices: number[]) => void;
}

const PAGE_SIZE = 6;

function MaskPreview({
	source,
	crop,
	match,
	checked,
	toggle,
}: Pick<MaskPickerProps, "source" | "crop"> & {
	match: MaskMatch;
	checked: boolean;
	toggle: () => void;
}) {
	const t = useScopedT("editing");
	const video = useRef<HTMLVideoElement>(null);
	const [ratio, setRatio] = useState(0);
	const [ready, setReady] = useState(false);
	const [failed, setFailed] = useState(false);
	const { previewMs, box } = match;

	useLayoutEffect(() => {
		const node = video.current;
		if (!node) return;
		setReady(false);
		setFailed(false);
		const seek = () => {
			setRatio((node.videoWidth * crop.width) / (node.videoHeight * crop.height));
			node.currentTime = Math.min(previewMs / 1000, node.duration);
		};
		const show = () => {
			if (
				!node.seeking &&
				node.readyState >= 2 &&
				Math.abs(node.currentTime - Math.min(previewMs / 1000, node.duration)) < 0.001
			)
				setReady(true);
		};
		node.addEventListener("loadedmetadata", seek);
		node.addEventListener("seeked", show);
		node.addEventListener("loadeddata", show);
		if (node.readyState >= 1) seek();
		return () => {
			node.removeEventListener("loadedmetadata", seek);
			node.removeEventListener("seeked", show);
			node.removeEventListener("loadeddata", show);
		};
	}, [previewMs, crop.width, crop.height]);

	return (
		<div className="relative grid min-h-36 min-w-0 grid-cols-1 place-items-center rounded-xl bg-foreground/5 p-2">
			{/* The clipping box follows the crop aspect ratio. Both the source and
		    highlight use that same box, even for portrait and off-centre crops. */}
			<div
				className={cn("relative overflow-hidden rounded-md", !ready && "invisible")}
				style={{ aspectRatio: ratio || 1, width: ratio ? `min(100%, ${ratio * 46}vh)` : 1 }}
			>
				<video
					ref={video}
					data-mask-preview
					src={source}
					muted
					playsInline
					preload="auto"
					aria-label={t("maskPicker.preview", "Detected frame")}
					onError={() => setFailed(true)}
					className="absolute max-w-none max-h-none object-fill"
					style={{
						width: `${100 / crop.width}%`,
						height: `${100 / crop.height}%`,
						left: `${(-100 * crop.x) / crop.width}%`,
						top: `${(-100 * crop.y) / crop.height}%`,
					}}
				/>
				{ready && (
					<button
						type="button"
						data-mask-highlight
						aria-label={t("maskPicker.toggle", "Toggle highlighted area")}
						aria-pressed={checked}
						onClick={toggle}
						className={cn(
							"absolute cursor-pointer rounded-sm shadow-[0_0_0_1px_black] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white",
							checked
								? "border-2 border-amber-300 bg-black/45"
								: "border border-dashed border-white bg-white/10",
						)}
						style={{
							left: `${100 * box.x}%`,
							top: `${100 * box.y}%`,
							width: `${100 * box.width}%`,
							height: `${100 * box.height}%`,
						}}
					/>
				)}
			</div>
			{(!ready || failed) && (
				<span role="status" className="absolute text-xs text-muted-foreground">
					{failed
						? t("maskPicker.error", "Preview unavailable")
						: t("maskPicker.loading", "Loading preview…")}
				</span>
			)}
		</div>
	);
}

export function MaskPicker({ source, crop, matches, onCancel, onApply }: MaskPickerProps) {
	const t = useScopedT("editing");
	const [focused, setFocused] = useState(0);
	const [selected, setSelected] = useState(() => matches.map(() => true));
	if (!matches[focused]) return null;
	const page = Math.floor(focused / PAGE_SIZE);
	const first = page * PAGE_SIZE;
	const pages = Math.ceil(matches.length / PAGE_SIZE);
	const indices = selected.flatMap((checked, index) => (checked ? [index] : []));
	const labels = {
		text: t("maskPicker.text", "Text"),
		faces: t("maskPicker.face", "Face"),
	};
	function toggle(index: number) {
		setFocused(index);
		setSelected((previous) => previous.map((value, i) => (i === index ? !value : value)));
	}
	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<Modal.Backdrop isDismissable>
				<Modal.Container size="lg" placement="center" scroll="inside">
					<Modal.Dialog className="w-full max-w-4xl gap-3 p-5">
						<Modal.Header>
							<Modal.Heading>
								{t("maskPicker.title", "Choose areas to hide")}
							</Modal.Heading>
						</Modal.Header>
						<Modal.Body className="gap-2">
							<div className="flex items-center justify-between gap-2">
								<span
									role="status"
									className="text-xs tabular-nums text-muted-foreground"
								>
									{t("maskPicker.count", "{{count}} of {{total}} selected", {
										count: indices.length,
										total: matches.length,
									})}
								</span>
								<div className="flex gap-1">
									<Button
										size="sm"
										variant="ghost"
										disabled={indices.length === matches.length}
										onPress={() => setSelected(matches.map(() => true))}
									>
										{t("maskPicker.all", "Select all")}
									</Button>
									<Button
										size="sm"
										variant="ghost"
										className="text-danger"
										disabled={!indices.length}
										onPress={() => setSelected(matches.map(() => false))}
									>
										{t("maskPicker.clear", "Clear")}
									</Button>
								</div>
							</div>
							<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
								<MaskPreview
									key={source}
									source={source}
									crop={crop}
									match={matches[focused]}
									checked={selected[focused]}
									toggle={() => toggle(focused)}
								/>
								<div className="flex flex-col gap-1">
									{matches.slice(first, first + PAGE_SIZE).map((match, i) => {
										const index = first + i;
										const number = index + 1;
										return (
											<div
												key={`${match.previewMs}-${index}`}
												className={cn(
													"flex items-center rounded-lg",
													focused === index
														? "bg-accent/10"
														: "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-foreground/5",
												)}
											>
												<label className="grid size-9 cursor-pointer place-items-center">
													<input
														type="checkbox"
														className="size-4 cursor-pointer accent-accent"
														aria-label={t(
															"maskPicker.area",
															"Area {{number}}",
															{ number },
														)}
														checked={selected[index]}
														onChange={() => toggle(index)}
													/>
												</label>
												<button
													type="button"
													aria-current={focused === index}
													aria-label={t(
														"maskPicker.inspect",
														"Preview area {{number}}",
														{ number },
													)}
													onClick={() => setFocused(index)}
													className="flex flex-1 cursor-pointer flex-col rounded-lg p-1 text-left text-xs focus-visible:outline-2 focus-visible:outline-accent"
												>
													<span className="font-medium">
														{labels[match.kind]} {number}
													</span>
													<span className="text-muted-foreground tabular-nums">
														{formatPlayheadTime(match.startMs)} –{" "}
														{formatPlayheadTime(match.endMs)}
													</span>
												</button>
											</div>
										);
									})}
									{pages > 1 && (
										<div className="mt-auto flex items-center justify-between pt-1">
											<Button
												size="sm"
												variant="ghost"
												aria-label={t("maskPicker.prev", "Previous page")}
												disabled={!page}
												onPress={() => setFocused(first - PAGE_SIZE)}
											>
												←
											</Button>
											<span role="status" className="text-xs tabular-nums">
												{page + 1} / {pages}
											</span>
											<Button
												size="sm"
												variant="ghost"
												aria-label={t("maskPicker.next", "Next page")}
												disabled={page + 1 === pages}
												onPress={() => setFocused(first + PAGE_SIZE)}
											>
												→
											</Button>
										</div>
									)}
								</div>
							</div>
						</Modal.Body>
						<Modal.Footer>
							<Button variant="ghost" className="text-danger" onPress={onCancel}>
								{t("maskPicker.cancel", "Cancel")}
							</Button>
							<Button disabled={!indices.length} onPress={() => onApply(indices)}>
								{t("maskPicker.apply", "Add masks")}
							</Button>
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
