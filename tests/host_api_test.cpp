#include "host_api/host_api.h"
#include "check.h"
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <map>
#include <regex>
#include <set>
#include <sstream>
#include <string>
#include <vector>

using namespace rs64::host;

// Frozen v1 table: fields are only appended, so these offsets must never change.
struct rs64_host_api_v1 {
    uint32_t version;
    uint32_t size;
    void (*log)(const char* line);
    int (*add_hook)(uint32_t hook, rs64_hook_fn fn, void* user);
    int (*add_text_source)(const char* name, rs64_text_fn fn, void* user);
    int (*add_input_filter)(rs64_input_fn fn, void* user);
    void (*set_flag)(const char* name, int value);
    int (*get_flag)(const char* name);
    uint32_t (*call)(uint8_t* rdram, void* ctx, uint32_t vram, const uint32_t* args, uint32_t nargs, const uint32_t* stack, uint32_t nstack, float f12, float f14, float* f0_out);
    uint32_t (*alloc)(uint8_t* rdram, uint32_t size);
    const char* (*state_id)(void);
    int (*in_cutscene)(void);
};
#define V1_SAME(f) static_assert(offsetof(rs64_host_api_v1, f) == offsetof(rs64_host_api, f), "v1 field moved: " #f)
V1_SAME(version);
V1_SAME(size);
V1_SAME(log);
V1_SAME(add_hook);
V1_SAME(add_text_source);
V1_SAME(add_input_filter);
V1_SAME(set_flag);
V1_SAME(get_flag);
V1_SAME(call);
V1_SAME(alloc);
V1_SAME(state_id);
V1_SAME(in_cutscene);
static_assert(offsetof(rs64_host_api, add_action) == sizeof(rs64_host_api_v1), "v2 fields must start right after the v1 table");
static_assert(offsetof(rs64_host_api, add_service) == offsetof(rs64_host_api, base_path) + sizeof(void*), "v3 fields must start right after the v2 table");
static_assert(offsetof(rs64_host_api, relocated) == offsetof(rs64_host_api, frame_seconds) + sizeof(void*), "v9 fields must start right after the v8 table");

static std::vector<int>* g_order;
static int h_a(uint32_t, uint8_t*, void*, void*) { g_order->push_back(1); return RS64_HOOK_CONTINUE; }
static int h_b(uint32_t, uint8_t*, void*, void*) { g_order->push_back(2); return RS64_HOOK_RETURN; }
static int h_c(uint32_t, uint8_t*, void*, void*) { g_order->push_back(3); return RS64_HOOK_CONTINUE; }

static void test_dispatch_order_and_return() {
    reset_for_tests();
    std::vector<int> order; g_order = &order;
    CHECK(dispatch(5, nullptr, nullptr) == RS64_HOOK_CONTINUE);
    add_hook(5, h_a, nullptr);
    add_hook(5, h_b, nullptr);
    add_hook(5, h_c, nullptr);
    CHECK(dispatch(5, nullptr, nullptr) == RS64_HOOK_RETURN);
    CHECK((order == std::vector<int>{1, 2}));
    CHECK(add_hook(0, h_a, nullptr) != 0 && add_hook(5, nullptr, nullptr) != 0);
}

static const char* t_one(void*) { return "ONE"; }
static const char* t_two(void*) { return "TWO"; }
static void test_text_source_first_wins() {
    reset_for_tests();
    CHECK(text_source("x") == nullptr);
    CHECK(add_text_source("x", t_one, nullptr) == 0);
    CHECK(add_text_source("x", t_two, nullptr) != 0);
    CHECK(std::strcmp(text_source("x"), "ONE") == 0);
}

