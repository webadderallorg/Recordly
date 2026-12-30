import AVFoundation
import ImageIO
import Metal
import MetalPerformanceShaders
import VideoToolbox

struct ExportPlan: Decodable {
    struct Pose: Decodable {
        let scale, x, y: Double
    }
    let inputPath, outputPath, backgroundColor: String
    let width, height, contentWidth, contentHeight, offsetX, offsetY, bitrate: Int
    let frameRate, durationSec: Double
    let framesPath, cursorPath, clicksPath, webcamInputPath: String?
    let webcamTimeOffsetMs, shadowPadding: Double?
    let shadowPath, wallpaperPath, backgroundVideoPath, layersPath: String?
    let layerImages: [String]?
    let backgroundBlurPx: Float?
    let zoomTelemetry: [Pose]?
    let validationStartFrame: Int?
}

struct ExportFailure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

// Frame is packed by buildMetalFrames in renderer coordinates (top-left origin).
let compositor = """
#include <metal_stdlib>
using namespace metal;
struct Frame {
    float4 screen, zoom, pan, camera, mask, cursor, sprite, anchor, click, mark, wave, style, shutter;
};
constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);
constexpr sampler atlasSampler(coord::pixel, address::clamp_to_edge, filter::linear);
using Image = texture2d<half, access::sample>;

float edge(float2 p, float4 rect, float radius, float exponent) {
    float2 q = abs(p - rect.xy - rect.zw * 0.5f) - rect.zw * 0.5f + radius;
    float2 d = max(q, 0.f);
    float corner = length(d);
    if (exponent > 2.f && all(d > 0.f)) {
        float2 v = pow(d, float2(exponent));
        corner = pow(v.x + v.y, 1.f / exponent);
    }
    return corner + min(max(q.x,q.y), 0.f) - radius;
}
// Gaussian coverage of an edge, using the normal CDF's tanh approximation.
float coverage(float distance, float sigma) {
    float t = clamp(distance / max(sigma, .001f), -4.f, 4.f);
    return .5f - .5f*tanh(.79788456f*t*(1.f+.044715f*t*t));
}
half shadow(float2 p, float4 rect, float radius, float exponent, float scale, float strength, float inset) {
    if (scale <= 0.f) return 1.h;
    float a = edge(p-float2(0,12.f*scale),rect,radius,exponent)+inset;
    float b = edge(p-float2(0,2.f*scale),rect,radius,exponent)+inset;
    float feather = inset*.375f;
    float ambient = .24f*strength*coverage(a,length(float2(28.f*scale,feather)));
    float contact = .38f*strength*coverage(b,length(float2(3.f*scale,feather)));
    return half((1.f-ambient)*(1.f-contact));
}
half4 sprite(Image image, float2 uv, float4 tile) {
    if (any(uv < 0.f) || any(uv > 1.f)) return half4(0);
    return image.sample(atlasSampler, tile.xy + uv * tile.zw);
}
half4 masked(Image screen, float2 p, constant Frame &f) {
    float alpha = saturate(.5f-edge(p,f.screen,f.pan.y,4.f));
    float2 uv = (p-f.screen.xy)/f.screen.zw;
    return half4(screen.sample(linearSampler,uv).rgb,1.h)*half(alpha);
}

// Pixi filters the premultiplied, masked video. Keep shadows and the webcam
// out of this pass so only the video silhouette travels through the shutter.
kernel void maskVideo(Image screen [[texture(0)]],
                      texture2d<half,access::write> target [[texture(1)]],
                      constant Frame &f [[buffer(0)]], uint2 id [[thread_position_in_grid]]) {
    target.write(masked(screen,float2(id)+.5f,f),id);
}
// Refract the masked video before sampling the zoom shutter.
float2 refractPoint(float2 p, constant Frame &f) {
    float2 src = p;
    if (f.style.z > 0.f) {
        float2 delta = p-f.wave.xy;
        float d=length(delta);
        float t=clamp((d-f.wave.z)/f.wave.w,-1.f,1.f);
        src += delta/max(d,.25f*f.wave.w)*sin(4.5f*t)*(1.f-smoothstep(0.f,1.f,abs(t)))*f.style.z;
    }
    return src;
}
half4 scene(Image screen, float2 p, constant Frame &f) {
    float2 size = float2(screen.get_width(),screen.get_height());

    if (f.zoom.z > .0001f) {
        float2 delta = (f.zoom.xy-p) * f.zoom.z;
        float4 sum = 0.f;
        float weight = 0.f;
        for (int i=0; i<32; ++i) {
            float t = (float(i)+.5f)/32.f;
            float w = 1.f/(1.f+3.f*(t-.5f)*(t-.5f));
            sum += float4(screen.sample(linearSampler, refractPoint(p + delta * (1.f-t),f)/size))*w;
            weight += w;
        }
        return half4(sum/weight);
    }
    float2 v = float2(f.zoom.w, f.pan.x);
    if (dot(v,v) >= 4.f) {
        float4 sum=0.f;
        float weight=0.f;
        for (int i=0;i<14;++i) {
            float t=(float(i)-6.5f)*2.5f/7.f;
            float w=exp(-.5f*t*t);
            sum += float4(screen.sample(linearSampler,refractPoint(p+v*(.03125f+.3125f*t),f)/size))*w;
            weight+=w;
        }
        return half4(sum/weight);
    }
    if (f.style.z > 0.f) return screen.sample(linearSampler,refractPoint(p,f)/size);
    return masked(screen,p,f);
}

half3 overlay(Image camera, Image softCamera, float2 p, float4 rect, float radius, half3 color, constant Frame &f) {
    float d=edge(p,rect,radius,f.mask.y);
    float sizePx = min(rect.z,rect.w);
    float inset = min(f.mask.z,sizePx/8.f);
    if (d > -2.5f*inset-.5f && f.mask.w>0.f) {
        float strength = min(1.f,200.f*f.mask.w/min(f.camera.z,f.camera.w));
        color *= shadow(p,rect,radius,f.mask.y,f.mask.w,strength,inset);
    }
    if (d<.5f) {
        float2 size=float2(camera.get_width(),camera.get_height());
        float2 cover=size*max(rect.z/size.x,rect.w/size.y);
        float2 uv=.5f+(p-rect.xy-.5f*rect.zw)/cover;
        if(f.style.w>0.f) uv.x=1.f-uv.x;
        half3 face=camera.sample(linearSampler,uv).rgb;
        float alpha=saturate(.5f-d);
        if (inset>0.f) {
            float sigma = inset*.375f;
            float sharp = coverage(d+2.f*inset,sigma);
            face = mix(softCamera.sample(linearSampler,uv).rgb,face,half(sharp));
            alpha *= coverage(d+inset,sigma);
        } else {
            float rim = saturate(.5f+d+sizePx*.0025f);
            face = mix(face,half3(1),half(rim*.26f));
        }
        color=mix(color,face,half(alpha));
    }
    return color;
}

// Coordinates are in output pixels. Textures contain premultiplied sRGB.
half3 drawLayer(Image image, float2 p, constant float4 *layer, half3 color) {
    float2 d = p - layer[1].xy;
    float2 uv = layer[1].zw + float2(dot(d,layer[2].xy),dot(d,float2(-layer[2].y,layer[2].x)));
    if (any(uv<0.f) || uv.x>=image.get_width() || uv.y>=image.get_height()) return color;
    half4 ink = image.sample(atlasSampler,uv)*half(layer[0].w);
    return ink.rgb+color*(1.h-ink.a);
}

// Redact at source resolution before any zoom, ripple or motion filtering.
// One thread per block for pixelation so the whole block uses its mean color.
kernel void redact(texture2d<half,access::read> input [[texture(0)]],
                   texture2d<half,access::write> dest [[texture(1)]],
                   constant uint4 &rect [[buffer(0)]],constant uint4 &params [[buffer(1)]],
                   uint2 id [[thread_position_in_grid]]) {
    if(any(id>=params.xy)) return;
    uint2 start=rect.xy+id*rect.zw/params.xy;
    uint2 end=rect.xy+(id+1u)*rect.zw/params.xy;
    if(params.z==4u) {
        uint rgb=params.w;
        dest.write(half4(half3((rgb>>16)&255u,(rgb>>8)&255u,rgb&255u)/255.h,1.h),start);
        return;
    }
    float4 total=0.f;
    for(uint y=start.y;y<end.y;y++)for(uint x=start.x;x<end.x;x++)total+=float4(input.read(uint2(x,y)));
    half4 avg=half4(total/float((end.x-start.x)*(end.y-start.y)));
    for(uint y=start.y;y<end.y;y++)for(uint x=start.x;x<end.x;x++)dest.write(avg,uint2(x,y));
}

// Manual masks must also cover earlier overlays in the composed scene.
kernel void paint(Image image [[texture(0)]],
                  texture2d<half,access::read_write> dest [[texture(1)]],
                  constant float4 *layer [[buffer(0)]], uint2 id [[thread_position_in_grid]]) {
    half3 color=drawLayer(image,float2(id)+.5f,layer,dest.read(id).rgb);
    dest.write(half4(color,1.h),id);
}

kernel void composite(Image screen [[texture(0)]], Image camera [[texture(1)]],
                      Image cursor [[texture(2)]], Image clicks [[texture(3)]], Image softCamera [[texture(5)]],
                      Image windowShadow [[texture(6)]], Image wallpaper [[texture(7)]],
                      texture2d<half,access::write> output [[texture(4)]],
                      constant Frame &f [[buffer(0)]], constant float4 &background [[buffer(1)]],
                      constant uint &hasWallpaper [[buffer(2)]],
                      array<Image, 16> images [[texture(8)]],
                      constant float4 *layers [[buffer(3)]],
                      constant uint &layerCount [[buffer(4)]],
                      uint2 id [[thread_position_in_grid]]) {
    float2 p = float2(id)+.5f;
    half3 color = hasWallpaper ? wallpaper.sample(atlasSampler,p).rgb : half3(background.rgb);
    if (hasWallpaper==2u) {
        float2 size=float2(wallpaper.get_width(),wallpaper.get_height());
        float2 canvas=float2(output.get_width(),output.get_height());
        float2 cover=size*max(canvas.x/size.x,canvas.y/size.y);
        color=wallpaper.sample(linearSampler,.5f+(p-.5f*canvas)/cover).rgb;
    }
    if (f.screen.z == 0.f) {
        output.write(half4(color,1.h),id);
        return;
    }
    half4 video = scene(screen,p,f);
    if (video.a<1.h && f.pan.z>0.f) {
        float2 loc = (p-f.screen.xy)/f.pan.z + background.w;
        color *= 1.h-windowShadow.sample(atlasSampler,loc).a;
    }
    color=video.rgb+color*(1.h-video.a);
    // The editor filters the entire cursor container, including the click marks.
    float2 v=f.anchor.zw;
    bool pointerNearby = f.cursor.z>0.f && all(abs(p-f.cursor.xy) < float2(length(f.cursor.zw))+abs(v));
    bool clickNearby = f.click.z>0.f && all(abs(p-f.click.xy-.5f*f.click.zw) < .5f*f.click.zw+abs(v));
    if (pointerNearby || clickNearby) {
        int n=dot(v,v)>=4.f?14:1;
        float c=cos(f.style.x),s=sin(f.style.x);
        float2x2 rot=float2x2(float2(c,-s),float2(s,c));
        float4 sum=0.f;
        float weight=0.f;
        for(int i=0;i<n;++i) {
            float t=n==1?0.f:(float(i)-6.5f)*2.5f/7.f;
            float w=exp(-.5f*t*t);
            float2 offset=n==1?float2(0):v*(.03125f+.3125f*t);
            float2 uv=rot*(p-f.cursor.xy+offset)/f.cursor.zw+f.anchor.xy;
            half4 layer = pointerNearby ? sprite(cursor,uv,f.sprite) : half4(0);
            if (clickNearby) {
                half4 ink = sprite(clicks,(p+offset-f.click.xy)/f.click.zw,f.mark);
                layer += ink*(1.h-layer.a);
            }
            sum+=float4(layer)*w;
            weight+=w;
        }
        half4 pointer=half4(sum*(f.style.y/weight));
        color=color*(1.h-pointer.a)+pointer.rgb;
    }
    uint layer=0;
    for(;layer<layerCount && layers[layer*3].y==0.f;layer++)
        color=drawLayer(images[layer],p,layers+layer*3,color);
    if (f.camera.z>0.f && f.camera.w>0.f) {
        bool moving = f.shutter.z>0.f;
        float4 end = moving ? f.shutter : f.camera;
        float2 lo=min(f.camera.xy,end.xy)-f.mask.w*60.f;
        float2 hi=max(f.camera.xy+f.camera.zw,end.xy+end.zw)+f.mask.w*60.f;
        if (all(p>=lo) && all(p<=hi)) {
            if (moving) {
                float3 sum=0.f;
                for(int i=0;i<8;++i) {
                    float t=float(i)/7.f;
                    sum+=float3(overlay(camera,softCamera,p,mix(f.camera,end,t),mix(f.mask.x,f.pan.w,t),color,f));
                }
                color=half3(sum*.125f);
            } else {
                color=overlay(camera,softCamera,p,f.camera,f.mask.x,color,f);
            }
        }
    }
    for(;layer<layerCount;layer++) color=drawLayer(images[layer],p,layers+layer*3,color);
    output.write(half4(color,1.h),id);
}
"""

