import { Meter } from "@heroui/react";
import { useScopedT } from "@/contexts/I18nContext";
export function AudioLevelMeter({
	level,
	className,
	label,
}: {
	level: number;
	className?: string;
	label?: string;
}) {
	const t = useScopedT("capture");
	return (
		<Meter
			aria-label={label ?? t("microphoneLevel")}
			value={Math.min(100, Math.max(0, level))}
			minValue={0}
			maxValue={100}
			size="sm"
			color={level > 85 ? "danger" : level > 65 ? "warning" : "accent"}
			className={className}
		>
			<Meter.Track>
				<Meter.Fill />
			</Meter.Track>
		</Meter>
	);
}