static void f_start(int, uint16_t* b, float*, float*, void*) { *b |= 0x1000; }
static void f_a(int, uint16_t* b, float* x, float*, void*) { if (*b & 0x1000) *x = 0.5f; }
static void test_input_filters_chain() {
    reset_for_tests();
    uint16_t b = 0; float x = 0, y = 0;
    add_input_filter(f_start, nullptr);
    add_input_filter(f_a, nullptr);
    run_input_filters(0, &b, &x, &y);
    CHECK(b == 0x1000 && x == 0.5f);
}

static void test_flags() {
    reset_for_tests();
    CHECK(flag("hangar_launch") == 0);
    set_flag("hangar_launch", 1);
    CHECK(flag("hangar_launch") == 1);
}

static int g_act = 0;
static void a_set(void* u) { g_act = (int)(intptr_t)u; }
static void test_actions_first_wins() {
    reset_for_tests();
    g_act = 0;
    CHECK(!run_action("mp_x"));
    CHECK(add_action("mp_x", a_set, (void*)1) == 0);
    CHECK(add_action("mp_x", a_set, (void*)2) != 0);
    CHECK(run_action("mp_x") && g_act == 1);
    CHECK(add_action(nullptr, a_set, nullptr) != 0 && add_action("y", nullptr, nullptr) != 0);
}

static int c_yes(void*) { return 1; }
static int c_no(void*) { return 0; }
static void test_conditions() {
    reset_for_tests();
    CHECK(condition("mp_ready") == -1);
    CHECK(add_condition("mp_ready", c_yes, nullptr) == 0);
    CHECK(add_condition("mp_ready", c_no, nullptr) != 0);
    CHECK(condition("mp_ready") == 1);
    CHECK(add_condition("off", c_no, nullptr) == 0 && condition("off") == 0);
}

static std::string g_typed;
static int k_pass(const char*, int, void*) { return 0; }
static int k_take(const char* t, int key, void*) {
    g_typed += t ? std::string(t) : std::string(1, (char)key);
    return 1;
}
static int k_unreached(const char*, int, void*) {
    CHECK(false);
    return 1;
}
static void test_key_handlers_stop_at_first_taker() {
    reset_for_tests();
    g_typed.clear();
    CHECK(run_key_handlers("a", 0) == 0);
    add_key_handler(k_pass, nullptr);
    add_key_handler(k_take, nullptr);
    add_key_handler(k_unreached, nullptr);
    CHECK(run_key_handlers("1", 0) == 1 && run_key_handlers(nullptr, '\b') == 1);
    CHECK(g_typed == "1\b");
}

static std::vector<int>* g_quits;
static void q_push(void* u) { g_quits->push_back((int)(intptr_t)u); }
static void test_quit_handlers_in_order() {
    reset_for_tests();
    std::vector<int> q;
    g_quits = &q;
    add_quit_handler(q_push, (void*)1);
    add_quit_handler(q_push, (void*)2);
    run_quit_handlers();
    CHECK((q == std::vector<int>{1, 2}));
}

static void test_api_table() {
    reset_for_tests();
    const rs64_host_api* a = api();
    CHECK(a->version == RS64_HOST_API_VERSION && a->size == sizeof(rs64_host_api));
    CHECK(a->add_hook == add_hook && a->add_text_source == add_text_source);
    CHECK(a->version == 16 && RS64_HOST_API_VERSION == 16);
    CHECK(a->hud_text(nullptr, nullptr, "x", "y", 0, 0, RS64_HUD_LEFT, 1, 0, 0, 0) == -1 && a->hud_box(nullptr, "x", 0, 0, 1, 1, 0, 0) == -1 && a->medal_goal(nullptr, 1, nullptr) == 0 && a->hud_world_to_screen(nullptr, nullptr, nullptr) == 0 && a->hud_radar_dot(nullptr, nullptr) == -2);
    CHECK(std::strcmp(a->gameplay_mods(), "") == 0);
    CHECK(std::string(hook_name(RS64_HOOK_LOGIC_FRAME)) == "RS64_HOOK_LOGIC_FRAME");
    CHECK(a->banner(nullptr, nullptr, 3) == -1 && a->banner("x", nullptr, 0) == -1 && a->banner("x", nullptr, 3) == 0);
    CHECK(a->add_rule_condition == add_rule_condition);
    CHECK(a->terrain_get_cell == terrain_get_cell && a->terrain_set_cell == terrain_set_cell);
    CHECK(a->add_rule_action == add_rule_action && a->fire_rule_event == fire_rule_event);
    CHECK(a->add_service == add_service && a->get_service == get_service);
    CHECK(a->add_action == add_action && a->add_condition == add_condition && a->add_key_handler == add_key_handler && a->add_quit_handler == add_quit_handler);
    CHECK(a->cutscene_skips() == 0u && a->screen_keyboard_shown() == -1 && a->any_key_held() == 0 && std::strcmp(a->base_path(), "") == 0);
    a->yield(nullptr, nullptr);
    a->request_quit();
    a->text_input(1);
}

