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

inline std::optional<Rect> relativeToDisplay(const Rect& window, const Rect& display) {
    if (window.width() <= 0 || window.height() <= 0 ||
        window.left < display.left || window.top < display.top ||
        window.right > display.right || window.bottom > display.bottom) {
        return std::nullopt;
    }
    return Rect{window.left - display.left, window.top - display.top,
                window.right - display.left, window.bottom - display.top};
}

}
