#pragma once

#include <algorithm>

// A capture region in display-relative physical pixels. The WGC frame texture
// anchors the monitor image at (0, 0), so these coordinates index it directly.
struct RegionCrop {
    int x;
    int y;
    int width;
    int height;
};

// Intersects the requested region with the WGC content size and floors both
// extents to even dimensions, the same one-to-one pixel rule as the frame
// dimensions. The original endpoints are intersected first, so an area that
// lies wholly outside the content is rejected rather than moved inside.
// Returns false when nothing usable remains (mirroring the macOS helper's
// failure for out-of-display areas).
inline bool planRegionCrop(
    int contentWidth, int contentHeight,
    int requestedX, int requestedY, int requestedWidth, int requestedHeight,
    RegionCrop& crop
) {
    if (contentWidth < 2 || contentHeight < 2) return false;
    const int x = std::max(requestedX, 0);
    const int y = std::max(requestedY, 0);
    const int requestedRight =
        requestedWidth > 0 ? requestedX + requestedWidth : contentWidth;
    const int requestedBottom =
        requestedHeight > 0 ? requestedY + requestedHeight : contentHeight;
    int width = std::min(requestedRight, contentWidth) - x;
    int height = std::min(requestedBottom, contentHeight) - y;
    width -= width % 2;
    height -= height % 2;
    if (width < 2 || height < 2) return false;
    crop = {x, y, width, height};
    return true;
}
