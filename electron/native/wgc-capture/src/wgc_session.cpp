#include "wgc_session.h"

#include <windows.graphics.capture.interop.h>
#include <Windows.Graphics.Capture.h>
#include <d3d11_4.h>
#include <dwmapi.h>
#include <inspectable.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.System.h>

#include <iostream>
#include <chrono>

// IDirect3DDxgiInterfaceAccess is a COM interface for getting the DXGI interface
// from a WinRT IDirect3DSurface
MIDL_INTERFACE("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1")
IDirect3DDxgiInterfaceAccess : public IUnknown {
    virtual HRESULT STDMETHODCALLTYPE GetInterface(REFIID iid, void** p) = 0;
};

// Convert ID3D11Device → IDirect3DDevice (WinRT interop)
extern "C" {
    HRESULT __stdcall CreateDirect3D11DeviceFromDXGIDevice(
        IDXGIDevice* dxgiDevice,
        IInspectable** graphicsDevice);
}

static std::optional<window_region::Rect> monitorBounds(HMONITOR monitor) {
    MONITORINFO info{};
    info.cbSize = sizeof(info);
    if (!monitor || !GetMonitorInfoW(monitor, &info)) return std::nullopt;
    const auto& rect = info.rcMonitor;
    return window_region::Rect{rect.left, rect.top, rect.right, rect.bottom};
}

static bool focusSelectedWindow(HWND window) {
    const ULONGLONG deadline = GetTickCount64() + 500;
    if (IsIconic(window)) {
        ShowWindowAsync(window, SW_RESTORE);
        while (IsIconic(window) && GetTickCount64() < deadline) Sleep(10);
    }
    if (!IsWindowVisible(window) || IsIconic(window)) return false;
    if (GetForegroundWindow() != window) SetForegroundWindow(window);
    while (GetForegroundWindow() != window && GetTickCount64() < deadline) Sleep(10);
    return GetForegroundWindow() == window && !IsIconic(window);
}

static int normalizeFramePoolExtent(int value) {
    int normalized = value < 2 ? 2 : value;
    if ((normalized % 2) != 0) ++normalized;
    return normalized;
}

// Frames the pool can hold while the consumer is busy; 2 starves easily at high frame rates.
static constexpr int kFramePoolBuffers = 4;

WgcSession::WgcSession() {}

WgcSession::~WgcSession() {
    stopCapture();
}

bool WgcSession::createD3DDevice() {
    D3D_FEATURE_LEVEL featureLevels[] = {
        D3D_FEATURE_LEVEL_11_1,
        D3D_FEATURE_LEVEL_11_0,
    };

    HRESULT hr = D3D11CreateDevice(
        nullptr,
        D3D_DRIVER_TYPE_HARDWARE,
        nullptr,
        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        featureLevels,
        ARRAYSIZE(featureLevels),
        D3D11_SDK_VERSION,
        &d3dDevice_,
        nullptr,
        &d3dContext_);

    if (FAILED(hr)) {
        std::cerr << "ERROR: D3D11CreateDevice failed: 0x" << std::hex << hr << std::dec << std::endl;
        return false;
    }

    // The capture callback and the encoder's readback worker share this immediate context.
    ComPtr<ID3D11Multithread> multithread;
    hr = d3dContext_.As(&multithread);
    if (FAILED(hr) || !multithread) {
        std::cerr << "ERROR: Failed to query ID3D11Multithread: 0x" << std::hex << hr << std::dec << std::endl;
        return false;
    }
    multithread->SetMultithreadProtected(TRUE);

    // Report which GPU performs the capture; on hybrid laptops this matters for performance.
    ComPtr<IDXGIDevice> dxgiDevice;
    ComPtr<IDXGIAdapter> adapter;
    DXGI_ADAPTER_DESC adapterDesc{};
    if (SUCCEEDED(d3dDevice_.As(&dxgiDevice)) && SUCCEEDED(dxgiDevice->GetAdapter(&adapter)) &&
        SUCCEEDED(adapter->GetDesc(&adapterDesc))) {
        char name[256]{};
        WideCharToMultiByte(CP_UTF8, 0, adapterDesc.Description, -1, name, sizeof(name) - 1, nullptr, nullptr);
        std::cerr << "Capture adapter: " << name << std::endl;
    }

    return true;
}

winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice WgcSession::createWinRTDevice() {
    ComPtr<IDXGIDevice> dxgiDevice;
    HRESULT hr = d3dDevice_.As(&dxgiDevice);
    if (FAILED(hr)) return nullptr;

    winrt::com_ptr<IInspectable> inspectable;
    hr = CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.Get(), inspectable.put());
    if (FAILED(hr)) return nullptr;

    return inspectable.as<winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice>();
}

winrt::Windows::Graphics::Capture::GraphicsCaptureItem WgcSession::createCaptureItemForMonitor(HMONITOR monitor) {
    auto factory = winrt::get_activation_factory<
        winrt::Windows::Graphics::Capture::GraphicsCaptureItem>();

    auto interop = factory.as<IGraphicsCaptureItemInterop>();

    winrt::Windows::Graphics::Capture::GraphicsCaptureItem item{nullptr};
    HRESULT hr = interop->CreateForMonitor(
        monitor,
        winrt::guid_of<ABI::Windows::Graphics::Capture::IGraphicsCaptureItem>(),
        winrt::put_abi(item));

    if (FAILED(hr)) {
        std::cerr << "ERROR: CreateForMonitor failed: 0x" << std::hex << hr << std::endl;
        return nullptr;
    }

    return item;
}

bool WgcSession::initializeWithItem(int fps) {
    if (!captureItem_) return false;

    auto size = captureItem_.Size();
    if (fixedRegion_ && (fixedRegion_->crop.right > size.Width ||
                         fixedRegion_->crop.bottom > size.Height)) {
        std::cerr << "WINDOW_REGION_UNAVAILABLE: The display geometry changed. Please try recording again." << std::endl;
        return false;
    }
    // Window frames are handed to the encoder at even dimensions with their edges extended.
    captureWidth_ = fixedRegion_ ? normalizeFramePoolExtent(fixedRegion_->bounds.width()) : size.Width;
    captureHeight_ = fixedRegion_ ? normalizeFramePoolExtent(fixedRegion_->bounds.height()) : size.Height;
    framePoolWidth_ = normalizeFramePoolExtent(size.Width);
    framePoolHeight_ = normalizeFramePoolExtent(size.Height);

    framePool_ = winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(
        winrtDevice_,
        winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
        kFramePoolBuffers,
        {framePoolWidth_, framePoolHeight_});

    session_ = framePool_.CreateCaptureSession(captureItem_);

    session_.IsCursorCaptureEnabled(false);

    // Keep the system capture indicator when a window selection reads display pixels.
    if (!fixedRegion_) {
        // IsBorderRequired is only available on Windows 11+.
        try {
            session_.IsBorderRequired(false);
        } catch (winrt::hresult_error const&) {
        }
    }

    return true;
}

bool WgcSession::framePoolNeedsResize(winrt::Windows::Graphics::SizeInt32 const& contentSize) const {
    return normalizeFramePoolExtent(contentSize.Width) != framePoolWidth_ ||
           normalizeFramePoolExtent(contentSize.Height) != framePoolHeight_;
}

void WgcSession::recreateFramePoolIfNeeded(
    winrt::Windows::Graphics::SizeInt32 const& contentSize) {
    if (!capturing_ || !framePool_ || !framePoolNeedsResize(contentSize)) return;
    winrt::Windows::Graphics::SizeInt32 normalizedSize{
        normalizeFramePoolExtent(contentSize.Width),
        normalizeFramePoolExtent(contentSize.Height),
    };

    try {
        framePool_.Recreate(
            winrtDevice_,
            winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
            kFramePoolBuffers,
            normalizedSize);
        framePoolWidth_ = normalizedSize.Width;
        framePoolHeight_ = normalizedSize.Height;
        std::cerr << "INFO: Recreated WGC frame pool for resized content "
                  << framePoolWidth_ << "x" << framePoolHeight_ << std::endl;
    } catch (winrt::hresult_error const& e) {
        fatalError_ = true;
        capturing_ = false;
        std::cerr << "ERROR: Failed to recreate WGC frame pool after resize: 0x"
                  << std::hex << e.code() << std::dec << std::endl;
    }

}

