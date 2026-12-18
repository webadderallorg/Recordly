import { Checkbox, Label, Separator } from "@heroui/react";
import { LayersMinimalisticIcon } from "@solar-icons/react/linear/layers-minimalistic";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ArrowClockwise, DotsThree, FilmStrip, WarningCircleIcon } from "@/components/ui/icons";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useI18n } from "@/contexts/I18nContext";
import { isPreviewProxyProfile, type PreviewProxyProfile } from "@/lib/preview-proxy/profile";

import {
	extractFilmstripHover,
	peekFilmstripHover,
} from "../timeline/components/filmstrip/frameCache";

export type PreviewProxySource = {
	id: string;
	label: string;
	dimensions?: string | null;
	thumbnailUrl?: string | null;
	filmstripPath?: string;
	durationMs?: number;
	selected: boolean;
	ready?: boolean;
	failed?: boolean;
};

type Props = {
	sources: readonly PreviewProxySource[];
	profile: PreviewProxyProfile;
	ready: boolean;
	active: boolean;
	progress: number | null;
	failed: boolean;
	disabled: boolean;
	onOpenChange?: (open: boolean) => void;
	onProfileChange: (profile: PreviewProxyProfile) => void;
	onSelectSource: (id: string, selected: boolean) => void;
	onSelectAll: (selected: boolean) => void;
	onRegenerate: (id: string) => void;
	onClick: () => void;
	onUseOriginal: () => void;
};

function SourceThumbnail({
	poster,
	path,
	durationMs,
	enabled,
}: {
	poster?: string | null;
	path?: string;
	durationMs?: number;
	enabled: boolean;
}) {
	const [hovering, setHovering] = useState(false);
	const [frame, setFrame] = useState<string>();
	const image = (enabled && hovering && frame) || poster;

	useEffect(() => {
		if (!path || !enabled || !hovering) return;
		const motion = matchMedia("(prefers-reduced-motion: reduce)");
		if (motion.matches) return;
		const controller = new AbortController();
		let loadTimer: ReturnType<typeof setTimeout> | undefined;
		let cycle: ReturnType<typeof setInterval> | undefined;
		const play = (images: string[]) => {
			if (controller.signal.aborted || images.length < 2) return;
			clearInterval(cycle);
			let index = 0;
			setFrame(images[index]);
			// More cached frames means shorter steps, not skipping over the strip.
			const stepMs = Math.max(17, Math.min(250, Math.round(1600 / images.length)));
			cycle = setInterval(() => {
				index = (index + 1) % images.length;
				setFrame(images[index]);
			}, stepMs);
		};
		const cached = peekFilmstripHover(path, durationMs);
		play(cached.images);
		if (cached.needsSamples) {
			// Ignore drive-by pointer movement; a cold strip is only decoded on hover intent.
			loadTimer = setTimeout(() => {
				void extractFilmstripHover(path, controller.signal, durationMs)
					.then(play)
					.catch(() => undefined);
			}, 160);
		}
		const stop = () => {
			controller.abort();
			clearTimeout(loadTimer);
			clearInterval(cycle);
		};
		const onMotionChange = () => {
			if (motion.matches) {
				stop();
				setFrame(undefined);
			}
		};
		motion.addEventListener("change", onMotionChange);
		return () => {
			stop();
			motion.removeEventListener("change", onMotionChange);
		};
	}, [durationMs, enabled, hovering, path]);

	return (
		<span
			aria-hidden="true"
			className="grid h-8 w-14 shrink-0 place-items-center overflow-hidden rounded-md bg-foreground/5"
			onPointerEnter={(event) => {
				if (event.pointerType === "mouse") setHovering(true);
			}}
			onPointerLeave={() => {
				setHovering(false);
				setFrame(undefined);
			}}
		>
			{image ? (
				<img
					src={image}
					alt=""
					decoding="async"
					draggable={false}
					className="size-full object-cover"
				/>
			) : (
				<FilmStrip className="size-4 text-muted-foreground" />
			)}
		</span>
	);
}

