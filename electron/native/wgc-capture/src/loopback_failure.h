#pragma once

#include <mutex>
#include <ostream>

// A resume retry can race a terminal packet error. Serialize transitions and
// their markers so a successful Start cannot revive a dead capture worker.
class LoopbackFailureReporter {
public:
    void reset(bool isLoopback) {
        std::lock_guard<std::mutex> lock(mutex_);
        state_ = isLoopback ? State::Active : State::Inactive;
    }

    void resumeResult(bool succeeded, std::ostream& output) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (state_ == State::Inactive) return;
        if (succeeded && state_ == State::Retrying) {
            output << "\nSYSTEM_AUDIO_CAPTURE_RECOVERED\n";
        } else if (!succeeded && state_ == State::Active) {
            output << "\nSYSTEM_AUDIO_CAPTURE_FAILED\n";
        }
        state_ = succeeded ? State::Active : State::Retrying;
    }

    void workerFailed(std::ostream& output) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (state_ == State::Active) output << "\nSYSTEM_AUDIO_CAPTURE_FAILED\n";
        state_ = State::Inactive;
    }

private:
    enum class State { Inactive, Active, Retrying };
    State state_ = State::Inactive;
    std::mutex mutex_;
};
