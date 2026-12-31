# Build for the medal-goals code mod, separate from the game build:
#
#   cmake -S mods/medal-goals -B mods/medal-goals/build
#   cmake --build mods/medal-goals/build
#
# Produces mods/medal_goals.nrm; the next game build copies it beside the exe.
cmake_minimum_required(VERSION 3.20)
project(medal_goals_mod NONE)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../tools/mods/code_mod.cmake")
add_code_mod(medal_goals src/medal_goals.c)