bool WgcSession::initialize(HMONITOR monitor, int fps) {
    fps_ = fps > 0 ? fps : 60;
    frameIntervalHns_ = 10000000LL / fps_;

    if (!createD3DDevice()) return false;

    winrtDevice_ = createWinRTDevice();
    if (!winrtDevice_) {
        std::cerr << "ERROR: Failed to create WinRT D3D device" << std::endl;
        return false;
    }

    captureItem_ = createCaptureItemForMonitor(monitor);
    return initializeWithItem(fps_);
}

bool WgcSession::initializeArea(POINT origin, const window_region::Area& area, int fps) {
    const HMONITOR monitor = MonitorFromPoint(origin, MONITOR_DEFAULTTONULL);
    const auto display = monitorBounds(monitor);
    if (!display || display->left != origin.x || display->top != origin.y) return false;
    const auto region = window_region::resolveArea(area, *display);
    if (!region) return false;
    fixedRegion_ = FixedWindowRegion{monitor, *display, region->bounds, region->crop};
    return initialize(monitor, fps);
}

bool WgcSession::initialize(HWND window, int fps) {
    if (!focusSelectedWindow(window)) {
        std::cerr << "WINDOW_REGION_UNAVAILABLE: Windows could not focus the selected window. Bring it to the foreground and try again." << std::endl;
        return false;
    }

    RECT bounds{};
    const bool hasDwmBounds = SUCCEEDED(
        DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &bounds, sizeof(bounds)));
    if (!hasDwmBounds && !GetWindowRect(window, &bounds)) {
        std::cerr << "WINDOW_REGION_UNAVAILABLE: The selected window's bounds could not be read. Choose the window again." << std::endl;
        return false;
    }

    const window_region::Rect windowBounds{bounds.left, bounds.top, bounds.right, bounds.bottom};
    const HMONITOR monitor = MonitorFromRect(&bounds, MONITOR_DEFAULTTONULL);
    const auto display = monitorBounds(monitor);

    // The nominal DWM border can be nonzero for a window that draws no frame.
    UINT borderThickness = 0;
    BOOL nonClientRendering = FALSE;
    if (hasDwmBounds && !IsZoomed(window) &&
        SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_NCRENDERING_ENABLED,
                                        &nonClientRendering, sizeof(nonClientRendering))) &&
        nonClientRendering) {
        if (FAILED(DwmGetWindowAttribute(window, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
                                          &borderThickness, sizeof(borderThickness)))) {
            borderThickness = 0;
        }
    }

    const auto region = display
        ? window_region::resolveFixedRegion(windowBounds, *display, borderThickness) : std::nullopt;
    if (!region) {
        std::cerr << "WINDOW_REGION_UNAVAILABLE: Move the selected window fully onto one display and try again." << std::endl;
        return false;
    }

    fixedRegion_ = FixedWindowRegion{monitor, *display, region->bounds, region->crop};
    return initialize(monitor, fps);
}

