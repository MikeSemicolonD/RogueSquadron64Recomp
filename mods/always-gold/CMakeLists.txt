# Build for the always-gold code mod, separate from the game build:
#
#   cmake -S mods/always-gold -B mods/always-gold/build
#   cmake --build mods/always-gold/build
#
# Produces mods/always_gold.nrm; the next game build copies it beside the exe.
cmake_minimum_required(VERSION 3.20)
project(always_gold_mod NONE)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../tools/mods/code_mod.cmake")
add_code_mod(always_gold src/always_gold.c)