final class VideoSource {
    private let asset: AVURLAsset
    private let track: AVAssetTrack
    private let useNV12: Bool
    private let duration: Double
    private var decoder: VideoDecoder?

    // Only use video-range NV12 for 8-bit 4:2:0 H.264. Keep AVFoundation's
    // original BGRA conversion for full-range, high-bit-depth and other media.
    private static func supportsNV12(_ format: CMFormatDescription) -> Bool {
        guard CMFormatDescriptionGetMediaSubType(format) == kCMVideoCodecType_H264,
              let extensions = CMFormatDescriptionGetExtensions(format) as? [String: Any],
              extensions[kCMFormatDescriptionExtension_FullRangeVideo as String] as? Bool != true,
              let atoms = extensions[kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms as String] as? [String: Any],
              let config = atoms["avcC"] as? Data, config.count >= 4, config[0] == 1
        else { return false }
        // AVCDecoderConfigurationRecord.AVCProfileIndication: Baseline, Main, High.
        return [66, 77, 100].contains(config[1])
    }

    init(_ path: String) async throws {
        asset = AVURLAsset(url: URL(fileURLWithPath: path))
        guard let track = try await asset.loadTracks(withMediaType: .video).first,
              try await track.load(.preferredTransform).isIdentity,
              abs(try await track.load(.timeRange).start.seconds) < 0.001
        else { throw ExportFailure("Unsupported orientation or timeline") }
        let formats = try await track.load(.formatDescriptions)
        self.track = track
        duration = try await asset.load(.duration).seconds
        useNV12 = formats.count == 1 && Self.supportsNV12(formats[0])
    }

