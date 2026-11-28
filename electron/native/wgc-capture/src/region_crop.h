#pragma once

// A capture region in display-relative physical pixels. The WGC frame texture
// anchors the monitor image at (0, 0), so these coordinates index it directly.
struct RegionCrop {
    int x;
    int y;
    int width;
    int height;
};

// Clamps the requested region to the WGC content size and floors both extents
// to even dimensions, the same one-to-one pixel rule as the frame dimensions.
// Returns false when nothing usable remains (the area fell outside the
// display, mirroring the macOS helper's failure for out-of-display areas).
inline bool planRegionCrop(
    int contentWidth, int contentHeight,
    int requestedX, int requestedY, int requestedWidth, int requestedHeight,
    RegionCrop& crop
) {
    if (contentWidth < 2 || contentHeight < 2) return false;
    const int x = requestedX > 0 ? requestedX : 0;
    const int y = requestedY > 0 ? requestedY : 0;
    int width = contentWidth - x;
    int height = contentHeight - y;
    if (requestedWidth > 0 && requestedWidth < width) width = requestedWidth;
    if (requestedHeight > 0 && requestedHeight < height) height = requestedHeight;
    width -= width % 2;
    height -= height % 2;
    if (width < 2 || height < 2) return false;
    crop = {x, y, width, height};
    return true;
}
