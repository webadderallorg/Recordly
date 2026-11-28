#include "wgc_session.h"

#include <windows.graphics.capture.interop.h>
#include <Windows.Graphics.Capture.h>
#include <d3d11_4.h>
#include <inspectable.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.System.h>

#include <dwmapi.h>

#include <algorithm>
#include <utility>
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

static int normalizeFramePoolExtent(int value) {
    int normalized = value < 2 ? 2 : value;
    if ((normalized % 2) != 0) ++normalized;
    return normalized;
}

// Frames the pool can hold while the consumer is busy; 2 starves easily at high frame rates.
static constexpr int kFramePoolBuffers = 4;

// How long the monitor capture that supplies popup pixels keeps running after the last popup
// closes, so the frame without it is recorded and quick reopenings don't restart it.
static constexpr auto kPopupLinger = std::chrono::seconds(3);
// Only used if Windows refuses the window event hook.
static constexpr DWORD kPopupFallbackPollMs = 100;
static constexpr DWORD kCleanFrameRetryMs = 50;
static constexpr int kMaxCleanFrameAttempts = 60;

static RECT visibleWindowBounds(HWND hwnd) {
    RECT rect{};
    // Matches the area Windows Graphics Capture records: the window without its invisible
    // resize borders.
    if (FAILED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &rect, sizeof(rect)))) {
        GetWindowRect(hwnd, &rect);
    }
    return rect;
}

static bool isCloaked(HWND hwnd) {
    DWORD cloaked = 0;
    return SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) &&
           cloaked != 0;
}

struct PopupSearch {
    HWND target = nullptr;
    DWORD processId = 0;
    RECT targetBounds{};
    // Windows composites the target's popup-style secondary windows into the capture itself.
    bool nativeSecondaryWindows = false;
    std::vector<RECT> rects;
};

enum class PopupOwner { Target, OtherWindow, Unknown };

// Follows the whole owner chain (a submenu is owned by its menu, a dialog's menu by the dialog).
// Reaching the target anywhere in it means the popup is the target's. Otherwise, a visible
// ordinary window in the chain means it belongs to another window of the app, such as a second
// document. No owner, or only hidden helper owners, is Unknown.
static PopupOwner popupOwner(HWND hwnd, HWND target) {
    bool otherWindow = false;
    HWND current = GetWindow(hwnd, GW_OWNER);
    // Owner chains are short; the limit only guards against a malformed one.
    for (int depth = 0; current && depth < 32; ++depth) {
        if (current == target) return PopupOwner::Target;
        if (IsWindowVisible(current) && !(GetWindowLongPtrW(current, GWL_STYLE) & WS_POPUP)) {
            otherWindow = true;
        }
        current = GetWindow(current, GW_OWNER);
    }
    return otherWindow ? PopupOwner::OtherWindow : PopupOwner::Unknown;
}

static BOOL CALLBACK collectPopup(HWND hwnd, LPARAM param) {
    auto* search = reinterpret_cast<PopupSearch*>(param);
    // EnumWindows walks the Z order from the top: only windows above the target cover it.
    if (hwnd == search->target) return FALSE;
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || isCloaked(hwnd)) return TRUE;

    DWORD processId = 0;
    GetWindowThreadProcessId(hwnd, &processId);
    if (processId != search->processId) return TRUE;

    // Dropdowns, menus and tooltips are captionless, non-resizable popups. Dialogs have title
    // bars, so they count only when the recorded window owns them. This leaves out the app's
    // other ordinary windows and anything another of its windows owns.
    const PopupOwner owner = popupOwner(hwnd, search->target);
    if (owner == PopupOwner::OtherWindow) return TRUE;
    const LONG_PTR style = GetWindowLongPtrW(hwnd, GWL_STYLE);
    const LONG_PTR exStyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    // With native secondary windows, Windows already includes owned popup and tool windows,
    // menus among them, but not owned windows that are neither.
    if (search->nativeSecondaryWindows && owner == PopupOwner::Target &&
        ((style & WS_POPUP) || (exStyle & WS_EX_TOOLWINDOW))) {
        return TRUE;
    }
    const bool menuLike = (style & WS_POPUP) && (style & WS_CAPTION) != WS_CAPTION &&
                          !(style & WS_THICKFRAME) && !(exStyle & WS_EX_APPWINDOW);
    const bool ownedDialog = owner == PopupOwner::Target;
    if (!menuLike && !ownedDialog) return TRUE;

    RECT popup = visibleWindowBounds(hwnd);
    RECT overlap{};
    if (IntersectRect(&overlap, &popup, &search->targetBounds)) {
        search->rects.push_back(overlap);
    }
    return TRUE;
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
                secondaryWindowsIncluded_ = true;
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

    if (windowHandle_) {
        popupWatcherRunning_ = true;
        std::promise<void> ready;
        auto started = ready.get_future();
        popupWatcher_ = std::thread([this, &ready] { watchPopups(&ready); });
        started.wait();
    }
    return true;
}