    func frame(at seconds: Double, loop: Bool = false) throws -> CVPixelBuffer {
        guard seconds.isFinite, seconds >= 0, !loop || (duration.isFinite && duration > 0)
        else { throw ExportFailure("Invalid media time") }
        var target = loop ? seconds.truncatingRemainder(dividingBy: duration) : seconds
        // An exact wrap can round just below the duration after subtracting the offset.
        if loop && duration - target < 0.0000005 { target = 0 }
        // Readers only advance. Reopen for reordered footage, loop wraps and
        // long cuts, retaining the cheap sequential path for adjacent samples.
        if let decoder, target + 0.0000005 >= decoder.position, target - decoder.position <= 2 {
            return try decoder.frame(at: target)
        }
        let next = try VideoDecoder(asset: asset, track: track, useNV12: useNV12,
                                    start: max(0, min(target, duration) - 1))
        decoder = next
        return try next.frame(at: target)
    }
}

private final class VideoDecoder {
    let reader: AVAssetReader
    let output: AVAssetReaderTrackOutput
    var current: CMSampleBuffer
    var next: CMSampleBuffer?
    private var timing: AVSampleCursor?
    private let mediaOffset: CMTime

    private var converter: FrameConverter?
    private var converted: CVPixelBuffer?

    private(set) var position = 0.0