static void test_seal_refuses_registration() {
    reset_for_tests();
    CHECK(add_hook(5, h_a, nullptr) == 0);
    seal();
    CHECK(add_hook(5, h_a, nullptr) != 0);
    CHECK(add_text_source("x", t_one, nullptr) != 0);
    CHECK(add_input_filter(f_start, nullptr) != 0);
    CHECK(add_action("a", a_set, nullptr) != 0 && add_condition("c", c_yes, nullptr) != 0);
    CHECK(add_key_handler(k_take, nullptr) != 0 && add_quit_handler(q_push, nullptr) != 0);
    reset_for_tests();
    CHECK(add_hook(5, h_a, nullptr) == 0);
}

static int reentrant_hook(uint32_t hook, uint8_t*, void*, void*) {
    return add_hook(hook, h_c, nullptr) == 0 ? RS64_HOOK_CONTINUE : RS64_HOOK_RETURN;
}

static void test_seal_reentrancy_safe() {
    reset_for_tests();
    add_hook(5, reentrant_hook, nullptr);
    std::vector<int> order; g_order = &order;
    int res = dispatch(5, nullptr, nullptr);
    CHECK(res == RS64_HOOK_CONTINUE && order.size() == 0);
}

static void test_mod_init_version_gate() {
    CHECK(init_version() == RS64_HOST_API_VERSION);
    CHECK(accept_mod_init(0, 0) && accept_mod_init(0, RS64_HOST_API_VERSION));
    CHECK(accept_mod_init(0, 1) && accept_mod_init(0, 2) && accept_mod_init(0, 3) && accept_mod_init(0, 4) && accept_mod_init(0, 5) && accept_mod_init(0, 6) && accept_mod_init(0, 7) && accept_mod_init(0, 8) && accept_mod_init(0, 9) && accept_mod_init(0, 10) && accept_mod_init(0, 11) && accept_mod_init(0, 12) && accept_mod_init(0, 13) && accept_mod_init(0, 14) && accept_mod_init(0, 15) && accept_mod_init(0, 16) && !accept_mod_init(0, 17));
    CHECK(!accept_mod_init(0, RS64_HOST_API_VERSION + 1) && !accept_mod_init(0, 0xFFFFFFFFu));
    CHECK(!accept_mod_init(1, 1) && !accept_mod_init(0xFFFFFFFFu, 0));
}

