# Build for the naboo-unlock code mod, separate from the game build:
#
#   cmake -S mods/naboo-unlock -B mods/naboo-unlock/build
#   cmake --build mods/naboo-unlock/build
#
# Produces mods/naboo_unlock.nrm; the next game build copies it beside the exe.
cmake_minimum_required(VERSION 3.20)
project(naboo_unlock_mod NONE)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../tools/mods/code_mod.cmake")
add_code_mod(naboo_unlock src/naboo_unlock.c)
