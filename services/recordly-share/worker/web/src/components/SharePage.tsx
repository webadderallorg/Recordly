import { Avatar, Button, Input, Label, Skeleton, TextField, toast } from "@heroui/react";
import {
	ArrowClockwiseIcon,
	ChatCircleIcon,
	InfoIcon,
	LockKeyIcon,
	SidebarSimpleIcon,
	UserCircleIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	type Comment,
	fetchReactions,
	fetchShareData,
	formatDate,
	formatTimestamp,
	isExpired,
	isPasswordRequired,
	isShareData,
	postReaction,
	type Reaction,
	type ShareData,
	verifyPassword,
} from "../scripts/api";
import { getCreatorAvatarUrl } from "../scripts/shareModel";
import ShareFeedback from "./ShareFeedback";
import SharePlayer from "./SharePlayer";
import { avatarInitials, Brand, CenteredCard, CopyButton, Notice, Notifications } from "./ShareUI";
import ThemeToggle from "./ThemeToggle";

const reactions = [
	{ emoji: "👍", label: "Like" },
	{ emoji: "❤️", label: "Love" },
	{ emoji: "😂", label: "Laugh" },
	{ emoji: "😮", label: "Surprised" },
	{ emoji: "🔥", label: "Fire" },
	{ emoji: "👏", label: "Applause" },
];

function Recording({ data }: { data: ShareData }) {
	const videoRef = useRef<HTMLVideoElement>(null);
	const composerRef = useRef<HTMLTextAreaElement>(null);
	const [time, setTime] = useState(0);
	const [duration, setDuration] = useState(data.video.duration);
	const [comments, setComments] = useState<Comment[]>([]);
	const [reactionEvents, setReactionEvents] = useState<Reaction[]>([]);
	const counts = reactionEvents.reduce<Record<string, number>>((result, item) => {
		result[item.emoji] = (result[item.emoji] || 0) + 1;
		return result;
	}, {});
	const [reacting, setReacting] = useState<string | null>(null);
	const [selectedTab, setSelectedTab] = useState("comments");
	const [panelVisible, setPanelVisible] = useState(true);
	const [mobileView, setMobileView] = useState("watch");
	const openPanel = (tab: "comments" | "overview") => {
		setSelectedTab(tab);
		setMobileView("feedback");
		requestAnimationFrame(() => {
			if (tab === "comments" && composerRef.current?.offsetHeight) {
				composerRef.current.focus();
			} else {
				document
					.querySelector<HTMLElement>('.feedback-card [role="tab"][aria-selected="true"]')
					?.focus();
			}
		});
	};
	const seek = useCallback((value: number) => {
		const video = videoRef.current;
		if (video && Number.isFinite(video.duration)) {
			video.currentTime = Math.max(0, Math.min(video.duration, value));
			setTime(video.currentTime);
			setMobileView("watch");
		}
	}, []);

	useEffect(() => {
		let cancelled = false;
		fetchReactions(data.shareCode)
			.then((items) => {
				if (!cancelled) setReactionEvents((current) => [...items, ...current]);
			})
			.catch(() => {
				/* Feedback remains available if counts fail to load. */
			});
		return () => {
			cancelled = true;
		};
	}, [data.shareCode]);

	async function react(emoji: string) {
		if (reacting || data.video.feedback_enabled === false) return;
		setReacting(emoji);
		const timestamp = videoRef.current?.currentTime || 0;
		try {
			if (!(await postReaction(data.shareCode, timestamp, emoji))) throw new Error();
			setReactionEvents((current) => [
				...current,
				{ timestamp, emoji, created_at: new Date().toISOString() },
			]);
			toast.success(`${emoji} Reaction at ${formatTimestamp(timestamp)}`);
		} catch {
			toast.danger("Could not add your reaction. Try again.");
		} finally {
			setReacting(null);
		}
	}

	const { video } = data;
	const creatorName = data.creator?.name?.trim() || "Recordly creator";
	const creatorAvatarUrl = getCreatorAvatarUrl(data.creator?.avatar_url);
	return (
		<div
			className="recording-app"
			data-mobile-view={mobileView}
			data-panel-visible={panelVisible}
		>
			<header className="viewer-header">
				<Brand />
				<div className="viewer-heading-actions">
					<ThemeToggle />
					<CopyButton time={time} />
					<Button
						isIconOnly
						size="sm"
						variant="ghost"
						className="panel-toggle"
						aria-label={panelVisible ? "Hide recording panel" : "Show recording panel"}
						aria-controls="recording-panel"
						aria-expanded={panelVisible}
						onPress={() => setPanelVisible((visible) => !visible)}
					>
						<SidebarSimpleIcon size={18} mirrored />
					</Button>
				</div>
			</header>
			{mobileView === "feedback" && (
				<div className="mobile-feedback-back">
					<Button size="sm" variant="secondary" onPress={() => setMobileView("watch")}>
						Back to video
					</Button>
				</div>
			)}
			<div className="share-workspace">
				<main className="recording-column">
					<SharePlayer
						data={data}
						videoRef={videoRef}
						comments={comments}
						reactions={reactionEvents}
						time={time}
						duration={duration}
						onTime={setTime}
						onDuration={setDuration}
						seek={seek}
					/>
					<section className="viewer-data" aria-label="Recording information">
						<h1 className="viewer-project-title" title={video.title}>
							{video.title}
						</h1>
						<div className="viewer-data-heading">
							<div className="viewer-identity">
								<Avatar aria-hidden="true" size="sm">
									{creatorAvatarUrl && (
										<Avatar.Image
											src={creatorAvatarUrl}
											alt=""
											referrerPolicy="no-referrer"
										/>
									)}
									<Avatar.Fallback>
										{creatorName !== "Recordly creator" ? (
											avatarInitials(creatorName)
										) : (
											<UserCircleIcon size={24} />
										)}
									</Avatar.Fallback>
								</Avatar>
								<div>
									<p className="creator-name">{creatorName}</p>
									<p className="recording-meta">
										<span>{formatDate(video.created_at)}</span>
										<span>
											{video.view_count.toLocaleString()}{" "}
											{video.view_count === 1 ? "view" : "views"}
										</span>
										<span>{formatTimestamp(duration)}</span>
									</p>
								</div>
							</div>
							<div className="reaction-rail">
								{video.feedback_enabled !== false && (
									<div
										className="reaction-buttons"
										role="group"
										aria-label="Reactions"
									>
										{reactions.map(({ emoji, label }) => (
											<Button
												key={emoji}
												size="sm"
												variant="ghost"
												aria-label={`${label}${counts[emoji] ? `, ${counts[emoji]} ${counts[emoji] === 1 ? "reaction" : "reactions"}` : ""}`}
												isDisabled={reacting !== null}
												onPress={() => void react(emoji)}
											>
												<span aria-hidden="true">{emoji}</span>
												{counts[emoji] > 0 && <span>{counts[emoji]}</span>}
											</Button>
										))}
									</div>
								)}
								<Button
									className="mobile-comment-button"
									size="sm"
									variant="secondary"
									onPress={() => openPanel("overview")}
								>
									<InfoIcon size={17} /> Details
								</Button>
								<Button
									className="mobile-comment-button"
									size="sm"
									variant="primary"
									onPress={() => openPanel("comments")}
								>
									<ChatCircleIcon size={17} />
									{video.feedback_enabled === false ? "Comments" : "Comment"}
								</Button>
							</div>
						</div>
					</section>
				</main>
				<aside id="recording-panel" aria-label="Recording feedback">
					<ShareFeedback
						data={data}
						time={time}
						duration={duration}
						comments={comments}
						setComments={setComments}
						seek={seek}
						composerRef={composerRef}
						selectedTab={selectedTab}
						setSelectedTab={setSelectedTab}
					/>
				</aside>
			</div>
		</div>
	);
}