ID3D11Texture2D* WgcSession::copyFixedRegion(
    ID3D11Texture2D* texture, winrt::Windows::Graphics::SizeInt32 const& contentSize) {
    const auto& region = *fixedRegion_;
    const auto display = monitorBounds(region.monitor);
    if (!display || !(*display == region.display)) {
        std::cerr << "ERROR: The recorded display moved or changed resolution" << std::endl;
        fatalError_ = true;
        return nullptr;
    }

    const auto& crop = region.crop;
    D3D11_TEXTURE2D_DESC desc{};
    texture->GetDesc(&desc);
    if (crop.right > contentSize.Width || crop.bottom > contentSize.Height ||
        static_cast<UINT>(crop.right) > desc.Width || static_cast<UINT>(crop.bottom) > desc.Height) {
        return nullptr;
    }
    if (!regionTexture_) {
        D3D11_TEXTURE2D_DESC output{};
        output.Width = static_cast<UINT>(captureWidth_);
        output.Height = static_cast<UINT>(captureHeight_);
        output.MipLevels = 1;
        output.ArraySize = 1;
        output.Format = desc.Format;
        output.SampleDesc.Count = 1;
        output.Usage = D3D11_USAGE_DEFAULT;
        if (FAILED(d3dDevice_->CreateTexture2D(&output, nullptr, regionTexture_.GetAddressOf()))) {
            std::cerr << "ERROR: Could not allocate the fixed window capture texture" << std::endl;
            fatalError_ = true;
            return nullptr;
        }
    }

    const D3D11_BOX source{static_cast<UINT>(crop.left), static_cast<UINT>(crop.top), 0,
                           static_cast<UINT>(crop.right), static_cast<UINT>(crop.bottom), 1};
    const auto copy = [&](UINT x, UINT y, const D3D11_BOX& box) {
        d3dContext_->CopySubresourceRegion(regionTexture_.Get(), 0, x, y, 0, texture, 0, &box);
    };
    copy(0, 0, source);

    // H.264 requires even dimensions. Duplicate the final captured row/column
    // instead of adding black pixels or sampling outside the fixed crop.
    const auto width = static_cast<UINT>(crop.width());
    const auto height = static_cast<UINT>(crop.height());
    const bool padRight = (width & 1) != 0;
    if (padRight) {
        auto right = source;
        right.left = right.right - 1;
        copy(width, 0, right);
    }
    if ((height & 1) != 0) {
        auto bottom = source;
        bottom.top = bottom.bottom - 1;
        copy(0, height, bottom);
        if (padRight) {
            bottom.left = bottom.right - 1;
            copy(width, height, bottom);
        }
    }
    return regionTexture_.Get();
}

void WgcSession::setFrameCallback(FrameCallback callback, std::function<bool()> isPaused) {
    frameCallback_ = std::move(callback);
    isPaused_ = std::move(isPaused);
}

bool WgcSession::startCapture() {
    if (!session_ || !framePool_) return false;

    capturing_ = true;
    fatalError_ = false;
    nextFrameDueHns_ = 0;
    hasNextFrameDue_ = false;

    if (fixedRegion_) {
        itemClosedRevoker_ = captureItem_.Closed(
            winrt::auto_revoke,
            [this](auto const&, auto const&) { fatalError_ = true; });
    }
    frameArrivedRevoker_ = framePool_.FrameArrived(
        winrt::auto_revoke,
        [this](auto const& sender, auto const& args) {
            onFrameArrived(sender, args);
        });

    session_.StartCapture();
    return true;
}

void WgcSession::stopCapture() {
    capturing_ = false;
    const bool hadCapture = session_ || framePool_;

    if (hadCapture) std::cerr << "WGC_STAGE: detaching frame delivery\n";
    itemClosedRevoker_.revoke();
    frameArrivedRevoker_.revoke();

    // Wait for the active reader, then release the lock before WinRT closes the frame pool.
    if (hadCapture) std::cerr << "WGC_STAGE: waiting for frame callback\n";
    {
        std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    }
    if (session_) {
        std::cerr << "WGC_STAGE: closing capture session\n";
        session_.Close();
        session_ = nullptr;
    }
    if (framePool_) {
        std::cerr << "WGC_STAGE: closing frame pool\n";
        framePool_.Close();
        framePool_ = nullptr;
    }
}

