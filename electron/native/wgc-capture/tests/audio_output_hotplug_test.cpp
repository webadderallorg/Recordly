#include "../src/audio_output_hotplug.h"
#include <utility>

struct Monitor {
    std::wstring endpointId;
    int stream = 0;
};

int main() {
    std::vector<Monitor> monitors;
    std::vector<int> closed;
    int opened = 0;
    bool failOpen = false;
    auto refresh = [&](std::set<std::wstring> ids, bool complete = true) {
        reconcileAudioOutputs(monitors, std::move(ids), complete,
            [&](Monitor& monitor) {
                monitor.stream = ++opened;
                return !failOpen;
            },
            [&](Monitor& monitor) { closed.push_back(monitor.stream); });
    };
    auto streamFor = [&](const std::wstring& id) {
        for (const auto& monitor : monitors) {
            if (monitor.endpointId == id) return monitor.stream;
        }
        return 0;
    };

    refresh({L"speakers"});
    refresh({L"speakers", L"usb"});
    if (streamFor(L"speakers") != 1 || streamFor(L"usb") != 2 || !closed.empty()) return 1;
    refresh({L"usb"}, false);
    if (monitors.size() != 2 || opened != 2 || !closed.empty()) return 2;
    refresh({L"usb"});
    if (streamFor(L"usb") != 2 || closed != std::vector<int>{1}) return 3;
    refresh({});
    if (!monitors.empty() || closed != std::vector<int>{1, 2}) return 4;
    failOpen = true;
    refresh({L"usb"});
    if (!monitors.empty() || closed != std::vector<int>{1, 2, 3}) return 5;
    failOpen = false;
    refresh({L"usb"});
    if (streamFor(L"usb") != 4) return 6;
    if (!useDefaultAudioOutput("", "") || !useDefaultAudioOutput("default", "Speakers")) return 7;
    if (useDefaultAudioOutput("usb", "") || useDefaultAudioOutput("", "Headset") ||
        useDefaultAudioOutput("usb", "Headset")) return 8;
    return 0;
}
