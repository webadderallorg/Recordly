import { Select as HeroSelect, Label, ListBox, Separator } from "@heroui/react";
import { type ComponentProps, type ReactNode } from "react";
import { useI18n } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import { SlidingHighlightGroup } from "./sliding-highlight";

export function SlidingListBox({
	groupClassName,
	...props
}: ComponentProps<typeof ListBox> & { groupClassName?: string }) {
	return (
		<SlidingHighlightGroup className={groupClassName} items='[data-slot="list-box-item"]'>
			<ListBox {...props} />
		</SlidingHighlightGroup>
	);
}
export function Select({
	value,
	defaultValue,
	onValueChange,
	disabled,
	children,
	...props
}: Omit<ComponentProps<typeof HeroSelect>, "value" | "defaultValue" | "onChange" | "children"> & {
	value?: string;
	defaultValue?: string;
	onValueChange?: (value: string) => void;
	disabled?: boolean;
	children: ReactNode;
}) {
	const { t } = useI18n();
	return (
		<HeroSelect
			{...props}
			aria-label={props["aria-label"] ?? t("support.selectOption", "Select option")}
			value={value === "" ? null : value}
			defaultValue={defaultValue}
			onChange={(key) => onValueChange?.(String(key ?? ""))}
			isDisabled={disabled ?? props.isDisabled}
		>
			{children}
		</HeroSelect>
	);
}
export function SelectTrigger({
	children,
	...props
}: Omit<ComponentProps<typeof HeroSelect.Trigger>, "children"> & {
	children?: import("react").ReactNode;
}) {
	return (
		<HeroSelect.Trigger {...props}>
			{children}
			<HeroSelect.Indicator />
		</HeroSelect.Trigger>
	);
}
export function SelectValue({
	placeholder,
	...props
}: ComponentProps<typeof HeroSelect.Value> & { placeholder?: string }) {
	const { t } = useI18n();
	return (
		<HeroSelect.Value {...props}>
			{({ selectedText }) => selectedText || placeholder || t("support.select", "Select")}
		</HeroSelect.Value>
	);
}
export function SelectContent({
	children,
	className,
	...props
}: ComponentProps<typeof HeroSelect.Popover>) {
	return (
		<HeroSelect.Popover {...props} className={cn("max-h-80", className)}>
			<SlidingListBox>{children}</SlidingListBox>
		</HeroSelect.Popover>
	);
}
export function SelectItem({
	value,
	disabled,
	children,
	...props
}: Omit<
	Omit<ComponentProps<typeof ListBox.Item>, "children"> & {
		children?: import("react").ReactNode;
	},
	"id"
> & { value: string; disabled?: boolean }) {
	return (
		<ListBox.Item
			{...props}
			id={value}
			textValue={props.textValue ?? (typeof children === "string" ? children : value)}
			isDisabled={disabled ?? props.isDisabled}
		>
			{children}
			<ListBox.ItemIndicator />
		</ListBox.Item>
	);
}
export const SelectGroup = ListBox.Section;
export const SelectLabel = Label;
export const SelectSeparator = Separator;
