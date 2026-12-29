import { type Container, Filter, GlProgram, GpuProgram } from "pixi.js";
import { vertexGlsl, vertexWgsl } from "./filterVertices";
import { waterRippleWave } from "./waterRipple";

// The inner and outer slopes of the wave refract in opposite directions.
// The smooth envelope returns to unmodified pixels on both sides of the crest.
const fragmentGlsl = `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uInputSize, uInputPixel, uInputClamp, uOutputFrame, uGlobalFrame;
uniform vec4 uWave;
uniform float uStrength;
void main() {
    vec2 origin = uOutputFrame.xy + uGlobalFrame.xy * uInputSize.xy * uInputPixel.zw;
    vec2 delta = vTextureCoord * uInputSize.xy + origin - uWave.xy;
    float d = length(delta);
    float t = clamp((d - uWave.z) / uWave.w, -1.0, 1.0);
    float offset = sin(4.5*t) * (1.0 - smoothstep(0.0, 1.0, abs(t))) * uStrength;
    vec2 uv = vTextureCoord + delta / max(d, 0.25*uWave.w) * offset * uInputSize.zw;
    finalColor = texture(uTexture, clamp(uv, uInputClamp.xy, uInputClamp.zw));
}`;

const fragmentWgsl = `
struct GlobalFilterUniforms {
    uInputSize:vec4<f32>, uInputPixel:vec4<f32>, uInputClamp:vec4<f32>,
    uOutputFrame:vec4<f32>, uGlobalFrame:vec4<f32>, uOutputTexture:vec4<f32>,
};
struct WaveUniforms { uWave:vec4<f32>, uStrength:f32 };
@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(0) var<uniform> waveUniforms: WaveUniforms;
@fragment
fn mainFragment(@location(0) uv:vec2<f32>) -> @location(0) vec4<f32> {
    let wave = waveUniforms.uWave;
    let origin = gfu.uOutputFrame.xy + gfu.uGlobalFrame.xy * gfu.uInputSize.xy * gfu.uInputPixel.zw;
    let delta = uv * gfu.uInputSize.xy + origin - wave.xy;
    let d = length(delta);
    let t = clamp((d - wave.z) / wave.w, -1.0, 1.0);
    let shift = sin(4.5*t) * (1.0 - smoothstep(0.0, 1.0, abs(t))) * waveUniforms.uStrength;
    let coord = uv + delta / max(d, 0.25*wave.w) * shift * gfu.uInputSize.zw;
    return textureSample(uTexture, uSampler, clamp(coord, gfu.uInputClamp.xy, gfu.uInputClamp.zw));
}`;

export class WaterRippleFilter extends Filter {
	private wave = waterRippleWave(0, 0, 0);

	constructor(private readonly crest: Container) {
		super({
			resolution: "inherit",
			glProgram: GlProgram.from({
				vertex: vertexGlsl,
				fragment: fragmentGlsl,
				name: "water-ripple",
			}),
			gpuProgram: GpuProgram.from({
				vertex: { source: vertexWgsl, entryPoint: "mainVertex" },
				fragment: { source: fragmentWgsl, entryPoint: "mainFragment" },
			}),
			resources: {
				waveUniforms: {
					uWave: { value: new Float32Array(4), type: "vec4<f32>" },
					uStrength: { value: 0, type: "f32" },
				},
			},
		});
		this.enabled = false;
	}

	setWave(size: number, progress: number, strength: number) {
		this.wave = waterRippleWave(size, progress, strength);
	}

	override apply(...args: Parameters<Filter["apply"]>) {
		// Read the final camera transform after zoom and crop have been applied.
		const { a, b, tx, ty } = this.crest.getGlobalTransform();
		const scale = Math.hypot(a, b);
		const uniforms = this.resources.waveUniforms.uniforms;
		uniforms.uWave.set([
			tx,
			ty,
			this.wave.radius * scale,
			Math.max(1, this.wave.width * scale),
		]);
		uniforms.uStrength = this.wave.strength * scale;
		super.apply(...args);
	}
}
