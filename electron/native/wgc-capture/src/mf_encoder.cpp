#include "mf_encoder.h"
#include "frame_padding.h"
#include <d3d11_4.h>
#include <mfapi.h>
#include <mferror.h>
#include <codecapi.h>
#include <d3d10.h>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <future>
#include <iostream>
#include <cstring>
#include <utility>
#include "../../common/bt709_video.h"

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mf.lib")
#pragma comment(lib, "mfuuid.lib")

static UINT32 calculateScreenRecordingBitrate(int width, int height, int fps) {
    constexpr uint64_t kFourKPixels = 3840ULL * 2160ULL;
    constexpr uint64_t kQhdPixels = 2560ULL * 1440ULL;
    constexpr UINT32 kBitrate4K = 45000000;
    constexpr UINT32 kBitrateQhd = 28000000;
    constexpr UINT32 kBitrateBase = 18000000;
    constexpr double kHighFrameRateBoost = 1.35;

    const uint64_t pixels =
        static_cast<uint64_t>((std::max)(width, 1)) *
        static_cast<uint64_t>((std::max)(height, 1));
    const UINT32 baseBitrate =
        pixels >= kFourKPixels ? kBitrate4K :
        pixels >= kQhdPixels ? kBitrateQhd :
        kBitrateBase;
    const double boost = fps >= 60 ? kHighFrameRateBoost : 1.0;
    return static_cast<UINT32>(static_cast<double>(baseBitrate) * boost + 0.5);
}

MFEncoder::MFEncoder() {}

MFEncoder::~MFEncoder() {
    finalize();
}