static void test_rollback_drops_refused_registrations() {
    reset_for_tests();
    add_hook(5, h_a, nullptr);
    add_text_source("keep", t_one, nullptr);
    add_input_filter(f_start, nullptr);
    add_action("keep", a_set, (void*)1);
    const Mark m = mark();
    add_hook(5, h_c, nullptr);
    add_hook(7, h_c, nullptr);
    add_text_source("drop", t_two, nullptr);
    add_input_filter(f_a, nullptr);
    add_action("drop", a_set, nullptr);
    add_condition("drop", c_yes, nullptr);
    add_key_handler(k_take, nullptr);
    add_quit_handler(q_push, nullptr);
    static const int svc = 0;
    add_service("drop", &svc);
    rollback(m);
    CHECK(get_service("drop") == nullptr);
    CHECK(!run_action("drop") && run_action("keep") && condition("drop") == -1 && run_key_handlers("x", 0) == 0);
    std::vector<int> fresh;
    g_quits = &fresh;
    run_quit_handlers();
    CHECK(fresh.empty());
    std::vector<int> order; g_order = &order;
    dispatch(5, nullptr, nullptr);
    dispatch(7, nullptr, nullptr);
    CHECK((order == std::vector<int>{1}));
    CHECK(text_source("drop") == nullptr && std::strcmp(text_source("keep"), "ONE") == 0);
    uint16_t b = 0; float x = 0, y = 0;
    run_input_filters(0, &b, &x, &y);
    CHECK(b == 0x1000 && x == 0.0f);
}

