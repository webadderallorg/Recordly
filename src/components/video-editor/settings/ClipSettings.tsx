import { Button } from "@/components/ui/button";
import { Snowflake, Trash as Trash2 } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { SliderControl } from "@/components/video-editor/SliderControl";
import { getPreviewPlaybackRateRange } from "@/components/video-editor/videoPlayback/playbackRate";
import { cn } from "@/lib/utils";
import { SectionLabel } from "./SettingsSectionLabel";

import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";
import { useSettingsTranslations } from "./useSettingsTranslations";

const FREEZE_FRAME_DURATION_PRESETS_MS = [500, 1_000, 2_000, 3_000, 5_000] as const;

function formatFreezeFrameSeconds(durationMs: number): string {
	return `${Number((durationMs / 1000).toFixed(1))}s`;
}

export const clipSettingsKeys = [
	"selectedClipFreezeFrames",
	"onAddFreezeFrame",
	"onFreezeFrameDurationChange",
	"onFreezeFrameDelete",
	"selectedClipSpeed",
	"selectedClipMuted",
	"hasClipAudioOverrides",
	"onResetClipAudio",
	"onClipSpeedChange",
	"onClipMutedChange",
] as const;
type Props = Pick<ResolvedSettingsPanelProps, (typeof clipSettingsKeys)[number]> & {
	clipSpeedRange: ReturnType<typeof getPreviewPlaybackRateRange>;
};
export function ClipSettings(props: Props) {
	const {
		selectedClipFreezeFrames = [],
		onAddFreezeFrame,
		onFreezeFrameDurationChange,
		onFreezeFrameDelete,
		selectedClipSpeed,
		selectedClipMuted,
		hasClipAudioOverrides,
		onResetClipAudio,
		onClipSpeedChange,
		onClipMutedChange,
	} = props;
	const { tSettings, formatNumber } = useSettingsTranslations();
	const { clipSpeedRange } = props;
	return (
		<section className="flex flex-col gap-3">
			<SliderControl
				label={tSettings("speed.label", "Speed")}
				value={Math.min(
					clipSpeedRange.max,
					Math.max(clipSpeedRange.min, selectedClipSpeed ?? 1),
				)}
				min={clipSpeedRange.min}
				max={clipSpeedRange.max}
				step={0.25}
				onChange={(value) => onClipSpeedChange?.(value)}
				formatValue={(value) => `${formatNumber(value)}×`}
			/>
			{selectedClipSpeed != null &&
				(selectedClipSpeed < clipSpeedRange.min ||
					selectedClipSpeed > clipSpeedRange.max) && (
					<p className="text-xs text-muted-foreground" role="status">
						{formatNumber(selectedClipSpeed)}× —{" "}
						{tSettings("speed.unsupported", "Not supported for preview on this device")}
					</p>
				)}
			<label className="flex items-center justify-between py-2">
				<span className="text-xs text-muted-foreground">
					{tSettings("clip.mute", "Mute clip")}
				</span>
				<Switch
					checked={selectedClipMuted ?? false}
					onCheckedChange={(muted) => onClipMutedChange?.(muted)}
					aria-label={tSettings("clip.mute", "Mute clip")}
				/>
			</label>
			{hasClipAudioOverrides && onResetClipAudio && (
				<Button type="button" variant="ghost" onClick={onResetClipAudio}>
					{tSettings("clip.resetAudioSettings", "Reset audio settings")}
				</Button>
			)}
			<div className="mt-2 flex flex-col gap-2 border-t border-foreground/5 pt-3">
				<div className="flex items-center justify-between gap-3">
					<SectionLabel>{tSettings("clip.freeze.title", "Freeze frames")}</SectionLabel>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => onAddFreezeFrame?.()}
						className="h-7 gap-1.5 rounded-lg px-2 text-[10px] font-semibold text-[#06b6d4] hover:bg-[#06b6d4]/10 hover:text-[#06b6d4]"
					>
						<Snowflake className="h-3.5 w-3.5" weight="bold" />
						{tSettings("clip.freeze.add", "Freeze at playhead")}
					</Button>
				</div>
				{selectedClipFreezeFrames.length === 0 ? (
					<p className="text-xs text-muted-foreground/60">
						{tSettings(
							"clip.freeze.empty",
							"Hold the frame under the playhead. The video pauses while the output keeps running.",
						)}
					</p>
				) : (
					selectedClipFreezeFrames.map((freezeFrame) => (
						<div
							key={freezeFrame.id}
							className="flex flex-col gap-1.5 rounded-lg bg-foreground/[0.03] px-2.5 py-2"
						>
							<div className="flex items-center justify-between gap-2">
								<span className="text-[10px] tabular-nums text-muted-foreground">
									{tSettings("clip.freeze.at", "At {{time}}", {
										time: formatFreezeFrameSeconds(freezeFrame.startMs),
									})}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									onClick={() => onFreezeFrameDelete?.(freezeFrame.id)}
									className="h-6 w-6 rounded-md text-muted-foreground hover:bg-red-500/10 hover:text-red-400"
									title={tSettings("clip.freeze.remove", "Remove freeze frame")}
									aria-label={tSettings(
										"clip.freeze.remove",
										"Remove freeze frame",
									)}
								>
									<Trash2 className="h-3 w-3" />
								</Button>
							</div>
							<div className="grid grid-cols-5 gap-1">
								{FREEZE_FRAME_DURATION_PRESETS_MS.map((durationMs) => {
									const isActive = freezeFrame.durationMs === durationMs;
									return (
										<Button
											key={durationMs}
											aria-pressed={isActive}
											type="button"
											onClick={() =>
												onFreezeFrameDurationChange?.(
													freezeFrame.id,
													durationMs,
												)
											}
											className={cn(
												"h-auto w-full rounded-lg border px-0.5 py-1.5 text-center shadow-sm transition-colors duration-150 motion-reduce:transition-none cursor-pointer",
												isActive
													? "border-[#06b6d4] bg-[#06b6d4] text-white"
													: "border-foreground/5 bg-foreground/5 text-muted-foreground hover:bg-foreground/10 hover:border-foreground/10 hover:text-foreground",
											)}
										>
											<span className="text-[10px] font-semibold">
												{formatFreezeFrameSeconds(durationMs)}
											</span>
										</Button>
									);
								})}
							</div>
						</div>
					))
				)}
			</div>
		</section>
	);
}
