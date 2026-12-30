import { ArrowRight, BoundingBox, ImageSquare, TextT } from "@/components/ui/icons";
import type { AnnotationType } from "./types";

export const annotationTools = {
	text: { icon: TextT, label: "annotations.text" },
	image: { icon: ImageSquare, label: "annotations.image" },
	figure: { icon: ArrowRight, label: "annotations.arrow" },
	blur: { icon: BoundingBox, label: "annotations.blur" },
} as const satisfies Record<
	Exclude<AnnotationType, "shortcut" | "drawing">,
	{ icon: typeof TextT; label: string }
>;
