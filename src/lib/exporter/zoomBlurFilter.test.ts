import { describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => ({
	Filter: class {
		enabled = true;
		antialias = "inherit";
		padding = 0;
		resources: Record<string, { uniforms: Record<string, unknown> }> = {};

		constructor(
			options: { resources?: Record<string, Record<string, { value: unknown }>> } = {},
		) {
			for (const [name, group] of Object.entries(options.resources ?? {})) {
				const uniforms: Record<string, unknown> = {};
				for (const [key, uniform] of Object.entries(group)) {
					const rawValue = (uniform as { value: unknown }).value;
					uniforms[key] =
						rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)
							? { ...(rawValue as Record<string, unknown>) }
							: rawValue;
				}
				this.resources[name] = { uniforms };
			}
		}
	},
	GlProgram: { from: vi.fn(() => ({})) },
	GpuProgram: { from: vi.fn(() => ({})) },
}));

import { createVideoBlurFilters } from "./videoBlurFilters";
import { ZoomBlurFilter } from "./zoomBlurFilter";

describe("ZoomBlurFilter", () => {
	it("disables rendering when strength is negligible or maxKernelSize is zero", () => {
		const filter = new ZoomBlurFilter({ strength: 0, maxKernelSize: 32 });
		expect(filter.enabled).toBe(false);
		expect(filter.resources.zoomBlurUniforms.uniforms.uSampleCount).toBe(0);

		filter.strength = 0.00005;
		expect(filter.enabled).toBe(false);
		expect(filter.resources.zoomBlurUniforms.uniforms.uSampleCount).toBe(0);

		filter.strength = 0.25;
		expect(filter.enabled).toBe(true);
		expect(filter.resources.zoomBlurUniforms.uniforms.uSampleCount).toBe(32);

		filter.maxKernelSize = 0;
		expect(filter.enabled).toBe(false);
		expect(filter.resources.zoomBlurUniforms.uniforms.uSampleCount).toBe(0);

		filter.maxKernelSize = 32;
		filter.strength = Number.NaN;
		expect(filter.enabled).toBe(false);
		expect(filter.resources.zoomBlurUniforms.uniforms.uSampleCount).toBe(0);
	});

	it("scales active sample count smoothly with blur strength up to maxKernelSize", () => {
		const filter = new ZoomBlurFilter({ strength: 0.01, maxKernelSize: 32 });
		const subtleSamples = filter.resources.zoomBlurUniforms.uniforms.uSampleCount as number;
		expect(subtleSamples).toBe(8);

		filter.strength = 0.08;
		const midSamples = filter.resources.zoomBlurUniforms.uniforms.uSampleCount as number;
		expect(midSamples).toBe(16);

		filter.strength = 0.2;
		const peakSamples = filter.resources.zoomBlurUniforms.uniforms.uSampleCount as number;
		expect(peakSamples).toBe(32);

		filter.maxKernelSize = 64;
		expect(filter.resources.zoomBlurUniforms.uniforms.uSampleCount).toBe(32);
	});
});

describe("createVideoBlurFilters", () => {
	it("preserves antialiased filter input while keeping blur filters initially disabled", () => {
		const { zoom, motion } = createVideoBlurFilters();
		expect(zoom.antialias).toBe("on");
		expect(motion.antialias).toBe("on");
		expect(zoom.enabled).toBe(false);
		expect(motion.enabled).toBe(false);
	});
});