    init(asset: AVURLAsset, track: AVAssetTrack, useNV12: Bool, start: Double) throws {
        let reader = try AVAssetReader(asset: asset)
        if start > 0 {
            // Leave preroll so a sample spanning the cut remains available.
            reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 60000),
                                           duration: .positiveInfinity)
        }
        let source = AVAssetReaderTrackOutput(track: track, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: useNV12
                ? kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange : kCVPixelFormatType_32BGRA,
            kCVPixelBufferMetalCompatibilityKey as String: true,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:]
        ])
        source.alwaysCopiesSampleData = false
        guard reader.canAdd(source) else { throw ExportFailure("Unsupported decoder") }
        reader.add(source)
        guard reader.startReading(), let initial = source.copyNextSampleBuffer() else {
            throw reader.error ?? ExportFailure("No video frames")
        }
        self.reader = reader
        output = source
        current = initial
        next = source.copyNextSampleBuffer()
        let cursor = track.makeSampleCursor(presentationTimeStamp: initial.presentationTimeStamp)
        timing = cursor
        mediaOffset = (cursor?.presentationTimeStamp ?? .zero) - initial.presentationTimeStamp
    }

    // Reordered variable-rate MP4 packets can overlap. Chromium holds the
    // earlier frame through its packet duration, even if the next PTS is
    // inside it. Decoded buffers omit that duration, so read the DTS delta
    // from the sample table without decoding another stream.
    private func packetEnd() -> Double {
        let start = current.presentationTimeStamp
        guard let timing, timing.presentationTimeStamp - mediaOffset == start,
              let probe = timing.copy() as? AVSampleCursor,
              probe.stepInDecodeOrder(byCount: 1) == 1 else { return start.seconds }
        let duration = probe.decodeTimeStamp - timing.decodeTimeStamp
        return (start + duration).seconds
    }

    func frame(at seconds: Double) throws -> CVPixelBuffer {
        position = seconds
        while let candidate = next, candidate.presentationTimeStamp.seconds <= seconds + 0.0000005 {
            if packetEnd() > seconds + 0.0000005 { break }
            if timing?.stepInPresentationOrder(byCount: 1) != 1 { timing = nil }
            converted = nil
            current = candidate
            next = output.copyNextSampleBuffer()
        }
        if let error = reader.error { throw error }
        guard let frame = current.imageBuffer else { throw ExportFailure("Missing video frame") }
        // Decode every reference frame, but only convert samples that are
        // actually displayed. Repeated output timestamps can share the surface.
        if CVPixelBufferGetPixelFormatType(frame) == kCVPixelFormatType_32BGRA { return frame }
        if let converted { return converted }
        let converter = try self.converter ?? FrameConverter(frame)
        self.converter = converter
        let result = try converter.convert(frame)
        converted = result
        return result
    }

    deinit { reader.cancelReading() }
}

private struct FrameConverter {
    let pool: CVPixelBufferPool
    let session: VTPixelTransferSession

    init(_ source: CVPixelBuffer) throws {
        let attributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: CVPixelBufferGetWidth(source),
            kCVPixelBufferHeightKey as String: CVPixelBufferGetHeight(source),
            kCVPixelBufferMetalCompatibilityKey as String: true,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:]
        ]
        var pool: CVPixelBufferPool?
        var session: VTPixelTransferSession?
        guard CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &pool) == kCVReturnSuccess,
              let pool, VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &session) == noErr,
              let session else { throw ExportFailure("Unable to prepare video frame conversion") }
        self.pool = pool
        self.session = session
    }

    func convert(_ source: CVPixelBuffer) throws -> CVPixelBuffer {
        var target: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &target) == kCVReturnSuccess,
              let target else { throw ExportFailure("Unable to allocate video frame") }
        let status = VTPixelTransferSessionTransferImage(session, from: source, to: target)
        guard status == noErr else { throw ExportFailure("Video frame conversion failed (\(status))") }
        return target
    }
}

// Keep the CV wrappers and the underlying surfaces alive until Metal completes.
struct Surface {
    let buffer: CVPixelBuffer
    let wrapper: CVMetalTexture
    let texture: MTLTexture
    init(_ buffer: CVPixelBuffer, _ cache: CVMetalTextureCache) throws {
        var result: CVMetalTexture?
        guard CVMetalTextureCacheCreateTextureFromImage(nil, cache, buffer, nil, .bgra8Unorm,
            CVPixelBufferGetWidth(buffer), CVPixelBufferGetHeight(buffer), 0, &result) == kCVReturnSuccess,
            let wrapper = result, let texture = CVMetalTextureGetTexture(wrapper)
        else { throw ExportFailure("Could not map video surface to Metal") }
        self.buffer = buffer
        self.wrapper = wrapper
        self.texture = texture
    }
}

struct PendingFrame {
    let command: MTLCommandBuffer
    let screen: Surface
    let camera: Surface?
    let background: Surface?
    let target: Surface
    let time: CMTime
}

func loadAtlas(_ path: String?, device: MTLDevice) throws -> MTLTexture? {
    guard let path else { return nil }
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          image.width <= 16384, image.height <= 16384,
          let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
          let data = ctx.data, let texture = device.makeTexture(descriptor: .texture2DDescriptor(
            pixelFormat: .rgba8Unorm, width: image.width, height: image.height, mipmapped: false))
    else { throw ExportFailure("Invalid overlay atlas") }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    texture.replace(region: MTLRegionMake2D(0,0,image.width,image.height),
                    mipmapLevel: 0, withBytes: data, bytesPerRow: image.width * 4)
    return texture
}

private struct Redaction {
    let rect: SIMD4<Float>
    let mode, color: UInt32
    let strength: Float

