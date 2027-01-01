#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <deque>
#include <map>
#include <string>
#include <utility>
#include <vector>

namespace rs64::ls {

struct SessionHeader {
    uint32_t seed = 1;
    uint32_t level = 0;
    uint32_t craft = 0;
    uint32_t difficulty = 0;
    uint32_t flags0 = 0;
    uint32_t controller = 0;
    uint32_t expansion = 0;
    uint32_t cheats0 = 0;
    uint32_t cheats1 = 0;
    uint32_t naboo = 0;
    uint32_t secondary = 0;
    uint32_t cruise_bits = 0;

    // Widescreen and DRAW DISTANCE (percent) at record time: both change the object culls. draw_pct 0 = not recorded (older files).
    uint32_t widescreen = 0;
    uint32_t draw_pct = 0;

    // Mission logic rate at record time (rs64_logic_hz). 0 = 30 (older files). Above 30 each frame line carries its real dt.
    uint32_t hz = 0;

    // 1: recorded with the gameplay widenings of normal play (unit active range, widescreen view tests); 0 = stock (older files).
    uint32_t live = 0;

    // 1: Skip Any Cutscene was on, so the recorded A, B and START presses skipped scenes; 0 = off (older files).
    uint32_t skip_any = 0;

    // The SELECT GAME pilot slot (0x80130B44), part of the settings hash; 0 in files that predate it, the slot replays use.
    uint32_t slot = 0;

    // gMissionState 0x80130B10..0x80130B3F before initMission: rank and per-level progress carried from the pilot.
    std::array<uint8_t, 0x30> pilot = {};
    std::string build;

    // The mod ship (ships.json id) flown as craft, empty for a stock craft: replays show its model.
    std::string ship;

    // The enabled gameplay mods as "id@version,..." or "none"; empty in older files.
    std::string mods;

    // 1: one side of a co-op mission, with the mod's event lines; 0 = solo, or a co-op recording of the pad only (older files).
    uint32_t coop = 0;
};

// What the player's screen and renderer feed the view tests: which objects draw changes how many display-list chunks are free, and effects spawn only while enough are.
struct ViewTests {
    // rs64_cull_widen, rs64_shadow_cull_margin and rs64_shadow_keep_dist.
    float widen = 1.0f;
    float shadow_margin = 1.0f;
    float shadow_keep = 0.0f;

    // The sun the renderer published for shadow casters (all 0 = none yet) and the tangent of its lowest allowed elevation.
    float sun[3] = {};
    float sun_min_tan = 0.0f;

    bool operator==(const ViewTests& o) const
    {
        return widen == o.widen && shadow_margin == o.shadow_margin && shadow_keep == o.shadow_keep && sun[0] == o.sun[0] && sun[1] == o.sun[1] && sun[2] == o.sun[2] && sun_min_tan == o.sun_min_tan;
    }
};

// Per frame, in file order: frame 0 holds the mission load's values first.
using ViewEvents = std::map<uint32_t, std::vector<ViewTests>>;

// "<kind> <frame> <bytes, hex>": what the co-op mod adds (rs64/recorder.h): C its state at mission start, N a message received, O one sent, T the frame's clock, L the link lost or closed.
struct ModEvent {
    uint32_t frame = 0;
    std::vector<uint8_t> data;
};

// By kind, in file order.
using ModEvents = std::map<char, std::vector<ModEvent>>;

std::string format_mod_event(char kind, uint32_t frame, const uint8_t* data, size_t size);
bool parse_mod_event(const char* line, char* kind, uint32_t* frame, std::vector<uint8_t>* data);

// "V <frame> <7 floats as bits, hex>": the view tests' inputs from that frame on, written when they change.
std::string format_view_event(uint32_t frame, const ViewTests& v);
bool parse_view_event(const char* line, uint32_t* frame, ViewTests* out);

std::string format_header(const SessionHeader& h);
bool parse_header(const std::string& text, SessionHeader* out);

// Session settings as the game holds them at the initMission hook (level from gGameSettings, which initMission copies to 0x80130B70 later).
SessionHeader read_session(const uint8_t* rdram, uint32_t seed);
// Writes everything read_session captures except level and craft, which the menus or nav sequencer set.
void apply_session(uint8_t* rdram, const SessionHeader& h);

struct FrameInput {
    uint32_t frame = 0;
    uint8_t pad[6] = {};
    uint8_t throttle = 0xFF;

    // The AT-ST head aim (CHICKEN) in 1/127 steps of the -1..1 range; written only while something aims the head.
    bool head = false;
    int8_t head_x = 0;
    int8_t head_y = 0;

