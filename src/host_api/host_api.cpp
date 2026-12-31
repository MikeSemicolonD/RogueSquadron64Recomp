#include "host_api/host_api.h"
#include "game/mod_content/terrain_edit.h"
#include <cstdio>
#include <iterator>
#include <map>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace rs64::host {
namespace {
struct Hook { rs64_hook_fn fn; void* user; };
struct Text { rs64_text_fn fn; void* user; };
struct Filter { rs64_input_fn fn; void* user; };
std::vector<Hook> g_hooks[RS64_HOOK_COUNT];
std::map<std::string, Text> g_text;
std::vector<Filter> g_filters;
std::map<std::string, int> g_flags;
std::mutex g_flags_mu;
Services g_services;
bool g_sealed = false;
constexpr uint32_t kMaxHooks = sizeof(g_hooks) / sizeof(g_hooks[0]);

void log_line(const char* s) {

    if (g_services.log) g_services.log(s);
    else fprintf(stderr, "%s\n", s);
}
struct Action { rs64_action_fn fn; void* user; };
struct Condition { rs64_condition_fn fn; void* user; };
struct Key { rs64_key_fn fn; void* user; };
struct Quit { rs64_event_fn fn; void* user; };
struct RuleAction { rs64_rule_action_fn fn; void* user; };
struct RuleCondition { rs64_rule_condition_fn fn; void* user; };
std::map<std::string, Action> g_actions;
std::map<std::string, RuleAction> g_rule_actions;
std::map<std::string, RuleCondition> g_rule_conditions;
std::vector<std::pair<std::string, std::string>> g_rule_events;
std::mutex g_rule_events_mu;
std::map<std::string, Condition> g_conditions;
std::vector<Key> g_keys;
std::vector<Quit> g_quits;
std::map<std::string, const void*> g_services_by_name;

// Frame-hash parts a mod adds, each counted while its flag is set.
struct HashPartReg {
    std::string name;
    std::string gate_flag;
    rs64_hash_fn fn;
    void* user;
};

std::vector<HashPartReg> g_hash_parts;

// Host-RAM ranges (addr, size) a mod's records live in, besides the game's 8 MB, for checks such as the NPC health guard.
std::vector<std::pair<uint32_t, uint32_t>> g_valid_ram;
std::vector<rs64::ls::MovedRange> g_moved;

bool refuse_sealed(const char* what)
{

    if (!g_sealed)
    {
        return false;
    }

    log_line((std::string("[host] ") + what + " rejected: registry is sealed").c_str());

    return true;
}
uint32_t skips_fwd() { return g_services.cutscene_skips ? g_services.cutscene_skips() : 0u; }
void yield_fwd(uint8_t* r, void* c) {

    if (g_services.yield) {
        g_services.yield(r, c);
    }
}
void quit_fwd() {

    if (g_services.request_quit) {
        g_services.request_quit();
    }
}
void text_fwd(int on) {

    if (g_services.text_input) {
        g_services.text_input(on);
    }
}
int kb_fwd() { return g_services.screen_keyboard_shown ? g_services.screen_keyboard_shown() : -1; }
int held_fwd() { return g_services.any_key_held ? g_services.any_key_held() : 0; }
const char* base_fwd() { return g_services.base_path ? g_services.base_path() : ""; }
void clip_fwd(const char* s) { if (g_services.set_clipboard && s) g_services.set_clipboard(s); }
float frame_fwd() { return g_services.frame_seconds ? g_services.frame_seconds() : 1.0f / 30.0f; }
uint32_t call_fwd(uint8_t* r, void* c, uint32_t v, const uint32_t* a, uint32_t n, const uint32_t* st, uint32_t ns, float f12, float f14, float* f0)
{
    return g_services.call ? g_services.call(r, c, v, a, n, st, ns, f12, f14, f0) : 0u;
}
uint32_t alloc_fwd(uint8_t* r, uint32_t n) { return g_services.alloc ? g_services.alloc(r, n) : 0u; }
const char* state_fwd() { return g_services.state_id ? g_services.state_id() : "unknown"; }
int cut_fwd() { return g_services.in_cutscene ? g_services.in_cutscene() : 0; }
uint32_t reloc_fwd(uint32_t a) { return g_services.relocated ? g_services.relocated(a) : a; }
uint32_t object_fwd(uint8_t* r, void* c, const char* n) { return g_services.object_by_name && r && c && n ? g_services.object_by_name(r, c, n) : 0u; }
float health_fwd(uint8_t* r, void* c, const char* n) { return g_services.object_health && r && c && n ? g_services.object_health(r, c, n) : -1.0f; }
int destroy_fwd(uint8_t* r, void* c, const char* n) { return g_services.destroy_object && r && c && n ? g_services.destroy_object(r, c, n) : -1; }
int line_fwd(uint8_t* r, void* c, const char* l) { return g_services.run_rule_line && r && c && l ? g_services.run_rule_line(r, c, l) : -2; }
int32_t var_get_fwd(const char* n) { return g_services.rule_var_get && n ? g_services.rule_var_get(n) : 0; }
void var_set_fwd(const char* n, int32_t v) { if (g_services.rule_var_set && n) g_services.rule_var_set(n, v); }
float mission_fwd() { return g_services.mission_seconds ? g_services.mission_seconds() : 0.0f; }
int cfg_num_fwd(const char* m, const char* o, double* out) { return g_services.config_number && m && o && out ? g_services.config_number(m, o, out) : 0; }
const char* cfg_str_fwd(const char* m, const char* o) { return g_services.config_string && m && o ? g_services.config_string(m, o) : ""; }
int key_fwd(const char* k) { return g_services.key_down && k ? g_services.key_down(k) : 0; }
const char* data_dir_fwd(const char* m) { return g_services.mod_data_dir && m ? g_services.mod_data_dir(m) : ""; }
int slot_fwd() { return g_services.save_slot ? g_services.save_slot() : -1; }
int light_fwd(const char* n, const char* j) { return !n ? -1 : (g_services.light_set ? g_services.light_set(n, j) : 0); }
int spawn_fwd(uint8_t* r, void* c, const char* t, const char* n, const float* p) { return g_services.spawn_unit && r && c && t && p ? g_services.spawn_unit(r, c, t, n, p) : (t && p ? -2 : -1); }
void view_fwd(float yaw, float pitch, const float* o) { if (g_services.camera_view) g_services.camera_view(yaw, pitch, o ? o[0] : 0.0f, o ? o[1] : 0.0f, o ? o[2] : 0.0f); }
int banner_fwd(const char* t, const char* p, float s) { return !t || !*t || !(s > 0) ? -1 : (g_services.banner ? g_services.banner(t, p, s) : 0); }
const char* mods_fwd() { return g_services.gameplay_mods ? g_services.gameplay_mods() : ""; }
int hud_text_fwd(uint8_t* r, void* c, const char* id, const char* t, float x, float y, int align, float size, uint32_t rgb, int spacing, int font)
{
    return !r || !c || !id || !t ? -1 : (g_services.hud_text ? g_services.hud_text(r, c, id, t, x, y, align, size, rgb, spacing, font) : -2);
}
int hud_box_fwd(uint8_t* r, const char* id, float x, float y, float w, float h, uint32_t rgb, int alpha)
{
    return !r || !id ? -1 : (g_services.hud_box ? g_services.hud_box(r, id, x, y, w, h, rgb, alpha) : -2);
}
int hud_screen_fwd(uint8_t* r, const float* p, float* out) { return g_services.hud_world_to_screen && r && p && out ? g_services.hud_world_to_screen(r, p, out) : 0; }
int hud_dot_fwd(uint8_t* r, const float* p) { return g_services.hud_radar_dot && r && p ? g_services.hud_radar_dot(r, p) : -2; }
int medal_fwd(uint8_t* r, int tier, uint32_t* out) { return g_services.medal_goal && r && out && tier >= 1 && tier <= 3 ? g_services.medal_goal(r, tier, out) : 0; }
}

