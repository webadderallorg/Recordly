#include "wasapi_loopback.h"
#include "audio_sample_placement.h"
#include "audio_output_hotplug.h"
#include <functiondiscoverykeys_devpkey.h>
#include <iostream>
#include <cstring>
#include <algorithm>
#include <cmath>
#include <cwctype>

#pragma comment(lib, "ole32.lib")

namespace {
constexpr uint64_t kSilenceWriteChunkFrames = 4096;
constexpr uint32_t kBoundaryFadeInMs = 5;

int64_t queryPerformanceCounterHns() {
    LARGE_INTEGER counter;
    LARGE_INTEGER frequency;
    if (!QueryPerformanceCounter(&counter) || !QueryPerformanceFrequency(&frequency) || frequency.QuadPart <= 0) {
        return 0;
    }

    return static_cast<int64_t>(
        (static_cast<long double>(counter.QuadPart) * 10000000.0L) /
        static_cast<long double>(frequency.QuadPart));
}

bool isFloatFormat(const WAVEFORMATEX* format) {
    if (!format) return false;
    if (format->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) return true;
    if (format->wFormatTag != WAVE_FORMAT_EXTENSIBLE) return false;
    return reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(format)->SubFormat ==
        KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
}

bool isPcmFormat(const WAVEFORMATEX* format) {
    if (!format) return false;
    if (format->wFormatTag == WAVE_FORMAT_PCM) return true;
    if (format->wFormatTag != WAVE_FORMAT_EXTENSIBLE) return false;
    return reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(format)->SubFormat ==
        KSDATAFORMAT_SUBTYPE_PCM;
}

int16_t pcm24ToInt16(const BYTE* sample) {
    int32_t value = static_cast<int32_t>(sample[0]) |
        (static_cast<int32_t>(sample[1]) << 8) |
        (static_cast<int32_t>(sample[2]) << 16);
    if ((value & 0x800000) != 0) {
        value |= ~0xFFFFFF;
    }
    return static_cast<int16_t>(value >> 8);
}

std::wstring normalizeDeviceName(const std::wstring& value, bool preserveUnicode = false) {
    std::wstring result;
    result.reserve(value.size());
    bool lastWasSpace = true;
    for (const wchar_t character : value) {
        if (preserveUnicode && character > 127) {
            result.push_back(character);
            lastWasSpace = false;
        } else if (std::iswalnum(character)) {
            result.push_back(static_cast<wchar_t>(std::towlower(character)));
            lastWasSpace = false;
        } else if (!lastWasSpace) {
            result.push_back(L' ');
            lastWasSpace = true;
        }
    }
    if (!result.empty() && result.back() == L' ') result.pop_back();
    return result;
}

bool deviceNamesMatch(
    const std::wstring& candidateName,
    const std::wstring& requestedName) {
    const std::wstring candidate = normalizeDeviceName(candidateName);
    const std::wstring requested = normalizeDeviceName(requestedName);
    return !candidate.empty() && candidate == requested;
}

std::wstring getDeviceFriendlyName(IMMDevice* device) {
    if (!device) return L"";
    IPropertyStore* store = nullptr;
    if (FAILED(device->OpenPropertyStore(STGM_READ, &store)) || !store) return L"";
    PROPVARIANT value;
    PropVariantInit(&value);
    const HRESULT hr = store->GetValue(PKEY_Device_FriendlyName, &value);
    std::wstring name;
    if (SUCCEEDED(hr) && value.vt == VT_LPWSTR && value.pwszVal) name = value.pwszVal;
    PropVariantClear(&value);
    store->Release();
    return name;
}
}

static const CLSID CLSID_MMDeviceEnumerator_ = __uuidof(MMDeviceEnumerator);
static const IID IID_IMMDeviceEnumerator_ = __uuidof(IMMDeviceEnumerator);
static const IID IID_IAudioClient_ = __uuidof(IAudioClient);
static const IID IID_IAudioCaptureClient_ = __uuidof(IAudioCaptureClient);

WasapiCapture::WasapiCapture() {}

