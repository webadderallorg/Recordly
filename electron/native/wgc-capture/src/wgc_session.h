#pragma once

#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <wrl/client.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>

#include "popup_crop.h"
#include "mf_encoder.h"

#include <cstddef>
#include <functional>
#include <atomic>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

class WgcSession {
public:
    using FrameCallback = std::function<bool(ID3D11Texture2D*, int contentWidth, int contentHeight,
                                             int64_t timestampHns, MFEncoder::FrameWriteReceipt)>;

    WgcSession();
    ~WgcSession();

    bool initialize(HMONITOR monitor, int fps);
    bool initialize(HWND hwnd, int fps);
    void setFrameCallback(FrameCallback callback, std::function<int64_t()> pauseStart);
    bool startCapture();
    void stopCapture();
    bool finishPendingWindowFrame(int64_t stopHns, const FrameCallback& writeFrame,
                                  const std::function<void()>& drain);
    void pollWindowPopups();
    int popupPollDelayMilliseconds() const;
    void resumeAfterPendingFrames(int64_t resumeTimestampHns, const std::function<void()>& resume);
    bool hasFatalError() const {
        return fatalError_.load() || (windowHandle_ && !IsWindow(windowHandle_));
    }

    int captureWidth() const { return captureWidth_; }
    int captureHeight() const { return captureHeight_; }
    ID3D11Device* device() const { return d3dDevice_.Get(); }
    ID3D11DeviceContext* context() const { return d3dContext_.Get(); }

private:
    ComPtr<ID3D11Device> d3dDevice_;
    ComPtr<ID3D11DeviceContext> d3dContext_;
    winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice winrtDevice_{nullptr};
    winrt::Windows::Graphics::Capture::GraphicsCaptureItem captureItem_{nullptr};
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool framePool_{nullptr};
    winrt::Windows::Graphics::Capture::GraphicsCaptureSession session_{nullptr};
    winrt::Windows::Graphics::Capture::GraphicsCaptureItem::Closed_revoker itemClosedRevoker_;
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::FrameArrived_revoker frameArrivedRevoker_;

    FrameCallback frameCallback_;
    std::function<int64_t()> pauseStart_;
    std::mutex frameDeliveryMutex_;
    bool recreatingFramePoolOnResume_ = false;
    std::atomic<bool> capturing_{false};
    std::atomic<bool> fatalError_{false};
    int fps_ = 60;
    int captureWidth_ = 0;
    int captureHeight_ = 0;
    int framePoolWidth_ = 0;
    int framePoolHeight_ = 0;
    int64_t frameIntervalHns_ = 0;
    int64_t nextFrameDueHns_ = 0;
    bool hasNextFrameDue_ = false;
    int64_t resumeTimestampHns_ = 0;
    HWND windowHandle_ = nullptr;

    struct Popup {
        HWND handle;
        popup_capture::Rect bounds;
        bool nativeEligible;
        bool operator==(const Popup& other) const {
            return handle == other.handle && bounds == other.bounds;
        }
    };
    struct PopupGeometry {
        popup_capture::Rect window;
        HMONITOR monitor = nullptr;
        popup_capture::Rect monitorBounds;
        std::vector<Popup> popups;
        bool operator==(const PopupGeometry& other) const {
            return window == other.window && monitor == other.monitor &&
                   monitorBounds == other.monitorBounds && popups == other.popups;
        }
    };
    struct PopupSearch {
        HWND window;
        DWORD processId;
        DWORD threadId;
        bool ownerlessMenusAllowed;
        bool nativeSecondaries;
        PopupGeometry& geometry;
        bool foundTarget = false;
        std::size_t nativeFallbackPrefix = 0;
    };

    // Only the command thread owns the auxiliary session and polls its frames.
    bool includesNativeSecondaries_ = false;
    PopupGeometry popupGeometry_;
    int64_t nextPopupScanHns_ = 0;
    int64_t popupGeometrySinceHns_ = 0;
    int64_t nextPopupStartHns_ = 0;
    winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool popupPool_{nullptr};
    winrt::Windows::Graphics::Capture::GraphicsCaptureSession popupSession_{nullptr};

    // The capture callback and the command thread share texture/encoder state.
    // Guard these members with frameDeliveryMutex_.
    ComPtr<ID3D11Texture2D> windowFrame_;
    ComPtr<ID3D11Texture2D> compositedFrame_;
    winrt::Windows::Graphics::SizeInt32 windowFrameSize_{};
    int64_t windowFrameTimeHns_ = 0;
    struct PendingWindowFrame {
        ComPtr<ID3D11Texture2D> texture;
        winrt::Windows::Graphics::SizeInt32 size;
        int64_t timestampHns;
    };
    std::optional<PendingWindowFrame> pendingWindowFrameBeforePause_;
    int64_t lastCompositeTimeHns_ = 0;
    int64_t lastDeliveredTimeHns_ = 0;
    int64_t preferPopupFramesUntilHns_ = 0;
    bool popupOverlayOnOutput_ = false;
    bool windowFramePending_ = false;
    bool cachedWindowFrameForPause_ = false;
    MFEncoder::FrameWriteReceipt cleanWindowFrameReceipt_;
    int64_t submittedWindowFrameTimeHns_ = 0;
    int64_t windowFrameRestoreTimeHns_ = 0;

    bool createD3DDevice();
    winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice createWinRTDevice();
    winrt::Windows::Graphics::Capture::GraphicsCaptureItem createCaptureItemForMonitor(HMONITOR monitor);
    bool initializeWithItem(int fps);
    bool framePoolNeedsResize(winrt::Windows::Graphics::SizeInt32 const& contentSize) const;
    void recreateFramePoolIfNeeded(
        winrt::Windows::Graphics::SizeInt32 const& contentSize);
    void onFrameArrived(
        winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& sender,
        winrt::Windows::Foundation::IInspectable const& args);
    bool readFrame(
        winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool const& pool,
        bool skipFrameRateLimit, winrt::Windows::Graphics::SizeInt32& contentSize);
    bool admitFrameTime(int64_t timestampHns);
    static BOOL CALLBACK collectPopup(HWND hwnd, LPARAM data);
    PopupGeometry findPopupGeometry() const;
    void startPopupCapture();
    void stopPopupCapture();
    bool readPopupFrame();
    void retireCleanWindowFrame();
    bool queueCleanWindowFrame(int64_t timestampHns, const FrameCallback& writeFrame);
    void restoreBaseWindowFrame(int64_t nowHns);
};