export default function SharePage() {
	const [data, setData] = useState<ShareData | null>(null);
	const [view, setView] = useState<"loading" | "password" | "expired" | "error" | "recording">(
		"loading",
	);
	const [title, setTitle] = useState("Protected recording");
	const [password, setPassword] = useState("");
	const [unlocking, setUnlocking] = useState(false);
	const [error, setError] = useState("");

	const load = useCallback(async () => {
		setView("loading");
		try {
			const code = location.pathname.split("/").filter(Boolean).pop() || "";
			const result = await fetchShareData(code);
			if (isExpired(result)) {
				setView("expired");
				document.title = "Recording unavailable — Recordly";
			} else if (isPasswordRequired(result)) {
				setView("password");
				setTitle(result.title);
				document.title = `${result.title} — Recordly`;
			} else if (isShareData(result)) {
				setData(result);
				setView("recording");
				document.title = `${result.video.title} — Recordly`;
			} else setView("error");
		} catch {
			setView("error");
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);

	async function unlock() {
		if (unlocking) return;
		setUnlocking(true);
		setError("");
		try {
			const code = location.pathname.split("/").filter(Boolean).pop() || "";
			if (await verifyPassword(code, password)) await load();
			else setError("That password didn’t match. Please try again.");
		} catch {
			setError("Could not unlock the recording. Please try again.");
		} finally {
			setUnlocking(false);
		}
	}

	return (
		<>
			<Notifications />
			{view === "loading" ? (
				<div className="recording-app" data-mobile-view="watch">
					<div className="viewer-header">
						<Skeleton className="loading-title" />
					</div>
					<div
						className="share-workspace"
						aria-label="Loading recording"
						aria-busy="true"
					>
						<div className="recording-column">
							<Skeleton className="loading-video" />
							<Skeleton className="loading-meta" />
						</div>
						<aside>
							<Skeleton className="loading-sidebar" />
						</aside>
					</div>
				</div>
			) : view === "recording" && data ? (
				<Recording data={data} />
			) : (
				<CenteredCard>
					{view === "password" ? (
						<>
							<LockKeyIcon size={28} />
							<h1>{title}</h1>
							<p>This recording is password protected.</p>
							<form
								className="gate-form"
								onSubmit={(e) => {
									e.preventDefault();
									void unlock();
								}}
							>
								<TextField
									value={password}
									onChange={setPassword}
									isRequired
									isDisabled={unlocking}
								>
									<Label>Password</Label>
									<Input
										type="password"
										autoComplete="current-password"
										autoFocus
									/>
								</TextField>
								{error && <Notice>{error}</Notice>}
								<Button
									type="submit"
									isPending={unlocking}
									isDisabled={!password || unlocking}
								>
									{unlocking ? "Unlocking…" : "Unlock recording"}
								</Button>
							</form>
						</>
					) : view === "expired" ? (
						<>
							<h1>Recording unavailable</h1>
							<p>
								This link has expired or the recording has been removed. Ask the
								creator for a new link.
							</p>
						</>
					) : (
						<>
							<h1>Couldn’t load the recording</h1>
							<p>Check your connection and try again.</p>
							<Button onPress={() => void load()}>
								<ArrowClockwiseIcon size={16} />
								Try again
							</Button>
						</>
					)}
				</CenteredCard>
			)}
		</>
	);
}