bool MFEncoder::initialize(const std::wstring& outputPath, int width, int height, int fps,
                           ID3D11Device* device, ID3D11DeviceContext* context, bool softwareEncoder) {
    std::unique_lock<std::mutex> lock(mutex_);

    if (initialized_) return false;

    if (fps <= 0) {
        std::cerr << "ERROR: Encoder fps must be positive, got " << fps << std::endl;
        return false;
    }

    if (width % 2 != 0 || height % 2 != 0) {
        std::cerr << "ERROR: Encoder dimensions must be even, got " << width << "x" << height << std::endl;
        return false;
    }

    width_ = width;
    height_ = height;
    fps_ = fps;
    device_ = device;
    context_ = context;

    HRESULT hr = MFStartup(MF_VERSION);
    if (FAILED(hr)) {
        std::cerr << "ERROR: MFStartup failed: 0x" << std::hex << hr << std::endl;
        return false;
    }

    // Output media type (H.264)
    ComPtr<IMFMediaType> outputType;
    hr = MFCreateMediaType(&outputType);
    if (FAILED(hr)) return false;

    outputType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    outputType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
    const UINT32 videoBitrate = calculateScreenRecordingBitrate(width_, height_, fps_);
    outputType->SetUINT32(MF_MT_AVG_BITRATE, videoBitrate);
    MFSetAttributeSize(outputType.Get(), MF_MT_FRAME_SIZE, width_, height_);
    MFSetAttributeRatio(outputType.Get(), MF_MT_FRAME_RATE, fps_, 1);
    MFSetAttributeRatio(outputType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    outputType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    hr = setBt709LimitedVideoAttributes(outputType.Get());
    if (FAILED(hr)) return false;
    std::cerr << "Encoder bitrate: " << videoBitrate << " bps for "
              << width_ << "x" << height_ << "@" << fps_ << "fps" << std::endl;

    // Input media type (NV12)
    ComPtr<IMFMediaType> inputType;
    hr = MFCreateMediaType(&inputType);
    if (FAILED(hr)) return false;

    inputType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    inputType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
    MFSetAttributeSize(inputType.Get(), MF_MT_FRAME_SIZE, width_, height_);
    MFSetAttributeRatio(inputType.Get(), MF_MT_FRAME_RATE, fps_, 1);
    MFSetAttributeRatio(inputType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    inputType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    hr = setBt709LimitedVideoAttributes(inputType.Get());
    if (FAILED(hr)) return false;

    // Create SinkWriter with MPEG4 container
    ComPtr<IMFAttributes> writerAttrs;
    hr = MFCreateAttributes(&writerAttrs, 3);
    if (FAILED(hr)) return false;

    writerAttrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, softwareEncoder ? FALSE : TRUE);

    // Without a D3D device the sink writer may pick a slow encoder (measured: ~20 ms/frame at
    // 4K vs ~2 ms on the same GPU's hardware encoder), which cannot sustain 4K60 and makes
    // capture fall behind real time. Best effort: on failure keep the previous behavior.
    ComPtr<ID3D10Multithread> deviceMultithread;
    if (SUCCEEDED(device_->QueryInterface(IID_PPV_ARGS(&deviceMultithread)))) {
        deviceMultithread->SetMultithreadProtected(TRUE);
    }
    UINT resetToken = 0;
    // Attach the manager only if the writer can fall back to system-memory surfaces.
    if (FAILED(MFCreateDXGIDeviceManager(&resetToken, &dxgiDeviceManager_)) ||
        FAILED(dxgiDeviceManager_->ResetDevice(device_, resetToken)) ||
        FAILED(writerAttrs->SetUINT32(MF_READWRITE_D3D_OPTIONAL, TRUE)) ||
        FAILED(writerAttrs->SetUnknown(MF_SINK_WRITER_D3D_MANAGER, dxgiDeviceManager_.Get()))) {
        dxgiDeviceManager_.Reset();
    }

    hr = MFCreateSinkWriterFromURL(outputPath.c_str(), nullptr, writerAttrs.Get(), &sinkWriter_);
    if (FAILED(hr)) {
        std::cerr << "ERROR: MFCreateSinkWriterFromURL failed: 0x" << std::hex << hr << std::endl;
        return false;
    }

    hr = sinkWriter_->AddStream(outputType.Get(), &streamIndex_);
    if (FAILED(hr)) {
        std::cerr << "ERROR: AddStream failed: 0x" << std::hex << hr << std::endl;
        return false;
    }

    hr = sinkWriter_->SetInputMediaType(streamIndex_, inputType.Get(), nullptr);
    if (FAILED(hr)) {
        std::cerr << "ERROR: SetInputMediaType failed: 0x" << std::hex << hr << std::endl;
        return false;
    }

    hr = sinkWriter_->BeginWriting();
    if (FAILED(hr)) {
        std::cerr << "ERROR: BeginWriting failed: 0x" << std::hex << hr << std::endl;
        return false;
    }

    // Staging ring: each frame is copied into the next free slot on the GPU, then read back
    // by the worker thread. Slots are CPU-readable BGRA textures of the output size.
    D3D11_TEXTURE2D_DESC stagingDesc = {};
    stagingDesc.Width = width_;
    stagingDesc.Height = height_;
    stagingDesc.MipLevels = 1;
    stagingDesc.ArraySize = 1;
    stagingDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    stagingDesc.SampleDesc.Count = 1;
    stagingDesc.Usage = D3D11_USAGE_STAGING;
    stagingDesc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;

    constexpr size_t kStagingSlotCount = 4;
    slots_.clear();
    slots_.resize(kStagingSlotCount);
    for (auto& slot : slots_) {
        hr = device_->CreateTexture2D(&stagingDesc, nullptr, &slot.texture);
        if (FAILED(hr)) {
            std::cerr << "ERROR: Failed to create staging texture: 0x" << std::hex << hr << std::dec << std::endl;
            slots_.clear();
            return false;
        }
    }

    // The capture thread issues copies while the worker maps staging textures, so the shared
    // immediate context has to serialise those calls.
    ComPtr<ID3D11Multithread> multithread;
    hr = context_->QueryInterface(IID_PPV_ARGS(&multithread));
    if (FAILED(hr) || !multithread) {
        std::cerr << "ERROR: Failed to query ID3D11Multithread: 0x" << std::hex << hr << std::dec << std::endl;
        slots_.clear();
        return false;
    }
    multithread->SetMultithreadProtected(TRUE);

    // WGC window captures can change frame size while recording. Keep the muxer
    // output dimensions stable by compositing resized frames into this fixed
    // BGRA surface before CPU readback.
    D3D11_TEXTURE2D_DESC compositeDesc = {};
    compositeDesc.Width = width_;
    compositeDesc.Height = height_;
    compositeDesc.MipLevels = 1;
    compositeDesc.ArraySize = 1;
    compositeDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    compositeDesc.SampleDesc.Count = 1;
    compositeDesc.Usage = D3D11_USAGE_DEFAULT;
    compositeDesc.BindFlags = D3D11_BIND_RENDER_TARGET;

    hr = device_->CreateTexture2D(&compositeDesc, nullptr, &resizeCompositeTexture_);
    if (FAILED(hr)) {
        std::cerr << "ERROR: Failed to create resize composite texture: 0x" << std::hex << hr << std::endl;
        return false;
    }

    hr = device_->CreateRenderTargetView(resizeCompositeTexture_.Get(), nullptr, &resizeCompositeView_);
    if (FAILED(hr)) {
        std::cerr << "ERROR: Failed to create resize composite view: 0x" << std::hex << hr << std::endl;
        return false;
    }

    // Pre-allocate NV12 buffer
    const int ySize = width_ * height_;
    const int uvSize = (width_ / 2) * (height_ / 2) * 2;
    nv12Buffer_.resize(ySize + uvSize);
    lastFrameBuffer_.clear();
    firstSampleTimeHns_ = -1;
    lastSampleEndTimeHns_ = -1;
    lastCommittedTimestampHns_ = -1;
    droppedFrames_ = 0;
    writtenFrames_ = 0;

    stopWorker_ = false;
    workerBusy_ = false;
    pending_.clear();
    initialized_ = true;
    std::promise<HRESULT> apartmentReady;
    auto apartmentResult = apartmentReady.get_future();
    worker_ = std::thread([this, ready = std::move(apartmentReady)]() mutable {
        const HRESULT result = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        ready.set_value(result);
        if (SUCCEEDED(result)) {
            workerLoop();
            CoUninitialize();
        }
    });
    const HRESULT apartmentStatus = apartmentResult.get();
    if (FAILED(apartmentStatus)) {
        std::cerr << "ERROR: Failed to initialize COM on encoder thread: 0x"
                  << std::hex << apartmentStatus << std::dec << std::endl;
        lock.unlock();
        finalize();
        return false;
    }
    return true;
}

void MFEncoder::setSampleWrittenCallback(SampleWrittenCallback callback) {
    std::lock_guard<std::mutex> lock(mutex_);
    sampleWrittenCallback_ = std::move(callback);
}

void MFEncoder::setTimelineOrigin(int64_t timestampHns) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (firstSampleTimeHns_ < 0) firstSampleTimeHns_ = (std::max)(int64_t{0}, timestampHns);
}

