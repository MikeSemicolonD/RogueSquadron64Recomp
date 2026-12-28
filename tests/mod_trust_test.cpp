// Which native mod libraries may load, and that the shipped list CMake writes is one the game reads.
#include "game/mod_content/mod_trust.h"
#include "util/sha256.h"
#include "check.h"
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>

namespace fs = std::filesystem;

namespace {

fs::path s_dir;

fs::path write(const std::string& name, const std::string& text)
{

    const fs::path p = s_dir / name;

    fs::create_directories(p.parent_path());
    std::ofstream(p, std::ios::binary) << text;

    return p;
}

std::string hash(const std::string& s) {
    return rs64::sha256_hex(std::vector<char>(s.begin(), s.end()));
}

void test_sha256_vectors()
{
    CHECK(hash("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    CHECK(hash("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    CHECK(hash("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    CHECK(hash(std::string(1000000, 'a')) == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
}

void test_unknown_library_needs_approval()
{

    const fs::path shipped = write("shipped.txt", hash("ours") + " ours.dll\r\n");
    const fs::path approved = s_dir / "approved.txt";
    const fs::path ours = write("ours.dll", "ours");
    const fs::path theirs = write("theirs.dll", "theirs");

    rs64::mod_trust::init(shipped, approved);

    CHECK(rs64::mod_trust::allowed(ours));
    CHECK(!rs64::mod_trust::allowed(theirs));
    CHECK(!rs64::mod_trust::all_allowed({ ours, theirs }));
    CHECK(!rs64::mod_trust::allowed(s_dir / "missing.dll"));

    CHECK(rs64::mod_trust::approve({ ours, theirs }));
    CHECK(rs64::mod_trust::all_allowed({ ours, theirs }));

    // Remembered on the next start, and asked about again once the file changes, whatever its name.
    rs64::mod_trust::init(shipped, approved);

    CHECK(rs64::mod_trust::allowed(theirs));

    write("theirs.dll", "changed");
    write("ours.dll", "changed too");

    CHECK(!rs64::mod_trust::allowed(theirs));
    CHECK(!rs64::mod_trust::allowed(ours));
}

void test_no_lists_allow_nothing()
{

    rs64::mod_trust::init(s_dir / "none.txt", s_dir / "none2.txt");

    CHECK(!rs64::mod_trust::allowed(write("a.dll", "a")));
    CHECK(rs64::mod_trust::all_allowed({}));
}

void test_cmake_list(const std::string& cmake, const std::string& script)
{

    const fs::path ours = write("mods/multiplayer-native/multiplayer_native.dll", "co-op");
    const fs::path theirs = write("mods/someone-elses/mod.dll", "not ours");
    const fs::path list = s_dir / "list.txt";
    std::string command = "\"" + cmake + "\" -DMODS=\"" + (s_dir / "mods").generic_string() + "\" -DOUT=\"" + list.generic_string() + "\" -P \"" + script + "\"";

#if defined(_WIN32)
    command = "\"" + command + "\"";
#endif

    CHECK(std::system(command.c_str()) == 0);

    rs64::mod_trust::init(list, s_dir / "none.txt");

    CHECK(rs64::mod_trust::allowed(ours));
    CHECK(!rs64::mod_trust::allowed(theirs));
}

}

int main(int argc, char** argv)
{

    s_dir = fs::temp_directory_path() / "rs64_mod_trust_test";
    fs::remove_all(s_dir);

    test_sha256_vectors();
    test_unknown_library_needs_approval();
    test_no_lists_allow_nothing();

    if (argc == 3) test_cmake_list(argv[1], argv[2]);

    fs::remove_all(s_dir);
    std::printf("mod_trust_test OK\n");

    return 0;
}
