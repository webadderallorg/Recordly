import { Dropdown, Separator } from "@heroui/react";
import { DropdownMenuShortcut, SlidingDropdownMenu } from "@/components/ui/dropdown-menu";
import type { useContextDropdown } from "@/components/ui/use-context-dropdown";
import { formatBinding, type ShortcutBinding } from "@/lib/shortcuts";

export type TimelineMenuAction = {
	id: string;
	label: string;
	run: () => void;
	shortcuts?: ShortcutBinding[];
	disabled?: boolean;
	danger?: boolean;
};

export type TimelineMenuHistory = {
	canUndo: boolean;
	canRedo: boolean;
	handleUndo: () => void;
	handleRedo: () => void;
};

export function TimelineContextMenu({
	menu,
	label,
	actions,
	historyActions,
	isMac,
}: {
	menu: ReturnType<typeof useContextDropdown>;
	label: string;
	actions: TimelineMenuAction[];
	historyActions: TimelineMenuAction[];
	isMac: boolean;
}) {
	const renderItem = ({ id, label, run, disabled, danger, shortcuts }: TimelineMenuAction) => (
		<Dropdown.Item
			key={id}
			id={id}
			textValue={label}
			onAction={run}
			isDisabled={disabled}
			variant={danger ? "danger" : undefined}
			className="flex items-center justify-between gap-4"
		>
			<span>{label}</span>
			{shortcuts?.length ? (
				<DropdownMenuShortcut>
					{shortcuts.map((binding) => formatBinding(binding, isMac)).join(" / ")}
				</DropdownMenuShortcut>
			) : null}
		</Dropdown.Item>
	);

	return (
		<Dropdown {...menu.dropdownProps}>
			{menu.anchor}
			<Dropdown.Popover {...menu.popoverProps} className="min-w-56">
				<SlidingDropdownMenu aria-label={label} autoFocus="first">
					{actions.length ? (
						<Dropdown.Section id="timeline-edit-actions">
							{actions.map(renderItem)}
						</Dropdown.Section>
					) : null}
					{actions.length && historyActions.length ? <Separator /> : null}
					{historyActions.length ? (
						<Dropdown.Section id="timeline-history-actions">
							{historyActions.map(renderItem)}
						</Dropdown.Section>
					) : null}
				</SlidingDropdownMenu>
			</Dropdown.Popover>
		</Dropdown>
	);
}