WasapiCapture::~WasapiCapture() {
    stop();
    releaseEndpoint();
    if (enumerator_) enumerator_->Release();
}

void WasapiCapture::releaseEndpoint() {
    if (captureClient_) captureClient_->Release();
    if (audioClient_) audioClient_->Release();
    if (mixFormat_) CoTaskMemFree(mixFormat_);
    if (device_) device_->Release();
    captureClient_ = nullptr;
    audioClient_ = nullptr;
    mixFormat_ = nullptr;
    device_ = nullptr;
    bufferFrameCount_ = 0;
}

static std::wstring utf8ToWide(const std::string& str) {
    if (str.empty()) return L"";
    int len = MultiByteToWideChar(CP_UTF8, 0, str.c_str(), static_cast<int>(str.size()), nullptr, 0);
    std::wstring wstr(len, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, str.c_str(), static_cast<int>(str.size()), &wstr[0], len);
    return wstr;
}

IMMDevice* WasapiCapture::findCaptureDeviceByName(const std::wstring& targetName) {
    IMMDeviceCollection* collection = nullptr;
    HRESULT hr = enumerator_->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, &collection);
    if (FAILED(hr)) return nullptr;

    UINT count = 0;
    collection->GetCount(&count);

    IMMDevice* matchingDevice = nullptr;
    for (UINT i = 0; i < count; i++) {
        IMMDevice* dev = nullptr;
        if (FAILED(collection->Item(i, &dev)) || !dev) continue;

        const std::wstring candidateName = getDeviceFriendlyName(dev);
        if (deviceNamesMatch(candidateName, targetName)) {
            if (matchingDevice) {
                matchingDevice->Release();
                dev->Release();
                collection->Release();
                return nullptr;
            }
            matchingDevice = dev;
            continue;
        }
        dev->Release();
    }

    collection->Release();
    return matchingDevice;
}

IMMDevice* WasapiCapture::findRenderDeviceByName(const std::wstring& targetName) {
    IMMDeviceCollection* collection = nullptr;
    HRESULT hr = enumerator_->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &collection);
    if (FAILED(hr)) return nullptr;

    UINT count = 0;
    collection->GetCount(&count);

    // Match the renderer: a unique exact label wins over punctuation/case variants.
    const std::wstring normalized = normalizeDeviceName(targetName, true);
    IMMDevice* matchingDevice = nullptr;
    bool exact = false;
    bool ambiguous = false;
    for (UINT i = 0; i < count; i++) {
        IMMDevice* dev = nullptr;
        if (FAILED(collection->Item(i, &dev)) || !dev) continue;

        const std::wstring name = getDeviceFriendlyName(dev);
        const bool matchesExactly = name == targetName;
        if (!matchesExactly && (exact || normalized.empty() || normalizeDeviceName(name, true) != normalized)) {
            dev->Release();
            continue;
        }
        if (matchingDevice && exact == matchesExactly) {
            ambiguous = true;
            dev->Release();
            continue;
        }
        if (matchingDevice) matchingDevice->Release();
        matchingDevice = dev;
        exact = matchesExactly;
        ambiguous = false;
    }
    collection->Release();
    if (ambiguous) {
        matchingDevice->Release();
        return nullptr;
    }
    return matchingDevice;
}

bool WasapiCapture::initializeLoopback(
    const std::string& outputPath,
    const std::string& deviceId,
    const std::string& deviceName) {
    outputPath_ = outputPath;
    streamFlags_ = AUDCLNT_STREAMFLAGS_LOOPBACK;

    HRESULT hr = CoCreateInstance(
        CLSID_MMDeviceEnumerator_, nullptr, CLSCTX_ALL,
        IID_IMMDeviceEnumerator_, reinterpret_cast<void**>(&enumerator_));
    if (FAILED(hr)) return false;

    if (useDefaultAudioOutput(deviceId, deviceName)) {
        hr = enumerator_->GetDefaultAudioEndpoint(eRender, eConsole, &device_);
        return SUCCEEDED(hr) && device_ && initializeCommon();
    }

    if (!deviceId.empty()) {
        const std::wstring requestedId = utf8ToWide(deviceId);
        hr = enumerator_->GetDevice(requestedId.c_str(), &device_);
        if (SUCCEEDED(hr) && device_) {
            if (initializeCommon()) return true;
            // Inactive IDs can still resolve. Try a unique active replacement by name.
            releaseEndpoint();
        }
    }
    if (!deviceName.empty()) {
        device_ = findRenderDeviceByName(utf8ToWide(deviceName));
        if (device_) {
            if (initializeCommon()) return true;
            releaseEndpoint();
        }
    }
    // main.cpp reports SYSTEM_AUDIO_CAPTURE_UNAVAILABLE to the recorder.
    return false;
}