    func apply(
        _ command: MTLCommandBuffer, _ pipeline: MTLComputePipelineState,
        _ input: MTLTexture, _ output: MTLTexture, _ scratch: MTLTexture
    ) throws {
        let w = input.width, h = input.height
        let x = Int(floor(rect.x * Float(w))), y = Int(floor(rect.y * Float(h)))
        let right = min(w, Int(ceil((rect.x + rect.z) * Float(w))))
        let bottom = min(h, Int(ceil((rect.y + rect.w) * Float(h))))
        let left = max(0, x), top = max(0, y)
        if input !== output || mode == 3 {
            guard let copy = command.makeBlitCommandEncoder() else {
                throw ExportFailure("Cannot copy redaction surface")
            }
            if input !== output { copy.copy(from: input, to: output) }
            if mode == 3 { copy.copy(from: input, to: scratch) }
            copy.endEncoding()
        }
        if right <= left || bottom <= top { return }
        let radius = strength * Float(w)
        if mode == 2 {
            guard radius > 0 else { throw ExportFailure("Missing redaction radius") }
            let blur = MPSImageGaussianBlur(device: input.device, sigma: radius)
            blur.edgeMode = .clamp
            blur.encode(commandBuffer: command, sourceTexture: input, destinationTexture: scratch)
        }
        let width = right - left, height = bottom - top
        let block = mode == 3 ? max(4, Int(radius.rounded())) : 1
        let cols = (width + block - 1) / block, rows = (height + block - 1) / block
        var bounds = SIMD4<UInt32>(UInt32(left), UInt32(top), UInt32(width), UInt32(height))
        var args = SIMD4<UInt32>(UInt32(cols), UInt32(rows), mode, color)
        guard let pass = command.makeComputeCommandEncoder() else { throw ExportFailure("Cannot redact source") }
        pass.setComputePipelineState(pipeline)
        pass.setTexture(scratch, index: 0)
        pass.setTexture(output, index: 1)
        pass.setBytes(&bounds, length: 16, index: 0)
        pass.setBytes(&args, length: 16, index: 1)
        pass.dispatchThreads(
            MTLSize(width: cols, height: rows, depth: 1),
            threadsPerThreadgroup: MTLSize(width: 16, height: 16, depth: 1))
        pass.endEncoding()
    }
}

// Retain only textures used in the current frame. Metal command buffers
// keep earlier textures alive until their in-flight work is complete.
private final class LayerStream {
    private let device: MTLDevice
    private let paths: [String]
    private let data: Data
    private var offset = 0
    private var cache = [Int: MTLTexture]()
    private var draws = [SIMD4<Float>]()
    private var textures = [MTLTexture]()
    private(set) var masks = [Redaction]()
    private enum Step { case mask(Redaction), sprite(Int) }
    private var steps = [Step]()
    private(set) var hasSceneMask = false

    init(_ plan: ExportPlan, _ device: MTLDevice) throws {
        self.device = device
        paths = plan.layerImages ?? []
        data =
            try plan.layersPath.map { try Data(contentsOf: URL(fileURLWithPath: $0), options: .mappedIfSafe) }
            ?? Data()
        guard data.count % 48 == 0 else { throw ExportFailure("Incomplete layer commands") }
        if !data.isEmpty {
            let last = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: data.count - 48, as: Float.self) }
            guard last < Float(ceil(plan.frameRate * plan.durationSec)) else {
                throw ExportFailure("Layer extends beyond video")
            }
        }
    }

    func advance(_ index: Int, command: MTLCommandBuffer) throws {
        if data.isEmpty { return }
        steps.removeAll(keepingCapacity: true)
        hasSceneMask = false
        masks.removeAll(keepingCapacity: true)
        textures.removeAll(keepingCapacity: true)
        draws.removeAll(keepingCapacity: true)
        var used = [Int: MTLTexture]()
        try data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            let rows = bytes.bindMemory(to: SIMD4<Float>.self)
            while offset < rows.count {
                let info = rows[offset], rect = rows[offset + 1], transform = rows[offset + 2]
                if info.x > Float(index) { break }
                guard info.x == Float(index) else { throw ExportFailure("Invalid layer timing") }
                offset += 3
                guard let kind = UInt32(exactly: info.y), kind <= 6,
                    let value = UInt32(exactly: info.z)
                else { throw ExportFailure("Invalid layer") }
                if kind >= 2 {
                    guard info.w >= 0, info.w <= 8, rect.z > 0, rect.w > 0,
                        max(abs(rect.x), abs(rect.y), abs(rect.z), abs(rect.w)) <= 1024
                    else { throw ExportFailure("Invalid redaction") }
                    let mode: UInt32 = kind == 5 ? 2 : kind == 6 ? 4 : kind
                    let mask = Redaction(rect: rect, mode: mode, color: value, strength: info.w)
                    if kind >= 5 {
                        steps.append(.mask(mask))
                        hasSceneMask = true
                    } else {
                        masks.append(mask)
                    }
                    continue
                }
                let id = Int(value)
                steps.append(.sprite(textures.count))
                guard textures.count < 16, paths.indices.contains(id),
                    let image = try cache[id] ?? loadAtlas(paths[id], device: device)
                else { throw ExportFailure("Missing Metal layer") }
                used[id] = image
                var drawRect = rect
                // The third transform component carries the reveal radius in source texels.
                if transform.z > 0.25 {
                    let sigma = min(transform.z, 128)
                    let padding = Int(ceil(3 * sigma))
                    let width = image.width + 2 * padding, height = image.height + 2 * padding
                    guard width <= 16384, height <= 16384 else {
                        throw ExportFailure("Shortcut reveal texture exceeds Metal limits")
                    }
                    let descriptor = MTLTextureDescriptor.texture2DDescriptor(
                        pixelFormat: image.pixelFormat, width: width, height: height, mipmapped: false)
                    descriptor.usage = [.shaderRead, .shaderWrite]
                    descriptor.storageMode = .private
                    guard let blurred = device.makeTexture(descriptor: descriptor) else {
                        throw ExportFailure("Unable to allocate shortcut reveal texture")
                    }
                    // Zero sampling gives the source transparent margins without copying the atlas.
                    let blur = MPSImageGaussianBlur(device: device, sigma: sigma)
                    blur.edgeMode = .zero
                    blur.offset = MPSOffset(x: -padding, y: -padding, z: 0)
                    blur.encode(commandBuffer: command, sourceTexture: image, destinationTexture: blurred)
                    drawRect.z += Float(padding)
                    drawRect.w += Float(padding)
                    textures.append(blurred)
                } else {
                    textures.append(image)
                }
                draws.append(contentsOf: [info, drawRect, transform])
            }
        }
        cache = used
    }

    func finish(
        _ command: MTLCommandBuffer, _ paint: MTLComputePipelineState,
        _ redact: MTLComputePipelineState, _ target: MTLTexture, _ scratch: MTLTexture
    ) throws {
        for step in steps {
            switch step {
            case .mask(let mask):
                try mask.apply(command, redact, target, target, scratch)
            case .sprite(let i):
                guard let pass = command.makeComputeCommandEncoder() else {
                    throw ExportFailure("Missing scene encoder")
                }
                pass.setComputePipelineState(paint)
                pass.setTexture(textures[i], index: 0)
                pass.setTexture(target, index: 1)
                draws.withUnsafeBytes { pass.setBytes($0.baseAddress! + 48 * i, length: 48, index: 0) }
                pass.dispatchThreads(
                    MTLSize(width: target.width, height: target.height, depth: 1),
                    threadsPerThreadgroup: MTLSize(width: 16, height: 16, depth: 1))
                pass.endEncoding()
            }
        }
    }

    func bind(_ encoder: MTLComputeCommandEncoder, placeholder: MTLTexture) {
        for i in 0..<16 { encoder.setTexture(i < textures.count ? textures[i] : placeholder, index: 8 + i) }
        var count = hasSceneMask ? 0 : UInt32(textures.count)
        encoder.setBytes(&count, length: 4, index: 4)
        if draws.isEmpty {
            encoder.setBytes(&count, length: 4, index: 3)
        } else {
            draws.withUnsafeBytes { encoder.setBytes($0.baseAddress!, length: $0.count, index: 3) }
        }
    }
}