int add_hook(uint32_t hook, rs64_hook_fn fn, void* user) {

    if (hook == RS64_HOOK_NONE || hook >= kMaxHooks || !fn) {
        if (hook == RS64_HOOK_NONE || hook >= kMaxHooks)
        {
            log_line((std::string("[host] add_hook rejected: invalid hook id ") + std::to_string(hook)).c_str());
        }

        return -1;
    }

    if (g_sealed) {
        log_line("[host] add_hook rejected: registry is sealed");

        return -1;
    }

    g_hooks[hook].push_back({fn, user});

    return 0;
}

bool hooked(uint32_t hook) { return hook < kMaxHooks && !g_hooks[hook].empty(); }

int dispatch(uint32_t hook, uint8_t* rdram, void* ctx) {

    if (hook >= kMaxHooks) return RS64_HOOK_CONTINUE;

    const auto& hooks = g_hooks[hook];
    const size_t count = hooks.size();

    for (size_t i = 0; i < count; ++i)
    {
        if (hooks[i].fn(hook, rdram, ctx, hooks[i].user) == RS64_HOOK_RETURN) return RS64_HOOK_RETURN;
    }

    return RS64_HOOK_CONTINUE;
}

int add_text_source(const char* name, rs64_text_fn fn, void* user) {

    if (!name || !fn) return -1;

    if (g_sealed) {
        log_line("[host] add_text_source rejected: registry is sealed");

        return -1;
    }

    if (!g_text.emplace(name, Text{fn, user}).second)
    {
        log_line((std::string("[host] text source registered twice, keeping the first: ") + name).c_str());

        return -1;
    }

    return 0;
}

