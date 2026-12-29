import { useMemo } from "react";
import { getAudioWaveformTiming } from "../../../audio/audioRegionTiming";
import type { TimelineRenderItem } from "../../core/timelineTypes";
import { useTimelineAudioPeaks } from "../../hooks/useTimelineAudioPeaks";
import Item from "../../Item";

interface AudioItemWithWaveformProps {
	item: TimelineRenderItem;
	span: { start: number; end: number };
	waveformSpan: { start: number; end: number };
	isSelected: boolean;
	onSelectAudio?: (id: string | null) => void;
}

export function AudioItemWithWaveform({
	item,
	span,
	waveformSpan,
	isSelected,
	onSelectAudio,
}: AudioItemWithWaveformProps) {
	const { peaks } = useTimelineAudioPeaks(item.audioPath ?? null);
	const timing = useMemo(() => {
		if (
			waveformSpan.start === item.span.start &&
			waveformSpan.end === item.span.end &&
			item.audioSegments
		)
			return item;
		return getAudioWaveformTiming(
			{
				startMs: item.span.start,
				endMs: item.span.end,
				sourceStartMs: item.sourceSpan?.start,
				matchClipSpeed: Boolean(item.audioSpeedSpans),
			},
			item.audioSpeedSpans ?? [],
			waveformSpan,
		);
	}, [item, waveformSpan]);
	return (
		<Item
			id={item.id}
			rowId={item.rowId}
			span={span}
			isSelected={isSelected}
			onSelectId={onSelectAudio}
			variant="audio"
			waveformPeaks={peaks}
			waveformSegmentSpan={timing.sourceSpan}
			waveformSegments={timing.audioSegments}
			waveformGain={Math.max(0, Math.min(1, item.audioGain ?? 1))}
			waveformNormalize={Boolean(item.audioNormalize)}
		>
			{item.label}
		</Item>
	);
}
