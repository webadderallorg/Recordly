#pragma once

#include <optional>

namespace window_region {

struct Rect {
    int left;
    int top;
    int right;
    int bottom;

    int width() const { return right - left; }
    int height() const { return bottom - top; }

    bool operator==(const Rect& other) const {
        return left == other.left && top == other.top &&
               right == other.right && bottom == other.bottom;
    }
};

struct FixedRegion {
    Rect bounds;
    Rect crop;
};

inline std::optional<FixedRegion> resolveFixedRegion(
    const Rect& window, const Rect& display, unsigned int borderThickness = 0) {
    if (window.width() <= 0 || window.height() <= 0 ||
        window.left < display.left || window.top < display.top ||
        window.right > display.right || window.bottom > display.bottom) {
        return std::nullopt;
    }

    Rect bounds = window;
    // Keep at least two pixels in both dimensions and preserve full-display windows.
    if (!(window == display) && window.width() >= 2 && window.height() >= 2 &&
        borderThickness <= static_cast<unsigned int>((window.width() - 2) / 2) &&
        borderThickness <= static_cast<unsigned int>((window.height() - 2) / 2)) {
        const auto inset = static_cast<int>(borderThickness);
        bounds = {window.left + inset, window.top + inset,
                  window.right - inset, window.bottom - inset};
    }

    return FixedRegion{bounds, {bounds.left - display.left, bounds.top - display.top,
                                bounds.right - display.left, bounds.bottom - display.top}};
}

// Area picks arrive as display-relative physical pixels. Never move a stale
// rectangle onto a different part of the screen or silently widen the capture.
struct Area {
    int x;
    int y;
    int width;
    int height;
    int maxEdgeRounding = 0;
};

inline std::optional<FixedRegion> resolveArea(const Area& area, const Rect& display) {
    if (area.x < 0 || area.y < 0 || area.width < 2 || area.height < 2 ||
        area.width % 2 || area.height % 2 ||
        area.x >= display.width() || area.y >= display.height()) {
        return std::nullopt;
    }
    // Electron may round the logical display extent up by a fraction of a DIP.
    // Clip that rounding against the actual monitor. copyFixedRegion pads odd
    // edges with their last pixel, without sampling beyond the display.
    const int remainingWidth = display.width() - area.x;
    const int remainingHeight = display.height() - area.y;
    if (area.width - remainingWidth > area.maxEdgeRounding ||
        area.height - remainingHeight > area.maxEdgeRounding) return std::nullopt;
    const int width = area.width < remainingWidth ? area.width : remainingWidth;
    const int height = area.height < remainingHeight ? area.height : remainingHeight;
    if (width < 2 || height < 2) return std::nullopt;
    const int left = display.left + area.x;
    const int top = display.top + area.y;
    return resolveFixedRegion({left, top, left + width, top + height}, display);
}

}
