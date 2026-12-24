import { z } from "zod";

const coordinate = z.number().min(0).max(100);
const color = z.string().regex(/^#[a-fA-F0-9]{6}([a-fA-F0-9]{2})?$/);
const offset = z.number().min(-200).max(200).default(0);
const motion = z.strictObject({
	anchor: z.enum(["overlay", "cursor"]).default("overlay"),
	trigger: z.enum(["start", "press"]).default("start"),
	easing: z.enum(["linear", "smooth", "easeOut"]).default("smooth"),
	keys: z
		.array(
			z.strictObject({
				atMs: z.int().min(0).max(86400000),
				dx: offset,
				dy: offset,
				scale: z.number().min(0.01).max(8).default(1),
				rotation: z.number().min(-1440).max(1440).default(0),
				opacity: z.number().min(0).max(1).default(1),
			}),
		)
		.min(2)
		.max(64)
		.refine(
			(keys) => keys[0].atMs === 0 && keys.every((k, i) => !i || k.atMs > keys[i - 1].atMs),
			"Start at 0 and use strictly increasing times.",
		),
});
const bounds = {
	x: coordinate,
	y: coordinate,
	width: coordinate.min(1),
	height: coordinate.min(1),
};
const shape = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("ellipse"), ...bounds, color }),
	z.strictObject({
		kind: z.literal("rectangle"),
		...bounds,
		color,
		radius: coordinate.max(50).default(0),
	}),
	z.strictObject({
		kind: z.literal("polygon"),
		points: z
			.array(z.strictObject({ x: coordinate, y: coordinate }))
			.min(3)
			.max(64),
		color,
	}),
	z.strictObject({
		kind: z.literal("line"),
		points: z
			.array(z.strictObject({ x: coordinate, y: coordinate }))
			.min(2)
			.max(64),
		color,
		stroke: z.number().min(0.1).max(25),
	}),
]);
export function registerEffects({ tool, send, revision }) {
	tool(
		"edit_effect",
		"Create custom motion graphics from layered primitives, animate an existing text/image/arrow by ID, or clear its animation. Draw uses a local 0–100 coordinate system and #RRGGBB or #RRGGBBAA colors. Set aspect to the artwork width/height ratio. Overlay box and dx/dy offsets use percentages of the recording. Key times are relative to overlay start, first at 0. Each key resets omitted properties to identity. Rotation is clockwise degrees. Cursor anchor follows recorded telemetry. Only use trigger press if the user explicitly requests a click effect. It replays the animation on press, hiding between plays. Never animate privacy masks.",
		{
			revision,
			edit: z.discriminatedUnion("op", [
				z.strictObject({
					op: z.literal("draw"),
					startMs: z.int().nonnegative(),
					endMs: z.int().positive(),
					...bounds,
					aspect: z.number().min(0.1).max(10).default(1),
					layers: z.array(shape).min(1).max(32),
					motion: motion.optional(),
				}),
				z.strictObject({
					op: z.literal("animate"),
					id: z.string().min(1).max(160),
					motion,
				}),
				z.strictObject({ op: z.literal("clear"), id: z.string().min(1).max(160) }),
			]),
		},
		({ revision, edit }) =>
			send({ kind: "edit", revision, edit: { action: "effects", ...edit } }),
		false,
	);
}
