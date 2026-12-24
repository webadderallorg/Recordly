#include "../src/audio_sample_placement.h"
#include <iostream>

constexpr int64_t origin = 1000000000;

bool runStream(uint32_t rate, int ppm) {
    AudioClockBridge bridge(2);
    const uint32_t frames = rate / 100;
    std::vector<int16_t> pcm(frames * 2, 12000);
    for (size_t i = 1; i < pcm.size(); i += 2) pcm[i] = -18000;
    uint64_t written = 0;
    for (int64_t i = 0; i < (ppm ? 360000 : 1000); ++i) {
        // Device samples are contiguous even when QPC oscillates by 42 us.
        const int64_t jitter = i == 0 ? 0 : (i % 2 ? 420 : -420);
        const int64_t stamp = origin + i * (100000 + ppm / 10) + jitter;
        const uint64_t position = i * frames;
        auto p = planAudioSamplePlacement(origin, stamp, 0, written, frames, rate, true,
                                          bridge.continuous(position, 0, false));
        if (!ppm && (p.trimFrames || p.silenceFrames)) {
            std::cerr << "contiguous packet " << i << " padded " << p.silenceFrames
                      << " trimmed " << p.trimFrames << std::endl;
            return false;
        }
        if (p.silenceFrames) {
            auto* sample = bridge.interpolate(p.silenceFrames, position, 0, false, pcm.data());
            if (!sample || sample[0] != 12000 || sample[1] != -18000) return false;
        }
        if (p.trimFrames > 1 || (ppm > 0 && p.trimFrames) || (ppm < 0 && p.silenceFrames)) return false;
        written += frames + p.silenceFrames - p.trimFrames;
        bridge.remember(position, frames, 0, pcm.data());
        const int64_t target = (stamp - origin) * rate / 10000000 + frames;
        const int64_t error = static_cast<int64_t>(written) - target;
        if (error > rate / 1000 + 6 || error < -static_cast<int64_t>(rate / 1000 + 6)) return false;
    }
    return true;
}

int main() {
    for (uint32_t rate : {44100, 48000}) {
        for (int ppm : {0, 200, -200}) if (!runStream(rate, ppm)) return 1;
    }
    AudioClockBridge bridge(1);
    const int16_t pcm[] = {7, 9};
    bridge.remember(0, 2, 0, pcm);
    auto gap = [&](uint64_t position, int64_t pause, bool discontinuity, uint64_t missing) {
        return planAudioSamplePlacement(origin, origin + 100000, 0, 480 - missing, 48, 48000,
            true, bridge.continuous(position, pause, discontinuity)).silenceFrames;
    };
    if (gap(4, 0, false, 2) != 2 || gap(2, 1, false, 2) != 2 ||
        gap(2, 0, true, 2) != 2 || gap(2, 0, false, 480) != 480) return 2;
    auto overlap = [&](uint64_t extra, bool continuous) {
        return planAudioSamplePlacement(origin, origin + 100000, 0, 480 + extra, 48, 48000,
                                        true, continuous).trimFrames;
    };
    if (overlap(48, true) != 0 || overlap(49, true) != 1 || overlap(240, true) != 48 ||
        overlap(48, false) != 48) return 3;
    if (!planAudioSamplePlacement(origin, -1, 0, 480, 48, 48000, true, true).rejectedTimestamp) return 4;
    bridge.remember(0, 2, 0, nullptr);
    if (gap(2, 0, false, 2) != 2) return 5;
    return 0;
}
