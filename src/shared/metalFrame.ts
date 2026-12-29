// Must match the packed float4 fields in MetalVideoExport.swift.
export const METAL_FRAME_FLOATS = 14 * 4;

export type MetalLayers = { images: string[]; commands: Float32Array };
