cmake_minimum_required(VERSION 3.20)
project(viscodec_native LANGUAGES C CXX)

set(ENABLE_SHARED OFF CACHE BOOL "" FORCE)
set(ENABLE_CLI ON CACHE BOOL "" FORCE)
set(ENABLE_HDR10_PLUS OFF CACHE BOOL "" FORCE)
set(NATIVE_BUILD OFF CACHE BOOL "" FORCE)

if(NOT EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/x265/source/common/viscodec_trace.h")
  message(FATAL_ERROR "x265 trace patch is missing. Run: node scripts/build-native.mjs")
endif()

add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../third_party/x265/source" x265)
set_target_properties(cli PROPERTIES OUTPUT_NAME "viscodec-x265")
