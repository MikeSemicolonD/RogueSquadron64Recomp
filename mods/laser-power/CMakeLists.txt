# Build for the laser-power code mod, separate from the game build:
#
#   cmake -S mods/laser-power -B mods/laser-power/build
#   cmake --build mods/laser-power/build
#
# Produces mods/laser_power.nrm; the next game build copies it beside the exe.
cmake_minimum_required(VERSION 3.20)
project(laser_power_mod NONE)

include("${CMAKE_CURRENT_SOURCE_DIR}/../../tools/mods/code_mod.cmake")
add_code_mod(laser_power src/laser_power.c)
