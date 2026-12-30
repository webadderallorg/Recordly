#include "../src/audio_output_hotplug.h"
#include "../src/loopback_failure.h"
#include <sstream>
#include <thread>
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
    // Two identical speakers share a label. After unplugging the chosen one,
    // the remaining speaker is also the default and must never be opened.
    std::set<std::string> active{"left", "right"};
    std::vector<std::string> attempts;
    auto open = [&](const std::string& id, const std::string& name) {
        return openAudioOutput(id, name,
            [&]() { attempts.push_back("default"); return true; },
            [&](const std::string& endpoint) {
                attempts.push_back(endpoint);
                return active.count(endpoint) > 0;
            });
    };
    if (!open("left", "USB Speaker")) return 7;
    active.erase("left");
    if (open("left", "USB Speaker") || open("", "USB Speaker")) return 8;
    if (attempts != std::vector<std::string>{"left", "left"}) return 9;
    if (!open("", "") || !open("default", "Speakers") || !open("right", "USB Speaker")) return 10;
    if (attempts != std::vector<std::string>{"left", "left", "default", "default", "right"}) return 11;
    // An unplugged endpoint can fail both a resume retry and the capture worker.
    LoopbackFailureReporter failure;
    const std::string marker = "\nSYSTEM_AUDIO_CAPTURE_FAILED\n";
    std::ostringstream retries, worker;
    failure.reset(true);
    std::thread capture([&] { failure.workerFailed(worker); });
    for (int retry = 0; retry < 3000; ++retry) failure.resumeResult(false, retries);
    capture.join();
    if (retries.str() + worker.str() != marker) return 12;

    std::ostringstream next;
    failure.reset(false);
    failure.workerFailed(next);
    if (!next.str().empty()) return 13;
    failure.reset(true);
    failure.workerFailed(next);
    failure.resumeResult(true, next);
    if (next.str() != marker) return 14;

    std::ostringstream transient;
    failure.reset(true);
    failure.resumeResult(true, transient);
    for (int retry = 0; retry < 3000; ++retry) failure.resumeResult(false, transient);
    failure.resumeResult(true, transient);
    failure.resumeResult(true, transient);
    failure.workerFailed(transient);
    failure.resumeResult(true, transient);
    if (transient.str() != marker + "\nSYSTEM_AUDIO_CAPTURE_RECOVERED\n" + marker) return 15;
    return 0;
}
