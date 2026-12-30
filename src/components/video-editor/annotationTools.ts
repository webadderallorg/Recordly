import { ArrowRight, BoundingBox, ImageSquare, SunIcon, TextT } from "@/components/ui/icons";
import type { AnnotationType } from "./types";

export const annotationTools = {
	text: { icon: TextT, label: "annotations.text" },
	image: { icon: ImageSquare, label: "annotations.image" },
	figure: { icon: ArrowRight, label: "annotations.arrow" },
	spotlight: { icon: SunIcon, label: "annotations.spotlight" },
	blur: { icon: BoundingBox, label: "annotations.blur" },
} as const satisfies Record<
	Exclude<AnnotationType, "shortcut">,
	{ icon: typeof TextT; label: string }
>;