bool MFEncoder::copyToStaging(ID3D11Texture2D* stagingTexture, ID3D11Texture2D* sourceTexture,
                              int contentWidth, int contentHeight) {
    if (!stagingTexture || !sourceTexture || contentWidth <= 0 || contentHeight <= 0) return false;

    D3D11_TEXTURE2D_DESC sourceDesc = {};
    sourceTexture->GetDesc(&sourceDesc);

    const UINT validWidth = (std::min)(sourceDesc.Width, static_cast<UINT>(contentWidth));
    const UINT validHeight = (std::min)(sourceDesc.Height, static_cast<UINT>(contentHeight));
    if (sourceDesc.Width == static_cast<UINT>(width_) &&
        sourceDesc.Height == static_cast<UINT>(height_) &&
        validWidth == sourceDesc.Width && validHeight == sourceDesc.Height) {
        context_->CopyResource(stagingTexture, sourceTexture);
        return true;
    }

    if (!resizeCompositeTexture_ || !resizeCompositeView_) return false;

    const FLOAT clearColor[4] = {0.0f, 0.0f, 0.0f, 1.0f};
    context_->ClearRenderTargetView(resizeCompositeView_.Get(), clearColor);

    D3D11_BOX sourceBox = {};
    sourceBox.left = 0;
    sourceBox.top = 0;
    sourceBox.front = 0;
    sourceBox.right = (std::min)(validWidth, static_cast<UINT>(width_));
    sourceBox.bottom = (std::min)(validHeight, static_cast<UINT>(height_));
    sourceBox.back = 1;

    if (sourceBox.right == 0 || sourceBox.bottom == 0) return false;

    context_->CopySubresourceRegion(
        resizeCompositeTexture_.Get(),
        0,
        0,
        0,
        0,
        sourceTexture,
        0,
        &sourceBox);
    context_->CopyResource(stagingTexture, resizeCompositeTexture_.Get());
    return true;
}