const char* text_source(const char* name) {

    auto it = g_text.find(name ? name : "");

    return it == g_text.end() ? nullptr : it->second.fn(it->second.user);
}

int add_input_filter(rs64_input_fn fn, void* user) {

    if (!fn) return -1;

    if (g_sealed) {
        log_line("[host] add_input_filter rejected: registry is sealed");

        return -1;
    }

    g_filters.push_back({fn, user});

    return 0;
}

void run_input_filters(int port, uint16_t* buttons, float* x, float* y) {

    const auto& filters = g_filters;
    const size_t count = filters.size();

    for (size_t i = 0; i < count; ++i) {
        filters[i].fn(port, buttons, x, y, filters[i].user);
    }
}

int add_action(const char* name, rs64_action_fn fn, void* user) {

    if (!name || !fn || refuse_sealed("add_action")) {
        return -1;
    }

    if (!g_actions.emplace(name, Action{fn, user}).second)
    {
        log_line((std::string("[host] action registered twice, keeping the first: ") + name).c_str());

        return -1;
    }

    return 0;
}

bool run_action(const char* name) {

    auto it = g_actions.find(name ? name : "");

    if (it == g_actions.end())
    {
        return false;
    }

    it->second.fn(it->second.user);

    return true;
}

int add_condition(const char* name, rs64_condition_fn fn, void* user) {

    if (!name || !fn || refuse_sealed("add_condition")) {
        return -1;
    }

    if (!g_conditions.emplace(name, Condition{fn, user}).second)
    {
        log_line((std::string("[host] condition registered twice, keeping the first: ") + name).c_str());

        return -1;
    }

    return 0;
}

// -1 = no such condition, else 0 / 1.
int condition(const char* name) {

    auto it = g_conditions.find(name ? name : "");

    if (it == g_conditions.end())
    {
        return -1;
    }

    return it->second.fn(it->second.user) != 0 ? 1 : 0;
}

int add_key_handler(rs64_key_fn fn, void* user) {

    if (!fn || refuse_sealed("add_key_handler")) {
        return -1;
    }

    g_keys.push_back({fn, user});

    return 0;
}

int run_key_handlers(const char* utf8, int key) {

    const size_t count = g_keys.size();

    for (size_t i = 0; i < count; ++i) {
        if (g_keys[i].fn(utf8, key, g_keys[i].user))
        {
            return 1;
        }
    }

    return 0;
}

int add_quit_handler(rs64_event_fn fn, void* user) {

    if (!fn || refuse_sealed("add_quit_handler")) {
        return -1;
    }

    g_quits.push_back({fn, user});

    return 0;
}

int add_service(const char* name, const void* table) {

    if (!name || !table || refuse_sealed("add_service")) {
        return -1;
    }

    if (!g_services_by_name.emplace(name, table).second)
    {
        log_line((std::string("[host] service registered twice, keeping the first: ") + name).c_str());

        return -1;
    }

    return 0;
}

// Read-only after the registry seals, so lookups need no lock.
const void* get_service(const char* name) {

    auto it = g_services_by_name.find(name ? name : "");

    return it == g_services_by_name.end() ? nullptr : it->second;
}

int add_hash_part(const char* name, const char* gate_flag, rs64_hash_fn fn, void* user) {

    if (!name || !gate_flag || !fn || refuse_sealed("add_hash_part")) {
        return -1;
    }

    g_hash_parts.push_back({name, gate_flag, fn, user});

    return 0;
}