    // The frame's game-time step in a high-rate recording (written as " t<float bits hex>"); 0 = the fixed 1/hz step.
    float dt = 0.0f;
};

std::string format_frame(const FrameInput& f);
bool parse_frame(const char* line, FrameInput* out);

// "<kind> <frame> <0|1>": a game thread's answer the sim branches on. S: song still playing (tickSongFadeTimer), P: speech idle (the mission-end responders),
// R: a rumble still running (isRumbleSlotActive, a weaker rumble waits for it).
std::string format_song_event(uint32_t frame, bool active, char kind = 'S');
// Without kind, only "S" lines parse.
bool parse_song_event(const char* line, uint32_t* frame, bool* active, char* kind = nullptr);

// ROGUESQ_LS_SEED text (decimal or 0x hex) to a seed; 0 for null, junk or zero (the caller keeps its default).
uint32_t parse_seed(const char* s);
uint8_t quantize_throttle(float p);
float dequantize_throttle(uint8_t q);

constexpr size_t kRdramSize = 0x800000;

// Game data a mod moved to host RAM (the multiplayer mod's per-player neighbour ranges): original addresses, end-exclusive. Empty unless a mod registers ranges (host API add_moved_range).
struct MovedRange { uint32_t lo; uint32_t hi; uint32_t delta = 0; };
void set_moved_ranges(const std::vector<MovedRange>& ranges);
const std::vector<MovedRange>& moved_ranges();
constexpr size_t kRdramSpan = 0x01000000;
constexpr uint8_t kRelocPoison = 0xA5;

uint32_t relocated(uint32_t kseg0);
void poison_moved(uint8_t* rdram);
uint32_t first_unpoisoned(const uint8_t* rdram);

// Whether a frame gets a hash line: about 30 a second, so the log does not grow with the logic rate (hz, 0 = 30).
bool hash_due(uint32_t frame, uint32_t hz);

uint64_t fnv1a(const uint8_t* data, size_t n, uint64_t h = 0xcbf29ce484222325ull);

struct FrameHash {
    uint64_t combined = 0;
    std::vector<uint64_t> parts;
};

// A frame-hash part a mod adds (host API add_hash_part), appended after the base parts in registration order.
struct HashPart {
    std::string name;
    uint64_t (*fn)(const uint8_t* rdram, void* user);
    void* user;
};

std::vector<std::string> hash_part_names(const std::vector<HashPart>& extra = {});
FrameHash hash_frame(const uint8_t* rdram, const std::vector<HashPart>& extra = {});
std::string format_hash_legend(const std::vector<HashPart>& extra = {});

// Lobby mission select, mirroring another player's screen: the next button edge for this screen (cursor, state: 2 browse, 3 briefing) given theirs and whether they picked.
enum { kFollowNone = 0, kFollowLeft = 1, kFollowRight = 2, kFollowConfirm = 3, kFollowBack = 4 };
int follow_step(int cursor, int state, int target, int target_state, bool picked);
// A cutscene timeline that stopped running (was: gate below its end frame) well before its end was skipped, by whatever button.
bool cutscene_skipped(bool was_running, uint32_t gate, uint32_t end_frame, bool running);
std::string format_hash_line(uint32_t frame, const FrameHash& h);

// One line per byte region ("<name> <hex>"), for diffing two runs at a divergent frame.
std::string dump_regions(const uint8_t* rdram);

// The file for mission attempt n of one recording session: the path itself for 1, else "<stem>_try<n>.rec".
std::string attempt_path(const std::string& path, int n);

// A recording: its header, frames, song events and (when asked for) speech-idle, view, co-op mod and rumble events. False, with a log line, when the file can't be read or its header is bad.
bool load_replay(const char* path, SessionHeader* h, std::vector<FrameInput>* frames, std::map<uint32_t, std::vector<uint8_t>>* song, std::map<uint32_t, std::vector<uint8_t>>* speech = nullptr, ViewEvents* views = nullptr, ModEvents* mod = nullptr, std::map<uint32_t, std::vector<uint8_t>>* rumble = nullptr);
// An attract demo is playing (gGameSettings flags 0x80130B50 & 0x60).
bool demo_active(const uint8_t* rdram);

// A ROGUESQ_PAUSE_AT target: hold once `clock` reaches `frame`.
struct PauseTarget { std::string clock; uint32_t frame = 0; bool done = false; };

// "clock[:frame],..." (spaces around commas ignored, no frame = 0).
inline std::vector<PauseTarget> parse_pause_targets(const std::string& spec)
{

    std::vector<PauseTarget> out;

    for (size_t at = 0; at <= spec.size();)
    {
        size_t end = spec.find(',', at);

        if (end == std::string::npos) end = spec.size();

        std::string item = spec.substr(at, end - at);

        item.erase(0, item.find_first_not_of(' '));
        item.erase(item.find_last_not_of(' ') + 1);

        const size_t colon = item.rfind(':');

        if (!item.empty()) out.push_back({ item.substr(0, colon), colon == std::string::npos ? 0u : (uint32_t)std::strtoul(item.c_str() + colon + 1, nullptr, 10) });

        at = end + 1;
    }

    return out;
}

// A target names its clock or, at a dot, any of its sub-states (menu covers menu.options).
// "ls" is the in-game clock's old name.
inline bool pause_clock_matches(const std::string& target, const std::string& clock)
{

    if (target == "ls") return clock == "ingame";

    return clock == target || (clock.size() > target.size() && clock.compare(0, target.size(), target) == 0 && clock[target.size()] == '.');
}

}
