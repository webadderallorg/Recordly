#include "../src/popup_crop.h"

#include <iostream>

using namespace popup_capture;

static bool check(bool condition, const char* message) {
    if (condition) return true;
    std::cerr << message << '\n';
    return false;
}

int main() {
    const Rect window{-160, 50, 60, 250};
    const Rect popup{-70, 25, 40, 160};
    const Rect monitor{-1920, 0, 0, 1080};
    const auto crop = clip(window, popup, monitor);
    const int64_t now = 10'000'000;
    const int64_t frame = now - 50'000;
    if (!check(crop && crop->source == Rect{1850, 50, 1920, 160} &&
               crop->destinationX == 90 && crop->destinationY == 0,
               "The popup must be clipped to the window and auxiliary monitor") ||
        !check(!clip(window, {-250, 200, -160, 300}, monitor),
               "A popup touching only the window edge must produce no copy") ||
        !check(matchesFrame(frame, now, frame, frame, frame, frame - 1),
               "A fresh frame from the current geometry and resume generation is eligible") ||
        !check(matchesFrame(frame, now, frame, now, frame, frame - 1),
               "The monitor may lag the latest selected-window frame by a small amount") ||
        !check(!matchesFrame(frame, now, frame + 1, frame, frame, 0) &&
               !matchesFrame(frame, now, frame, frame + windowMonitorSkewHns + 1, frame, 0) &&
               !matchesFrame(frame, now, frame, frame, frame + 1, 0) &&
               !matchesFrame(frame, now, frame, frame, frame, frame),
               "Pre-move, pre-resume, stale-base and repeated monitor frames must be rejected") ||
        !check(!matchesFrame(frame, now + frameFreshnessHns, 0, 0, 0, 0),
               "An old monitor frame must never supply popup pixels")) {
        return 1;
    }
}
