# The retroachievements native mod: rcheevos' rc_client on the game's RAM. HTTP goes through the platform's own client (src/ra_http_*.cpp).
cmake_minimum_required(VERSION 3.20)
set(RA_OUT "${RS64_BUILT_MODS_DIR}/$<CONFIG>/retroachievements")
set(RC_DIR ${CMAKE_SOURCE_DIR}/lib/rcheevos)
file(GLOB RC_SOURCES ${RC_DIR}/src/rapi/*.c ${RC_DIR}/src/rcheevos/*.c)

if (WIN32)
    set(RA_HTTP src/ra_http_win.cpp)
elseif (ANDROID)
    set(RA_HTTP src/ra_http_android.cpp)
else()
    set(RA_HTTP src/ra_http_curl.cpp)
endif()

add_library(retroachievements SHARED
    ${CMAKE_CURRENT_SOURCE_DIR}/src/ra_mod.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/src/ra_http.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/${RA_HTTP}
    ${CMAKE_CURRENT_SOURCE_DIR}/src/ra_settings.cpp
    ${RC_DIR}/src/rc_client.c
    ${RC_DIR}/src/rc_compat.c
    ${RC_DIR}/src/rc_util.c
    ${RC_DIR}/src/rc_version.c
    ${RC_DIR}/src/rhash/md5.c
    ${RC_SOURCES})
set_target_properties(retroachievements PROPERTIES
    PREFIX ""
    OUTPUT_NAME "retroachievements"
    CXX_STANDARD 17
    CXX_STANDARD_REQUIRED ON
    C_VISIBILITY_PRESET hidden
    CXX_VISIBILITY_PRESET hidden
    VISIBILITY_INLINES_HIDDEN ON
    POSITION_INDEPENDENT_CODE ON
    LIBRARY_OUTPUT_DIRECTORY "${RA_OUT}"
    RUNTIME_OUTPUT_DIRECTORY "${RA_OUT}"
    ARCHIVE_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/$<CONFIG>"
    PDB_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/$<CONFIG>")
target_include_directories(retroachievements PRIVATE
    ${CMAKE_SOURCE_DIR}/include
    ${CMAKE_SOURCE_DIR}/lib/N64ModernRuntime/N64Recomp/include
    ${CMAKE_SOURCE_DIR}/lib/rt64/src/contrib
    ${RC_DIR}/include)
target_compile_definitions(retroachievements PRIVATE RS64_VERSION_STRING="${RS64_VERSION}" _CRT_SECURE_NO_WARNINGS)

if (WIN32)
    target_link_libraries(retroachievements PRIVATE winhttp)
endif()

# Android packs it into the APK's native-library directory, which only takes lib*.so (as multiplayer-native).
if (ANDROID)
    # Each ABI links into its own build dir: the shared mod folder would hand one ABI's library to the other's APK.
    set_target_properties(retroachievements PROPERTIES PREFIX "lib" LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/$<CONFIG>")
    target_link_libraries(retroachievements PRIVATE log)
endif()

# Linux and Android: nothing resolved from the exe, and only the two mod entry points exported.
if (UNIX AND NOT APPLE)
    find_package(Threads REQUIRED)
    file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/exports.map" "{ global: recomp_api_version; rs64_mod_init; local: *; };\n")
    target_link_options(retroachievements PRIVATE -Wl,--no-undefined -Wl,-Bsymbolic -Wl,--exclude-libs,ALL "-Wl,--version-script=${CMAKE_CURRENT_BINARY_DIR}/exports.map")
    target_link_libraries(retroachievements PRIVATE Threads::Threads ${CMAKE_DL_LIBS})
endif()

if (APPLE)
    target_link_options(retroachievements PRIVATE "-Wl,-exported_symbols_list,${CMAKE_SOURCE_DIR}/mods/multiplayer-native/exports.macos" -Wl,-undefined,error)
endif()

add_custom_command(TARGET retroachievements POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different ${CMAKE_CURRENT_SOURCE_DIR}/mod.json ${CMAKE_CURRENT_SOURCE_DIR}/roguesq_menu.json ${CMAKE_CURRENT_SOURCE_DIR}/menu_text.json ${CMAKE_CURRENT_SOURCE_DIR}/LICENSE.txt ${CMAKE_CURRENT_SOURCE_DIR}/CREDITS.txt ${RA_OUT})

# Built without the exe relinking: refresh the staged copy and, for Release on Windows, the dist copy too.
if (NOT ANDROID)
    add_custom_command(TARGET retroachievements POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_directory ${RA_OUT} $<TARGET_FILE_DIR:RogueSquadron64Recomp>/mods/retroachievements)

    if (WIN32)
        add_custom_command(TARGET retroachievements POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E $<IF:$<CONFIG:Release>,copy_directory,true> ${RA_OUT} ${RS64_DIST_DIR}/mods/retroachievements)
    endif()

    rs64_list_libraries(retroachievements)
endif()
