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
import { ArrowClockwise, MagnifyingGlass, UploadSimple } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { MotionReveal } from "@/components/ui/MotionReveal";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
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
}) {
	const { locale, t: uiText } = useUiLocale();
	const [searching, setSearching] = useState(false);
	const [showOptions, setShowOptions] = useState(false);
	const optionsId = useId();
	const input = useRef<HTMLInputElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const searchLabel = uiText(isRaw ? "ui.searchOriginalRecordings" : "ui.searchProjects");
	const expanded = searching || query.length > 0;
	const optionsOpen = showOptions || Boolean(selecting);

	const openSearch = useCallback(() => {
		setSearching(true);
		input.current?.select();
	}, []);

	function closeSearch() {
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
			const button = trigger.current;
			if (!button || button.closest('[inert], [aria-hidden="true"]')) return;
			const dialog = button.closest('[role="dialog"]');
			if (
				dialog &&
				event.target instanceof Element &&
				event.target.closest('[role="dialog"]') !== dialog
			)
				return;
			event.preventDefault();
			openSearch();
		}
		document.addEventListener("keydown", find);
		return () => document.removeEventListener("keydown", find);
	}, [openSearch]);

	return (
		<>
			<header
				className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 px-7 pt-6 pb-5 lg:px-10"
				style={{ WebkitAppRegion: "drag" } as CSSProperties}
			>
				<div className="flex min-w-0 items-baseline gap-3">
					<h1 className="truncate text-lg font-semibold tracking-tight">
						{title ??
							(isRaw ? uiText("ui.originalRecordings") : uiText("ui.yourProjects"))}
					</h1>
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
						className={`relative flex h-9 min-w-9 justify-end motion-width ${expanded ? "w-60" : "w-9"}`}
					>
						<span
							aria-hidden
							className={`pointer-events-none absolute inset-0 rounded-field bg-default/40 motion-opacity ${expanded ? "opacity-100" : "opacity-0"}`}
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
							onClick={expanded ? closeSearch : openSearch}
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
