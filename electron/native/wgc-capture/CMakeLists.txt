cmake_minimum_required(VERSION 3.20)
project(wgc-capture LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(wgc-capture
  src/main.cpp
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

option(BUILD_TESTING "Build the native capture tests" OFF)
include(CTest)
if(BUILD_TESTING)
  add_executable(wgc-popup-crop-test tests/popup_crop_test.cpp)
  add_test(NAME wgc-popup-crop COMMAND wgc-popup-crop-test)
  add_executable(wgc-window-region-test tests/window_region_test.cpp)
  add_test(NAME wgc-window-region COMMAND wgc-window-region-test)
endif()
