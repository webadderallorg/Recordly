import { ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { type ComponentProps } from "react";
import { SlidingHighlightGroup } from "./sliding-highlight";

export function SlidingToggleButtonGroup({
	previewSelection,
	...props
}: ComponentProps<typeof ToggleButtonGroup> & { previewSelection?: boolean }) {
	return (
		<SlidingHighlightGroup
			items=".toggle-button"
			selection={props.selectionMode !== "multiple"}
			previewSelection={previewSelection}
			className={props.fullWidth ? "w-full" : "inline-flex max-w-full"}
		>
			<ToggleButtonGroup {...props} />
		</SlidingHighlightGroup>
	);
}

type Props = Omit<ComponentProps<typeof ToggleButtonGroup>, "onSelectionChange" | "size"> & {
	value?: string | string[];
	defaultValue?: string | string[];
	disabled?: boolean;
	size?: "default" | "sm" | "lg";
	variant?: "default" | "outline";
} & (
		| { type: "single"; onValueChange?: (value: string) => void }
		| { type: "multiple"; onValueChange?: (value: string[]) => void }
	);
const keys = (value?: string | string[]) =>
	value === undefined ? undefined : Array.isArray(value) ? value : value ? [value] : [];
export function ToggleGroup({
	type,
	value,
	defaultValue,
	onValueChange,
	disabled,
	size,
	variant: _variant,
	...props
}: Props) {
	return (
		<SlidingToggleButtonGroup
			{...props}
			selectionMode={type}
			selectedKeys={keys(value) ?? props.selectedKeys}
			defaultSelectedKeys={keys(defaultValue) ?? props.defaultSelectedKeys}
			isDisabled={disabled ?? props.isDisabled}
			size={size === "default" ? "md" : size}
			onSelectionChange={(selection) => {
				const values = Array.from(selection, String);
				if (type === "single")
					(onValueChange as ((v: string) => void) | undefined)?.(values[0] ?? "");
				else (onValueChange as ((v: string[]) => void) | undefined)?.(values);
			}}
		/>
	);
}
export function ToggleGroupItem({
	value,
	disabled,
	...props
}: Omit<ComponentProps<typeof ToggleButton>, "id"> & {
	value: string;
	disabled?: boolean;
	title?: string;
}) {
	return <ToggleButton {...props} id={value} isDisabled={disabled ?? props.isDisabled} />;
}
