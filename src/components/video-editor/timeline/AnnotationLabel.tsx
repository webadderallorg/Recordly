import { Pen } from "@/components/ui/icons";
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