void WgcSession::stopCapture() {
    capturing_ = false;
    const bool hadCapture = session_ || framePool_;

    popupWatcherRunning_ = false;
    if (const DWORD watcherThread = popupWatcherThreadId_.load()) {
        PostThreadMessageW(watcherThread, WM_QUIT, 0, 0);
    }
    if (popupWatcher_.joinable()) popupWatcher_.join();
    stopPopupCapture();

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
    const bool cachePausedWindowFrame = windowHandle_ && isPaused_ && isPaused_();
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

    ComPtr<ID3D11Texture2D> texture;
    if (auto access = frame.Surface().try_as<IDirect3DDxgiInterfaceAccess>()) {
        if (FAILED(access->GetInterface(IID_PPV_ARGS(&texture)))) texture.Reset();
    }
    // Keep every window frame, including ones the frame-rate limit drops below, so popups are
    // always drawn over the window's current content.
    if (windowHandle_ && texture) {
        cacheWindowFrame(texture.Get(), contentSize.Width, contentSize.Height);
    }

    // Paused window frames replace the cached image instead of reaching the encoder.
    if (!admitFrameTime(frameTimeHns, skipFrameRateLimit)) {
        frame.Close();
        return true;
    }

    if (texture && frameCallback_) {
        if (windowHandle_) {
            deliverWindowFrame(texture.Get(), contentSize.Width, contentSize.Height, frameTimeHns);
        } else {
            frameCallback_(texture.Get(), contentSize.Width, contentSize.Height, frameTimeHns);
        }
    }

    frame.Close();
    return true;
}

bool WgcSession::admitFrameTime(int64_t frameTimeHns, bool skipFrameRateLimit) {
    if (skipFrameRateLimit) return true;

    // Frame rate limiting against a fixed schedule. The display can refresh much faster than
    // the recording rate (e.g. 165 Hz); a plain "minimum gap" test would let through every
    // second refresh (~82 fps) and make the encoder do far more work than requested.
    if (!hasNextFrameDue_) {
        nextFrameDueHns_ = frameTimeHns;
        hasNextFrameDue_ = true;
    }
    if (frameTimeHns + frameIntervalHns_ / 2 < nextFrameDueHns_) {
        return false;
    }
    nextFrameDueHns_ += frameIntervalHns_;
    // After a pause or an idle screen the schedule is stale; restart it from this frame.
    if (nextFrameDueHns_ < frameTimeHns) nextFrameDueHns_ = frameTimeHns + frameIntervalHns_;
    return true;
}

bool WgcSession::copyToCache(ID3D11Texture2D* source, ComPtr<ID3D11Texture2D>& cache) {
    D3D11_TEXTURE2D_DESC sourceDesc{};
    source->GetDesc(&sourceDesc);
    D3D11_TEXTURE2D_DESC cacheDesc{};
    if (cache) cache->GetDesc(&cacheDesc);
    if (!cache || cacheDesc.Width != sourceDesc.Width || cacheDesc.Height != sourceDesc.Height ||
        cacheDesc.Format != sourceDesc.Format) {
        sourceDesc.Usage = D3D11_USAGE_DEFAULT;
        sourceDesc.BindFlags = 0;
        sourceDesc.CPUAccessFlags = 0;
        sourceDesc.MiscFlags = 0;
        cache.Reset();
        if (FAILED(d3dDevice_->CreateTexture2D(&sourceDesc, nullptr, cache.GetAddressOf()))) {
            cache.Reset();
            return false;
        }
    }
    d3dContext_->CopyResource(cache.Get(), source);
    return true;
}