private func makePipelines(_ device: MTLDevice) async throws -> (
    MTLComputePipelineState, MTLComputePipelineState, MTLComputePipelineState, MTLComputePipelineState
) {
    let library = try await device.makeLibrary(source: compositor, options: nil)
    guard let paintFunction = library.makeFunction(name: "paint"),
        let redactFunction = library.makeFunction(name: "redact"),
        let maskFunction = library.makeFunction(name: "maskVideo"),
        let function = library.makeFunction(name: "composite")
    else { throw ExportFailure("Invalid frame data or missing shader") }
    async let pipeline = device.makeComputePipelineState(function: function)
    async let maskPipeline = device.makeComputePipelineState(function: maskFunction)
    async let redactPipeline = device.makeComputePipelineState(function: redactFunction)
    async let paintPipeline = device.makeComputePipelineState(function: paintFunction)
    return try await (pipeline, maskPipeline, redactPipeline, paintPipeline)
}

func render(_ plan: ExportPlan) async throws {
    guard let device = MTLCreateSystemDefaultDevice(),
          plan.frameRate > 0, plan.frameRate <= 240, plan.durationSec > 0, plan.durationSec <= 86400,
          let rgb = UInt32(plan.backgroundColor.dropFirst(), radix: 16)
    else { throw ExportFailure("Invalid export plan or Metal unavailable") }
    let count = Int(ceil(plan.frameRate * plan.durationSec))
    guard (plan.zoomTelemetry?.count ?? count) == count else { throw ExportFailure("Missing camera samples") }
    let shaderSize = 13 * MemoryLayout<SIMD4<Float>>.stride
    // One additional float4 carries CPU-only decoder timing.
    let stride = shaderSize + MemoryLayout<SIMD4<Float>>.stride
    let extraLayers = plan.layersPath != nil || plan.backgroundVideoPath != nil
    let header = extraLayers ? 4 : 0
    let frames = try plan.framesPath.map { try Data(contentsOf: URL(fileURLWithPath: $0), options: .mappedIfSafe) }
    guard (frames?.count ?? count*stride) == count*stride + header,
          !extraLayers || frames?.prefix(4) == Data("LYR1".utf8),
          let queue = device.makeCommandQueue() else { throw ExportFailure("Invalid frame data or missing Metal queue") }
    // Prepare independent resources while AVFoundation opens the encoder.
    async let screenSource = VideoSource(plan.inputPath)
    async let cameraSource: VideoSource? = {
        guard let path = plan.webcamInputPath else { return nil }
        return try await VideoSource(path)
    }()
    async let backgroundSource: VideoSource? = {
        guard let path = plan.backgroundVideoPath else { return nil }
        return try await VideoSource(path)
    }()
    async let overlays = (loadAtlas(plan.cursorPath, device: device),
                          loadAtlas(plan.clicksPath, device: device),
                          loadAtlas(plan.wallpaperPath, device: device),
                          loadAtlas(plan.shadowPath, device: device))
    async let pipelines = makePipelines(device)
    // One serial command queue orders access to the two reusable intermediates.
    var maskedVideo: MTLTexture?
    var softCamera: MTLTexture?
    var gaussian: MPSImageGaussianBlur?
    func intermediate(_ width: Int, _ height: Int) throws -> MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        descriptor.usage = [.shaderRead, .shaderWrite]
        descriptor.storageMode = .private
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw ExportFailure("Unable to allocate Metal intermediate")
        }
        return texture
    }
    var metalCache: CVMetalTextureCache?
    guard CVMetalTextureCacheCreate(nil,nil,device,nil,&metalCache) == kCVReturnSuccess,
          let cache = metalCache else { throw ExportFailure("Cannot create Metal texture cache") }
    var background = SIMD4<Float>(Float(rgb >> 16)/255, Float((rgb >> 8) & 255)/255, Float(rgb & 255)/255, Float(plan.shadowPadding ?? 0))
    let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: plan.outputPath), fileType: .mp4)
    // Publish complete samples for concurrent validation. AVAssetWriter
    // replaces the fragment index with a normal MP4 index at finishWriting.
    if plan.validationStartFrame != nil {
        writer.movieFragmentInterval = CMTime(value: 1, timescale: 1)
    }
    // The recorder, cursor atlas and wallpaper use sRGB. Match the recorder's
    // fallback on systems without an sRGB transfer tag for AVAssetWriter.
    let transfer: String
    if #available(macOS 15.0, *) {
        transfer = AVVideoTransferFunction_IEC_sRGB
    } else {
        transfer = AVVideoTransferFunction_ITU_R_709_2
    }
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: plan.width, AVVideoHeightKey: plan.height,
        AVVideoColorPropertiesKey: [
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: transfer,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2
        ],
        AVVideoEncoderSpecificationKey: [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder as String: true],
        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: plan.bitrate,
            AVVideoExpectedSourceFrameRateKey: plan.frameRate, AVVideoAllowFrameReorderingKey: false]
    ])
    input.mediaTimeScale = 60000
    let adapter = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: plan.width, kCVPixelBufferHeightKey as String: plan.height,
        kCVPixelBufferMetalCompatibilityKey as String: true, kCVPixelBufferIOSurfacePropertiesKey as String: [:]
    ])
    writer.add(input)
    guard writer.startWriting() else {
        throw writer.error ?? ExportFailure("Unable to start video processing")
    }
    writer.startSession(atSourceTime: .zero)
    guard let pool = adapter.pixelBufferPool else { throw ExportFailure("Missing encoder pool") }
    let (video, webcam) = try await (screenSource, cameraSource)
    let (cursor, clicks, wallpaper, windowShadow) = try await overlays
    if let wallpaper, wallpaper.width != plan.width || wallpaper.height != plan.height {
        throw ExportFailure("Wallpaper dimensions do not match the output")
    }
    var hasWallpaper: UInt32 = wallpaper == nil ? 0 : 1
    let (pipeline, maskPipeline, redactPipeline, paintPipeline) = try await pipelines
    var sceneScratch: MTLTexture?
    let movie = try await backgroundSource
    let layers = try LayerStream(plan,device)
    var filteredBackground: MTLTexture?
    var backgroundFilter: MPSImageGaussianBlur?
    var redacted: MTLTexture?
    var scratch: MTLTexture?
    var pending: [PendingFrame] = []
    func submit(_ frame: PendingFrame) throws {
        frame.command.waitUntilCompleted()
        if let error = frame.command.error { throw error }
        guard adapter.append(frame.target.buffer, withPresentationTime: frame.time) else {
            throw writer.error ?? ExportFailure("Frame submission failed")
        }
    }

    // Keep decode, GPU composition and VideoToolbox overlapped with bounded memory.
    let depth = 4
    for index in 0..<(count + depth) {
        if !pending.isEmpty && (pending.count == depth || index >= count) {
            while !input.isReadyForMoreMediaData {
                guard writer.status == .writing else { throw writer.error ?? ExportFailure("Writer stopped") }
                try await Task.sleep(nanoseconds: 250_000)
            }
            try autoreleasepool { try submit(pending.removeFirst()) }
        }
        if index >= count { continue }
        try autoreleasepool {
            let seconds = Double(index) / plan.frameRate
            let timing = frames?.withUnsafeBytes {
                $0.loadUnaligned(fromByteOffset: header + index * stride + shaderSize, as: SIMD4<Float>.self)
            } ?? .zero
            let sourceTime = timing.z == 0 ? seconds : Double(timing.x) + Double(timing.y)
            let screen = try Surface(video.frame(at: sourceTime), cache)
            let camera = try webcam.map {
                let loop = timing.w != 0
                let reference = loop ? seconds : sourceTime
                let shifted = max(0, reference - (plan.webcamTimeOffsetMs ?? 0) / 1000)
                return try Surface($0.frame(at: shifted, loop: loop), cache)
            }
            var buffer: CVPixelBuffer?
            guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer) == kCVReturnSuccess,
                  let buffer, let command = queue.makeCommandBuffer()
            else { throw ExportFailure("Failed to allocate render target") }
            if #available(macOS 15.0, *) {
                CVBufferSetAttachment(buffer, kCVImageBufferTransferFunctionKey,
                                      kCVImageBufferTransferFunction_sRGB, .shouldPropagate)
            }
            let target = try Surface(buffer, cache)
            let backgroundSurface = try movie.map { try Surface($0.frame(at: seconds, loop: true), cache) }
            var backdrop = wallpaper ?? screen.texture
            if let image = backgroundSurface?.texture {
                hasWallpaper = 2
                backdrop = image
                let scale = max(Float(plan.width) / Float(image.width), Float(plan.height) / Float(image.height))
                let sigma = (plan.backgroundBlurPx ?? 0) / scale
                if sigma > 0 {
                    if filteredBackground == nil {
                        filteredBackground = try intermediate(image.width, image.height)
                        backgroundFilter = MPSImageGaussianBlur(device: device, sigma: sigma)
                        backgroundFilter?.edgeMode = .clamp
                    }
                    guard let filteredBackground, let backgroundFilter else {
                        throw ExportFailure("Background blur unavailable")
                    }
                    backgroundFilter.encode(
                        commandBuffer: command, sourceTexture: image, destinationTexture: filteredBackground)
                    backdrop = filteredBackground
                }
            }
            var source = screen.texture
            try layers.advance(index, command: command)
            if !layers.masks.isEmpty {
                let w = source.width, h = source.height
                if redacted?.width != w || redacted?.height != h {
                    redacted = try intermediate(w, h)
                    scratch = try intermediate(w, h)
                }
                guard let redacted, let scratch else { throw ExportFailure("Missing redaction surface") }
                for mask in layers.masks {
                    try mask.apply(command, redactPipeline, source, redacted, scratch)
                    source = redacted
                }
            }
            var blurred = camera?.texture ?? source
            if let frames {
                try frames.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
                    let row = UnsafeRawBufferPointer(rebasing: bytes[(header+index*stride)..<(header+(index+1)*stride)])
                    let values = row.bindMemory(to: Float.self)
                    let vx = values[7], vy = values[8]
                    if values[6] > 0.0001 || vx*vx+vy*vy >= 4 || values[46] > 0 {
                        if maskedVideo == nil { maskedVideo = try intermediate(plan.width, plan.height) }
                        guard let target = maskedVideo, let pass = command.makeComputeCommandEncoder()
                        else { throw ExportFailure("Cannot prepare masked video") }
                        pass.setComputePipelineState(maskPipeline)
                        pass.setTexture(source, index: 0)
                        pass.setTexture(target, index: 1)
                        pass.setBytes(row.baseAddress!, length: shaderSize, index: 0)
                        pass.dispatchThreads(MTLSize(width: plan.width,height: plan.height,depth: 1),
                                             threadsPerThreadgroup: MTLSize(width: 16,height: 16,depth: 1))
                        pass.endEncoding()
                        source = target
                    }
                    if let image = camera?.texture, values[14]>0, values[15]>0, values[18]>0 {
                        let inset = min(values[18], min(values[14],values[15])/8)
                        let cover = max(values[14]/Float(image.width),values[15]/Float(image.height))
                        let sigma = inset * 0.375 / cover
                        if softCamera?.width != image.width || softCamera?.height != image.height {
                            softCamera = try intermediate(image.width,image.height)
                        }
                        if gaussian?.sigma != sigma {
                            gaussian = MPSImageGaussianBlur(device: device, sigma: sigma)
                            gaussian?.edgeMode = .clamp
                        }
                        guard let gaussian, let softCamera else { throw ExportFailure("Missing camera blur") }
                        gaussian.encode(commandBuffer: command, sourceTexture: image, destinationTexture: softCamera)
                        blurred = softCamera
                    }
                }
            }
            guard let encoder = command.makeComputeCommandEncoder() else { throw ExportFailure("Cannot composite video") }
            encoder.setTexture(blurred, index: 5)
            encoder.setTexture(windowShadow ?? screen.texture, index: 6)
            encoder.setTexture(backdrop, index: 7)
            layers.bind(encoder,placeholder:screen.texture)
            encoder.setBytes(&hasWallpaper, length: MemoryLayout<UInt32>.size, index: 2)
            encoder.setComputePipelineState(pipeline)
            encoder.setTexture(source, index: 0)
            encoder.setTexture(camera?.texture ?? screen.texture, index: 1)
            encoder.setTexture(cursor ?? screen.texture, index: 2)
            encoder.setTexture(clicks ?? screen.texture, index: 3)
            encoder.setTexture(target.texture, index: 4)
            if let frames {
                frames.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
                    encoder.setBytes(bytes.baseAddress! + header + index * stride, length: shaderSize, index: 0)
                }
            } else {
                let pose = plan.zoomTelemetry?[index] ?? .init(scale: 1, x: 0, y: 0)
                guard pose.scale > 0 else { throw ExportFailure("Invalid camera scale") }
                var row = [SIMD4<Float>](repeating: .zero, count: 13)
                row[0] = SIMD4(Float(Double(plan.offsetX)*pose.scale+pose.x),
                    Float(Double(plan.offsetY)*pose.scale+pose.y), Float(Double(plan.contentWidth)*pose.scale),
                    Float(Double(plan.contentHeight)*pose.scale))
                row.withUnsafeBytes { encoder.setBytes($0.baseAddress!, length: shaderSize, index: 0) }
            }
            encoder.setBytes(&background, length: 16, index: 1)
            encoder.dispatchThreads(MTLSize(width: plan.width, height: plan.height, depth: 1),
                threadsPerThreadgroup: MTLSize(width: 16, height: 16, depth: 1))
            encoder.endEncoding()
            if layers.hasSceneMask {
                if sceneScratch == nil { sceneScratch = try intermediate(plan.width,plan.height) }
                guard let sceneScratch else { throw ExportFailure("Missing scene scratch") }
                try layers.finish(command,paintPipeline,redactPipeline,target.texture,sceneScratch)
            }
            command.commit()
            pending.append(PendingFrame(command: command, screen: screen, camera: camera, background: backgroundSurface, target: target,
                time: CMTime(seconds: seconds, preferredTimescale: 60000)))
            if index % 60 == 0 || index + 1 == plan.validationStartFrame {
                FileHandle.standardOutput.write(Data("\(index + 1)\n".utf8))
            }
        }
    }
    input.markAsFinished()
    writer.endSession(atSourceTime: CMTime(seconds: Double(count) / plan.frameRate, preferredTimescale: 60000))
    await writer.finishWriting()
    guard writer.status == .completed else { throw writer.error ?? ExportFailure("Finalization failed") }
}

do {
    guard CommandLine.arguments.count == 2 else { throw ExportFailure("Expected a plan file") }
    let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
    try await render(JSONDecoder().decode(ExportPlan.self, from: data))
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
