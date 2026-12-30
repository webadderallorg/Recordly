import { Keyboard, Pen } from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import { annotationTools } from "../annotationTools";
import type { AnnotationType } from "../types";
import styles from "./ItemGlass.module.css";

export function AnnotationLabel({
	type,
	text,
	time,
}: {
	type: AnnotationType;
	text: string;
	time: string;
}) {
	const t = useScopedT("editor");
	const te = useScopedT("editing");
	if (type === "shortcut")
		return (
			<div className={styles.blockLabel} title={text + " · " + time}>
				<Keyboard aria-hidden="true" />
				<span>{text}</span>
			</div>
		);
	const tool = type === "drawing" ? null : annotationTools[type];
	const Icon = tool?.icon ?? Pen;
	const name =
		type === "blur" ? te("mask", "Mask") : tool ? t(tool.label) : te("drawing", "Drawing");
	const caption = type === "text" && text ? text : name;
	return (
		<div className={styles.blockLabel} title={`${caption} · ${time}`}>
			<Icon aria-hidden="true" />
			<span>{caption}</span>
		</div>
	);
}
