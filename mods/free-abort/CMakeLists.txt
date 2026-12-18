# Build for the free-abort code mod, separate from the game build:
#
#   cmake -S mods/free-abort -B mods/free-abort/build
#   cmake --build mods/free-abort/build
#
# Produces mods/free_abort.nrm; the next game build copies it beside the exe.
cmake_minimum_required(VERSION 3.20)
project(free_abort_mod NONE)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../tools/mods/code_mod.cmake")
add_code_mod(free_abort src/free_abort.c)