bool MFEncoder::writeFrame(ID3D11Texture2D* texture, int contentWidth, int contentHeight,
                           int64_t timestampHns, FrameWriteReceipt receipt) {
    if (!texture || contentWidth <= 0 || contentHeight <= 0) return false;

    std::lock_guard<std::mutex> captureLock(captureMutex_);

    size_t slotIndex = slots_.size();
    {
        std::lock_guard<std::mutex> lock(queueMutex_);
        if (!initialized_ || stopWorker_ || !sinkWriter_) return false;
        for (size_t i = 0; i < slots_.size(); ++i) {
            if (slots_[i].state == SlotState::Free) {
                slotIndex = i;
                break;
            }
        }
        if (slotIndex == slots_.size()) {
            // The worker is behind. Dropping is better than stalling the capture frame pool;
            // the gap is filled by repeating the previous frame.
            droppedFrames_.fetch_add(1);
            return false;
        }
        slots_[slotIndex].state = SlotState::Reserved;
    }

    if (!copyToStaging(slots_[slotIndex].texture.Get(), texture, contentWidth, contentHeight)) {
        std::lock_guard<std::mutex> lock(queueMutex_);
        slots_[slotIndex].state = SlotState::Free;
        return false;
    }

    // Submit the copy now. Without this the work can sit in the context's command buffer and
    // the worker's non-blocking Map would keep reporting "still drawing".
    context_->Flush();

    {
        std::lock_guard<std::mutex> lock(queueMutex_);
        slots_[slotIndex].timestampHns = timestampHns;
        slots_[slotIndex].receipt = std::move(receipt);
        slots_[slotIndex].state = SlotState::Pending;
        pending_.push_back(slotIndex);
    }
    queueCv_.notify_one();
    return true;
}

void MFEncoder::drain() {
    drainQueue();
}

namespace {

// Sleeps ~0.5 ms using a high-resolution waitable timer (default Sleep granularity is ~15 ms).
class ShortSleeper {
public:
    ShortSleeper() {
        timer_ = CreateWaitableTimerExW(
            nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    }
    ~ShortSleeper() {
        if (timer_) CloseHandle(timer_);
    }
    void sleep() {
        if (timer_) {
            LARGE_INTEGER dueTime;
            dueTime.QuadPart = -5000;  // 0.5 ms, relative
            if (SetWaitableTimer(timer_, &dueTime, 0, nullptr, nullptr, FALSE)) {
                WaitForSingleObject(timer_, 20);
                return;
            }
        }
        Sleep(1);
    }

private:
    HANDLE timer_ = nullptr;
};

}  // namespace

void MFEncoder::workerLoop() {
    for (;;) {
        size_t index = 0;
        {
            std::unique_lock<std::mutex> lock(queueMutex_);
            queueCv_.wait(lock, [this] { return !pending_.empty() || stopWorker_; });
            if (pending_.empty()) return;  // asked to stop and nothing left to write
            index = pending_.front();
            pending_.pop_front();
            workerBusy_ = true;
        }

        const bool written = processSlot(index);

        {
            std::lock_guard<std::mutex> lock(queueMutex_);
            auto& slot = slots_[index];
            if (slot.receipt) {
                slot.receipt->store(written ? FrameWriteStatus::Written : FrameWriteStatus::Failed);
                slot.receipt.reset();
            }
            slot.state = SlotState::Free;
            workerBusy_ = false;
            if (pending_.empty()) idleCv_.notify_all();
        }
    }
}

bool MFEncoder::mapAndConvertStaging(ID3D11Texture2D* staging) {
    // Poll instead of blocking: a blocking Map would hold the (multithread-protected) context
    // lock and stall the capture thread for as long as the GPU takes to finish the copy.
    static thread_local ShortSleeper sleeper;
    D3D11_MAPPED_SUBRESOURCE mapped = {};
    HRESULT hr = S_OK;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    for (;;) {
        hr = context_->Map(staging, 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT, &mapped);
        if (hr != DXGI_ERROR_WAS_STILL_DRAWING) break;
        if (std::chrono::steady_clock::now() > deadline) break;
        sleeper.sleep();
    }
    if (FAILED(hr)) return false;

    // Convert full-range desktop BGRA to explicitly tagged BT.709 video-range NV12.
    convertBgraToBt709LimitedNv12(
        static_cast<const uint8_t*>(mapped.pData),
        static_cast<int>(mapped.RowPitch),
        width_,
        height_,
        nv12Buffer_);
    context_->Unmap(staging, 0);
    return true;
}

bool MFEncoder::commitNv12FrameLocked(int64_t timestampHns) {
    if (!initialized_ || !sinkWriter_) return false;

    // WGC may stop delivering frames while the scene is static; keep the MP4
    // timeline continuous with one duration-bearing sample for each gap.
    int64_t normalizedTimestampHns = 0;
    normalizeWriteTimestampHnsLocked(timestampHns, normalizedTimestampHns);
    const bool firstFrame = lastFrameBuffer_.empty();

    if (!firstFrame && !extendLastFrameToLocked(normalizedTimestampHns, false)) {
        return false;
    }

    // Retain the startup audio clock even if some initial frames fail to encode.
    // Hold the first valid image over that initial gap with a single sample.
    const int64_t sampleTimeHns = firstFrame ? 0 : normalizedTimestampHns;
    const int64_t frameDurationHns = 10000000LL / fps_;
    const int64_t sampleDurationHns = firstFrame ? normalizedTimestampHns + frameDurationHns : frameDurationHns;
    if (!writeNv12SampleLocked(nv12Buffer_, sampleTimeHns, sampleDurationHns)) {
        return false;
    }

    // Swap rather than copy: nv12Buffer_ is fully rewritten by the next conversion.
    // The first swap hands back an empty buffer, so restore its size.
    lastFrameBuffer_.swap(nv12Buffer_);
    nv12Buffer_.resize(lastFrameBuffer_.size());
    lastCommittedTimestampHns_ = (std::max)(lastCommittedTimestampHns_, timestampHns);
    return true;
}

bool MFEncoder::processSlot(size_t index) {
    const auto& slot = slots_[index];
    const int64_t timestampHns = slot.timestampHns;

    if (slot.receipt) {
        std::lock_guard<std::mutex> lock(mutex_);
        // A live frame may have landed while a failed cached frame waited for a retry.
        // Do not write the retry behind that newer timestamp.
        if (timestampHns <= lastCommittedTimestampHns_) return true;
    }
    if (!mapAndConvertStaging(slot.texture.Get())) {
        droppedFrames_.fetch_add(1);
        return false;
    }

    bool committed = false;
    SampleWrittenCallback callback;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        committed = commitNv12FrameLocked(timestampHns);
        if (committed) callback = sampleWrittenCallback_;
    }
    if (committed) {
        writtenFrames_.fetch_add(1);
        if (callback) callback();
    } else {
        droppedFrames_.fetch_add(1);
    }
    return committed;
}

