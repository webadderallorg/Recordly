import { ToggleButton } from "@heroui/react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type Props = Omit<ComponentProps<typeof ToggleButton>, "size" | "variant"> & {
	pressed?: boolean;
	onPressedChange?: (value: boolean) => void;
	disabled?: boolean;
	size?: "default" | "sm" | "lg";
	variant?: "default" | "outline";
};
export function Toggle({ pressed, onPressedChange, disabled, size, variant, ...props }: Props) {
	return (
		<ToggleButton
			{...props}
			isSelected={pressed ?? props.isSelected}
			onChange={onPressedChange ?? props.onChange}
			isDisabled={disabled ?? props.isDisabled}
			size={size === "default" ? "md" : size}
			variant="ghost"
			className={(state) =>
				cn(
					variant === "outline" && "border border-border bg-transparent",
					typeof props.className === "function"
						? props.className(state)
						: props.className,
				)
			}
		/>
	);
}
