import { ExtensionType, extensions, type Renderer, RendererType, type VideoSource } from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getPreviewUploadPreference, setPreviewUploadPreference } from "./previewUploadPreference";
import {
	enableExperimentalVideoUpload,
	previewVideoUploadMethod,
	registerExperimentalVideoUpload,
	uploadPreviewVideo,
} from "./previewVideoUpload";

function uploadInputs(width = 1920, height = 1080) {
	const media = {} as HTMLVideoElement;
	const source = {
		resource: media,
		isValid: true,
		resourceWidth: width,
		resourceHeight: height,
		pixelWidth: width,
		pixelHeight: height,
	};
	const texture = {
		target: 3553,
		internalFormat: 32856,
		format: 6408,
		type: 5121,
		width,
		height,
	};
	const gl = {
		texImage2D: vi.fn(),
		texSubImage2D: vi.fn(),
		pixelStorei: vi.fn(),
		generateMipmap: vi.fn(),
	};
	const upload = () =>
		uploadPreviewVideo(
			source as unknown as VideoSource,
			texture,
			gl as unknown as WebGL2RenderingContext,
		);
	return { source, texture, media, upload, gl };
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("experimental WebGL video uploader", () => {
	it("registers only on opt-in and selects only a WebGL2 preview renderer", () => {
		const add = vi.spyOn(extensions, "add");
		const getAppSetting = vi.fn(() => "true");
		const setAppSetting = vi.fn(() => true);
		vi.stubGlobal("electronAPI", { getAppSetting, setAppSetting });
		expect(registerExperimentalVideoUpload()).toBe(false);
		expect(add).not.toHaveBeenCalled();

		setAppSetting.mockReturnValueOnce(false);
		expect(setPreviewUploadPreference(true)).toBe(false);
		expect(getPreviewUploadPreference()).toBe(false);
		expect(setPreviewUploadPreference(true)).toBe(true);
		expect(setAppSetting).toHaveBeenLastCalledWith(
			"recordly.preview.experimentalWebGL2Upload",
			true,
		);
		expect(getPreviewUploadPreference()).toBe(true);
		expect(getAppSetting).toHaveBeenCalledOnce();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		add.mockImplementationOnce(() => {
			throw new Error("unavailable");
		});
		expect(registerExperimentalVideoUpload()).toBe(false);
		expect(warn).toHaveBeenCalledOnce();
		add.mockClear();
		expect(registerExperimentalVideoUpload()).toBe(true);
		expect(registerExperimentalVideoUpload()).toBe(true);
		expect(add).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				extension: {
					type: ExtensionType.TextureUploaderWebGL,
					name: "recordly-preview-video-image",
				},
			}),
		);

		const preview = { type: RendererType.WEBGL, context: { webGLVersion: 2 } } as Renderer;
		const other = { type: RendererType.WEBGL, context: { webGLVersion: 2 } } as Renderer;
		const legacy = { type: RendererType.WEBGL, context: { webGLVersion: 1 } } as Renderer;
		const webgpu = { type: RendererType.WEBGPU } as Renderer;
		for (const renderer of [preview, legacy, webgpu]) enableExperimentalVideoUpload(renderer);
		const source = {} as VideoSource;
		expect(previewVideoUploadMethod(preview, source)).toBe("recordly-preview-video-image");
		expect(
			[other, legacy, webgpu].map((renderer) => previewVideoUploadMethod(renderer, source)),
		).toEqual(["video", "video", "video"]);
		expect(setPreviewUploadPreference(false)).toBe(true);
		expect(registerExperimentalVideoUpload()).toBe(false);
		// Opt-out must not change a texture path underneath the active player.
		expect(previewVideoUploadMethod(preview, source)).toBe("recordly-preview-video-image");
	});

	it("falls back on an exception without repeatedly retrying the same source", () => {
		const { source, gl, media, upload, texture } = uploadInputs();
		const renderer = { type: RendererType.WEBGL, context: { webGLVersion: 2 } } as Renderer;
		enableExperimentalVideoUpload(renderer);
		const video = source as unknown as VideoSource;
		expect(previewVideoUploadMethod(renderer, video)).toBe("recordly-preview-video-image");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		gl.texImage2D.mockImplementationOnce(() => {
			throw new Error("unsupported");
		});
		upload();
		expect(warn).toHaveBeenCalledOnce();
		expect(gl.texSubImage2D).toHaveBeenCalledExactlyOnceWith(
			texture.target,
			0,
			0,
			0,
			1920,
			1080,
			texture.format,
			texture.type,
			media,
		);
		expect(video.uploadMethodId).toBe("video");
		expect(previewVideoUploadMethod(renderer, video)).toBe("video");
		expect(previewVideoUploadMethod(renderer, {} as VideoSource)).toBe(
			"recordly-preview-video-image",
		);
	});

	it("reuses Pixi's level, target, type and formats for a full-size update", () => {
		const { upload, gl, media, texture } = uploadInputs();
		upload();
		expect(gl.texImage2D).toHaveBeenCalledExactlyOnceWith(
			texture.target,
			0,
			texture.internalFormat,
			1920,
			1080,
			0,
			texture.format,
			texture.type,
			media,
		);
		expect(gl.texSubImage2D).not.toHaveBeenCalled();
		expect(gl.pixelStorei).not.toHaveBeenCalled();
		expect(gl.generateMipmap).not.toHaveBeenCalled();
	});

	it("accounts for a new frame size when switching to a proxy", () => {
		const { upload, gl, source, texture, media } = uploadInputs();
		Object.assign(source, {
			pixelWidth: 960,
			pixelHeight: 540,
			resourceWidth: 960,
			resourceHeight: 540,
		});
		upload();
		expect(gl.texImage2D).toHaveBeenCalledExactlyOnceWith(
			texture.target,
			0,
			texture.internalFormat,
			960,
			540,
			0,
			texture.format,
			texture.type,
			media,
		);
		expect(texture).toMatchObject({ width: 960, height: 540 });
	});

	it("keeps the normal sub-image path for a padded texture", () => {
		const { upload, gl, source, texture, media } = uploadInputs();
		Object.assign(source, { resourceWidth: 960, resourceHeight: 540 });
		upload();
		expect(gl.texImage2D).not.toHaveBeenCalled();
		expect(gl.texSubImage2D).toHaveBeenCalledExactlyOnceWith(
			texture.target,
			0,
			0,
			0,
			960,
			540,
			texture.format,
			texture.type,
			media,
		);
	});

	it("uses an empty placeholder for a source without a frame, then restores its dimensions", () => {
		const { upload, gl, source, texture, media } = uploadInputs();
		source.isValid = false;
		upload();
		expect(gl.texImage2D).toHaveBeenCalledExactlyOnceWith(
			texture.target,
			0,
			texture.internalFormat,
			1,
			1,
			0,
			texture.format,
			texture.type,
			null,
		);
		expect(texture).toMatchObject({ width: 1, height: 1 });
		source.isValid = true;
		upload();
		expect(gl.texImage2D).toHaveBeenLastCalledWith(
			texture.target,
			0,
			texture.internalFormat,
			1920,
			1080,
			0,
			texture.format,
			texture.type,
			media,
		);
		expect(texture).toMatchObject({ width: 1920, height: 1080 });
	});
});
