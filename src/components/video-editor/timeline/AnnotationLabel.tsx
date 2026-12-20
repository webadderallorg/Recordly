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
	const { icon: Icon, label } = annotationTools[type];
	const name = type === "blur" ? te("mask", "Mask") : t(label);
	const caption = type === "text" && text ? text : name;
	return (
		<div className={styles.blockLabel} title={`${caption} · ${time}`}>
			<Icon aria-hidden="true" />
			<span>{caption}</span>
		</div>
	);
}