std::vector<RECT> WgcSession::popupRectsOverWindow() const {
    PopupSearch search;
    search.target = windowHandle_;
    GetWindowThreadProcessId(windowHandle_, &search.processId);
    search.targetBounds = visibleWindowBounds(windowHandle_);
    search.nativeSecondaryWindows = secondaryWindowsIncluded_;
    if (search.processId == 0) return {};
    EnumWindows(collectPopup, reinterpret_cast<LPARAM>(&search));
    return std::move(search.rects);
}

void WgcSession::cacheWindowFrame(ID3D11Texture2D* texture, int contentWidth, int contentHeight) {
    if (copyToCache(texture, windowCache_)) {
        windowCacheWidth_ = contentWidth;
        windowCacheHeight_ = contentHeight;
    } else {
        windowCache_.Reset();
    }
}

void WgcSession::deliverWindowFrame(ID3D11Texture2D* texture, int contentWidth, int contentHeight,
                                    int64_t frameTimeHns) {
    // A popup frame can already have gone out with a later timestamp.
    if (frameTimeHns <= lastDeliveredHns_) return;

    // Popup pixels come from the last monitor frame, so use the popup rectangles found with
    // that frame; a popup that has moved since is updated by the next monitor frame.
    std::vector<RECT> popups;
    if (popupPool_ && monitorCache_ && windowCache_) popups = monitorPopups_;
    // No popup open: the frame goes straight through, exactly as without popup support.
    if (popups.empty()) {
        if (!frameCallback_(texture, contentWidth, contentHeight, frameTimeHns)) return;
        lastFrameHadPopups_ = false;
        lastDeliveredHns_ = frameTimeHns;
        return;
    }
    deliverComposite(popups, frameTimeHns);
}

void WgcSession::deliverComposite(const std::vector<RECT>& popups, int64_t frameTimeHns) {
    if (!windowCache_) return;
    ID3D11Texture2D* output = windowCache_.Get();

    if (!popups.empty() && monitorCache_ && copyToCache(windowCache_.Get(), composite_)) {
        output = composite_.Get();
        const RECT window = visibleWindowBounds(windowHandle_);
        // While a window is resized its reported size can run ahead of the frame pool's
        // textures, so clip to whichever is smaller.
        D3D11_TEXTURE2D_DESC windowDesc{};
        composite_->GetDesc(&windowDesc);
        D3D11_TEXTURE2D_DESC monitorDesc{};
        monitorCache_->GetDesc(&monitorDesc);
        const LONG windowWidth = (std::min)(static_cast<LONG>(windowCacheWidth_),
                                            static_cast<LONG>(windowDesc.Width));
        const LONG windowHeight = (std::min)(static_cast<LONG>(windowCacheHeight_),
                                             static_cast<LONG>(windowDesc.Height));
        const LONG monitorWidth = (std::min)(static_cast<LONG>(monitorCacheWidth_),
                                             static_cast<LONG>(monitorDesc.Width));
        const LONG monitorHeight = (std::min)(static_cast<LONG>(monitorCacheHeight_),
                                              static_cast<LONG>(monitorDesc.Height));
        for (const RECT& popup : popups) {
            // Clip to what both captures actually hold.
            const LONG left = (std::max)({popup.left, window.left, popupMonitorRect_.left});
            const LONG top = (std::max)({popup.top, window.top, popupMonitorRect_.top});
            const LONG right = (std::min)({popup.right, window.left + windowWidth,
                                           popupMonitorRect_.left + monitorWidth});
            const LONG bottom = (std::min)({popup.bottom, window.top + windowHeight,
                                            popupMonitorRect_.top + monitorHeight});
            if (right <= left || bottom <= top) continue;

            D3D11_BOX source{};
            source.left = static_cast<UINT>(left - popupMonitorRect_.left);
            source.top = static_cast<UINT>(top - popupMonitorRect_.top);
            source.right = static_cast<UINT>(right - popupMonitorRect_.left);
            source.bottom = static_cast<UINT>(bottom - popupMonitorRect_.top);
            source.front = 0;
            source.back = 1;
            d3dContext_->CopySubresourceRegion(
                output, 0,
                static_cast<UINT>(left - window.left), static_cast<UINT>(top - window.top), 0,
                monitorCache_.Get(), 0, &source);
        }
    }

    // If the encoder drops the frame, the previous one stays in the video: keep the state as
    // it was, so a frame that removes a closed popup is offered again with the next frame.
    if (!frameCallback_(output, windowCacheWidth_, windowCacheHeight_, frameTimeHns)) return;
    lastFrameHadPopups_ = output == composite_.Get();
    lastDeliveredHns_ = frameTimeHns;
}