bool WasapiCapture::initializeMic(
    const std::string& outputPath,
    const std::string& deviceId,
    const std::string& deviceName) {
    outputPath_ = outputPath;
    streamFlags_ = 0;

    HRESULT hr = CoCreateInstance(
        CLSID_MMDeviceEnumerator_, nullptr, CLSCTX_ALL,
        IID_IMMDeviceEnumerator_, reinterpret_cast<void**>(&enumerator_));
    if (FAILED(hr)) return false;

    if (!deviceId.empty() && deviceId != "default") {
        const std::wstring requestedId = utf8ToWide(deviceId);
        hr = enumerator_->GetDevice(requestedId.c_str(), &device_);
        if (FAILED(hr)) device_ = nullptr;
    }
    if (!device_ && !deviceName.empty() && deviceId != "default") {
        device_ = findCaptureDeviceByName(utf8ToWide(deviceName));
    }
    if (!device_) {
        const bool wantedSpecificDevice =
            deviceId != "default" && (!deviceId.empty() || !deviceName.empty());
        if (wantedSpecificDevice) {
            std::cerr << "WARNING: Requested microphone unavailable" << std::endl;
            return false;
        }
        hr = enumerator_->GetDefaultAudioEndpoint(eCapture, eConsole, &device_);
        if (FAILED(hr)) return false;
    }

    return initializeCommon();
}

bool WasapiCapture::initializeCommon() {
    HRESULT hr = device_->Activate(IID_IAudioClient_, CLSCTX_ALL, nullptr,
                                    reinterpret_cast<void**>(&audioClient_));
    if (FAILED(hr)) return false;

    hr = audioClient_->GetMixFormat(&mixFormat_);
    if (FAILED(hr)) return false;

    REFERENCE_TIME bufferDuration = 200000; // 20ms
    hr = audioClient_->Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        streamFlags_,
        bufferDuration, 0, mixFormat_, nullptr);
    if (FAILED(hr)) return false;

    hr = audioClient_->GetBufferSize(&bufferFrameCount_);
    if (FAILED(hr)) return false;

    hr = audioClient_->GetService(IID_IAudioCaptureClient_,
                                   reinterpret_cast<void**>(&captureClient_));
    if (FAILED(hr)) return false;

    return true;
}

bool WasapiCapture::start() {
    if (capturing_) return true;

    outputFile_ = CreateFileA(
        outputPath_.c_str(), GENERIC_WRITE, 0, nullptr,
        CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);

    if (outputFile_ == INVALID_HANDLE_VALUE) {
        std::cerr << "ERROR: Cannot create audio output file" << std::endl;
        return false;
    }

    totalDataBytes_ = 0;
    framesWritten_ = 0;
    firstPacketQpcHns_ = -1;
    pauseStartQpcHns_ = 0;
    accumulatedPausedQpcHns_ = 0;
    dataDiscontinuityCount_ = 0;
    timestampErrorCount_ = 0;
    gapFillCount_ = 0;
    insertedSilenceFrames_ = 0;
    compactedDiscontinuityCount_ = 0;
    compactedDiscontinuityFrames_ = 0;
    compactedSilentDiscontinuityCount_ = 0;
    compactedSilentDiscontinuityFrames_ = 0;
    fadeInFramesRemaining_ = 0;
    writeWavHeader(outputFile_, 0);

    HRESULT hr = audioClient_->Start();
    if (FAILED(hr)) {
        CloseHandle(outputFile_);
        outputFile_ = INVALID_HANDLE_VALUE;
        DeleteFileA(outputPath_.c_str());
        return false;
    }

    capturing_ = true;
    paused_ = false;
    thread_ = std::thread(&WasapiCapture::captureThread, this);
    return true;
}

