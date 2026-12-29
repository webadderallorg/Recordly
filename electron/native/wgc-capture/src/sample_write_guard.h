#pragma once

#include <atomic>

// Only the sink writer updates this counter. The capture loop observes it
// without taking the writer lock while a driver call may be blocked.
class SampleWriteGuard {
public:
    void record(bool encoderFailed) {
        if (failed()) return;
        if (encoderFailed) ++consecutive_;
        else consecutive_ = 0;
    }

    bool failed() const { return consecutive_.load() >= 8; }

private:
    std::atomic<int> consecutive_{0};
};
