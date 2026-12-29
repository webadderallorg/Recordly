import { Button } from "@heroui/react";
import { LinkSimpleIcon } from "@phosphor-icons/react";
import type { ShareData } from "../scripts/api";
import { formatTimestamp } from "../scripts/api";
import PagedPanel from "./PagedPanel";
import { copyLink } from "./ShareUI";

interface DetailsProps {
	data: ShareData;
	seek: (time: number) => void;
}

export function RecordingOverview({ data, seek }: DetailsProps) {
	return (
		<PagedPanel label="Overview">
			{data.creator?.bio && (
				<section className="recording-details">
					<h2>About the creator</h2>
					<p>{data.creator.bio}</p>
				</section>
			)}
			<section className="recording-details">
				<h2>Summary</h2>
				<p>{data.video.summary || data.video.title}</p>
			</section>
			{data.chapters.length > 0 && (
				<section className="recording-details">
					<h2>Chapters</h2>
					<div className="chapter-list">
						{data.chapters.map((chapter, i) => (
							<Button
								key={i}
								size="sm"
								variant="ghost"
								onPress={() => seek(chapter.timestamp)}
							>
								<span className="timestamp">
									{formatTimestamp(chapter.timestamp)}
								</span>
								{chapter.title}
							</Button>
						))}
					</div>
				</section>
			)}
		</PagedPanel>
	);
}

export function RecordingTranscript({ data, time, seek }: DetailsProps & { time: number }) {
	return (
		<PagedPanel label="Transcript">
			{data.segments.map((segment, i) => (
				<article
					key={i}
					className="transcript-item"
					data-active={time >= segment.start_time && time < segment.end_time}
				>
					<div className="transcript-heading">
						<Button size="sm" variant="ghost" onPress={() => seek(segment.start_time)}>
							<span className="timestamp">{formatTimestamp(segment.start_time)}</span>
						</Button>
						{segment.speaker && <span>{segment.speaker}</span>}
						<Button
							size="sm"
							variant="ghost"
							isIconOnly
							className="copy-timestamp"
							aria-label={`Copy link to ${formatTimestamp(segment.start_time)}`}
							onPress={() => void copyLink(segment.start_time)}
						>
							<LinkSimpleIcon size={15} />
						</Button>
					</div>
					<Button
						variant="ghost"
						className="transcript-seek"
						onPress={() => seek(segment.start_time)}
					>
						{segment.text}
					</Button>
				</article>
			))}
		</PagedPanel>
	);
}