void MFEncoder::drainQueue() {
    std::unique_lock<std::mutex> lock(queueMutex_);
    idleCv_.wait(lock, [this] { return pending_.empty() && !workerBusy_; });
}

void MFEncoder::stopWorker() {
    {
        std::lock_guard<std::mutex> lock(queueMutex_);
        stopWorker_ = true;
    }
    queueCv_.notify_all();
    if (worker_.joinable()) worker_.join();
}

bool MFEncoder::extendLastFrameTo(int64_t timestampHns) {
    // Frames still queued for the worker must land before the timeline is extended.
    drainQueue();

    std::lock_guard<std::mutex> lock(mutex_);

    int64_t normalizedTimestampHns = 0;
    if (!normalizeTimelineTimestampHnsLocked(timestampHns, normalizedTimestampHns)) {
        return false;
    }

    return extendLastFrameToLocked(normalizedTimestampHns, true);
}

void MFEncoder::normalizeWriteTimestampHnsLocked(int64_t timestampHns, int64_t& normalizedTimestampHns) {
    if (firstSampleTimeHns_ < 0) {
        firstSampleTimeHns_ = timestampHns < 0 ? 0 : timestampHns;
    }

    normalizedTimestampHns = timestampHns - firstSampleTimeHns_;
    if (normalizedTimestampHns < 0) {
        normalizedTimestampHns = 0;
    }
}

bool MFEncoder::normalizeTimelineTimestampHnsLocked(
    int64_t timestampHns,
    int64_t& normalizedTimestampHns
) const {
    if (firstSampleTimeHns_ < 0) return false;

    normalizedTimestampHns = timestampHns - firstSampleTimeHns_;
    if (normalizedTimestampHns < 0) {
        normalizedTimestampHns = 0;
    }
    return true;
}

