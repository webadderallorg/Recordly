#pragma once

#include <set>
#include <string>
#include <vector>

// A friendly name is not a stable identity. Only an explicit default or an
// unconfigured route may follow the system default. Fail closed on name-only data.
template <typename OpenDefault, typename OpenEndpoint>
bool openAudioOutput(const std::string& id, const std::string& name,
                     OpenDefault openDefault, OpenEndpoint openEndpoint) {
    if (id == "default" || (id.empty() && name.empty())) return openDefault();
    return !id.empty() && openEndpoint(id);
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
