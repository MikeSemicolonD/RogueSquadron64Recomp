# The retroachievements mod's unit tests, added by tests/CMakeLists.txt and run by its rs64_unit_tests target.
cmake_minimum_required(VERSION 3.20)
get_filename_component(RA_DIR ${CMAKE_CURRENT_SOURCE_DIR}/.. ABSOLUTE)
get_filename_component(RS64_ROOT ${RA_DIR}/../.. ABSOLUTE)

add_executable(ra_core_test EXCLUDE_FROM_ALL ${RA_DIR}/tests/ra_core_test.cpp ${RA_DIR}/src/ra_settings.cpp)
set_target_properties(ra_core_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(ra_core_test PRIVATE ${RA_DIR}/src ${RS64_ROOT}/tests ${RS64_ROOT}/lib/rt64/src/contrib)

if (MSVC)
    target_compile_definitions(ra_core_test PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
