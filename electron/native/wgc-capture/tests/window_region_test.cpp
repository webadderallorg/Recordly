#include "../src/window_region.h"

#include <iostream>

using window_region::Rect;
using window_region::relativeToDisplay;

int main() {
    const Rect leftDisplay{-1920, -100, 0, 980};
    const auto crop = relativeToDisplay({-1801, 50, -100, 701}, leftDisplay);
    if (!crop || !(*crop == Rect{119, 150, 1820, 801})) {
        std::cerr << "Physical coordinates on a left-hand display should retain the exact crop.\n";
        return 1;
    }
    const auto fill = relativeToDisplay(leftDisplay, leftDisplay);
    if (!fill || !(*fill == Rect{0, 0, 1920, 1080})) {
        std::cerr << "A window covering its display should keep the entire display.\n";
        return 1;
    }
    if (relativeToDisplay({-60, 100, 40, 220}, leftDisplay) ||
        relativeToDisplay({-2000, 120, -600, 550}, leftDisplay) ||
        relativeToDisplay({-100, 210, -100, 500}, leftDisplay)) {
        std::cerr << "Cross-display, off-screen and empty regions should fail.\n";
        return 1;
    }
}
