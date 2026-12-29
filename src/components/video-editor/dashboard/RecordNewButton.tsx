import { Button } from "@/components/ui/button";
import { Plus } from "@/components/ui/icons";
import { RecordlyMark } from "@/components/ui/RecordlyMark";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";

export function RecordNewButton({
	busy,
	run,
	tile,
}: {
	busy: boolean;
	run: (action: () => Promise<void>) => Promise<void>;
	tile?: boolean;
}) {
	const { t: uiText } = useUiLocale();
	const record = () => void run(() => window.electronAPI.showRecordingHud({ hideEditor: true }));
	const label = uiText("ui.recordNew");
	if (tile) {
		return (
			<Button
				variant="ghost"
				disabled={busy}
				onPress={record}
				className="group h-auto w-full min-w-0 flex-col gap-3 rounded-xl p-0 hover:bg-transparent"
			>
				<span
					aria-hidden="true"
					className="flex aspect-[4/3] w-full shrink-0 items-center justify-center rounded-xl bg-default/45 text-muted-foreground group-hover:bg-default/70"
				>
					<Plus className="size-9" />
				</span>
				<span className="max-w-full truncate text-sm font-medium leading-5" title={label}>
					{label}
				</span>
			</Button>
		);
	}
	return (
		<Button
			variant="default"
			disabled={busy}
			onPress={record}
			className="h-10 shrink-0 gap-2 text-[13px]"
		>
			<RecordlyMark />
			{label}
		</Button>
	);
}
