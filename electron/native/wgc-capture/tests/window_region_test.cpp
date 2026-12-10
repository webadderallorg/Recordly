#include "../src/window_region.h"

#include <iostream>
#include <limits>

using window_region::Rect;
using window_region::resolveFixedRegion;

int main() {
    const Rect leftDisplay{-1920, -100, 0, 980};
    const auto crop = resolveFixedRegion({-1801, 50, -100, 701}, leftDisplay);
    if (!crop || !(crop->crop == Rect{119, 150, 1820, 801})) {
        std::cerr << "Physical coordinates on a left-hand display should retain the exact crop.\n";
        return 1;
    }
    const auto fill = resolveFixedRegion(leftDisplay, leftDisplay, 2);
    if (!fill || !(fill->crop == Rect{0, 0, 1920, 1080})) {
        std::cerr << "A window covering its display should keep the entire display.\n";
        return 1;
    }
    const auto bordered = resolveFixedRegion({-1801, 50, -100, 701}, leftDisplay, 2);
    if (!bordered || !(bordered->bounds == Rect{-1799, 52, -102, 699}) ||
        !(bordered->crop == Rect{121, 152, 1818, 799})) {
        std::cerr << "Cropping the DWM frame should move both the capture origin and display crop.\n";
        return 1;
    }
    const Rect tinyBounds{-100, 210, -96, 214};
    const auto tiny = resolveFixedRegion(tinyBounds, leftDisplay, 2);
    const auto invalidBorder = resolveFixedRegion(
        tinyBounds, leftDisplay, std::numeric_limits<unsigned int>::max());
    if (!tiny || !(tiny->bounds == tinyBounds) ||
        !invalidBorder || !(invalidBorder->bounds == tinyBounds)) {
        std::cerr << "An inset that would leave an unusable capture should keep the original bounds.\n";
        return 1;
    }
    if (resolveFixedRegion({-60, 100, 40, 220}, leftDisplay) ||
        resolveFixedRegion({-60, 100, 1, 220}, leftDisplay, 2) ||
        resolveFixedRegion({-2000, 120, -600, 550}, leftDisplay) ||
        resolveFixedRegion({-100, 210, -100, 500}, leftDisplay)) {
        std::cerr << "Cross-display, off-screen and empty regions should fail.\n";
        return 1;
    }
}