static std::string read_file(const char* path) {
    std::ifstream f(path);
    CHECK(f.good());
    std::stringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

// The hook id named NAME (RS64_HOOK_NONE if none is).
static uint32_t hook_id_of(const std::string& name) {
    for (uint32_t i = 1; i < RS64_HOOK_COUNT; ++i) {
        if (name == hook_name(i)) return i;
    }
    return RS64_HOOK_NONE;
}

// Every `# hook: NAME` hook in rogue_squadron.toml calls an rs64_th_* body in toml_hooks.c whose `rs64_hook(ID, ...)` must have ID == NAME.
static void test_toml_hook_ids_match_names() {
    const std::string t = read_file(RS64_TOML_PATH);
    const std::string c = read_file(RS64_TOML_HOOKS_PATH);
    std::map<std::string, uint32_t> body_id;
    std::regex body(R"((?:int|void) (rs64_th_\w+)\([^)]*\)\s*\{[^}]*?rs64_hook\((RS64_HOOK_\w+),)");
    for (auto it = std::sregex_iterator(c.begin(), c.end(), body); it != std::sregex_iterator(); ++it) {
        const uint32_t id = hook_id_of((*it)[2].str());
        CHECK(id != RS64_HOOK_NONE);
        body_id[(*it)[1].str()] = id;
    }
    std::regex re(R"(# hook: (RS64_HOOK_\w+)[\s\S]*?(rs64_th_\w+)\()");
    int n = 0;
    std::set<uint32_t> seen;
    for (auto it = std::sregex_iterator(t.begin(), t.end(), re); it != std::sregex_iterator(); ++it, ++n) {
        const auto b = body_id.find((*it)[2].str());
        if (b == body_id.end()) {
            printf("toml hook %s calls %s, which has no rs64_hook call\n", (*it)[1].str().c_str(), (*it)[2].str().c_str());
            CHECK(false);
            continue;
        }
        const uint32_t id = b->second;
        seen.insert(id);
        if ((*it)[1].str() != hook_name(id)) {
            printf("toml hook %u is named %s, expected %s\n", id, (*it)[1].str().c_str(), hook_name(id));
            CHECK(false);
        }
    }
    std::set<uint32_t> expected;
    for (uint32_t i = 1; i < RS64_HOOK_COUNT; ++i) {
        if (hook_has_toml_site(i)) expected.insert(i);
    }
    CHECK(n == (int)expected.size());
    CHECK(seen == expected);
    int sites = 0;
    std::regex site(R"(rs64_hook\((\w+))");
    for (auto it = std::sregex_iterator(c.begin(), c.end(), site); it != std::sregex_iterator(); ++it, ++sites) {
        const uint32_t id = hook_id_of((*it)[1].str());
        CHECK(hook_has_toml_site(id));
    }
    CHECK(sites == (int)expected.size());
}

struct CallRec {
    uint32_t vram = 0, nargs = 0, nstack = 0, args[4] = {}, stack[4] = {};
    float f12 = 0, f14 = 0;
};
static CallRec g_rec;
static uint32_t fake_call(uint8_t*, void*, uint32_t vram, const uint32_t* a, uint32_t n, const uint32_t* st, uint32_t ns, float f12, float f14, float* f0) {
    g_rec = CallRec{};
    g_rec.vram = vram; g_rec.nargs = n; g_rec.nstack = ns; g_rec.f12 = f12; g_rec.f14 = f14;
    for (uint32_t i = 0; i < n && i < 4; ++i) g_rec.args[i] = a[i];
    for (uint32_t i = 0; i < ns && i < 4; ++i) g_rec.stack[i] = st[i];
    if (f0) *f0 = 2.5f;
    return 0xBEEF;
}

static void test_call_marshals_stack_and_f14() {
    reset_for_tests();
    CHECK(api()->call(nullptr, nullptr, 0x80000000u, nullptr, 0, nullptr, 0, 0, 0, nullptr) == 0u);
    Services s;
    s.call = fake_call;
    bind_services(s);
    const uint32_t a[2] = {7, 8}, st[3] = {11, 12, 13};
    float f0 = 0;
    CHECK(api()->call(nullptr, nullptr, 0x800B4588u, a, 2, st, 3, 1.5f, -2.0f, &f0) == 0xBEEFu);
    CHECK(g_rec.vram == 0x800B4588u && g_rec.nargs == 2 && g_rec.nstack == 3);
    CHECK(g_rec.args[1] == 8 && g_rec.stack[2] == 13 && g_rec.f12 == 1.5f && g_rec.f14 == -2.0f && f0 == 2.5f);
    bind_services(Services{});
}

static std::string g_clipboard;

static void fake_clipboard(const char* s) { g_clipboard = s; }

// v8: a mod's copy reaches the game's clipboard service; with none bound (or a null text) nothing happens.
static void test_set_clipboard() {
    reset_for_tests();
    bind_services(Services{});
    api()->set_clipboard("unbound");
    CHECK(g_clipboard.empty());
    Services s;
    s.set_clipboard = fake_clipboard;
    bind_services(s);
    api()->set_clipboard("1.2.3.4:27070");
    api()->set_clipboard(nullptr);
    CHECK(g_clipboard == "1.2.3.4:27070");
    bind_services(Services{});
}

static float sixty_hz() { return 1.0f / 60.0f; }

// v8: a mission frame's game time comes from the game (60 logic frames a second halves it); with nothing bound it is the game's own 1/30.
static void test_frame_seconds() {
    reset_for_tests();
    bind_services(Services{});
    CHECK(api()->frame_seconds() == 1.0f / 30.0f);
    Services s;
    s.frame_seconds = sixty_hz;
    bind_services(s);
    CHECK(api()->frame_seconds() == 1.0f / 60.0f);
    bind_services(Services{});
}

static void test_services() {
    reset_for_tests();
    static const int first = 1, second = 2;
    CHECK(get_service("mp.transport") == nullptr);
    CHECK(add_service("mp.transport", &first) == 0);
    CHECK(add_service("mp.transport", &second) != 0);
    CHECK(add_service(nullptr, &first) != 0 && add_service("x", nullptr) != 0);
    seal();
    CHECK(add_service("late", &second) != 0);
    CHECK(get_service("mp.transport") == &first && get_service("late") == nullptr && get_service(nullptr) == nullptr);
    CHECK(api()->get_service("mp.transport") == &first);
    reset_for_tests();
    CHECK(get_service("mp.transport") == nullptr);
}

static uint64_t part_seven(const uint8_t*, void*) { return 7; }

static void test_hash_parts_and_valid_ram() {
    reset_for_tests();
    CHECK(add_hash_part("imposter", "coop_imposter", part_seven, nullptr) == 0);
    CHECK(add_hash_part(nullptr, "f", part_seven, nullptr) != 0 && add_hash_part("x", "f", nullptr, nullptr) != 0);
    CHECK(hash_parts().empty());
    set_flag("coop_imposter", 1);
    CHECK(hash_parts().size() == 1 && hash_parts()[0].name == "imposter" && hash_parts()[0].fn(nullptr, nullptr) == 7);
    CHECK(ram_ok(0x80000000u) && ram_ok(0x807FFFFFu) && !ram_ok(0x80800000u) && !ram_ok(0x80B40000u));
    const Mark m = mark();
    CHECK(api()->add_valid_ram(0x80B40000u, 0x100) == 0 && add_valid_ram(0x80B50000u, 0) != 0);
    CHECK(ram_ok(0x80B40000u) && ram_ok(0x80B400FFu) && !ram_ok(0x80B40100u) && !ram_ok(0x80B3FFFFu));
    rollback(m);
    CHECK(!ram_ok(0x80B40000u) && hash_parts().size() == 1);
    seal();
    CHECK(add_valid_ram(0x80B40000u, 0x100) != 0 && add_hash_part("late", "f", part_seven, nullptr) != 0);
    reset_for_tests();
    CHECK(hash_parts().empty());
}

static void test_moved_ranges() {
    reset_for_tests();
    CHECK(api()->add_moved_range(0x80138058u, 0x80138268u, 0x00A00000u) == 0);
    CHECK(add_moved_range(0x80138260u, 0x80138300u, 0x00A00000u) != 0 && add_moved_range(0x80139000u, 0x80139000u, 1) != 0 && add_moved_range(0x80139000u, 0x80139010u, 0) != 0);
    const Mark m = mark();
    CHECK(add_moved_range(0x80138268u, 0x80138838u, 0x00A00000u) == 0 && moved_ranges().size() == 2);
    rollback(m);
    CHECK(moved_ranges().size() == 1 && moved_ranges()[0].hi == 0x80138268u);
    seal();
    CHECK(add_moved_range(0x80139000u, 0x80139010u, 0x00A00000u) != 0);
    reset_for_tests();
    CHECK(moved_ranges().empty());
}

static std::string g_rule_seen;
static void r_record(uint8_t*, void*, const char* const* keys, const char* const* values, int count, void* user) {
    g_rule_seen = (const char*)user;
    for (int i = 0; i < count; i++) g_rule_seen += std::string(" ") + keys[i] + "=" + values[i];
}

static void test_rule_actions_and_events() {
    reset_for_tests();
    CHECK(api()->add_rule_action("shake", r_record, (void*)"shake") == 0);
    CHECK(add_rule_action("shake", r_record, (void*)"again") != 0 && add_rule_action(nullptr, r_record, nullptr) != 0 && add_rule_action("x", nullptr, nullptr) != 0);
    const char* keys[] = { "seconds", "power" };
    const char* values[] = { "2", "high" };
    CHECK(run_rule_action("shake", nullptr, nullptr, keys, values, 2));
    CHECK(g_rule_seen == "shake seconds=2 power=high");
    CHECK(!run_rule_action("missing", nullptr, nullptr, keys, values, 2));
    CHECK(api()->fire_rule_event("tripped", "bridge") == 0 && fire_rule_event(nullptr, "x") != 0);
    const auto events = take_rule_events();
    CHECK(events.size() == 1 && events[0].first == "tripped" && events[0].second == "bridge" && take_rule_events().empty());
    const Mark m = mark();
    add_rule_action("drop", r_record, nullptr);
    rollback(m);
    CHECK(!run_rule_action("drop", nullptr, nullptr, nullptr, nullptr, 0) && run_rule_action("shake", nullptr, nullptr, nullptr, nullptr, 0));
    seal();
    CHECK(add_rule_action("late", r_record, nullptr) != 0 && fire_rule_event("late", "") == 0);
}

static double c_shields(uint8_t*, void*, const char* arg, void* user) { return std::strcmp(arg, "player") == 0 ? *(double*)user : -1.0; }

// v9: a mod check answers level rules by name; first wins, rolled back with a refused mod, refused after the seal.
static void test_rule_conditions() {
    reset_for_tests();
    static double value = 30;
    CHECK(api()->add_rule_condition("shields", c_shields, &value) == 0);
    CHECK(add_rule_condition("shields", c_shields, nullptr) != 0 && add_rule_condition(nullptr, c_shields, nullptr) != 0 && add_rule_condition("x", nullptr, nullptr) != 0);
    CHECK(has_rule_condition("shields") && !has_rule_condition("missing") && !has_rule_condition(nullptr));
    CHECK(rule_condition("shields", nullptr, nullptr, "player") == 30.0 && rule_condition("shields", nullptr, nullptr, nullptr) == -1.0);
    CHECK(rule_condition("missing", nullptr, nullptr, "player") == 0.0);
    const Mark m = mark();
    add_rule_condition("drop", c_shields, &value);
    rollback(m);
    CHECK(!has_rule_condition("drop") && has_rule_condition("shields"));
    seal();
    CHECK(add_rule_condition("late", c_shields, &value) != 0);
}

static int32_t g_var = 0;
static int32_t fake_var_get(const char*) { return g_var; }
static void fake_var_set(const char*, int32_t v) { g_var = v; }
static int fake_line(uint8_t*, void*, const char* line) { return std::strcmp(line, "win") == 0 ? 0 : -1; }
static uint32_t fake_reloc(uint32_t a) { return a + 0x00A00000u; }
static int fake_cfg(const char*, const char*, double* out) { *out = 2.5; return 1; }

// v9: with nothing bound each call is a safe no-op; bound, it reaches the game's service.
static void test_v9_forwarding() {
    reset_for_tests();
    bind_services(Services{});
    uint8_t ram[4] = {};
    int ctx = 0;
    double d = 0;
    CHECK(api()->relocated(0x80138058u) == 0x80138058u);
    CHECK(api()->object_by_name(ram, &ctx, "gate") == 0u && api()->object_health(ram, &ctx, "gate") == -1.0f && api()->destroy_object(ram, &ctx, "gate") == -1);
    CHECK(api()->run_rule_line(ram, &ctx, "win") == -2 && api()->rule_var_get("kills") == 0 && api()->mission_seconds() == 0.0f);
    CHECK(api()->config_number("m", "o", &d) == 0 && std::strcmp(api()->config_string("m", "o"), "") == 0);
    api()->rule_var_set("kills", 3);
    Services s;
    s.rule_var_get = fake_var_get;
    s.rule_var_set = fake_var_set;
    s.run_rule_line = fake_line;
    s.relocated = fake_reloc;
    s.config_number = fake_cfg;
    bind_services(s);
    api()->rule_var_set("kills", 4);
    CHECK(api()->rule_var_get("kills") == 4 && g_var == 4);
    CHECK(api()->run_rule_line(ram, &ctx, "win") == 0 && api()->run_rule_line(ram, &ctx, "wiat 3") == -1 && api()->run_rule_line(ram, nullptr, "win") == -2);
    CHECK(api()->relocated(0x80138058u) == 0x80B38058u);
    CHECK(api()->config_number("m", "o", &d) == 1 && d == 2.5 && api()->config_number("m", "o", nullptr) == 0);
    bind_services(Services{});
}

static int fake_key(const char* k) { return std::strcmp(k, "F7") == 0; }
static const char* fake_dir(const char*) { return "mod_data/m/"; }
static int fake_slot() { return 2; }
static std::string g_light;
static int fake_light(const char* n, const char* j) { g_light = std::string(n) + "=" + (j ? j : "(null)"); return 0; }
static float g_view[5];
static void fake_view(float yaw, float pitch, float x, float y, float z) { g_view[0] = yaw; g_view[1] = pitch; g_view[2] = x; g_view[3] = y; g_view[4] = z; }
static std::string g_spawn;
static int fake_spawn(uint8_t*, void*, const char* t, const char* n, const float* p) { g_spawn = std::string(t) + ">" + (n ? n : "") + "@" + std::to_string((int)p[2]); return 0x111; }

// v10: with nothing bound each call is a safe no-op; bound, it reaches the game's service.
static void test_v10_forwarding() {
    reset_for_tests();
    bind_services(Services{});
    CHECK(api()->key_down("F7") == 0 && std::strcmp(api()->mod_data_dir("m"), "") == 0 && api()->save_slot() == -1);
    Services s;
    s.key_down = fake_key;
    s.mod_data_dir = fake_dir;
    s.save_slot = fake_slot;
    bind_services(s);
    CHECK(api()->key_down("F7") == 1 && api()->key_down("K") == 0 && api()->key_down(nullptr) == 0);
    CHECK(std::strcmp(api()->mod_data_dir("m"), "mod_data/m/") == 0 && std::strcmp(api()->mod_data_dir(nullptr), "") == 0 && api()->save_slot() == 2);
    bind_services(Services{});
    CHECK(api()->light_set("m.lamp", "{}") == 0 && api()->light_set(nullptr, "{}") == -1);
    s.light_set = fake_light;
    bind_services(s);
    CHECK(api()->light_set("m.lamp", "{\"lights\":[]}") == 0 && g_light == "m.lamp={\"lights\":[]}");
    CHECK(api()->light_set("m.lamp", nullptr) == 0 && g_light == "m.lamp=(null)" && api()->light_set(nullptr, nullptr) == -1);
    bind_services(Services{});
    const float pos[3] = {1, 2, 3};
    uint8_t ram[4] = {};
    int ctx = 0;
    CHECK(api()->spawn_unit(ram, &ctx, "tie", nullptr, pos) == -2 && api()->spawn_unit(ram, &ctx, nullptr, nullptr, pos) == -1 && api()->spawn_unit(ram, &ctx, "tie", nullptr, nullptr) == -1);
    s.spawn_unit = fake_spawn;
    bind_services(s);
    CHECK(api()->spawn_unit(ram, &ctx, "tie", "tie_copy", pos) == 0x111 && g_spawn == "tie>tie_copy@3" && api()->spawn_unit(ram, nullptr, "tie", nullptr, pos) == -2);
    bind_services(Services{});
    api()->camera_view(10.0f, 5.0f, pos);
    s.camera_view = fake_view;
    bind_services(s);
    api()->camera_view(10.0f, 5.0f, pos);
    CHECK(g_view[0] == 10.0f && g_view[1] == 5.0f && g_view[2] == 1.0f && g_view[4] == 3.0f);
    api()->camera_view(0.0f, 0.0f, nullptr);
    CHECK(g_view[0] == 0.0f && g_view[2] == 0.0f && g_view[4] == 0.0f);
    bind_services(Services{});
}

int main() {
#ifdef _WIN32
    _set_error_mode(_OUT_TO_STDERR);
    _set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
#endif
    test_dispatch_order_and_return();
    test_text_source_first_wins();
    test_actions_first_wins();
    test_conditions();
    test_key_handlers_stop_at_first_taker();
    test_quit_handlers_in_order();
    test_input_filters_chain();
    test_flags();
    test_api_table();
    test_seal_refuses_registration();
    test_seal_reentrancy_safe();
    test_toml_hook_ids_match_names();
    test_mod_init_version_gate();
    test_call_marshals_stack_and_f14();
    test_rollback_drops_refused_registrations();
    test_services();
    test_set_clipboard();
    test_frame_seconds();
    test_hash_parts_and_valid_ram();
    test_moved_ranges();
    test_rule_actions_and_events();
    test_rule_conditions();
    test_v9_forwarding();
    test_v10_forwarding();
    printf("host_api_test OK\n");
    return 0;
}