bool WasapiCapture::pause() {
    if (!capturing_ || paused_) return true;
    pauseStartQpcHns_ = queryPerformanceCounterHns();
    paused_ = true;
    return audioClient_ ? SUCCEEDED(audioClient_->Stop()) : false;
}

bool WasapiCapture::resume() {
    if (!capturing_ || !paused_) return true;
    const int64_t resumedQpcHns = queryPerformanceCounterHns();
    const int64_t pauseStartQpcHns = pauseStartQpcHns_.load();
    HRESULT hr = audioClient_ ? audioClient_->Start() : E_FAIL;
    if (FAILED(hr)) {
        if ((streamFlags_ & AUDCLNT_STREAMFLAGS_LOOPBACK) != 0) {
            std::cerr << "\nSYSTEM_AUDIO_CAPTURE_FAILED\n";
        }
        return false;
    }
    if (pauseStartQpcHns > 0 && resumedQpcHns > pauseStartQpcHns) {
        accumulatedPausedQpcHns_.fetch_add(resumedQpcHns - pauseStartQpcHns);
    }
    pauseStartQpcHns_ = 0;
    paused_ = false;
    fadeInFramesRemaining_ = boundaryFadeInFrameCount();
    return true;
}

void WasapiCapture::stop() {
    if (!capturing_) return;
    capturing_ = false;
    if (thread_.joinable()) thread_.join();
    if (audioClient_) audioClient_->Stop();

    if (outputFile_ != INVALID_HANDLE_VALUE) {
        SetFilePointer(outputFile_, 0, nullptr, FILE_BEGIN);
        const uint64_t dataBytes = totalDataBytes_.load();
        const DWORD wavDataBytes =
            static_cast<DWORD>(std::min<uint64_t>(dataBytes, 0xFFFFFFFFu));
        writeWavHeader(outputFile_, wavDataBytes);
        CloseHandle(outputFile_);
        outputFile_ = INVALID_HANDLE_VALUE;
    }

    paused_ = false;
    pauseStartQpcHns_ = 0;
    accumulatedPausedQpcHns_ = 0;
    fadeInFramesRemaining_ = 0;
}

static int16_t floatToInt16(float v) {
    v = v < -1.0f ? -1.0f : (v > 1.0f ? 1.0f : v);
    return static_cast<int16_t>(v * 32767.0f);
}

bool WasapiCapture::writeWavHeader(HANDLE file, DWORD dataSize) {
    WORD channels = static_cast<WORD>(mixFormat_->nChannels);
    DWORD sampleRate = mixFormat_->nSamplesPerSec;
    WORD bitsPerSample = 16;
    WORD blockAlign = channels * (bitsPerSample / 8);
    DWORD byteRate = sampleRate * blockAlign;

    DWORD written;
    WriteFile(file, "RIFF", 4, &written, nullptr);
    DWORD chunkSize = 36 + dataSize;
    WriteFile(file, &chunkSize, 4, &written, nullptr);
    WriteFile(file, "WAVE", 4, &written, nullptr);
    WriteFile(file, "fmt ", 4, &written, nullptr);
    DWORD fmtSize = 16;
    WriteFile(file, &fmtSize, 4, &written, nullptr);
    WORD audioFormat = 1;
    WriteFile(file, &audioFormat, 2, &written, nullptr);
    WriteFile(file, &channels, 2, &written, nullptr);
    WriteFile(file, &sampleRate, 4, &written, nullptr);
    WriteFile(file, &byteRate, 4, &written, nullptr);
    WriteFile(file, &blockAlign, 2, &written, nullptr);
    WriteFile(file, &bitsPerSample, 2, &written, nullptr);
    WriteFile(file, "data", 4, &written, nullptr);
    WriteFile(file, &dataSize, 4, &written, nullptr);
    return true;
}

