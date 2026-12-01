#pragma once

#include <algorithm>
#include <cstdint>
#include <optional>

namespace popup_capture {

struct Rect {
    int left = 0;
    int top = 0;
    int right = 0;
    int bottom = 0;

    int width() const { return right - left; }
    int height() const { return bottom - top; }
    bool empty() const { return width() <= 0 || height() <= 0; }
    bool operator==(const Rect& other) const {
        return left == other.left && top == other.top && right == other.right &&
               bottom == other.bottom;
    }
};

inline Rect intersect(Rect a, Rect b) {
    return {(std::max)(a.left, b.left), (std::max)(a.top, b.top),
            (std::min)(a.right, b.right), (std::min)(a.bottom, b.bottom)};
}

struct Crop {
    Rect source;
    int destinationX;
    int destinationY;
};

// All rectangles use physical virtual-desktop coordinates. The GPU copy must be
// fully inside both textures, including when the window is partly off-screen.
inline std::optional<Crop> clip(Rect window, Rect popup, Rect monitor) {
    const Rect overlap = intersect(intersect(window, popup), monitor);
    if (overlap.empty()) return std::nullopt;
    return Crop{
        {overlap.left - monitor.left, overlap.top - monitor.top,
         overlap.right - monitor.left, overlap.bottom - monitor.top},
        overlap.left - window.left, overlap.top - window.top,
    };
}

constexpr int64_t frameFreshnessHns = 2'500'000; // 250 ms
constexpr int64_t windowMonitorSkewHns = 500'000; // 50 ms

inline bool matchesFrame(int64_t timestamp, int64_t now, int64_t geometrySince,
                         int64_t windowFrame, int64_t resume, int64_t lastComposite) {
    return timestamp >= geometrySince && windowFrame - timestamp <= windowMonitorSkewHns &&
           timestamp >= resume &&
           timestamp > lastComposite && timestamp <= now && now - timestamp <= frameFreshnessHns;
}

} // namespace popup_capture