std::vector<rs64::ls::HashPart> hash_parts() {

    std::vector<rs64::ls::HashPart> out;

    for (const HashPartReg& p : g_hash_parts) {
        if (flag(p.gate_flag.c_str())) out.push_back({p.name, p.fn, p.user});
    }

    return out;
}

int add_valid_ram(uint32_t addr, uint32_t size) {

    if (size == 0 || refuse_sealed("add_valid_ram")) {
        return -1;
    }

    g_valid_ram.push_back({addr, size});

    return 0;
}

int add_moved_range(uint32_t lo, uint32_t hi, uint32_t delta) {

    if (lo >= hi || delta == 0 || refuse_sealed("add_moved_range")) {
        return -1;
    }

    for (const rs64::ls::MovedRange& r : g_moved) {
        if (lo < r.hi && r.lo < hi)
        {
            log_line("[host] add_moved_range rejected: overlaps a range already registered");

            return -1;
        }
    }

    g_moved.push_back({lo, hi, delta});

    return 0;
}

const std::vector<rs64::ls::MovedRange>& moved_ranges() { return g_moved; }

int add_rule_action(const char* name, rs64_rule_action_fn fn, void* user) {

    if (!name || !fn || refuse_sealed("add_rule_action")) {
        return -1;
    }

    if (!g_rule_actions.emplace(name, RuleAction{fn, user}).second)
    {
        log_line((std::string("[host] rule action registered twice, keeping the first: ") + name).c_str());

        return -1;
    }

    return 0;
}

bool run_rule_action(const char* name, uint8_t* rdram, void* ctx, const char* const* keys, const char* const* values, int count) {

    auto it = g_rule_actions.find(name ? name : "");

    if (it == g_rule_actions.end())
    {
        return false;
    }

    it->second.fn(rdram, ctx, keys, values, count, it->second.user);

    return true;
}

int add_rule_condition(const char* name, rs64_rule_condition_fn fn, void* user) {

    if (!name || !fn || refuse_sealed("add_rule_condition")) {
        return -1;
    }

    if (!g_rule_conditions.emplace(name, RuleCondition{fn, user}).second)
    {
        log_line((std::string("[host] rule condition registered twice, keeping the first: ") + name).c_str());

        return -1;
    }

    return 0;
}

bool has_rule_condition(const char* name) { return g_rule_conditions.count(name ? name : "") != 0; }

double rule_condition(const char* name, uint8_t* rdram, void* ctx, const char* arg) {

    auto it = g_rule_conditions.find(name ? name : "");

    return it == g_rule_conditions.end() ? 0.0 : it->second.fn(rdram, ctx, arg ? arg : "", it->second.user);
}

int fire_rule_event(const char* name, const char* object) {

    if (!name)
    {
        return -1;
    }

    std::lock_guard<std::mutex> lk(g_rule_events_mu);
    g_rule_events.emplace_back(name, object ? object : "");

    return 0;
}

int terrain_get_cell(uint8_t* rdram, uint32_t col, uint32_t row, int8_t heights[25], uint16_t* tex) {

    return (rdram && heights) ? rs64::terrain::get_cell(rdram, col, row, heights, tex) : rs64::terrain::NoMap;
}

int terrain_set_cell(uint8_t* rdram, uint32_t col, uint32_t row, const int8_t heights[25], int tex) {

    return (rdram && heights) ? rs64::terrain::set_cell(rdram, col, row, heights, tex) : rs64::terrain::NoMap;
}

std::vector<std::pair<std::string, std::string>> take_rule_events() {

    std::lock_guard<std::mutex> lk(g_rule_events_mu);

    return std::exchange(g_rule_events, {});
}

bool ram_ok(uint32_t addr) {

    if (addr >= 0x80000000u && addr < 0x80800000u)
    {
        return true;
    }

    for (const auto& r : g_valid_ram) {
        if (addr >= r.first && addr - r.first < r.second) return true;
    }

    return false;
}

void run_quit_handlers() {

    const size_t count = g_quits.size();

    for (size_t i = 0; i < count; ++i) {
        g_quits[i].fn(g_quits[i].user);
    }
}

