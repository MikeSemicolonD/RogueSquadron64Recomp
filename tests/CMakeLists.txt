# Unit tests. Part of the game's build, or standalone with no ROM, recompiled code or MIPS toolchain (submodules only):
#   cmake -S tests -B build-tests && cmake --build build-tests --config Release --target rs64_unit_tests
if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    cmake_minimum_required(VERSION 3.20)
    project(rs64_unit_tests LANGUAGES C CXX)
    set(CMAKE_RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR})
endif()
get_filename_component(RS64_ROOT ${CMAKE_CURRENT_SOURCE_DIR}/.. ABSOLUTE)

if (NOT TARGET tomlplusplus::tomlplusplus)
    set(TOML_ENABLE_FORMATTERS OFF)
    add_subdirectory(${RS64_ROOT}/lib/N64ModernRuntime/N64Recomp/lib/tomlplusplus ${CMAKE_BINARY_DIR}/tomlplusplus EXCLUDE_FROM_ALL)
endif()

if (NOT TARGET gen_state_table)
    include(${RS64_ROOT}/tools/state/gen_state_table.cmake)
endif()

add_subdirectory(${RS64_ROOT}/mods/multiplayer-native/tests ${CMAKE_BINARY_DIR}/multiplayer-native-tests)
add_subdirectory(${RS64_ROOT}/mods/retroachievements/tests ${CMAKE_BINARY_DIR}/retroachievements-tests)

if (NOT TARGET relay_core_test)
    add_subdirectory(${RS64_ROOT}/relay-server ${CMAKE_BINARY_DIR}/relay-server)
endif()

# Same rounding as the game: no fused multiply-add in the lockstep math.
if (MSVC AND CMAKE_CXX_COMPILER_ID STREQUAL "Clang")
    set_source_files_properties(${RS64_ROOT}/src/lockstep/lockstep_core.cpp PROPERTIES COMPILE_OPTIONS "/clang:-ffp-contract=off")