void WasapiCapture::writePcmFrames(const int16_t* samples, UINT32 frameCount, WORD channels) {
    if (!samples || frameCount == 0 || channels == 0 || outputFile_ == INVALID_HANDLE_VALUE) {
        return;
    }

    const DWORD bytesToWrite = frameCount * channels * sizeof(int16_t);
    const uint32_t fadeFrames = fadeInFramesRemaining_.load();
    if (fadeFrames > 0) {
        const uint32_t totalFadeFrames = boundaryFadeInFrameCount();
        const uint32_t remainingFadeFrames = (std::min)(fadeFrames, totalFadeFrames);
        const uint32_t framesToFade =
            (std::min)(static_cast<uint32_t>(frameCount), remainingFadeFrames);
        const uint32_t completedFadeFrames = totalFadeFrames - remainingFadeFrames;
        std::vector<int16_t> faded(samples, samples + frameCount * channels);
        for (uint32_t frame = 0; frame < framesToFade; frame++) {
            const double scale =
                static_cast<double>(completedFadeFrames + frame + 1) /
                static_cast<double>(totalFadeFrames);
            for (WORD channel = 0; channel < channels; channel++) {
                const size_t index = static_cast<size_t>(frame) * channels + channel;
                const long scaled = std::lround(static_cast<double>(faded[index]) * scale);
                faded[index] = static_cast<int16_t>(
                    std::clamp<long>(scaled, -32768, 32767));
            }
        }
        fadeInFramesRemaining_ = remainingFadeFrames - framesToFade;

        DWORD written = 0;
        WriteFile(outputFile_, faded.data(), bytesToWrite, &written, nullptr);
        totalDataBytes_.fetch_add(written);
        framesWritten_.fetch_add(written / (channels * sizeof(int16_t)));
        return;
    }

    DWORD written = 0;
    WriteFile(outputFile_, samples, bytesToWrite, &written, nullptr);
    totalDataBytes_.fetch_add(written);
    framesWritten_.fetch_add(written / (channels * sizeof(int16_t)));
}

void WasapiCapture::writeSilenceFrames(uint64_t frameCount, WORD channels) {
    if (frameCount == 0 || channels == 0 || outputFile_ == INVALID_HANDLE_VALUE) {
        return;
    }

    gapFillCount_.fetch_add(1);
    insertedSilenceFrames_.fetch_add(frameCount);
    const bool needsBoundaryFade = shouldFadeAfterAudioGap(frameCount, sampleRate());
    std::vector<int16_t> silence(static_cast<size_t>(kSilenceWriteChunkFrames * channels), 0);
    while (frameCount > 0) {
        const uint64_t chunkFrames = (std::min)(frameCount, kSilenceWriteChunkFrames);
        // Silence does not consume an existing fade: its progress belongs to
        // captured PCM, including across a one-sample clock correction.
        const DWORD bytesToWrite = static_cast<DWORD>(chunkFrames * channels * sizeof(int16_t));
        DWORD written = 0;
        WriteFile(outputFile_, silence.data(), bytesToWrite, &written, nullptr);
        totalDataBytes_.fetch_add(written);
        framesWritten_.fetch_add(written / (channels * sizeof(int16_t)));
        frameCount -= chunkFrames;
    }
    if (needsBoundaryFade) fadeInFramesRemaining_ = boundaryFadeInFrameCount();
}

uint64_t WasapiCapture::capturedDurationMs() const {
    if (!mixFormat_ || mixFormat_->nSamplesPerSec == 0) {
        return 0;
    }

    return (framesWritten_.load() * 1000) / mixFormat_->nSamplesPerSec;
}

uint32_t WasapiCapture::sampleRate() const {
    return mixFormat_ ? mixFormat_->nSamplesPerSec : 0;
}

uint16_t WasapiCapture::channelCount() const {
    return mixFormat_ ? mixFormat_->nChannels : 0;
}

uint32_t WasapiCapture::boundaryFadeInFrameCount() const {
    const uint32_t rate = sampleRate();
    if (rate == 0) {
        return 1;
    }
    const uint32_t fadeFrames = (rate * kBoundaryFadeInMs) / 1000;
    return fadeFrames > 0 ? fadeFrames : 1;
}

