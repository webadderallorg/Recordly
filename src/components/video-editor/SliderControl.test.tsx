import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SliderControl } from "./SliderControl";

const controls = vi.hoisted(() => ({
	slider: vi.fn(
		({
			children,
		}: {
			children: ReactNode;
			onChange: (value: number) => void;
			onChangeEnd: () => void;
		}) => children,
	),
	track: vi.fn((_props: { onPointerDownCapture: (event: { button: number }) => void }) => null),
}));
vi.mock("@heroui/react", () => ({
	Label: "label",
	Slider: Object.assign(controls.slider, { Track: controls.track, Fill: "div", Thumb: "div" }),
}));

it("commits the last snapped drag value even if it returns to the rendered value before a rerender", () => {
	const onChange = vi.fn();
	const onCommit = vi.fn();
	renderToStaticMarkup(
		<SliderControl
			label="Strength"
			min={1}
			max={20}
			step={1}
			value={12}
			formatValue={String}
			onChange={onChange}
			onCommit={onCommit}
		/>,
	);
	const slider = controls.slider.mock.calls[0][0];
	controls.track.mock.calls[0][0].onPointerDownCapture({ button: 0 });
	slider.onChange(17.9);
	slider.onChange(18.1);
	slider.onChange(12.1);
	expect(onChange.mock.calls).toEqual([[18], [12]]);
	expect(onCommit).not.toHaveBeenCalled();
	slider.onChangeEnd();
	slider.onChangeEnd();
	expect(onCommit).toHaveBeenCalledExactlyOnceWith(12);
	// Keyboard changes outside a drag still commit immediately.
	slider.onChange(13);
	expect(onCommit).toHaveBeenLastCalledWith(13);
});