elseif (NOT MSVC)
    set_source_files_properties(${RS64_ROOT}/src/lockstep/lockstep_core.cpp PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
endif()

# Standalone unit test for the nav-sequencer target parser.
add_executable(nav_target_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/nav_target_test.cpp
    ${RS64_ROOT}/src/lockstep/lockstep_core.cpp
    ${RS64_ROOT}/src/game/game_state.cpp
    ${RS64_ROOT}/src/input/touch_menu.cpp
    ${RS64_ROOT}/src/host_api/host_api.cpp
)
set_target_properties(nav_target_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(nav_target_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/include ${RS64_ROOT}/lib/N64ModernRuntime/N64Recomp/include)
add_dependencies(nav_target_test gen_state_table)

# Standalone unit test for the lockstep record/replay core.
add_executable(lockstep_core_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/lockstep_core_test.cpp
    ${RS64_ROOT}/src/lockstep/lockstep_core.cpp
)
set_target_properties(lockstep_core_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(lockstep_core_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the mod host API registry.
add_executable(host_api_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/host_api_test.cpp
    ${RS64_ROOT}/src/host_api/host_api.cpp
)
set_target_properties(host_api_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(host_api_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/include)
target_compile_definitions(host_api_test PRIVATE RS64_TOML_PATH="${RS64_ROOT}/rogue_squadron.toml" RS64_TOML_HOOKS_PATH="${RS64_ROOT}/src/game/toml_hooks.c")

add_executable(achievements_block_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/achievements_block_test.cpp
    ${RS64_ROOT}/src/game/achievements_block.cpp
)
set_target_properties(achievements_block_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(achievements_block_test PRIVATE ${RS64_ROOT}/src)

add_executable(banner_test EXCLUDE_FROM_ALL ${RS64_ROOT}/tests/banner_test.cpp)
set_target_properties(banner_test PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
target_include_directories(banner_test PRIVATE ${RS64_ROOT}/src)

add_executable(launcher_events_test EXCLUDE_FROM_ALL ${RS64_ROOT}/tests/launcher_events_test.cpp ${RS64_ROOT}/src/game/launcher_events.cpp)
set_target_properties(launcher_events_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(launcher_events_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)
target_compile_definitions(launcher_events_test PRIVATE RS64_ROOT="${RS64_ROOT}")

add_executable(recomp_launcher_test EXCLUDE_FROM_ALL ${RS64_ROOT}/tests/recomp_launcher_test.cpp ${RS64_ROOT}/src/main/recomp_launcher.cpp)
set_target_properties(recomp_launcher_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(recomp_launcher_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/include ${RS64_ROOT}/lib/rt64/src/contrib ${RS64_ROOT}/lib/N64ModernRuntime/librecomp/include)
target_compile_definitions(recomp_launcher_test PRIVATE RS64_VERSION_STRING="test")

if (NOT WIN32)
    target_link_libraries(recomp_launcher_test PRIVATE Threads::Threads)
endif()

# Standalone unit test for the tow cable head interpolation alias.
add_executable(cable_alias_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/cable_alias_test.cpp
)
set_target_properties(cable_alias_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the mid-mission camera shot links.
add_executable(camera_shots_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/camera_shots_test.cpp
)
set_target_properties(camera_shots_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(camera_shots_test PRIVATE ${RS64_ROOT}/src)
add_executable(mod_levels_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/mod_levels_test.cpp
)
set_target_properties(mod_levels_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(mod_levels_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)
add_executable(mod_ships_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/mod_ships_test.cpp
)
set_target_properties(mod_ships_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(mod_ships_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)
add_executable(level_rules_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/level_rules_test.cpp
)
set_target_properties(level_rules_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(level_rules_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)
target_compile_definitions(level_rules_test PRIVATE RS64_RULES_CASES="${RS64_ROOT}/tests/level_rules_script_cases.json")

# Needs a ROM, so it is not in RS64_BASE_TESTS: stock_rules_test <rom.z64> prints each level's stock rules for test_stock_rules.mjs --cpp.
add_executable(stock_rules_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/stock_rules_test.cpp
)
set_target_properties(stock_rules_test PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
target_include_directories(stock_rules_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)

add_executable(level_environment_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/level_environment_test.cpp
)
set_target_properties(level_environment_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(level_environment_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)

# Standalone unit test for menu button index placement.
add_executable(menu_layout_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/menu_layout_test.cpp
)
set_target_properties(menu_layout_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(menu_layout_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)
target_compile_definitions(menu_layout_test PRIVATE RS64_ROOT="${RS64_ROOT}")

# Standalone unit test for the MODS page's list (window, carry, restart notice, row text).
add_executable(mods_page_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/mods_page_test.cpp
)
set_target_properties(mods_page_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(mods_page_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for finding texture packs in a folder and choosing one.
add_executable(texture_packs_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/texture_packs_test.cpp
)
set_target_properties(texture_packs_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(texture_packs_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for runtime terrain edits (copy-on-write tiles, the moved table).
add_executable(terrain_edit_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/terrain_edit_test.cpp
)
set_target_properties(terrain_edit_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(terrain_edit_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for Soft paint textures (merging a level's painted textures into its bank).
add_executable(terrain_paint_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/terrain_paint_test.cpp
)
set_target_properties(terrain_paint_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(terrain_paint_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for language mods (parsing, code page, glyph packs).
add_executable(lang_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/lang_test.cpp
)
set_target_properties(lang_test PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
target_include_directories(lang_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/lib/rt64/src/contrib)

if(MSVC)
    target_compile_options(lang_test PRIVATE /utf-8)
endif()

# Standalone unit test for the crosshair texrect matcher.
add_executable(crosshair_match_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/crosshair_match_test.cpp
)
set_target_properties(crosshair_match_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the widescreen HUD placement rules.
add_executable(hud_placement_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/hud_placement_test.cpp
)
set_target_properties(hud_placement_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(hud_placement_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the mission frame rate core.
add_executable(game_rate_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/game_rate_test.cpp
)
set_target_properties(game_rate_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(game_rate_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the dynamic point-light helpers.
add_executable(webgpu_as_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/webgpu_as_test.cpp
)
set_target_properties(webgpu_as_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(webgpu_as_test PRIVATE ${RS64_ROOT}/lib/rt64/src/contrib/plume)

add_executable(rs64_lights_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/rs64_lights_test.cpp
)
set_target_properties(rs64_lights_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the HDR output curve shared with RS64HdrEncodePS.
add_executable(hdr_curve_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/hdr_curve_test.cpp
)
set_target_properties(hdr_curve_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_compile_definitions(hdr_curve_test PRIVATE HLSL_CPU)
target_include_directories(hdr_curve_test PRIVATE ${RS64_ROOT}/lib/rt64/src ${RS64_ROOT}/lib/rt64/src/contrib/hlslpp/include)

# Standalone unit test for unpacking BC replacement textures on GPUs that can't sample them.
add_executable(bc_unpack_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/bc_unpack_test.cpp
    ${RS64_ROOT}/lib/rt64/src/common/rt64_bc_unpack.cpp
    ${RS64_ROOT}/lib/rt64/src/common/rt64_replacement_database.cpp
)
set_target_properties(bc_unpack_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(bc_unpack_test PRIVATE ${RS64_ROOT}/lib/rt64/src ${RS64_ROOT}/lib/rt64/src/contrib ${RS64_ROOT}/lib/rt64/src/contrib/hlslpp/include)

# Standalone unit test for the VR eye view and projection math.
add_executable(rs64_vr_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/rs64_vr_test.cpp
)
set_target_properties(rs64_vr_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the mode-change blanking gate.
add_executable(transition_gate_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/transition_gate_test.cpp
)
set_target_properties(transition_gate_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the MCP bridge's line framing.
add_executable(mcp_framing_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/mcp_framing_test.cpp
)
set_target_properties(mcp_framing_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the Explorer's play link.
add_executable(play_link_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/play_link_test.cpp
)
set_target_properties(play_link_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(play_link_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the SPIR-V passes that prepare RT64 shaders for WGSL.
add_executable(spirv_web_passes_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/spirv_web_passes_test.cpp
)
set_target_properties(spirv_web_passes_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# Standalone unit test for the browser build's audio ring.
add_executable(audio_ring_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/audio_ring_test.cpp
)
set_target_properties(audio_ring_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(audio_ring_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for how far ahead the synth fills its output ring.
add_executable(block_ring_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/block_ring_test.cpp
)
set_target_properties(block_ring_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(block_ring_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the 4.0 surround rear pairing and frame building.
add_executable(surround_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/surround_test.cpp
)
set_target_properties(surround_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(surround_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the SOUND TEST cutscene clock (pause, loop, 5:00 end).
add_executable(sound_test_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/sound_test_test.cpp
)
set_target_properties(sound_test_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(sound_test_test PRIVATE ${RS64_ROOT}/src)

# Standalone unit test for the recompiled code's float-to-int truncations.
add_executable(recomp_fp_convert_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/recomp_fp_convert_test.cpp
)
set_target_properties(recomp_fp_convert_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
target_include_directories(recomp_fp_convert_test PRIVATE ${RS64_ROOT}/lib/N64ModernRuntime/N64Recomp/include)

# librecomp's registry of native mod libraries linked into the executable.
add_executable(static_native_libs_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/static_native_libs_test.cpp
    ${RS64_ROOT}/lib/N64ModernRuntime/librecomp/src/static_native_libs.cpp
)
set_target_properties(static_native_libs_test PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
target_include_directories(static_native_libs_test PRIVATE ${RS64_ROOT}/tests ${RS64_ROOT}/lib/N64ModernRuntime/librecomp/include ${RS64_ROOT}/lib/N64ModernRuntime/N64Recomp/include)

# Which native mod libraries load without asking the player.
add_executable(mod_trust_test EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/mod_trust_test.cpp
    ${RS64_ROOT}/src/game/mod_content/mod_trust.cpp
)
set_target_properties(mod_trust_test PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
target_include_directories(mod_trust_test PRIVATE ${RS64_ROOT}/src ${RS64_ROOT}/tests)

# Shipped .nrm mods don't RECOMP_PATCH a function rogue_squadron.toml patches.
add_executable(mod_patch_conflict_test EXCLUDE_FROM_ALL ${RS64_ROOT}/tests/mod_patch_conflict_test.cpp)
set_target_properties(mod_patch_conflict_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

# AGENTS.md style rules for src/, against tools/style/baseline.txt.
add_executable(style_check EXCLUDE_FROM_ALL
    ${RS64_ROOT}/tests/style_check.cpp
)
set_target_properties(style_check PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)

set(RS64_BASE_TESTS play_link_test lockstep_core_test nav_target_test host_api_test achievements_block_test banner_test launcher_events_test recomp_launcher_test cable_alias_test camera_shots_test mod_levels_test mod_ships_test level_rules_test level_environment_test crosshair_match_test hud_placement_test game_rate_test rs64_lights_test hdr_curve_test bc_unpack_test webgpu_as_test rs64_vr_test menu_layout_test mods_page_test texture_packs_test lang_test terrain_edit_test terrain_paint_test mcp_framing_test spirv_web_passes_test recomp_fp_convert_test audio_ring_test block_ring_test surround_test sound_test_test static_native_libs_test)
set(RS64_TESTS ${RS64_BASE_TESTS} ra_core_test mp_core_test net_core_test net_link_test relay_core_test relay_client_test)

# Unix sockets only: Windows reaches Discord over a named pipe.
if (NOT WIN32)
    add_executable(discord_socket_test EXCLUDE_FROM_ALL ${RS64_ROOT}/tests/discord_socket_test.cpp)
    set_target_properties(discord_socket_test PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_include_directories(discord_socket_test PRIVATE ${RS64_ROOT}/src)
    list(APPEND RS64_TESTS discord_socket_test)
endif()

if (MSVC)
    foreach(t ${RS64_BASE_TESTS} transition_gate_test style_check)
        target_compile_definitions(${t} PRIVATE _CRT_SECURE_NO_WARNINGS)
    endforeach()
endif()

# One command for the unit tests: cmake --build build --config Release --target rs64_unit_tests
set(RS64_TEST_COMMANDS)
foreach(t ${RS64_TESTS})
    list(APPEND RS64_TEST_COMMANDS COMMAND $<TARGET_FILE:${t}>)
endforeach()

add_custom_target(rs64_unit_tests
    ${RS64_TEST_COMMANDS}
    COMMAND $<TARGET_FILE:mod_trust_test> ${CMAKE_COMMAND} ${RS64_ROOT}/tools/mods/list_libraries.cmake
    COMMAND $<TARGET_FILE:mod_patch_conflict_test> ${RS64_ROOT}
    COMMAND $<TARGET_FILE:style_check> ${RS64_ROOT}
    DEPENDS ${RS64_TESTS} mod_trust_test mod_patch_conflict_test style_check
    COMMENT "Running the unit tests")
