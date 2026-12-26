#pragma once

#include <algorithm>
#include <cstdint>
#include <limits>
#include <vector>

struct AudioSamplePlacement {
    int64_t originQpcHns;
    uint64_t silenceFrames = 0;
    uint32_t trimFrames = 0;
    bool rejectedTimestamp = false;
};

// A contiguous device stream can run slightly slower than QPC. Bridge its
// occasional one-frame correction without punching a zero into the waveform.
class AudioClockBridge {
public:
    explicit AudioClockBridge(uint16_t channels) : lastFrame_(channels) {}

    const int16_t* interpolate(uint64_t missingFrames, uint64_t devicePosition,
                              int64_t pausedHns, bool discontinuity, const int16_t* firstFrame) {
        if (missingFrames != 1 || !continuous(devicePosition, pausedHns, discontinuity)) return nullptr;
        for (size_t i = 0; i < lastFrame_.size(); ++i) {
            lastFrame_[i] = static_cast<int16_t>((lastFrame_[i] + firstFrame[i]) / 2);
        }
        return lastFrame_.data();
    }

    void remember(uint64_t devicePosition, uint32_t frames, int64_t pausedHns,
                  const int16_t* samples) {
        valid_ = samples && frames > 0;
        if (!valid_) return;
        nextPosition_ = devicePosition + frames;
        pausedHns_ = pausedHns;
        std::copy_n(samples + (frames - 1) * lastFrame_.size(), lastFrame_.size(), lastFrame_.begin());
    }

    bool continuous(uint64_t position, int64_t pausedHns, bool discontinuity) const {
        return valid_ && !discontinuity && position == nextPosition_ && pausedHns == pausedHns_;
    }

private:
    std::vector<int16_t> lastFrame_;
    uint64_t nextPosition_ = 0;
    int64_t pausedHns_ = 0;
    bool valid_ = false;
};

inline bool shouldFadeAfterAudioGap(uint64_t gapFrames, uint32_t sampleRate) {
    if (sampleRate == 0) return false;
    // Sample-clock drift commonly needs one sample of silence. Restarting a
    // boundary fade there would repeatedly duck otherwise continuous audio.
    constexpr uint64_t minimumFadeGapMs = 5;
    const uint64_t minimumFadeGapFrames =
        (static_cast<uint64_t>(sampleRate) * minimumFadeGapMs + 999) / 1000;
    return gapFrames >= minimumFadeGapFrames;
}

// Place source PCM on the capture clock without accumulating per-packet rounding
// error. Invalid timestamps retain contiguous PCM until a reliable clock arrives.
inline AudioSamplePlacement planAudioSamplePlacement(
    int64_t originQpcHns,
    int64_t packetQpcHns,
    int64_t pausedHns,
    uint64_t writtenFrames,
    uint32_t packetFrames,
    uint32_t sampleRate,
    bool reliableTimestamp,
    bool continuousMicrophone = false
) {
    AudioSamplePlacement placement{originQpcHns};
    if (!reliableTimestamp || packetFrames == 0 || sampleRate == 0) return placement;

    constexpr uint64_t hnsPerSecond = 10000000;
    // A corrupt device clock must not create hours of blocking silence writes.
    // Preserve ordinary dropouts; retain contiguous PCM for implausible jumps.
    constexpr uint64_t maximumGapSeconds = 30;
    const uint64_t safePausedHns = static_cast<uint64_t>((std::max)(int64_t{0}, pausedHns));
    if (packetQpcHns <= 0 || safePausedHns > static_cast<uint64_t>(packetQpcHns)) {
        placement.rejectedTimestamp = true;
        return placement;
    }
    const uint64_t activePacketHns = static_cast<uint64_t>(packetQpcHns) - safePausedHns;

    if (originQpcHns < 0) {
        // Timestamp-error packets may already have supplied PCM. The next valid
        // packet describes their endpoint, not the beginning of the WAV file.
        const uint64_t seconds = writtenFrames / sampleRate;
        const uint64_t remainderHns =
            ((writtenFrames % sampleRate) * hnsPerSecond + sampleRate / 2) / sampleRate;
        const uint64_t maximumHns = static_cast<uint64_t>((std::numeric_limits<int64_t>::max)());
        if (seconds > (maximumHns - remainderHns) / hnsPerSecond) {
            placement.rejectedTimestamp = true;
            return placement;
        }
        const uint64_t writtenHns = seconds * hnsPerSecond + remainderHns;
        if (writtenHns > activePacketHns) {
            placement.rejectedTimestamp = true;
            return placement;
        }
        placement.originQpcHns = static_cast<int64_t>(activePacketHns - writtenHns);
        return placement;
    }

    const uint64_t originHns = static_cast<uint64_t>(originQpcHns);
    const uint64_t elapsedHns = activePacketHns > originHns ? activePacketHns - originHns : 0;
    const uint64_t seconds = elapsedHns / hnsPerSecond;
    const uint64_t remainderFrames =
        ((elapsedHns % hnsPerSecond) * sampleRate + hnsPerSecond / 2) / hnsPerSecond;
    if (seconds > ((std::numeric_limits<uint64_t>::max)() - remainderFrames) / sampleRate) {
        placement.rejectedTimestamp = true;
        return placement;
    }
    const uint64_t expectedStartFrame = seconds * sampleRate + remainderFrames;
    const uint64_t maximumCorrectionFrames = static_cast<uint64_t>(sampleRate) * maximumGapSeconds;
    const bool ahead = expectedStartFrame > writtenFrames;
    uint64_t error = ahead ? expectedStartFrame - writtenFrames : writtenFrames - expectedStartFrame;
    if (error > maximumCorrectionFrames) {
        placement.rejectedTimestamp = true;
        return placement;
    }

    // Device positions agree, but QPC can jitter. Accept 1 ms of phase error,
    // then slew by one frame per packet so the interpolator can bridge drift.
    // Use the full clock delta before capping trims, even on sub-ms packets.
    if (continuousMicrophone && error * 1000 < static_cast<uint64_t>(sampleRate) * 5) {
        error = error > sampleRate / 1000 ? 1 : 0;
    }
    if (ahead) placement.silenceFrames = error;
    else placement.trimFrames = static_cast<uint32_t>((std::min)(error, static_cast<uint64_t>(packetFrames)));
    return placement;
}
