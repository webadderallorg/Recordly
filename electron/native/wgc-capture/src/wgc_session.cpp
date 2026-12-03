#include "wgc_session.h"
#include "monitor_utils.h"

#include <windows.graphics.capture.interop.h>
#include <Windows.Graphics.Capture.h>
#include <d3d11_4.h>
#include <dwmapi.h>
#include <inspectable.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.System.h>

#include <algorithm>
#include <iostream>
#include <chrono>
#include <cwchar>
#include <utility>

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

static int normalizeFramePoolExtent(int value) {
    int normalized = value < 2 ? 2 : value;
    if ((normalized % 2) != 0) ++normalized;
    return normalized;
}

// Frames the pool can hold while the consumer is busy; 2 starves easily at high frame rates.
static constexpr int kFramePoolBuffers = 4;
static constexpr int kPopupFramePoolBuffers = 3;
static constexpr int64_t kIdlePopupScanIntervalHns = 800'000; // 80 ms
static constexpr int64_t kPopupStartRetryHns = 10'000'000; // 1 second
static constexpr int64_t kPopupFirstFrameHns = 1'000'000; // 100 ms

using popup_capture::Rect;

static Rect fromWin32Rect(const RECT& rect) {
    return {static_cast<int>(rect.left), static_cast<int>(rect.top),
            static_cast<int>(rect.right), static_cast<int>(rect.bottom)};
}

static Rect visibleBounds(HWND window) {
    if (!IsWindowVisible(window) || IsIconic(window)) return {};
    DWORD cloaked = 0;
    if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) &&
        cloaked != 0) return {};

    RECT bounds{};
    if (FAILED(DwmGetWindowAttribute(
            window, DWMWA_EXTENDED_FRAME_BOUNDS, &bounds, sizeof(bounds))) &&
        !GetWindowRect(window, &bounds)) return {};
    return fromWin32Rect(bounds);
}

static bool belongsToWindow(HWND window, HWND target) {
    for (int depth = 0; window && depth < 32; ++depth) {
        if (window == target) return true;
        window = GetWindow(window, GW_OWNER);
    }
    return false;
}

static bool nativeComposesPopup(HWND window, HWND target) {
    // The secondary-window compositor requires qualifying styles throughout
    // the ownership chain, including any intermediate dialog.
    for (int depth = 0; window && depth < 32; ++depth) {
        if (window == target) return true;
        if (!(GetWindowLongPtrW(window, GWL_STYLE) & WS_POPUP) &&
            !(GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW)) return false;
        window = GetWindow(window, GW_OWNER);
    }
    return false;
}

static bool prepareCopyTexture(ID3D11Device* device, ID3D11Texture2D* source,
                               ComPtr<ID3D11Texture2D>& copy) {
    D3D11_TEXTURE2D_DESC shape{};
    source->GetDesc(&shape);
    if (copy) {
        D3D11_TEXTURE2D_DESC existing{};
        copy->GetDesc(&existing);
        if (shape.Width == existing.Width && shape.Height == existing.Height &&
            shape.Format == existing.Format) return true;
    }
    shape.Usage = D3D11_USAGE_DEFAULT;
    shape.BindFlags = 0;
    shape.CPUAccessFlags = 0;
    shape.MiscFlags = 0;
    ComPtr<ID3D11Texture2D> replacement;
    if (FAILED(device->CreateTexture2D(&shape, nullptr, replacement.GetAddressOf()))) return false;
    copy = std::move(replacement);
    return true;
}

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
    captureWidth_ = size.Width;
    captureHeight_ = size.Height;
    framePoolWidth_ = normalizeFramePoolExtent(size.Width);
    framePoolHeight_ = normalizeFramePoolExtent(size.Height);

    framePool_ = winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(
        winrtDevice_,
        winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
        kFramePoolBuffers,
        {framePoolWidth_, framePoolHeight_});

    session_ = framePool_.CreateCaptureSession(captureItem_);

    session_.IsCursorCaptureEnabled(false);

    // Windows 11 24H2 can composite qualifying popups inside the captured window's bounds.
    // The SDK guard preserves older builds, and QueryInterface handles older Windows runtimes.
