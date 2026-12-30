cmake_minimum_required(VERSION 3.20)
project(wgc-capture LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(wgc-capture
  src/main.cpp
  src/audio_level_monitor.cpp
  src/wgc_session.cpp
  src/mf_encoder.cpp
  src/monitor_utils.cpp
  src/wasapi_loopback.cpp
)

target_compile_options(wgc-capture PRIVATE /EHsc /W3 /utf-8)
# C++/WinRT still pulls in <experimental/coroutine>, which newer MSVC STLs reject by default.
target_compile_definitions(wgc-capture PRIVATE _SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS)

target_link_libraries(wgc-capture PRIVATE
  windowsapp
  d3d11
  dxgi
  mfplat
  mfreadwrite
  mf
  mfuuid
  ole32
  shcore
  dwmapi
)

option(BUILD_TESTING "Build the native fixed window region tests" OFF)
include(CTest)
if(BUILD_TESTING)
  add_executable(wgc-bt709-bands-test tests/bt709_bands_test.cpp)
  add_test(NAME wgc-bt709-bands COMMAND wgc-bt709-bands-test)
  add_executable(wgc-microphone-clock-test tests/microphone_clock_test.cpp)
  add_test(NAME wgc-microphone-clock COMMAND wgc-microphone-clock-test)
  add_executable(wgc-sample-write-test tests/sample_write_guard_test.cpp)
  add_test(NAME wgc-sample-write COMMAND wgc-sample-write-test)
  add_executable(wgc-window-region-test tests/window_region_test.cpp)
  add_test(NAME wgc-window-region COMMAND wgc-window-region-test)
  add_executable(wgc-audio-output-hotplug-test tests/audio_output_hotplug_test.cpp)
  add_test(NAME wgc-audio-output-hotplug COMMAND wgc-audio-output-hotplug-test)
endif()