static int64_t currentQpcHns() {
    LARGE_INTEGER counter;
    LARGE_INTEGER frequency;
    if (!QueryPerformanceCounter(&counter) || !QueryPerformanceFrequency(&frequency) ||
        frequency.QuadPart <= 0) {
        return 0;
    }
    return static_cast<int64_t>((static_cast<long double>(counter.QuadPart) * 10000000.0L) /
                                static_cast<long double>(frequency.QuadPart));
}

void WgcSession::deliverPendingCleanFrame() {
    if (!cleanFramePending_) return;
    std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    // A new monitor capture removes the popups itself, and a delivered window frame already has.
    if (!capturing_ || fatalError_ || popupPool_ || !lastFrameHadPopups_) {
        cleanFramePending_ = false;
        return;
    }
    // Give up after a few seconds: an encoder that keeps refusing frames, or a window that
    // never sends one, must not keep the watcher waking for the rest of the recording.
    if (++cleanFrameAttempts_ > kMaxCleanFrameAttempts) {
        std::cerr << "WARNING: Could not remove closed popups from the recording" << std::endl;
        cleanFramePending_ = false;
        return;
    }
    if (!frameCallback_ || !windowCache_) return;
    const int64_t frameTimeHns = currentQpcHns();
    if (frameTimeHns <= lastDeliveredHns_ || frameTimeHns < resumeTimestampHns_) return;
    deliverComposite({}, frameTimeHns);
    if (!lastFrameHadPopups_) cleanFramePending_ = false;
}

void WgcSession::onPopupFrameArrived(
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& sender) {
    if (!capturing_) return;
    std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
    // A capture replaced or stopped by the watcher may still deliver one late frame.
    if (!capturing_ || fatalError_ || !popupPool_ || sender != popupPool_) return;

    auto frame = sender.TryGetNextFrame();
    if (!frame) return;
    while (auto newer = sender.TryGetNextFrame()) {
        frame.Close();
        frame = newer;
    }

    const auto contentSize = frame.ContentSize();
    const int64_t frameTimeHns = std::chrono::duration_cast<
        std::chrono::duration<int64_t, std::ratio<1, 10000000>>>(frame.SystemRelativeTime()).count();

    // Frames from before Resume show the paused screen and must not reach the recording.
    if (frameTimeHns < resumeTimestampHns_) {
        frame.Close();
        return;
    }

    // Nothing to add, and no popup to remove from the last frame: the window capture covers it.
    std::vector<RECT> popups = popupRectsOverWindow();
    if (popups.empty() && !lastFrameHadPopups_) {
        frame.Close();
        monitorPopups_.clear();
        return;
    }

    bool cached = false;
    if (auto access = frame.Surface().try_as<IDirect3DDxgiInterfaceAccess>()) {
        ComPtr<ID3D11Texture2D> texture;
        if (SUCCEEDED(access->GetInterface(IID_PPV_ARGS(&texture))) && texture) {
            cached = copyToCache(texture.Get(), monitorCache_);
        }
    }
    frame.Close();
    if (!cached) {
        monitorCache_.Reset();
        monitorPopups_.clear();
        return;
    }
    monitorCacheWidth_ = contentSize.Width;
    monitorCacheHeight_ = contentSize.Height;
    monitorPopups_ = popups;

    if (!frameCallback_) return;
    // Until the window has sent a frame there is nothing clean to draw the popups over.
    if (!windowCache_) return;
    if (frameTimeHns <= lastDeliveredHns_) return;
    const bool paused = isPaused_ && isPaused_();
    if (!admitFrameTime(frameTimeHns, paused)) return;
    deliverComposite(popups, frameTimeHns);
}

