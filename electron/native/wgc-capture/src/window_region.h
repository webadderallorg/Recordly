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

}