function ProxySourceRow({
	source,
	open,
	disabled,
	onSelectSource,
	onRegenerate,
}: Pick<Props, "disabled" | "onSelectSource" | "onRegenerate"> & {
	source: PreviewProxySource;
	open: boolean;
}) {
	const { t } = useI18n();
	const regenerate = t("editor.playback.proxy.regenerate", "Regenerate proxy");
	const original = t("editor.playback.proxy.source", "Original");
	const warning = t("editor.playback.proxy.sourceUnavailable", "Proxy unavailable");
	const actions = `${t("capture.actions", "Actions")}: ${source.label}`;
	return (
		<li className="flex items-center gap-1 rounded-lg px-1.5 hover:bg-foreground/5">
			<Checkbox
				aria-label={source.label}
				className="min-w-0 flex-1 py-1.5"
				isDisabled={disabled}
				isSelected={source.selected}
				onChange={(selected) => onSelectSource(source.id, selected)}
			>
				<Checkbox.Content className="w-full min-w-0 items-center gap-2">
					<Checkbox.Control>
						<Checkbox.Indicator />
					</Checkbox.Control>
					<SourceThumbnail
						key={source.filmstripPath}
						poster={source.thumbnailUrl}
						path={source.filmstripPath}
						durationMs={source.durationMs}
						enabled={open}
					/>
					<span className="min-w-0">
						<Label className="block truncate text-xs font-medium" title={source.label}>
							{source.label}
						</Label>
						<span className="block text-[11px] text-muted-foreground tabular-nums">
							{original}
							{source.dimensions && ` · ${source.dimensions}`}
						</span>
					</span>
				</Checkbox.Content>
			</Checkbox>
			{source.failed && (
				<span role="status" title={warning} className="text-warning">
					<WarningCircleIcon aria-hidden="true" className="size-4" />
					<span className="sr-only">
						{source.label}: {warning}
					</span>
				</span>
			)}
			{source.ready && (
				<DropdownMenu>
					<Button
						isIconOnly
						variant="ghost"
						size="sm"
						title={actions}
						disabled={disabled}
						className="size-7"
					>
						<DotsThree aria-hidden="true" />
					</Button>
					<DropdownMenuContent align="end">
						<DropdownMenuItem
							textValue={regenerate}
							onAction={() => onRegenerate(source.id)}
						>
							<ArrowClockwise className="size-3.5" aria-hidden="true" />
							{regenerate}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</li>
	);
}

export function PreviewProxyControl(props: Props) {
	const { t } = useI18n();
	const [open, setOpen] = useState(false);
	const { sources, profile, ready, active, progress, failed, disabled } = props;
	const preparing = progress !== null;
	const label = t("editor.playback.proxy.label", "Proxy");
	const useProxy = t("editor.playback.proxy.use", "Use preview proxies");
	const unavailable = active
		? t("editor.playback.proxy.sourceUnavailable", "Proxy unavailable")
		: t("editor.playback.proxy.unavailable", "Proxy unavailable; using original videos.");
	const selected = sources.filter((source) => source.selected).length;
	const badge = preparing ? `${Math.round(progress * 100)}%` : active ? profile : null;

	function changeOpen(next: boolean) {
		setOpen(next);
		props.onOpenChange?.(next);
	}

	function apply() {
		changeOpen(false);
		props.onClick();
	}

	return (
		<>
			<div className="h-4 w-px bg-foreground/20" aria-hidden="true" />
			<Popover open={open} onOpenChange={changeOpen}>
				<Button
					variant="ghost"
					size="sm"
					className="h-7 gap-1.5 px-2 text-xs"
					aria-label={label}
					aria-description={failed ? unavailable : (badge ?? undefined)}
					title={failed ? unavailable : label}
					disabled={disabled && !preparing}
				>
					<LayersMinimalisticIcon className="size-4" />
					<span className="font-medium">{label}</span>
					{badge && (
						<span className="w-10 rounded-full bg-accent/10 text-center text-[11px] font-medium tabular-nums">
							{badge}
						</span>
					)}
					{failed && (
						<WarningCircleIcon aria-hidden="true" className="size-3.5 text-warning" />
					)}
				</Button>
				<PopoverContent
					aria-label={label}
					sideOffset={6}
					className="flex w-96 max-w-[95vw] flex-col gap-2 p-3"
				>
					<ToggleGroup
						type="single"
						size="sm"
						fullWidth
						disallowEmptySelection
						disabled={disabled || preparing}
						aria-label={t("editor.playback.proxy.quality", "Proxy quality")}
						value={profile}
						onValueChange={(value) => {
							if (isPreviewProxyProfile(value)) props.onProfileChange(value);
						}}
					>
						<ToggleGroupItem className="flex-1 text-xs" value="1440p">
							1440p
						</ToggleGroupItem>
						<ToggleGroupItem className="flex-1 text-xs" value="1080p">
							1080p
						</ToggleGroupItem>
						<ToggleGroupItem className="flex-1 text-xs" value="720p">
							720p
						</ToggleGroupItem>
						<ToggleGroupItem className="flex-1 text-xs" value="540p">
							540p · {t("editor.playback.proxy.fast", "Fast")}
						</ToggleGroupItem>
					</ToggleGroup>
					{sources.length > 1 && (
						<Checkbox
							className="px-1.5 pt-1"
							isSelected={selected === sources.length}
							isIndeterminate={selected > 0 && selected < sources.length}
							isDisabled={disabled || preparing}
							onChange={props.onSelectAll}
						>
							<Checkbox.Content>
								<Checkbox.Control>
									<Checkbox.Indicator />
								</Checkbox.Control>
								<Label className="text-xs text-muted-foreground">
									{t("ui.selectAll", "Select all")}
								</Label>
							</Checkbox.Content>
						</Checkbox>
					)}
					<ul>
						{sources.map((source) => (
							<ProxySourceRow
								key={source.id}
								source={source}
								open={open}
								disabled={disabled || preparing}
								onSelectSource={props.onSelectSource}
								onRegenerate={props.onRegenerate}
							/>
						))}
					</ul>
					{failed && !active && (
						<p role="status" className="text-xs text-warning">
							{unavailable}
						</p>
					)}
					<Separator />
					{(ready || active) && !preparing && (
						<div className="flex items-center justify-between gap-2 px-1.5 py-1">
							<span className="text-xs font-medium">{useProxy}</span>
							<Switch
								size="sm"
								aria-label={useProxy}
								checked={active}
								disabled={disabled}
								onCheckedChange={(enabled) => {
									changeOpen(false);
									if (enabled) props.onClick();
									else props.onUseOriginal();
								}}
							/>
						</div>
					)}
					{(!ready || preparing) && (
						<Button
							size="sm"
							variant="secondary"
							className={preparing ? "h-8 text-xs" : "h-8 self-end text-xs"}
							disabled={!preparing && (disabled || !selected)}
							onPress={apply}
						>
							{preparing
								? t("editor.playback.proxy.cancel", "Cancel proxy preparation")
								: t("editor.playback.proxy.prepare", "Prepare preview proxies")}
						</Button>
					)}
				</PopoverContent>
			</Popover>
		</>
	);
}