void set_flag(const char* name, int value) {

    std::lock_guard<std::mutex> lk(g_flags_mu);
    g_flags[name ? name : ""] = value;
}

int flag(const char* name) {

    std::lock_guard<std::mutex> lk(g_flags_mu);
    auto it = g_flags.find(name ? name : "");

    return it == g_flags.end() ? 0 : it->second;
}

void reset_for_tests() {

    for (auto& v : g_hooks) v.clear();

    g_text.clear();
    g_filters.clear();
    g_actions.clear();
    g_rule_actions.clear();
    g_rule_conditions.clear();
    take_rule_events();
    g_conditions.clear();
    g_keys.clear();
    g_quits.clear();
    g_services_by_name.clear();
    g_hash_parts.clear();
    g_valid_ram.clear();
    g_moved.clear();
    g_services = Services{};
    g_sealed = false;
    std::lock_guard<std::mutex> lk(g_flags_mu);
    g_flags.clear();
}

const char* hook_name(uint32_t hook)
{

    static const char* const names[] = {
        "RS64_HOOK_NONE", "RS64_HOOK_MENU_INPUT", "RS64_HOOK_MENU_PILOT_CHOSEN", "RS64_HOOK_MENU_FRAME",
        "RS64_HOOK_MISSION_INIT", "RS64_HOOK_MISSION_FRAME_DT", "RS64_HOOK_MISSION_FRAME_PADS", "RS64_HOOK_SONG_ACTIVE",
        "RS64_HOOK_SPEECH_RESPONSE_2", "RS64_HOOK_SPEECH_RESPONSE_1", "RS64_HOOK_MISSION_FRAME_NPCS", "RS64_HOOK_MISSION_END",
        "RS64_HOOK_TRANSITION_REQUEST", "RS64_HOOK_FREEZE_CHECK_A", "RS64_HOOK_FREEZE_CHECK_B", "RS64_HOOK_CUTSCENE_FREEZE_CHECK",
        "RS64_HOOK_OBJECTIVE_COUNT", "RS64_HOOK_RESULT_FAIL", "RS64_HOOK_RESULT_SUCCESS", "RS64_HOOK_WINGMAN_TICK",
        "RS64_HOOK_NPC_ACTIVATION", "RS64_HOOK_GRID_STREAM", "RS64_HOOK_MISSION_SELECT_INIT", "RS64_HOOK_MISSION_CONFIRMED",
        "RS64_HOOK_MISSION_SELECT_FONTS", "RS64_HOOK_MISSION_SELECT_TICK", "RS64_HOOK_CRAFT_SELECT_INIT", "RS64_HOOK_CRAFT_SELECT_TICK",
        "RS64_HOOK_CRAFT_ASSETS", "RS64_HOOK_HUD_FONTS", "RS64_HOOK_HUD_DRAW", "RS64_HOOK_RADAR",
        "RS64_HOOK_MENU_PAD", "RS64_HOOK_MAIN_MENU", "RS64_HOOK_POWERUP_TOUCH", "RS64_HOOK_POWERUP_COLLECT",
        "RS64_HOOK_TRIGGER_EFFECT", "RS64_HOOK_WALKER_TRIPPED", "RS64_HOOK_ATST_TICK", "RS64_HOOK_DEBRIEF_PAD",
        "RS64_HOOK_FRONT_END", "RS64_HOOK_WINGMAN_DRAW", "RS64_HOOK_NPC_HIT", "RS64_HOOK_SPEECH_CLIP",
        "RS64_HOOK_FRAME", "RS64_HOOK_STATE_CHANGED", "RS64_HOOK_CUTSCENE", "RS64_HOOK_UNIT_DESTROYED",
        "RS64_HOOK_AREA_CROSSED", "RS64_HOOK_PATH_POINT", "RS64_HOOK_OBJECTIVE_STATE", "RS64_HOOK_MISSION_READY",
        "RS64_HOOK_SONG_START", "RS64_HOOK_SOUND_3D", "RS64_HOOK_PLAYER_DAMAGE", "RS64_HOOK_PLAYER_FIRE",
        "RS64_HOOK_CAMERA", "RS64_HOOK_NPC_ATST_TICK", "RS64_HOOK_ATST_FIRE", "RS64_HOOK_DAT_SPAWN",
        "RS64_HOOK_MISSION_FRAME_CAMERA", "RS64_HOOK_LOGIC_FRAME",
    };

    static_assert(sizeof(names) / sizeof(names[0]) == RS64_HOOK_COUNT, "hook_name table must list every hook id");

    return hook < RS64_HOOK_COUNT ? names[hook] : "RS64_HOOK_UNKNOWN";
}