void WgcSession::onFrameArrived(
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& sender,
    winrt::Windows::Foundation::IInspectable const&) {
    if (!capturing_) return;
    std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    if (recreatingFramePoolOnResume_) return;
    const bool cachePausedWindowFrame = fixedRegion_ && isPaused_ && isPaused_();
    winrt::Windows::Graphics::SizeInt32 contentSize{};
    if (readFrame(sender, cachePausedWindowFrame, contentSize)) {
        recreateFramePoolIfNeeded(contentSize);
    }
}

void WgcSession::resumeAfterPendingFrames(int64_t resumeTimestampHns, const std::function<void()>& resume) {
    std::unique_lock<std::mutex> lock(frameDeliveryMutex_);
    winrt::Windows::Graphics::SizeInt32 contentSize{};
    const auto drain = [&](bool skipFrameRateLimit) {
        int count = 0;
        for (; count < kFramePoolBuffers; ++count) {
            if (!readFrame(framePool_, skipFrameRateLimit, contentSize)) break;
        }
        return count > 0;
    };
    // Account for queued paused frames before switching the timestamp and frame writer.
    bool sawFrame = fixedRegion_ && drain(true);
    nextFrameDueHns_ = 0;
    hasNextFrameDue_ = false;
    resumeTimestampHns_ = resumeTimestampHns;
    resume();

    for (int count = 0; count < kFramePoolBuffers && sawFrame && capturing_ &&
         !fatalError_ && framePoolNeedsResize(contentSize); ++count) {
        // Recreate discards queued frames and can interact with FrameArrived. Let
        // the callback return during recreation instead of making it wait for us.
        // Stop and resume both run on the capture command thread.
        recreatingFramePoolOnResume_ = true;
        lock.unlock();
        recreateFramePoolIfNeeded(contentSize);
        lock.lock();
        recreatingFramePoolOnResume_ = false;
        // A new frame may have arrived while callbacks were gated.
        sawFrame = drain(false);
    }
}

bool WgcSession::readFrame(
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& pool,
    bool skipFrameRateLimit, winrt::Windows::Graphics::SizeInt32& contentSize) {
    if (!capturing_ || fatalError_) return false;

    auto frame = pool.TryGetNextFrame();
    if (!frame) return false;
    contentSize = frame.ContentSize();

    auto timestamp = frame.SystemRelativeTime();
    int64_t frameTimeHns = std::chrono::duration_cast<std::chrono::duration<int64_t, std::ratio<1, 10000000>>>(timestamp).count();

    if (frameTimeHns < resumeTimestampHns_) {
        frame.Close();
        return true;
    }

    // Paused window frames replace the cached image instead of reaching the encoder.
    if (!skipFrameRateLimit) {
        // Frame rate limiting against a fixed schedule. The display can refresh much faster than
        // the recording rate (e.g. 165 Hz); a plain "minimum gap" test would let through every
        // second refresh (~82 fps) and make the encoder do far more work than requested.
        if (!hasNextFrameDue_) {
            nextFrameDueHns_ = frameTimeHns;
            hasNextFrameDue_ = true;
        }
        if (frameTimeHns + frameIntervalHns_ / 2 < nextFrameDueHns_) {
            frame.Close();
            return true;
        }
        nextFrameDueHns_ += frameIntervalHns_;
        // After a pause or an idle screen the schedule is stale; restart it from this frame.
        if (nextFrameDueHns_ < frameTimeHns) nextFrameDueHns_ = frameTimeHns + frameIntervalHns_;
    }

    if (auto access = frame.Surface().try_as<IDirect3DDxgiInterfaceAccess>()) {
        ComPtr<ID3D11Texture2D> texture;
        const HRESULT result = access->GetInterface(IID_PPV_ARGS(&texture));
        if (SUCCEEDED(result) && texture && frameCallback_) {
            if (fixedRegion_) {
                if (auto* cropped = copyFixedRegion(texture.Get(), contentSize)) {
                    frameCallback_(cropped, captureWidth_, captureHeight_, frameTimeHns);
                }
            } else {
                frameCallback_(texture.Get(), contentSize.Width, contentSize.Height, frameTimeHns);
            }
        }
    }

    frame.Close();
    return true;
}
