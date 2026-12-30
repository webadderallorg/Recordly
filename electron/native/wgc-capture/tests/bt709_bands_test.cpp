#include <windows.h>
#include "../../common/bt709_video.h"
#include <atomic>
#include <new>

// std::thread copies the callable on the launching thread. Fail that copy
// deterministically, including after another band is already running.
struct CountRows {
    std::atomic<int>* visits;
    int& copiesLeft;

    CountRows(std::atomic<int>* visits, int& copiesLeft) : visits(visits), copiesLeft(copiesLeft) {}
    CountRows(const CountRows& other) : visits(other.visits), copiesLeft(other.copiesLeft) {
        if (copiesLeft-- == 0) throw std::bad_alloc();
    }
    CountRows(CountRows&&) = default;

    void operator()(int begin, int end) const {
        for (int row = begin; row < end; ++row) ++visits[row];
    }
};

int main() {
    for (int failAfter : {0, 1, 2, 8}) {
        std::atomic<int> visits[26];
        for (auto& count : visits) count.store(0);
        int copiesLeft = failAfter;
        convertBt709Bands(26, 4, CountRows(visits, copiesLeft));
        for (auto& count : visits) {
            if (count.load() != 1) return 1;
        }
    }
    return 0;
}