#if defined(____x_ABI_CWindows_CGraphics_CCapture_CIGraphicsCaptureSession6_INTERFACE_DEFINED__)
    if (windowHandle_) {
        if (auto secondaryWindows = session_.try_as<
                winrt::Windows::Graphics::Capture::IGraphicsCaptureSession6>()) {
            try {
                secondaryWindows.IncludeSecondaryWindows(true);
                includesNativeSecondaries_ = true;
            } catch (winrt::hresult_error const& e) {
                std::cerr << "WARNING: Could not include secondary windows: 0x"
                          << std::hex << e.code() << std::dec << std::endl;
            }
        }
    }
#endif

    // IsBorderRequired is only available on Windows 11+ (build 22000). propagating an hresult_error results in Native Windows capture failure
    try {
        session_.IsBorderRequired(false);
    } catch (winrt::hresult_error const&) {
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

bool WgcSession::initialize(HWND hwnd, int fps) {
    fps_ = fps > 0 ? fps : 60;
    frameIntervalHns_ = 10000000LL / fps_;

    if (!createD3DDevice()) return false;

    winrtDevice_ = createWinRTDevice();
    if (!winrtDevice_) {
        std::cerr << "ERROR: Failed to create WinRT D3D device" << std::endl;
        return false;
    }

    auto factory = winrt::get_activation_factory<
        winrt::Windows::Graphics::Capture::GraphicsCaptureItem>();
    auto interop = factory.as<IGraphicsCaptureItemInterop>();
    const HRESULT result = interop->CreateForWindow(
        hwnd,
        winrt::guid_of<ABI::Windows::Graphics::Capture::IGraphicsCaptureItem>(),
        winrt::put_abi(captureItem_));
    if (FAILED(result)) {
        std::cerr << "ERROR: CreateForWindow failed: 0x" << std::hex << result << std::dec << std::endl;
        return false;
    }
    windowHandle_ = hwnd;
    return initializeWithItem(fps_);
}

void WgcSession::setFrameCallback(FrameCallback callback, std::function<int64_t()> pauseStart) {
    frameCallback_ = std::move(callback);
    pauseStart_ = std::move(pauseStart);
}

bool WgcSession::startCapture() {
    if (!session_ || !framePool_) return false;

    capturing_ = true;
    fatalError_ = false;
    nextFrameDueHns_ = 0;
    hasNextFrameDue_ = false;

    if (windowHandle_) {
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
    // Keep the popup preference and any deferred HWND image for the final drain.
    stopPopupCapture();
    const bool hadCapture = session_ || framePool_;

    if (hadCapture) std::cerr << "WGC_STAGE: detaching frame delivery\n";
    itemClosedRevoker_.revoke();
    frameArrivedRevoker_.revoke();

    // Wait for the active reader, then release the lock before WinRT closes the frame pool.
    if (hadCapture) std::cerr << "WGC_STAGE: waiting for frame callback\n";
    {
        std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
        if (!windowFramePending_) windowFrame_.Reset();
        compositedFrame_.Reset();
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

bool WgcSession::finishPendingWindowFrame(int64_t stopHns, const FrameCallback& writeFrame,
                                         const std::function<void()>& drain) {
    // Stop has detached frame callbacks and drained live and queued resume frames.
    {
        std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
        retireCleanWindowFrame();
        if (pendingWindowFrameBeforePause_ && windowFrameTimeHns_ > stopHns) {
            windowFrame_ = std::move(pendingWindowFrameBeforePause_->texture);
            windowFrameSize_ = pendingWindowFrameBeforePause_->size;
            windowFrameTimeHns_ = pendingWindowFrameBeforePause_->timestampHns;
            windowFramePending_ = true;
            pendingWindowFrameBeforePause_.reset();
        }
        if (!windowFramePending_ || !windowFrame_ || windowFrameTimeHns_ > stopHns ||
            (popupOverlayOnOutput_ && stopHns <= preferPopupFramesUntilHns_)) return true;

        const int64_t restoreTime = windowFrameRestoreTimeHns_ ? windowFrameRestoreTimeHns_ : stopHns;
        const int64_t timestamp = (std::min)(stopHns, (std::max)(restoreTime, windowFrameTimeHns_));
        if (!queueCleanWindowFrame(timestamp, writeFrame)) return false;
    }
    drain();
    std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    retireCleanWindowFrame();
    return !windowFramePending_;
}

void WgcSession::onFrameArrived(
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& sender,
    winrt::Windows::Foundation::IInspectable const&) {
    if (!capturing_) return;
    std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    if (recreatingFramePoolOnResume_) return;
    const bool cachePausedWindowFrame = windowHandle_ && pauseStart_ && pauseStart_() > 0;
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
    bool sawFrame = windowHandle_ && drain(true);
    pendingWindowFrameBeforePause_.reset();
    nextFrameDueHns_ = 0;
    hasNextFrameDue_ = false;
    resumeTimestampHns_ = resumeTimestampHns;
    cachedWindowFrameForPause_ = false;
    preferPopupFramesUntilHns_ = 0;
    windowFramePending_ = windowFramePending_ || popupOverlayOnOutput_;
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

    retireCleanWindowFrame();
    // Give a newly started auxiliary stream one short chance to supply its
    // first frame. A live monitor then drives the cadence without flickering
    // between raw and composited frames. After a hold, let the poll flush the
    // newest cached window through the receipted clean-frame path.
    const bool deferWindowFrame = !skipFrameRateLimit && (windowFramePending_ || popupOverlayOnOutput_ ||
        (preferPopupFramesUntilHns_ && frameTimeHns <= preferPopupFramesUntilHns_));
    const bool deliver = skipFrameRateLimit || (!deferWindowFrame &&
        (!windowHandle_ || !lastDeliveredTimeHns_ || frameTimeHns > lastDeliveredTimeHns_) &&
        admitFrameTime(frameTimeHns));
    const bool cacheWindowFrame = windowHandle_ && (deliver || deferWindowFrame) &&
        (!windowFrame_ || frameTimeHns >= windowFrameTimeHns_);

    if (deliver || cacheWindowFrame) {
        if (auto access = frame.Surface().try_as<IDirect3DDxgiInterfaceAccess>()) {
            ComPtr<ID3D11Texture2D> texture;
            if (SUCCEEDED(access->GetInterface(IID_PPV_ARGS(&texture))) && texture) {
                if (cacheWindowFrame && contentSize.Width > 0 && contentSize.Height > 0) {
                    const int64_t pauseHns = pauseStart_ ? pauseStart_() : 0;
                    if (pauseHns > 0 && frameTimeHns > pauseHns && windowFramePending_ &&
                        windowFrame_ && windowFrameTimeHns_ <= pauseHns && !pendingWindowFrameBeforePause_) {
                        // Preserve the unsubmitted pre-pause texture if Stop comes before Resume.
                        pendingWindowFrameBeforePause_ = PendingWindowFrame{
                            std::move(windowFrame_), windowFrameSize_, windowFrameTimeHns_};
                    }
                    if (prepareCopyTexture(d3dDevice_.Get(), texture.Get(), windowFrame_)) {
                        // A WGC pool reuses its surfaces after Close. Keep our own copy
                        // so a popup can animate over a window that stopped repainting.
                        d3dContext_->CopyResource(windowFrame_.Get(), texture.Get());
                        windowFrameSize_ = contentSize;
                        windowFrameTimeHns_ = frameTimeHns;
                        if (deferWindowFrame) windowFramePending_ = true;
                    } else if (!windowFrame_ && pendingWindowFrameBeforePause_) {
                        windowFrame_ = std::move(pendingWindowFrameBeforePause_->texture);
                        pendingWindowFrameBeforePause_.reset();
                    }
                }
                if (deliver && frameCallback_ &&
                    frameCallback_(texture.Get(), contentSize.Width, contentSize.Height, frameTimeHns, {})) {
                    if (!skipFrameRateLimit) lastDeliveredTimeHns_ = frameTimeHns;
                }
            }
        }
    }

    frame.Close();
    return true;
}

bool WgcSession::admitFrameTime(int64_t timestampHns) {
    // Keep a fixed output schedule even when the display refreshes faster.
    if (!hasNextFrameDue_) {
        nextFrameDueHns_ = timestampHns;
        hasNextFrameDue_ = true;
    }
    if (timestampHns + frameIntervalHns_ / 2 < nextFrameDueHns_) return false;
    nextFrameDueHns_ += frameIntervalHns_;
    if (nextFrameDueHns_ < timestampHns) nextFrameDueHns_ = timestampHns + frameIntervalHns_;
    return true;
}

BOOL CALLBACK WgcSession::collectPopup(HWND hwnd, LPARAM data) {
    auto& search = *reinterpret_cast<PopupSearch*>(data);
    // EnumWindows walks from front to back. Windows below the target cannot cover it.
    if (hwnd == search.window) {
        search.foundTarget = true;
        return FALSE;
    }

    DWORD processId = 0;
    const DWORD threadId = GetWindowThreadProcessId(hwnd, &processId);
    const bool sameProcess = processId == search.processId;
    const bool owned = sameProcess && belongsToWindow(hwnd, search.window);
    bool ownerlessMenu = false;
    if (!owned && sameProcess && search.ownerlessMenusAllowed && threadId == search.threadId &&
        (GetWindowLongPtrW(hwnd, GWL_STYLE) & WS_POPUP) && !GetWindow(hwnd, GW_OWNER)) {
        // A Win32 menu can lack a GW_OWNER. Require the target thread's active
        // menu context and the real Win32 menu class, not just WS_POPUP.
        wchar_t name[16]{};
        ownerlessMenu = GetClassNameW(hwnd, name, ARRAYSIZE(name)) &&
            std::wcscmp(name, L"#32768") == 0;
    }
    if (!owned && !ownerlessMenu && !search.nativeSecondaries) return TRUE;

    const Rect bounds = visibleBounds(hwnd);
    if (popup_capture::intersect(search.geometry.window, bounds).empty()) return TRUE;

    const bool nativeEligible = search.nativeSecondaries && owned &&
        nativeComposesPopup(hwnd, search.window);
    if (search.nativeSecondaries && !nativeEligible) {
        // An intervening non-secondary in the Z-order prevents the native
        // compositor from reaching any candidate already seen above it.
        search.nativeFallbackPrefix = search.geometry.popups.size();
    }
    if (owned || ownerlessMenu) search.geometry.popups.push_back({hwnd, bounds, nativeEligible});
    return TRUE;
}

WgcSession::PopupGeometry WgcSession::findPopupGeometry() const {
    PopupGeometry geometry;
    geometry.window = visibleBounds(windowHandle_);
    DWORD processId = 0;
    const DWORD threadId = GetWindowThreadProcessId(windowHandle_, &processId);
    if (geometry.window.empty() || !processId || !threadId) return {};

    GUITHREADINFO gui{};
    gui.cbSize = sizeof(gui);
    const bool ownerlessMenusAllowed = GetGUIThreadInfo(threadId, &gui) &&
        (gui.flags & (GUI_INMENUMODE | GUI_SYSTEMMENUMODE | GUI_POPUPMENUMODE)) &&
        belongsToWindow(GetAncestor(gui.hwndMenuOwner, GA_ROOT), windowHandle_) &&
        belongsToWindow(GetForegroundWindow(), windowHandle_);
    PopupSearch search{windowHandle_, processId, threadId, ownerlessMenusAllowed,
                       includesNativeSecondaries_, geometry};
    EnumWindows(collectPopup, reinterpret_cast<LPARAM>(&search));
    if (!search.foundTarget) return {};
    const auto unblocked = geometry.popups.begin() + search.nativeFallbackPrefix;
    geometry.popups.erase(std::remove_if(unblocked, geometry.popups.end(),
        [](const Popup& popup) { return popup.nativeEligible; }), geometry.popups.end());

    int64_t largestArea = 0;
    for (const auto& popup : geometry.popups) {
        const Rect overlap = popup_capture::intersect(geometry.window, popup.bounds);
        const int64_t area = static_cast<int64_t>(overlap.width()) * overlap.height();
        if (area <= largestArea) continue;
        const RECT bounds{overlap.left, overlap.top, overlap.right, overlap.bottom};
        if (const HMONITOR monitor = MonitorFromRect(&bounds, MONITOR_DEFAULTTONULL)) {
            geometry.monitor = monitor;
            largestArea = area;
        }
    }

    MONITORINFO monitorInfo{};
    monitorInfo.cbSize = sizeof(monitorInfo);
    if (!geometry.monitor || !GetMonitorInfoW(geometry.monitor, &monitorInfo)) return {};
    geometry.monitorBounds = fromWin32Rect(monitorInfo.rcMonitor);
    return geometry;
}

void WgcSession::startPopupCapture() {
    try {
        const auto item = createCaptureItemForMonitor(popupGeometry_.monitor);
        if (!item) return;
        const auto size = item.Size();
        if (size.Width != popupGeometry_.monitorBounds.width() ||
            size.Height != popupGeometry_.monitorBounds.height()) return;

        popupPool_ = winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(
            winrtDevice_, winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
            kPopupFramePoolBuffers, size);
        popupSession_ = popupPool_.CreateCaptureSession(item);
        popupSession_.IsCursorCaptureEnabled(false);
        // Keep the OS capture border for the auxiliary display session.
        popupSession_.StartCapture();
        const int64_t now = queryQpcTimeHns();
        if (now) {
            std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
            if (!popupOverlayOnOutput_) preferPopupFramesUntilHns_ = now + kPopupFirstFrameHns;
        }
    } catch (winrt::hresult_error const& e) {
        std::cerr << "WARNING: Could not start window popup capture: 0x"
                  << std::hex << e.code() << std::dec << std::endl;
        stopPopupCapture();
    }
}

void WgcSession::stopPopupCapture() {
    try {
        if (popupSession_) popupSession_.Close();
    } catch (winrt::hresult_error const&) {
        // A disappearing monitor can already have invalidated the auxiliary session.
    }
    popupSession_ = nullptr;
    try {
        if (popupPool_) popupPool_.Close();
    } catch (winrt::hresult_error const&) {
    }
    popupPool_ = nullptr;
}

bool WgcSession::readPopupFrame() {
    // Prefer the freshest monitor frame. Never compose an older buffered image
    // using rectangles belonging to a newer window layout.
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFrame frame{nullptr};
    for (int count = 0; count < kPopupFramePoolBuffers; ++count) {
        auto next = popupPool_.TryGetNextFrame();
        if (!next) break;
        if (frame) frame.Close();
        frame = std::move(next);
    }
    if (!frame) return false;

    const bool delivered = [&] {
        const auto size = frame.ContentSize();
        const auto monitor = popupGeometry_.monitorBounds;
        if (size.Width != monitor.width() || size.Height != monitor.height()) return false;
        const int64_t timestamp = frame.SystemRelativeTime().count();
        const auto& window = popupGeometry_.window;

        const auto access = frame.Surface().try_as<IDirect3DDxgiInterfaceAccess>();
        ComPtr<ID3D11Texture2D> monitorTexture;
        if (!access || FAILED(access->GetInterface(IID_PPV_ARGS(&monitorTexture))) || !monitorTexture) {
            return false;
        }

        // Check ownership and geometry again after sampling the monitor frame.
        // This also drops pixels from a popup that closed or moved during the poll.
        if (!(findPopupGeometry() == popupGeometry_)) return false;

        std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
        retireCleanWindowFrame();
        const int64_t now = queryQpcTimeHns();
        if (!capturing_ || fatalError_ || !windowFrame_ || window.width() != windowFrameSize_.Width ||
            window.height() != windowFrameSize_.Height ||
            !popup_capture::matchesFrame(timestamp, now, popupGeometrySinceHns_,
                                         windowFrameTimeHns_, resumeTimestampHns_, lastCompositeTimeHns_)) {
            return false;
        }

        D3D11_TEXTURE2D_DESC monitorShape{};
        D3D11_TEXTURE2D_DESC windowShape{};
        monitorTexture->GetDesc(&monitorShape);
        windowFrame_->GetDesc(&windowShape);
        // The independently scheduled display pool can be one refresh behind
        // the selected window. On the first composite (or after a display stall),
        // use the current QPC time so a raw frame cannot permanently outrun it.
        const bool firstComposite = !popupOverlayOnOutput_ || cleanWindowFrameReceipt_;
        const int64_t outputTime = firstComposite ? now : (std::max)(timestamp, windowFrameTimeHns_);
        if (monitorShape.Width < static_cast<UINT>(size.Width) ||
            monitorShape.Height < static_cast<UINT>(size.Height) ||
            windowShape.Width < static_cast<UINT>(window.width()) ||
            windowShape.Height < static_cast<UINT>(window.height()) ||
            monitorShape.Format != windowShape.Format || outputTime <= lastDeliveredTimeHns_ ||
            (!firstComposite && !admitFrameTime(outputTime)) ||
            !prepareCopyTexture(d3dDevice_.Get(), windowFrame_.Get(), compositedFrame_)) return false;

        d3dContext_->CopyResource(compositedFrame_.Get(), windowFrame_.Get());
        bool drewPopup = false;
        for (const auto& popup : popupGeometry_.popups) {
            const auto crop = popup_capture::clip(window, popup.bounds, monitor);
            if (!crop) continue;
            const D3D11_BOX source{static_cast<UINT>(crop->source.left),
                static_cast<UINT>(crop->source.top), 0, static_cast<UINT>(crop->source.right),
                static_cast<UINT>(crop->source.bottom), 1};
            d3dContext_->CopySubresourceRegion(
                compositedFrame_.Get(), 0, static_cast<UINT>(crop->destinationX),
                static_cast<UINT>(crop->destinationY), 0, monitorTexture.Get(), 0, &source);
            drewPopup = true;
        }
        if (!drewPopup ||
            !frameCallback_(compositedFrame_.Get(), window.width(), window.height(), outputTime, {})) {
            return false;
        }
        lastCompositeTimeHns_ = timestamp;
        lastDeliveredTimeHns_ = outputTime;
        if (firstComposite) {
            hasNextFrameDue_ = true;
            nextFrameDueHns_ = outputTime + frameIntervalHns_;
        }
        preferPopupFramesUntilHns_ = outputTime + popup_capture::frameFreshnessHns;
        popupOverlayOnOutput_ = true;
        windowFramePending_ = false;
        windowFrameRestoreTimeHns_ = 0;
        // The encoder processes the queue in order. A late receipt for a clean
        // frame already in the queue cannot describe this newly queued image.
        cleanWindowFrameReceipt_.reset();
        return true;
    }();
    frame.Close();
    return delivered;
}

void WgcSession::retireCleanWindowFrame() {
    if (!cleanWindowFrameReceipt_) return;
    const auto status = cleanWindowFrameReceipt_->load();
    if (status == MFEncoder::FrameWriteStatus::Pending) return;
    if (status == MFEncoder::FrameWriteStatus::Written) {
        popupOverlayOnOutput_ = false;
        windowFramePending_ = windowFrameTimeHns_ > submittedWindowFrameTimeHns_;
        if (pendingWindowFrameBeforePause_ &&
            pendingWindowFrameBeforePause_->timestampHns <= submittedWindowFrameTimeHns_) {
            pendingWindowFrameBeforePause_.reset();
        }
        windowFrameRestoreTimeHns_ = 0;
    }
    cleanWindowFrameReceipt_.reset();
}

bool WgcSession::queueCleanWindowFrame(int64_t timestampHns, const FrameCallback& writeFrame) {
    auto receipt = std::make_shared<std::atomic<MFEncoder::FrameWriteStatus>>(
        MFEncoder::FrameWriteStatus::Pending);
    if (!writeFrame(windowFrame_.Get(), windowFrameSize_.Width, windowFrameSize_.Height,
                    timestampHns, receipt)) return false;
    cleanWindowFrameReceipt_ = std::move(receipt);
    submittedWindowFrameTimeHns_ = windowFrameTimeHns_;
    lastDeliveredTimeHns_ = (std::max)(lastDeliveredTimeHns_, timestampHns);
    return true;
}

void WgcSession::restoreBaseWindowFrame(int64_t nowHns) {
    std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    retireCleanWindowFrame();
    if (!windowFrame_) return;
    const int64_t pauseHns = pauseStart_ ? pauseStart_() : 0;
    if (pauseHns > 0) {
        if (!cachedWindowFrameForPause_ && (windowFramePending_ || popupOverlayOnOutput_)) {
            cachedWindowFrameForPause_ = frameCallback_(
                windowFrame_.Get(), windowFrameSize_.Width, windowFrameSize_.Height,
                (std::max)(pauseHns, windowFrameTimeHns_), {});
        }
        return;
    }
    if (!windowFramePending_ || cleanWindowFrameReceipt_ ||
        nowHns <= preferPopupFramesUntilHns_ || nowHns <= lastDeliveredTimeHns_) return;
    if (!windowFrameRestoreTimeHns_) windowFrameRestoreTimeHns_ = nowHns;
    // A static selected window need not produce a fresh frame when a popup closes.
    if (admitFrameTime(nowHns)) queueCleanWindowFrame(nowHns, frameCallback_);
}

int WgcSession::popupPollDelayMilliseconds() const {
    // Sample an active monitor faster than the target frame rate so polling
    // phase cannot cap the output cadence. The command condition can wake sooner.
    constexpr int idlePollMs = 20;
    if (!popupPool_) return idlePollMs;
    return (std::clamp)(static_cast<int>(frameIntervalHns_ / 20'000), 1, idlePollMs);
}

void WgcSession::pollWindowPopups() {
    if (!windowHandle_ || !capturing_ || fatalError_ || !frameCallback_) return;
    int64_t now = queryQpcTimeHns();
    if (!now) return;
    const bool paused = pauseStart_ && pauseStart_() > 0;
    if (now >= nextPopupScanHns_ || (paused && popupPool_)) {
        auto geometry = paused ? PopupGeometry{} : findPopupGeometry();
        now = queryQpcTimeHns();
        if (!now) return;
        nextPopupScanHns_ = now + (popupPool_ ? frameIntervalHns_ : kIdlePopupScanIntervalHns);
        if (!(popupGeometry_ == geometry)) {
            if (popupGeometry_.monitor != geometry.monitor ||
                !(popupGeometry_.monitorBounds == geometry.monitorBounds)) {
                stopPopupCapture();
                nextPopupStartHns_ = 0;
            }
            popupGeometry_ = std::move(geometry);
            popupGeometrySinceHns_ = now;
            std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
            if (!paused) {
                preferPopupFramesUntilHns_ = 0;
                windowFramePending_ = windowFramePending_ || popupOverlayOnOutput_;
            }
        }
    }

    if (!paused && !popupPool_ && popupGeometry_.monitor && now >= nextPopupStartHns_) {
        nextPopupStartHns_ = now + kPopupStartRetryHns;
        startPopupCapture();
    }
    if (popupPool_) {
        try {
            if (readPopupFrame()) return;
        } catch (winrt::hresult_error const&) {
            stopPopupCapture();
            nextPopupStartHns_ = now + kPopupStartRetryHns;
            std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
            preferPopupFramesUntilHns_ = 0;
            windowFramePending_ = windowFramePending_ || popupOverlayOnOutput_;
        }
    }
    restoreBaseWindowFrame(now);
}
