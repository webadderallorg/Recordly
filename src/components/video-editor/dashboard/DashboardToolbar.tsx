import { SlidersHorizontal, X } from "@phosphor-icons/react";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ArrowClockwise, CaretDown, MagnifyingGlass, UploadSimple } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { MotionReveal } from "@/components/ui/MotionReveal";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { libraryToolbarClassName } from "./libraryView";
import type { DashboardProps } from "./types";
import type { DashboardModel } from "./useDashboardModel";

export function DashboardToolbar({
	onImportFile,
	isRaw,
	query,
	setQuery,
	run,
	busy,
	actionLabel,
	action = "import",
	title,
	count,
	children,
	optionsActive,
	selecting,
	compact = false,
}: Pick<
	DashboardProps & DashboardModel,
	"onImportFile" | "query" | "setQuery" | "run" | "busy" | "isRaw"
> & {
	actionLabel?: string;
	action?: "import" | "refresh";
	title?: string;
	count?: number;
	children?: ReactNode;
	optionsActive?: boolean;
	selecting?: boolean;
	compact?: boolean;
}) {
	const { locale, t: uiText } = useUiLocale();
	const [animateSearch, setAnimateSearch] = useState(false);
	const [searching, setSearching] = useState(false);
	const [showOptions, setShowOptions] = useState(false);
	const optionsId = useId();
	const input = useRef<HTMLInputElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const searchLabel = uiText(isRaw ? "ui.searchOriginalRecordings" : "ui.searchProjects");
	const heading = title ?? uiText(isRaw ? "ui.originalRecordings" : "ui.yourProjects");
	const expanded = searching || query.length > 0;
	const optionsOpen = showOptions || Boolean(selecting);

	const openSearch = useCallback((animate = false) => {
		setAnimateSearch(animate);
		setSearching(true);
		input.current?.select();
	}, []);

	function closeSearch(animate = false) {
		setAnimateSearch(animate);
		setQuery("");
		setSearching(false);
		trigger.current?.focus();
	}

	useEffect(() => {
		if (searching) input.current?.focus();
	}, [searching]);

	useEffect(() => {
		function find(event: KeyboardEvent) {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				event.altKey ||
				event.shiftKey ||
				!(event.metaKey || event.ctrlKey) ||
				event.key.toLowerCase() !== "f"
			)
				return;
			const target = compact ? input.current : trigger.current;
			if (!target || target.closest('[inert], [aria-hidden="true"]')) return;
			const dialog = target.closest('[role="dialog"]');
			if (
				dialog &&
				event.target instanceof Element &&
				event.target.closest('[role="dialog"]') !== dialog
			)
				return;
			event.preventDefault();
			if (compact) {
				target.focus();
				input.current?.select();
			} else {
				openSearch();
			}
		}
		document.addEventListener("keydown", find, { capture: true });
		return () => document.removeEventListener("keydown", find, { capture: true });
	}, [compact, openSearch]);

	if (compact) {
		return (
			<>
				<header className={libraryToolbarClassName}>
					<h1 aria-label={heading} className="min-w-0 max-w-full">
						<Button
							variant="ghost"
							title={uiText("ui.libraryOptions")}
							aria-expanded={optionsOpen}
							aria-controls={optionsId}
							disabled={selecting}
							className="h-10 max-w-full gap-2 rounded-lg ps-0 pe-2 text-xl font-semibold tracking-tight hover:bg-transparent"
							onPress={() => setShowOptions(!showOptions)}
						>
							<span className="truncate">{heading}</span>
							<CaretDown
								aria-hidden="true"
								className={`size-3 shrink-0 text-muted-foreground motion-safe:transition-[rotate] motion-safe:duration-150 motion-safe:ease-[var(--ui-fade-ease)] ${optionsOpen ? "rotate-180" : "rotate-0"}`}
							/>
							{optionsActive && !optionsOpen && (
								<span
									aria-hidden="true"
									className="size-1.5 shrink-0 rounded-full bg-accent"
								/>
							)}
						</Button>
					</h1>
					<div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
						<div className="relative flex h-8 w-44 max-w-full min-w-0 items-center xl:w-52">
							<MagnifyingGlass
								className="pointer-events-none absolute start-3 z-10 size-4 text-muted-foreground"
								aria-hidden="true"
							/>
							<Input
								ref={input}
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								onKeyDown={(event) => {
									if (event.key !== "Escape" || event.nativeEvent.isComposing)
										return;
									event.preventDefault();
									event.stopPropagation();
									setQuery("");
								}}
								aria-label={searchLabel}
								aria-keyshortcuts="Meta+f Control+f"
								placeholder={uiText(
									isRaw ? "ui.searchOriginalRecordings2" : "ui.searchProjects2",
								)}
								className="h-8 w-full min-w-0 rounded-lg bg-default/35 ps-8 pe-8 text-[13px] shadow-none"
							/>
							{query && (
								<Button
									variant="ghost"
									size="icon"
									title={uiText("common.actions.reset")}
									className="absolute end-1 size-6 min-w-6 text-muted-foreground"
									onPress={() => {
										setQuery("");
										input.current?.focus();
									}}
								>
									<X className="size-3.5" aria-hidden="true" />
								</Button>
							)}
						</div>
						<Button
							variant="secondary"
							size="sm"
							disabled={busy}
							onPress={() => void run(onImportFile)}
							className="home-import h-8 shrink-0 gap-1.5 rounded-lg px-3 text-[13px]"
						>
							<UploadSimple aria-hidden="true" className="size-4" />
							{uiText("ui.import")}
						</Button>
					</div>
				</header>
				<MotionReveal id={optionsId} open={optionsOpen}>
					{children}
				</MotionReveal>
			</>
		);
	}

	return (
		<>
			<header
				className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 px-7 pt-6 pb-5 lg:px-10"
				style={{ WebkitAppRegion: "drag" } as CSSProperties}
			>
				<div className="flex min-w-0 items-baseline gap-3">
					<h1 className="truncate text-lg font-semibold tracking-tight">{heading}</h1>
					{count !== undefined && (
						<span className="shrink-0 text-xs text-muted-foreground">
							{uiText(isRaw ? "ui.recordingCount" : "ui.projectCount", undefined, {
								count,
								number: new Intl.NumberFormat(locale).format(count),
							})}
						</span>
					)}
				</div>
				<div
					className="ml-auto flex min-w-0 items-center gap-1"
					style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
				>
					<div
						className={`relative flex h-9 min-w-9 justify-end ${animateSearch ? "motion-width" : ""} ${expanded ? "w-60" : "w-9"}`}
					>
						<span
							aria-hidden
							data-fade-visible={expanded}
							className={`pointer-events-none absolute inset-0 rounded-field bg-default/40 ${animateSearch ? "motion-opacity" : ""} ${expanded ? "opacity-100" : "opacity-0"}`}
						/>
						{expanded && (
							<Input
								ref={input}
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								onKeyDown={(event) => {
									if (event.key !== "Escape" || event.nativeEvent.isComposing)
										return;
									event.preventDefault();
									event.stopPropagation();
									closeSearch();
								}}
								aria-label={searchLabel}
								placeholder={uiText(
									isRaw ? "ui.searchOriginalRecordings2" : "ui.searchProjects2",
								)}
								className="absolute inset-0 h-9 w-full min-w-0 border-0 bg-transparent pr-10 text-sm shadow-none"
							/>
						)}
						<Button
							ref={trigger}
							variant="ghost"
							size="icon"
							className="relative size-9 shrink-0 text-muted-foreground"
							title={expanded ? uiText("common.actions.close") : searchLabel}
							aria-expanded={expanded}
							aria-keyshortcuts="Meta+f Control+f"
							onClick={(event) =>
								(expanded ? closeSearch : openSearch)(event.detail > 0)
							}
						>
							{expanded ? (
								<X className="size-4" />
							) : (
								<MagnifyingGlass className="size-[18px]" />
							)}
						</Button>
					</div>
					{children && (
						<Button
							variant="ghost"
							size="icon"
							className="relative size-9 shrink-0 text-muted-foreground aria-expanded:bg-default/50 aria-expanded:text-foreground"
							title={uiText("ui.libraryOptions")}
							aria-expanded={optionsOpen}
							aria-controls={optionsId}
							disabled={selecting}
							onClick={() => setShowOptions(!showOptions)}
						>
							<SlidersHorizontal className="size-[18px]" />
							{optionsActive && !optionsOpen && (
								<span
									aria-hidden
									className="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
								/>
							)}
						</Button>
					)}
					<Button
						variant="secondary"
						size="sm"
						disabled={busy}
						onClick={() => void run(onImportFile)}
						className="ml-2 h-9 shrink-0 gap-2 px-3 text-[13px]"
					>
						{action === "refresh" ? (
							<ArrowClockwise className="size-4" />
						) : (
							<UploadSimple className="size-4" />
						)}
						{actionLabel ?? uiText("ui.import")}
					</Button>
				</div>
			</header>
			{children && (
				<MotionReveal id={optionsId} open={optionsOpen}>
					{children}
				</MotionReveal>
			)}
		</>
	);
}
