#pragma once

#include <atomic>
#include <ostream>

// Resume retries and the capture worker can fail concurrently. Keep the first
// marker without filling the recorder's bounded diagnostic tail with repeats.
class LoopbackFailureReporter {
public:
    void reset(bool isLoopback) { armed_ = isLoopback; }

    void report(std::ostream& output) {
        if (armed_.exchange(false)) output << "\nSYSTEM_AUDIO_CAPTURE_FAILED\n";
    }

private:
    std::atomic<bool> armed_{false};
};
