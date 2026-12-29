#pragma once

#include <set>
#include <string>
#include <vector>

// Never redirect an explicit request to a different, possibly private output.
inline bool useDefaultAudioOutput(const std::string& id, const std::string& name) {
    return id == "default" || (id.empty() && name.empty());
}

// Keep continuous loopback streams open across device changes. A failed or
// partial enumeration is not evidence that any previously seen device left.
template <typename Monitor, typename Open, typename Close>
void reconcileAudioOutputs(
    std::vector<Monitor>& monitors,
    std::set<std::wstring> active,
    bool complete,
    Open open,
    Close close) {
    for (auto it = monitors.begin(); it != monitors.end();) {
        if (active.erase(it->endpointId) || !complete) {
            ++it;
        } else {
            close(*it);
            it = monitors.erase(it);
        }
    }
    for (const auto& endpointId : active) {
        auto& monitor = monitors.emplace_back();
        monitor.endpointId = endpointId;
        if (!open(monitor)) {
            close(monitor);
            monitors.pop_back();
        }
    }
}
