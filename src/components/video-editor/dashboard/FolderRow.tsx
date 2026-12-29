import { Dropdown, Input } from "@heroui/react";
import { useRef, useState } from "react";
import { useHover } from "react-aria";
import { Button } from "@/components/ui/button";
import { SlidingDropdownMenu } from "@/components/ui/dropdown-menu";
import { DotsThree } from "@/components/ui/icons";
import { isContextMenuKey, useContextDropdown } from "@/components/ui/use-context-dropdown";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import { FolderColors } from "./FolderColors";
import { isProjectDrag, PROJECT_DRAG_TYPE } from "./projectDrag";
import type { ProjectFolder } from "./useProjectFolders";

export function FolderRow({
	folder,
	active,
	onSelect,
	onChange,
	onRemove,
	colors,
	onColors,
	onDropProject,
}: {
	folder: ProjectFolder;
	active: boolean;
	onSelect: () => void;
	onChange: (folder: ProjectFolder) => void;
	onRemove: () => void;
	colors: string[];
	onColors: (colors: string[]) => void;
	onDropProject: (path: string) => void;
}) {
	const { t: uiText } = useUiLocale();
	const [editing, setEditing] = useState(false);
	const [dragOver, setDragOver] = useState(false);
	const { hoverProps, isHovered } = useHover({ isDisabled: dragOver || editing });
	const [draft, setDraft] = useState(folder.name);
	const folderButtonRef = useRef<HTMLButtonElement>(null);
	const contextMenu = useContextDropdown();
	const finish = () => {
		if (draft.trim()) onChange({ ...folder, name: draft.trim() });
		setEditing(false);
	};
	const edit = () => {
		setDraft(folder.name);
		requestAnimationFrame(() => requestAnimationFrame(() => setEditing(true)));
	};
	return (
		<div
			{...hoverProps}
			data-project-drop-target={folder.id}
			data-hovered={(isHovered && !dragOver && !editing) || undefined}
			data-drag-over={dragOver || undefined}
			onContextMenu={(event) => {
				const button = folderButtonRef.current;
				if (
					button &&
					!dragOver &&
					!event.defaultPrevented &&
					event.currentTarget.contains(event.target as Node)
				) {
					contextMenu.openAt(event, button);
				}
			}}
			onDragOver={(event) => {
				if (!isProjectDrag(event.dataTransfer)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = "move";
				setDragOver(true);
			}}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null))
					setDragOver(false);
			}}
			onDrop={(event) => {
				setDragOver(false);
				if (!isProjectDrag(event.dataTransfer)) return;
				event.preventDefault();
				event.stopPropagation();
				onDropProject(event.dataTransfer.getData(PROJECT_DRAG_TYPE));
			}}
			data-selected={active || undefined}
			className={`folder-row group flex h-10 items-center gap-1 rounded-lg px-1 ${dragOver ? "bg-accent/15 ring-2 ring-accent" : active ? "bg-default/70" : ""}`}
		>
			{contextMenu.anchor}
			<FolderColors
				value={folder.color}
				name={folder.name}
				onChange={(color) => onChange({ ...folder, color })}
				custom={colors}
				onCustomChange={onColors}
			/>
			{editing ? (
				<form
					className="min-w-0 flex-1"
					onSubmit={(event) => {
						event.preventDefault();
						finish();
					}}
				>
					<Input
						autoFocus
						onFocus={(event) => event.currentTarget.select()}
						aria-label={uiText("ui.folderName")}
						className="h-8 w-full min-w-0 border-0 bg-transparent px-0 text-[13px] shadow-none"
						value={draft}
						maxLength={80}
						onChange={(event) => setDraft(event.target.value)}
						onBlur={finish}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								setEditing(false);
							}
						}}
					/>
				</form>
			) : (
				<Button
					ref={folderButtonRef}
					variant="ghost"
					aria-current={active ? "page" : undefined}
					onClick={onSelect}
					onDoubleClick={edit}
					onKeyDown={(event) => {
						if (isContextMenuKey(event) && !event.defaultPrevented) {
							contextMenu.openAt(event, event.currentTarget);
						}
					}}
					className="h-full min-w-0 flex-1 justify-start rounded-none px-0 text-[13px]"
				>
					<span className="truncate">{folder.name}</span>
				</Button>
			)}
			<Dropdown {...contextMenu.dropdownProps}>
				<Button
					variant="ghost"
					size="icon"
					aria-label={uiText("ui.optionsFor", undefined, { name: folder.name })}
					className="size-6 min-w-6 text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100"
				>
					<DotsThree className="size-4" />
				</Button>
				<Dropdown.Popover {...contextMenu.popoverProps}>
					<SlidingDropdownMenu
						aria-label={uiText("ui.folderOptions")}
						autoFocus={contextMenu.popoverProps.triggerRef ? "first" : undefined}
					>
						<Dropdown.Item id="rename" onAction={edit}>
							{uiText("ui.rename")}
						</Dropdown.Item>
						<Dropdown.Item
							id="remove"
							variant="danger"
							className="text-danger"
							onAction={onRemove}
						>
							{uiText("ui.removeFolder")}
						</Dropdown.Item>
					</SlidingDropdownMenu>
				</Dropdown.Popover>
			</Dropdown>
		</div>
	);
}