void WgcSession::startPopupCapture(HMONITOR monitor, const RECT& monitorRect) {
    stopPopupCapture();

    try {
        auto item = createCaptureItemForMonitor(monitor);
        if (!item) {
            failedPopupMonitor_ = monitor;
            return;
        }
        auto size = item.Size();
        auto pool = winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(
            winrtDevice_,
            winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            {normalizeFramePoolExtent(size.Width), normalizeFramePoolExtent(size.Height)});
        auto session = pool.CreateCaptureSession(item);
        session.IsCursorCaptureEnabled(false);
        try {
            session.IsBorderRequired(false);
        } catch (winrt::hresult_error const&) {
        }

        {
            std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
            popupItem_ = item;
            popupPool_ = pool;
            popupSession_ = session;
            popupMonitor_ = monitor;
            popupMonitorRect_ = monitorRect;
            monitorCache_.Reset();
        }
        popupFrameRevoker_ = pool.FrameArrived(
            winrt::auto_revoke,
            [this](auto const& sender, auto const&) { onPopupFrameArrived(sender); });
        session.StartCapture();
    } catch (winrt::hresult_error const& e) {
        // The window recording carries on; only popups over it are left out.
        std::cerr << "WARNING: Could not capture popups over the window: 0x"
                  << std::hex << e.code() << std::dec << std::endl;
        failedPopupMonitor_ = monitor;
        stopPopupCapture();
    }
}

void WgcSession::stopPopupCapture() {
    popupFrameRevoker_.revoke();

    winrt::Windows::Graphics::Capture::GraphicsCaptureSession session{nullptr};
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool pool{nullptr};
    {
        std::lock_guard<std::mutex> lock(frameDeliveryMutex_);
        session = std::exchange(popupSession_, nullptr);
        pool = std::exchange(popupPool_, nullptr);
        popupItem_ = nullptr;
        popupMonitor_ = nullptr;
        monitorCache_.Reset();
        monitorPopups_.clear();
        // No monitor frame will remove popups from the last frame now. If a replacement
        // capture doesn't start, the window's popup-free image has to.
        if (lastFrameHadPopups_) {
            cleanFrameAttempts_ = 0;
            cleanFramePending_ = true;
        }
    }
    try {
        if (session) session.Close();
        if (pool) pool.Close();
    } catch (winrt::hresult_error const&) {
    }
}

// Out-of-context window events are delivered on the watcher thread while it pumps messages.
static std::atomic<WgcSession*> g_popupWatcherOwner{nullptr};

void CALLBACK onPopupWinEvent(HWINEVENTHOOK, DWORD event, HWND hwnd, LONG idObject, LONG idChild,
                              DWORD, DWORD) {
    if (idObject != OBJID_WINDOW || idChild != CHILDID_SELF || !hwnd) return;
    if (GetAncestor(hwnd, GA_ROOT) != hwnd) return;
    WgcSession* owner = g_popupWatcherOwner.load();
    if (!owner) return;
    // While the monitor capture runs, every frame looks for popups again, so moves need no
    // extra check then.
    if (event == EVENT_OBJECT_LOCATIONCHANGE && owner->popupPool_) return;
    owner->updatePopupCapture();
}

