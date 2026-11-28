# The multiplayer mod's unit tests, added by tests/CMakeLists.txt and run by its rs64_unit_tests target.
cmake_minimum_required(VERSION 3.20)
get_filename_component(MP_DIR ${CMAKE_CURRENT_SOURCE_DIR}/.. ABSOLUTE)
get_filename_component(RS64_ROOT ${MP_DIR}/../.. ABSOLUTE)

if (NOT TARGET enet6)
    include(${MP_DIR}/net_libs.cmake)
endif()

# Same rounding as the mod: no fused multiply-add in the flight model.
set(MP_NO_FMA ${RS64_ROOT}/src/lockstep/lockstep_core.cpp ${MP_DIR}/src/core/mp_core.cpp)
if (MSVC AND CMAKE_CXX_COMPILER_ID STREQUAL "Clang")
    set_source_files_properties(${MP_NO_FMA} PROPERTIES COMPILE_OPTIONS "/clang:-ffp-contract=off")
elseif (NOT MSVC)
    set_source_files_properties(${MP_NO_FMA} PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
endif()

add_executable(mp_core_test EXCLUDE_FROM_ALL ${MP_DIR}/tests/mp_core_test.cpp ${MP_DIR}/src/core/mp_core.cpp ${RS64_ROOT}/src/lockstep/lockstep_core.cpp)
set(MP_NET_CORE ${MP_DIR}/src/net/messages.cpp ${MP_DIR}/src/net/lobby.cpp ${MP_DIR}/src/net/editors.cpp ${MP_DIR}/src/net/crypto_session.cpp)
add_executable(net_core_test EXCLUDE_FROM_ALL ${MP_DIR}/tests/net_core_test.cpp ${MP_NET_CORE})
target_link_libraries(net_core_test PRIVATE monocypher)
# Loopback test for the network link (ENet, simulated latency and loss); also talks to the real router through UPnP.
add_executable(net_link_test EXCLUDE_FROM_ALL ${MP_DIR}/tests/net_link_test.cpp ${MP_NET_CORE} ${MP_DIR}/src/net/net_link.cpp)
target_link_libraries(net_link_test PRIVATE enet6 libminiupnpc-static monocypher)
# Loopback test for the relay server transport against an in-process rs64_relay (relay-server's rs64_relay_core).
add_executable(relay_client_test EXCLUDE_FROM_ALL ${MP_DIR}/tests/relay_client_test.cpp ${MP_DIR}/src/net/relay_client.cpp ${MP_NET_CORE} ${MP_DIR}/src/net/net_link.cpp)
target_link_libraries(relay_client_test PRIVATE rs64_relay_core enet6 libminiupnpc-static monocypher)

foreach(t mp_core_test net_core_test net_link_test relay_client_test)
    set_target_properties(${t} PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_include_directories(${t} PRIVATE ${MP_DIR}/src ${RS64_ROOT}/src ${RS64_ROOT}/include ${RS64_ROOT}/tests)
    mp_net_version(${t})

    if (MSVC)
        target_compile_definitions(${t} PRIVATE _CRT_SECURE_NO_WARNINGS)
    endif()
endforeach()
