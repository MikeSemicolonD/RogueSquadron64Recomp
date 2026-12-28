# cmake -DMODS=<staged mods dir> -DOUT=<file> -P list_libraries.cmake
# Writes the SHA-256 of every native library in the desktop mods mods/platforms.json lists: the game loads those without asking the player.
# Run it last, once the libraries are stripped, merged and signed. Any other mod in MODS (a player's own) is left out. An empty OUT is a no-op.
if (NOT OUT)
    return()
endif()

if (NOT MODS)
    message(FATAL_ERROR "list_libraries.cmake needs MODS and OUT")
endif()

file(READ "${CMAKE_CURRENT_LIST_DIR}/../../mods/platforms.json" manifest)
string(JSON count LENGTH "${manifest}" desktop)
math(EXPR last "${count} - 1")
set(lines "")

foreach(i RANGE ${last})
    string(JSON name GET "${manifest}" desktop ${i})
    file(GLOB libraries RELATIVE "${MODS}" "${MODS}/${name}/*.dll" "${MODS}/${name}/*.so" "${MODS}/${name}/*.dylib")

    foreach(library ${libraries})
        file(SHA256 "${MODS}/${library}" hash)
        string(APPEND lines "${hash} ${library}\n")
    endforeach()
endforeach()

file(WRITE "${OUT}" "${lines}")