bool MFEncoder::extendLastFrameToLocked(int64_t timestampHns, bool includePartialFrame) {
    if (!initialized_ || !sinkWriter_) return false;
    if (lastFrameBuffer_.empty()) return false;
    if (lastSampleEndTimeHns_ < 0) return false;

    if (fps_ <= 0) return false;
    const int64_t frameDurationHns = 10000000LL / fps_;
    if (frameDurationHns <= 0) return false;
    // Avoid an extra sample for normal sub-frame timestamp jitter. At Stop,
    // cover even a fractional final frame so the recording reaches its endpoint.
    const auto padding = includePartialFrame
        ? planFinalFramePadding(lastSampleEndTimeHns_, timestampHns, frameDurationHns)
        : planFramePadding(lastSampleEndTimeHns_, timestampHns, frameDurationHns);
    if (padding.durationHns == 0) return true;

    // One duplicate per gap keeps the work bounded after a static scene.
    return writeNv12SampleLocked(
        lastFrameBuffer_, padding.timestampHns, padding.durationHns);
}

bool MFEncoder::writeNv12SampleLocked(
    const std::vector<uint8_t>& frameBuffer,
    int64_t timestampHns,
    int64_t durationHns
) {
    if (frameBuffer.empty() || durationHns <= 0) return false;

    // Create MF sample
    DWORD bufferSize = static_cast<DWORD>(frameBuffer.size());
    ComPtr<IMFMediaBuffer> buffer;
    HRESULT hr = MFCreateMemoryBuffer(bufferSize, &buffer);
    if (FAILED(hr)) return false;

    BYTE* bufferData = nullptr;
    hr = buffer->Lock(&bufferData, nullptr, nullptr);
    if (FAILED(hr)) return false;

    std::memcpy(bufferData, frameBuffer.data(), bufferSize);
    buffer->Unlock();
    buffer->SetCurrentLength(bufferSize);

    ComPtr<IMFSample> sample;
    hr = MFCreateSample(&sample);
    if (FAILED(hr)) return false;

    sample->AddBuffer(buffer.Get());
    sample->SetSampleTime(timestampHns);
    sample->SetSampleDuration(durationHns);

    if (hasWriteFailure()) return false;
    hr = sinkWriter_->WriteSample(streamIndex_, sample.Get());
    // Only latch repeated E_FAIL, not a transient error or a disk-full HRESULT.
    writeGuard_.record(hr == E_FAIL);
    if (hasWriteFailure()) std::cout << "ENCODER_WRITE_FAILED" << std::endl;
    if (FAILED(hr)) {
        std::cerr << "ERROR: WriteSample failed: 0x" << std::hex << hr << std::dec << std::endl;
    }
    if (SUCCEEDED(hr)) {
        lastSampleEndTimeHns_ = timestampHns + durationHns;
    }
    return SUCCEEDED(hr);
}

bool MFEncoder::finalize() {
    // Hold off any in-flight writeFrame() until teardown is done; it reads slots_ and initialized_.
    std::lock_guard<std::mutex> captureLock(captureMutex_);

    bool isInitialized = false;
    {
        std::lock_guard<std::mutex> queueLock(queueMutex_);
        isInitialized = initialized_;
    }
    if (!isInitialized) return false;

    drainQueue();
    stopWorker();
    if (droppedFrames_.load() > 0) {
        std::cerr << "WARNING: Encoder dropped " << droppedFrames_.load()
                  << " frame(s) because encoding fell behind capture" << std::endl;
    }

    std::lock_guard<std::mutex> lock(mutex_);

    if (!initialized_) return false;
    if (!sinkWriter_) return false;

    HRESULT hr = sinkWriter_->Finalize();
    if (FAILED(hr)) {
        std::cerr << "ERROR: SinkWriter Finalize failed: 0x" << std::hex << hr << std::dec << std::endl;
    }

    {
        std::lock_guard<std::mutex> queueLock(queueMutex_);
        initialized_ = false;
        slots_.clear();
        pending_.clear();
    }
    sampleWrittenCallback_ = nullptr;
    sinkWriter_.Reset();
    resizeCompositeView_.Reset();
    resizeCompositeTexture_.Reset();
    nv12Buffer_.clear();
    lastFrameBuffer_.clear();
    nv12Buffer_.shrink_to_fit();
    lastFrameBuffer_.shrink_to_fit();
    firstSampleTimeHns_ = -1;
    lastSampleEndTimeHns_ = -1;
    MFShutdown();
    return SUCCEEDED(hr);
}