void bind_services(const Services& s) { g_services = s; }

void seal() { g_sealed = true; }

Mark mark() {

    Mark m;

    for (const auto& h : g_hooks) m.hooks.push_back(h.size());

    m.filters = g_filters.size();

    for (const auto& t : g_text) m.text.insert(t.first);
    for (const auto& a : g_actions) m.actions.insert(a.first);
    for (const auto& a : g_rule_actions) m.rule_actions.insert(a.first);
    for (const auto& c : g_rule_conditions) m.rule_conditions.insert(c.first);
    for (const auto& c : g_conditions) m.conditions.insert(c.first);

    m.keys = g_keys.size();
    m.quits = g_quits.size();

    for (const auto& s : g_services_by_name) m.services.insert(s.first);

    m.hash_parts = g_hash_parts.size();
    m.valid_ram = g_valid_ram.size();
    m.moved = g_moved.size();

    return m;
}

void rollback(const Mark& m)
{

    for (size_t i = 0; i < m.hooks.size() && i < kMaxHooks; ++i) g_hooks[i].resize(m.hooks[i]);

    g_filters.resize(m.filters);

    for (auto it = g_text.begin(); it != g_text.end();) {
        it = m.text.count(it->first) ? std::next(it) : g_text.erase(it);
    }

    for (auto it = g_actions.begin(); it != g_actions.end();)
    {
        it = m.actions.count(it->first) ? std::next(it) : g_actions.erase(it);
    }

    for (auto it = g_rule_actions.begin(); it != g_rule_actions.end();)
    {
        it = m.rule_actions.count(it->first) ? std::next(it) : g_rule_actions.erase(it);
    }

    for (auto it = g_rule_conditions.begin(); it != g_rule_conditions.end();)
    {
        it = m.rule_conditions.count(it->first) ? std::next(it) : g_rule_conditions.erase(it);
    }

    for (auto it = g_conditions.begin(); it != g_conditions.end();)
    {
        it = m.conditions.count(it->first) ? std::next(it) : g_conditions.erase(it);
    }

    g_keys.resize(m.keys);
    g_quits.resize(m.quits);

    for (auto it = g_services_by_name.begin(); it != g_services_by_name.end();)
    {
        it = m.services.count(it->first) ? std::next(it) : g_services_by_name.erase(it);
    }

    g_hash_parts.resize(m.hash_parts);
    g_valid_ram.resize(m.valid_ram);
    g_moved.resize(m.moved);
}

uint32_t init_version() { return RS64_HOST_API_VERSION; }

// r3 = the API version the mod was built against (0 = not set, treated as 1).
bool accept_mod_init(uint32_t r2, uint32_t r3_built_version) {

    const uint32_t built = r3_built_version == 0 ? 1u : r3_built_version;

    return r2 == 0 && built <= RS64_HOST_API_VERSION;
}

const rs64_host_api* api() {

    static const rs64_host_api table = {
        RS64_HOST_API_VERSION, (uint32_t)sizeof(rs64_host_api), log_line, add_hook, add_text_source, add_input_filter,
        set_flag, flag, call_fwd, alloc_fwd, state_fwd, cut_fwd,
        add_action, add_condition, add_key_handler, add_quit_handler, skips_fwd, yield_fwd, quit_fwd, text_fwd, kb_fwd, held_fwd, base_fwd,
        add_service, get_service,
        add_hash_part, add_valid_ram,
        add_moved_range,
        add_rule_action, fire_rule_event,
        terrain_get_cell, terrain_set_cell,
        clip_fwd, frame_fwd,
        reloc_fwd, object_fwd, health_fwd, destroy_fwd, line_fwd, var_get_fwd, var_set_fwd, add_rule_condition, mission_fwd, cfg_num_fwd, cfg_str_fwd,
        key_fwd, data_dir_fwd, slot_fwd,
        light_fwd, spawn_fwd, view_fwd,
        banner_fwd,
        mods_fwd,
        hud_text_fwd, hud_box_fwd, hud_screen_fwd, hud_dot_fwd, medal_fwd,
    };

    return &table;
}
}
