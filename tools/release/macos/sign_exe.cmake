# cmake -DEXE=<exe> -DENTITLEMENTS=<plist> -P sign_exe.cmake
# Code mods patch game functions in place, so the exe's __TEXT gets max protection rwx (arm64 ld64 ignores -segprot's max), and the exe is
# signed again, ad hoc with the hardened runtime, with entitlements that let the patched pages run and unsigned mod libraries load.

macro(read_u32 byte_off out)
    math(EXPR _at "(${byte_off}) * 2")
    string(SUBSTRING "${head}" ${_at} 8 _w)
    string(SUBSTRING "${_w}" 0 2 _b0)
    string(SUBSTRING "${_w}" 2 2 _b1)
    string(SUBSTRING "${_w}" 4 2 _b2)
    string(SUBSTRING "${_w}" 6 2 _b3)
    math(EXPR ${out} "0x${_b3}${_b2}${_b1}${_b0}")
endmacro()

file(READ "${EXE}" head HEX LIMIT 32)

if (NOT head MATCHES "^cffaedfe")
    message(FATAL_ERROR "${EXE} is not a 64-bit Mach-O")
endif()

read_u32(16 ncmds)
read_u32(20 sizeofcmds)
math(EXPR len "32 + ${sizeofcmds}")
file(READ "${EXE}" head HEX LIMIT ${len})

# LC_SEGMENT_64: cmd, cmdsize, segname[16], vmaddr, vmsize, fileoff, filesize, then maxprot at +56.
set(off 32)
set(maxprot_at "")

foreach (i RANGE 1 ${ncmds})
    read_u32(${off} cmd)
    read_u32(${off}+4 cmdsize)
    math(EXPR name_at "(${off} + 8) * 2")
    string(SUBSTRING "${head}" ${name_at} 32 segname)

    if (cmd EQUAL 25 AND segname STREQUAL "5f5f5445585400000000000000000000")
        math(EXPR maxprot_at "${off} + 56")
        break()
    endif()

    math(EXPR off "${off} + ${cmdsize}")
endforeach()

if (maxprot_at STREQUAL "")
    message(FATAL_ERROR "no __TEXT segment in ${EXE}")
endif()

math(EXPR byte_at "${maxprot_at} * 2")
string(SUBSTRING "${head}" ${byte_at} 2 maxprot)

if (NOT maxprot STREQUAL "07")
    execute_process(COMMAND printf "\\007" COMMAND dd "of=${EXE}" bs=1 "seek=${maxprot_at}" conv=notrunc RESULT_VARIABLE r OUTPUT_QUIET ERROR_QUIET)

    if (NOT r EQUAL 0)
        message(FATAL_ERROR "could not set __TEXT max protection in ${EXE}")
    endif()
endif()

find_program(CODESIGN codesign)
find_program(RCODESIGN rcodesign)

if (CODESIGN)
    execute_process(COMMAND "${CODESIGN}" --force --sign - --options runtime --entitlements "${ENTITLEMENTS}" "${EXE}" RESULT_VARIABLE r)
elseif (RCODESIGN)
    execute_process(COMMAND "${RCODESIGN}" sign --code-signature-flags runtime --entitlements-xml-file "${ENTITLEMENTS}" "${EXE}" RESULT_VARIABLE r OUTPUT_QUIET)
else()
    message(FATAL_ERROR "neither codesign nor rcodesign is on PATH: the exe's signature no longer matches it (tools/release/macos/build-host-tools.sh fetches rcodesign)")
endif()

if (NOT r EQUAL 0)
    message(FATAL_ERROR "signing ${EXE} failed")
endif()
