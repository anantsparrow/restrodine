# The bridge that starts Node (nodejs-mobile's libnode.so) inside the app.
cmake_minimum_required(VERSION 3.22)
project(restrodine_native)

add_library(native-lib SHARED native-lib.cpp)
include_directories(${CMAKE_SOURCE_DIR}/../../../libnode/include/node)
add_library(libnode SHARED IMPORTED)
set_target_properties(libnode PROPERTIES IMPORTED_LOCATION ${CMAKE_SOURCE_DIR}/../../../libnode/bin/${ANDROID_ABI}/libnode.so)
target_link_libraries(native-lib libnode log)
