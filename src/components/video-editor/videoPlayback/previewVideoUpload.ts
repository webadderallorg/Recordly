import { ExtensionType, extensions, type Renderer, RendererType, type VideoSource } from "pixi.js";
import { getPreviewUploadPreference } from "./previewUploadPreference";

const VIDEO_UPLOAD_ID = "recordly-preview-video-image";
const enabledRenderers = new WeakSet<Renderer>();
const failedSources = new WeakSet<VideoSource>();
let registered = false;

type VideoUploadTarget = {
	target: number;
	internalFormat: number;
	format: number;
	type: number;
	width: number;
	height: number;
};

/** Only for the editor's WebGL2 video source, never canvas masks or export textures. */
export function uploadPreviewVideo(
	source: VideoSource,
	texture: VideoUploadTarget,
	gl: WebGL2RenderingContext,
): void {
	const { target, internalFormat, format, type } = texture;
	if (!source.isValid) {
		gl.texImage2D(target, 0, internalFormat, 1, 1, 0, format, type, null);
		texture.width = 1;
		texture.height = 1;
		return;
	}

	const {
		resource,
		pixelWidth: width,
		pixelHeight: height,
		resourceWidth,
		resourceHeight,
	} = source;
	const padded = resourceWidth < width || resourceHeight < height;
	if (!padded) {
		// Re-specifying a full image lets Chromium use the decoder surface directly
		// on some drivers. Pixi still owns pixel store, sampler and mipmap state.
		try {
			gl.texImage2D(target, 0, internalFormat, width, height, 0, format, type, resource);
			texture.width = width;
			texture.height = height;
			return;
		} catch (error) {
			// Retry this frame as a sub-image and use Pixi for subsequent updates.
			failedSources.add(source);
			source.uploadMethodId = "video";
			console.warn("Direct video upload failed; using the default preview uploader.", error);
		}
	}

	if (texture.width !== width || texture.height !== height) {
		gl.texImage2D(target, 0, internalFormat, width, height, 0, format, type, null);
	}
	gl.texSubImage2D(
		target,
		0,
		0,
		0,
		Math.min(resourceWidth, width),
		Math.min(resourceHeight, height),
		format,
		type,
		resource,
	);
	texture.width = width;
	texture.height = height;
}

/** Pixi snapshots its uploader registry when constructing each renderer. */
export function registerExperimentalVideoUpload(): boolean {
	if (!getPreviewUploadPreference()) return false;
	if (registered) return true;
	try {
		extensions.add({
			extension: { type: ExtensionType.TextureUploaderWebGL, name: VIDEO_UPLOAD_ID },
			id: VIDEO_UPLOAD_ID,
			upload: uploadPreviewVideo,
		});
		registered = true;
	} catch (error) {
		console.warn("Could not register the experimental preview uploader.", error);
	}
	return registered;
}

export function enableExperimentalVideoUpload(renderer: Renderer): void {
	if (
		renderer.type === RendererType.WEBGL &&
		"context" in renderer &&
		renderer.context.webGLVersion === 2
	) {
		enabledRenderers.add(renderer);
	}
}

export function previewVideoUploadMethod(renderer: Renderer, source: VideoSource): string {
	return enabledRenderers.has(renderer) && !failedSources.has(source) ? VIDEO_UPLOAD_ID : "video";
}
