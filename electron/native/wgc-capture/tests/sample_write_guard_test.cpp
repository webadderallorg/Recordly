#include "../src/sample_write_guard.h"

int main() {
    SampleWriteGuard guard;
    for (int burst = 0; burst < 3; ++burst) {
        for (int i = 0; i < 7; ++i) guard.record(true);
        if (guard.failed()) return 1;
        guard.record(false);
    }
    for (int i = 0; i < 8; ++i) guard.record(true);
    if (!guard.failed()) return 2;
    // A late sample from the draining queue must not hide the interruption.
    guard.record(false);
    return guard.failed() ? 0 : 3;
}