void WgcSession::updatePopupCapture() {
    // Retry a pending popup-free frame on every path out of here, early returns included.
    struct CleanFrameRetry {
        WgcSession* session;
        ~CleanFrameRetry() { session->deliverPendingCleanFrame(); }
    } cleanFrameRetry{this};
    if (!IsWindow(windowHandle_)) return;

    const auto now = std::chrono::steady_clock::now();
    const std::vector<RECT> popups = popupRectsOverWindow();
    if (!popups.empty()) {
        popupsOpen_ = true;
        // Capture the display that shows the largest popup area, which is not necessarily the
        // one holding most of the window.
        const RECT* largest = &popups.front();
        for (const RECT& popup : popups) {
            const auto area = [](const RECT& r) {
                return static_cast<int64_t>(r.right - r.left) * (r.bottom - r.top);
            };
            if (area(popup) > area(*largest)) largest = &popup;
        }
        HMONITOR monitor = MonitorFromRect(largest, MONITOR_DEFAULTTONEAREST);
        MONITORINFO info{};
        info.cbSize = sizeof(info);
        if (!monitor || !GetMonitorInfoW(monitor, &info)) return;
        // Don't retry a display whose capture couldn't be set up; another display may work.
        if (monitor == failedPopupMonitor_) return;
        if (!popupPool_ || monitor != popupMonitor_ ||
            !EqualRect(&info.rcMonitor, &popupMonitorRect_)) {
            startPopupCapture(monitor, info.rcMonitor);
        }
        return;
    }
    if (popupsOpen_) {
        popupsOpen_ = false;
        popupLingerDeadline_ = now + kPopupLinger;
    } else if (popupPool_ && now >= popupLingerDeadline_) {
        stopPopupCapture();
    }
}

void WgcSession::watchPopups(std::promise<void>* ready) {
    // Create this thread's message queue before anyone can post WM_QUIT to it.
    MSG msg;
    PeekMessageW(&msg, nullptr, WM_USER, WM_USER, PM_NOREMOVE);
    popupWatcherThreadId_ = GetCurrentThreadId();
    g_popupWatcherOwner = this;

    // Windows reports when any window of the recorded app is shown, hidden, destroyed,
    // (un)cloaked or moved, so nothing runs while no popup comes, goes or moves into view.
    DWORD processId = 0;
    GetWindowThreadProcessId(windowHandle_, &processId);
    const auto hookEvents = [processId](DWORD first, DWORD last) -> HWINEVENTHOOK {
        return processId ? SetWinEventHook(first, last, nullptr, onPopupWinEvent, processId, 0,
                                           WINEVENT_OUTOFCONTEXT)
                         : nullptr;
    };
    HWINEVENTHOOK hook = hookEvents(EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE);
    // Some apps show popups by uncloaking them, and a popup can move over the window.
    HWINEVENTHOOK cloakHook = hook ? hookEvents(EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED) : nullptr;
    HWINEVENTHOOK moveHook =
        hook ? hookEvents(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE) : nullptr;
    if (!hook) {
        std::cerr << "WARNING: Window event hook unavailable; checking for popups every "
                  << kPopupFallbackPollMs << " ms" << std::endl;
    }
    ready->set_value();

    // A popup may already be open when recording starts.
    updatePopupCapture();
    // Without every hook some popup changes go unreported, so check on a timer instead.
    const bool allHooks = hook && cloakHook && moveHook;
    while (popupWatcherRunning_) {
        DWORD timeout = allHooks ? INFINITE : kPopupFallbackPollMs;
        if (popupPool_ && !popupsOpen_) {
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
                popupLingerDeadline_ - std::chrono::steady_clock::now()).count();
            const DWORD lingerTimeout = remaining > 0 ? static_cast<DWORD>(remaining) + 1 : 0;
            timeout = (std::min)(timeout, lingerTimeout);
        }
        // Retry a popup-free frame the encoder hasn't accepted yet.
        if (cleanFramePending_) timeout = (std::min)(timeout, kCleanFrameRetryMs);
        MsgWaitForMultipleObjectsEx(0, nullptr, timeout, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) {
                popupWatcherRunning_ = false;
                break;
            }
            DispatchMessageW(&msg);
        }
        if (popupWatcherRunning_ && (!allHooks || popupPool_)) updatePopupCapture();
        else if (popupWatcherRunning_) deliverPendingCleanFrame();
    }

    if (moveHook) UnhookWinEvent(moveHook);
    if (cloakHook) UnhookWinEvent(cloakHook);
    if (hook) UnhookWinEvent(hook);
    g_popupWatcherOwner = nullptr;
    popupWatcherThreadId_ = 0;
}