void WasapiCapture::captureThread() {
    // COM must be initialized on every thread that uses COM objects.
    // The main thread calls winrt::init_apartment(MTA) but that only covers
    // the main thread.  Windows 11 enforces per-thread COM init more strictly
    // than Windows 10, causing silent audio capture failures without this.
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);

    WORD channels = static_cast<WORD>(mixFormat_->nChannels);
    const bool isFloat = isFloatFormat(mixFormat_);
    const bool isPcm = isPcmFormat(mixFormat_);
    const WORD bitsPerSample = mixFormat_->wBitsPerSample;
    const WORD sourceBlockAlign = mixFormat_->nBlockAlign;
    const WORD sourceBytesPerSample =
        channels > 0 ? static_cast<WORD>(sourceBlockAlign / channels) : 0;

    std::vector<int16_t> pcmBuffer;
    AudioClockBridge clockBridge(channels);

    DWORD sleepMs = static_cast<DWORD>((static_cast<double>(bufferFrameCount_) / mixFormat_->nSamplesPerSec) * 500.0);
    if (sleepMs < 5) sleepMs = 5;

    while (capturing_) {
        if (paused_) {
            Sleep(10);
            continue;
        }

        Sleep(sleepMs);

        UINT32 packetLength = 0;
        HRESULT hr = captureClient_->GetNextPacketSize(&packetLength);
        if (FAILED(hr)) {
            std::cerr << "WASAPI: GetNextPacketSize failed hr=0x" << std::hex << hr << std::dec << std::endl;
            break;
        }

        while (packetLength > 0) {
            BYTE* data = nullptr;
            UINT32 numFrames = 0;
            DWORD flags = 0;
            UINT64 devicePosition = 0;
            UINT64 qpcPosition = 0;

            hr = captureClient_->GetBuffer(
                &data,
                &numFrames,
                &flags,
                &devicePosition,
                &qpcPosition);
            if (FAILED(hr)) {
                std::cerr << "WASAPI: GetBuffer failed hr=0x" << std::hex << hr << std::dec << std::endl;
                break;
            }

            const bool hasDataDiscontinuity =
                (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0;
            if (hasDataDiscontinuity) {
                dataDiscontinuityCount_.fetch_add(1);
            }
            if ((flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) != 0) {
                timestampErrorCount_.fetch_add(1);
            }
            const bool hasReliableTimestamp =
                numFrames > 0 &&
                qpcPosition > 0 &&
                qpcPosition <= static_cast<UINT64>((std::numeric_limits<int64_t>::max)()) &&
                (flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) == 0;
            const auto pausedHns = accumulatedPausedQpcHns_.load();
            const bool isSilentPacket = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
            const bool continuousMic = (streamFlags_ & AUDCLNT_STREAMFLAGS_LOOPBACK) == 0 &&
                !isSilentPacket && clockBridge.continuous(devicePosition, pausedHns, hasDataDiscontinuity);
            const auto placement = planAudioSamplePlacement(
                firstPacketQpcHns_.load(),
                hasReliableTimestamp ? static_cast<int64_t>(qpcPosition) : 0,
                pausedHns,
                framesWritten_.load(),
                numFrames,
                mixFormat_->nSamplesPerSec,
                hasReliableTimestamp, continuousMic);
            firstPacketQpcHns_ = placement.originQpcHns;
            if (placement.rejectedTimestamp) timestampErrorCount_.fetch_add(1);

            UINT32 totalSamples = numFrames * channels;

            if (isSilentPacket) {
                pcmBuffer.assign(totalSamples, 0);
            } else if (isFloat && bitsPerSample == 32 && sourceBytesPerSample >= 4) {
                pcmBuffer.resize(totalSamples);
                const float* src = reinterpret_cast<const float*>(data);
                for (UINT32 i = 0; i < totalSamples; i++) {
                    pcmBuffer[i] = floatToInt16(src[i]);
                }
            } else if (isPcm && bitsPerSample == 16 && sourceBytesPerSample >= 2) {
                pcmBuffer.resize(totalSamples);
                if (sourceBytesPerSample == sizeof(int16_t)) {
                    std::memcpy(pcmBuffer.data(), data, totalSamples * sizeof(int16_t));
                } else {
                    for (UINT32 frame = 0; frame < numFrames; frame++) {
                        const BYTE* frameData = data + frame * sourceBlockAlign;
                        for (WORD channel = 0; channel < channels; channel++) {
                            const BYTE* sample = frameData + channel * sourceBytesPerSample;
                            pcmBuffer[frame * channels + channel] =
                                *reinterpret_cast<const int16_t*>(sample);
                        }
                    }
                }
            } else if (isPcm && bitsPerSample == 24 && sourceBytesPerSample >= 3) {
                pcmBuffer.resize(totalSamples);
                for (UINT32 frame = 0; frame < numFrames; frame++) {
                    const BYTE* frameData = data + frame * sourceBlockAlign;
                    for (WORD channel = 0; channel < channels; channel++) {
                        const BYTE* sample = frameData + channel * sourceBytesPerSample;
                        pcmBuffer[frame * channels + channel] = pcm24ToInt16(sample);
                    }
                }
            } else if (isPcm && bitsPerSample == 32 && sourceBytesPerSample >= 4) {
                pcmBuffer.resize(totalSamples);
                for (UINT32 frame = 0; frame < numFrames; frame++) {
                    const BYTE* frameData = data + frame * sourceBlockAlign;
                    for (WORD channel = 0; channel < channels; channel++) {
                        const BYTE* sample = frameData + channel * sourceBytesPerSample;
                        const int32_t value = *reinterpret_cast<const int32_t*>(sample);
                        pcmBuffer[frame * channels + channel] = static_cast<int16_t>(value >> 16);
                    }
                }
            } else if (isPcm && bitsPerSample == 8 && sourceBytesPerSample >= 1) {
                pcmBuffer.resize(totalSamples);
                for (UINT32 frame = 0; frame < numFrames; frame++) {
                    const BYTE* frameData = data + frame * sourceBlockAlign;
                    for (WORD channel = 0; channel < channels; channel++) {
                        const BYTE value = *(frameData + channel * sourceBytesPerSample);
                        pcmBuffer[frame * channels + channel] =
                            static_cast<int16_t>((static_cast<int>(value) - 128) << 8);
                    }
                }
            } else {
                pcmBuffer.assign(totalSamples, 0);
            }

            captureClient_->ReleaseBuffer(numFrames);

            const bool validPcm = hasReliableTimestamp && !placement.rejectedTimestamp &&
                !isSilentPacket && placement.trimFrames < numFrames;
            if (placement.silenceFrames > 0) {
                const auto* bridge = clockBridge.interpolate(
                    placement.silenceFrames, devicePosition, pausedHns,
                    hasDataDiscontinuity || !validPcm, pcmBuffer.data());
                if (bridge) writePcmFrames(bridge, 1, channels);
                else writeSilenceFrames(placement.silenceFrames, channels);
            }
            clockBridge.remember(devicePosition, numFrames, pausedHns,
                                 validPcm ? pcmBuffer.data() : nullptr);

            if (placement.trimFrames < numFrames) {
                writePcmFrames(
                    pcmBuffer.data() + static_cast<size_t>(placement.trimFrames) * channels,
                    numFrames - placement.trimFrames,
                    channels);
            }

            hr = captureClient_->GetNextPacketSize(&packetLength);
            if (FAILED(hr)) {
                std::cerr << "WASAPI: GetNextPacketSize failed hr=0x" << std::hex << hr << std::dec << std::endl;
                break;
            }
        }
    }

    // A normal stop clears capturing_ before joining. Keep it set on failure so
    // stop() can still join this worker and finalize any partial WAV.
    if (capturing_ && (streamFlags_ & AUDCLNT_STREAMFLAGS_LOOPBACK) != 0) {
        std::cerr << "\nSYSTEM_AUDIO_CAPTURE_FAILED\n";
    }
    CoUninitialize();
}
