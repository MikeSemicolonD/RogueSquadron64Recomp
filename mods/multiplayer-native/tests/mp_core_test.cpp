#include "core/mp_core.h"
#include <algorithm>
#include "check.h"
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <cstring>

using namespace rs64::ls;

#include <vector>

static void put_be32(std::vector<uint8_t>& ram, uint32_t kseg0, uint32_t v) {
    const uint32_t off = kseg0 - 0x80000000u;
    for (int i = 0; i < 4; ++i) {
        ram[(off + i) ^ 3] = (uint8_t)(v >> (24 - 8 * i));
    }
}

static void put_u8(std::vector<uint8_t>& ram, uint32_t kseg0, uint8_t v) {
    ram[(kseg0 - 0x80000000u) ^ 3] = v;
}

static void test_pad2_bytes_masks_start_and_marks_connected() {
    FrameInput f;
    f.pad[0] = 0x90;
    f.pad[1] = 0x20;
    f.pad[2] = 0x05;
    f.pad[3] = 0xFB;
    f.pad[4] = 0;
    f.pad[5] = 0x33;
    uint8_t out[6];
    pad2_bytes(&f, out);
    const uint8_t want[6] = {0x80, 0x20, 0x05, 0xFB, 1, 0};
    CHECK(memcmp(out, want, 6) == 0);
}

static void test_shared_life_outcomes() {
    CHECK(shared_life(3, false) == LifeOutcome::Spend);
    CHECK(shared_life(2, false) == LifeOutcome::Spend);
    CHECK(shared_life(1, false) == LifeOutcome::Out);
    CHECK(shared_life(0, false) == LifeOutcome::GameOver);
    CHECK(shared_life(0, true) == LifeOutcome::Ignore);
    CHECK(shared_life(2, true) == LifeOutcome::Ignore);
}

// Forward and down as buildTransformMatrixFromEulerAngles (heading, pitch) then the roll multiply make them.
static void glider_axes(float h_deg, float p_deg, float r_deg, Vec3* fwd, Vec3* down) {
    const float k = 3.14159265f / 180.0f;
    const float sa = std::sin(h_deg * k), ca = std::cos(h_deg * k), sb = std::sin(p_deg * k), cb = std::cos(p_deg * k), sc = std::sin(r_deg * k), cc = std::cos(r_deg * k);
    *fwd = {-sa * cb, sb, ca * cb};
    *down = {sc * ca + cc * sa * sb, cc * cb, sc * sa - cc * ca * sb};
}

static void test_glider_angles_round_trip() {
    const float cases[][3] = {{30.0f, 10.0f, -20.0f}, {-150.0f, -5.0f, 45.0f}, {-1.57f, 0.0f, 0.968f}, {0.0f, 0.0f, 0.0f}};
    for (const auto& c : cases) {
        Vec3 f, d;
        glider_axes(c[0], c[1], c[2], &f, &d);
        const GliderAngles g = glider_angles(f, d);
        CHECK(std::fabs(g.heading - c[0]) < 0.01f && std::fabs(g.pitch - c[1]) < 0.01f && std::fabs(g.roll - c[2]) < 0.01f);
    }
    // The spectating client's craft from a live read: heading -180 and roll 124.4 gave forward (0, 0, -1) and down (-0.825, -0.565, 0).
    const GliderAngles live = glider_angles({-8.7e-8f, 0.0f, -1.0f}, {-0.824865f, -0.56533f, 7.2e-8f});
    CHECK(std::fabs(std::fabs(live.heading) - 180.0f) < 0.01f && std::fabs(live.pitch) < 0.01f && std::fabs(live.roll - 124.42f) < 0.05f);
}

static void test_craft_frame_round_trip() {
    // The camera of a held Beggar's Canyon frame: about 0.94 behind and 0.72 above the T-16.
    Vec3 f, d;
    glider_axes(-29.6f, 1.2f, 41.0f, &f, &d);
    const Vec3 pos = {137.06f, -3.54f, 88.58f}, cam = {137.01f, -3.94f, 87.46f};
    const Vec3 local = to_craft_frame(cam, pos, f, d);
    const Vec3 back = from_craft_frame(local, pos, f, d);
    CHECK(std::fabs(back.x - cam.x) < 1e-3f && std::fabs(back.y - cam.y) < 1e-3f && std::fabs(back.z - cam.z) < 1e-3f);
    CHECK(to_craft_frame({1.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f}, {1.0f, 0.0f, 0.0f}, {0.0f, 1.0f, 0.0f}).x == 1.0f);
}

static void test_spectate_pad_keeps_only_start() {
    uint8_t pad[6] = {0xFF, 0xFF, 0x50, 0xB0, 1, 0};
    spectate_pad(pad, 0, 0x2000);
    CHECK(pad[0] == 0x10 && pad[1] == 0 && pad[2] == 0 && pad[3] == 0 && pad[4] == 1 && pad[5] == 0);
    uint8_t idle[6] = {0x80, 0x00, 0x00, 0x00, 1, 0};
    spectate_pad(idle, 0, 0x2000);
    CHECK(idle[0] == 0);
    // The survivor's fire button (Z = 0x2000 here) comes through; their other buttons don't.
    uint8_t fire[6] = {0x00, 0x00, 0x00, 0x00, 1, 0};
    spectate_pad(fire, 0x2000 | 0x8000 | 0x0004, 0x2000);
    CHECK(fire[0] == 0x20 && fire[1] == 0);
}

static PuppetState at_x(float x, float vx) {
    PuppetState s;
    s.pos = {x, 0.0f, 0.0f};
    s.fwd = {0.0f, 0.0f, 1.0f};
    s.down = {0.0f, 1.0f, 0.0f};
    s.vel = {vx, 0.0f, 0.0f};
    return s;
}

static void test_interp_puppet_midpoint_and_extrapolation() {
    Puppet p;
    p.set_interp(0.1);
    // Sent at 0 and 0.1 s, each arriving 0.05 s later: offset 0.05.
    p.on_state(at_x(0.0f, 10.0f), 0.05, 0.0);
    p.on_state(at_x(1.0f, 10.0f), 0.15, 0.1);
    // now 0.2 -> render time 0.2 - 0.05 - 0.1 = 0.05: halfway.
    CHECK(std::fabs(p.sample(0.2).pos.x - 0.5f) < 1e-4f);
    // Past the newest sample: extrapolated with its velocity, capped at the coast time.
    CHECK(std::fabs(p.sample(0.45).pos.x - 3.0f) < 1e-3f);
    CHECK(std::fabs(p.sample(5.0).pos.x - (1.0f + 10.0f * (float)kPuppetCoastS)) < 1e-3f);
    // Before the oldest: the oldest.
    CHECK(std::fabs(p.sample(0.1).pos.x - 0.0f) < 1e-4f);
}

static void test_interp_puppet_extrapolates_the_sent_track_not_the_sent_velocity() {
    // A sender at 20 fps reporting velocity as if at 30 (15 units/s for a real 10): the coast follows the samples' own slope.
    Puppet p;
    p.set_interp(0.05);
    p.on_state(at_x(0.0f, 15.0f), 0.05, 0.0);
    p.on_state(at_x(0.5f, 15.0f), 0.10, 0.05);
    // now 0.2 -> render time 0.2 - 0.05 - 0.05 = 0.1: 0.05 s past the newest.
    CHECK(std::fabs(p.sample(0.2).pos.x - 1.0f) < 1e-3f);
}

static void test_interp_puppet_ignores_jitter() {
    // Constant motion (1 unit/s) sent at 30 Hz, arriving 50 ms plus 0..40 ms of jitter; sampled at 60 Hz with a 100 ms buffer.
    Puppet p;
    p.set_interp(0.1);
    uint32_t rng = 12345;
    auto jitter = [&rng]() { rng = rng * 1103515245u + 12345u; return (double)((rng >> 16) % 41) / 1000.0; };
    std::vector<std::pair<double, double>> arrivals;
    for (int i = 0; i < 90; ++i) {
        const double sent = i / 30.0;
        arrivals.push_back({sent + 0.05 + jitter(), sent});
    }
    std::sort(arrivals.begin(), arrivals.end());
    size_t next = 0;
    float last = -1.0f;
    for (int f = 0; f < 170; ++f) {
        const double now = 0.3 + f / 60.0;
        while (next < arrivals.size() && arrivals[next].first <= now) {
            p.on_state(at_x((float)arrivals[next].second, 1.0f), arrivals[next].first, arrivals[next].second);
            ++next;
        }
        const float x = p.sample(now).pos.x;
        // Rendered at now - 0.05 (the smallest offset seen) - 0.1: the true position then, and never moving backwards.
        CHECK(x >= last - 1e-5f);
        if (now > 0.6 && now < 2.9) {
            CHECK(std::fabs(x - (float)(now - 0.05 - 0.1)) < 0.02f);
        }
        last = x;
    }
}

static void test_hud_message() {
    // (this player out, peer left, peer down, shared lives)
    CHECK(std::string(hud_message(false, false, false, 2)) == "");
    CHECK(std::string(hud_message(true, false, true, 0)) == "SPECTATING");
    CHECK(std::string(hud_message(false, true, false, 2)) == "WINGMATE LEFT");
    CHECK(std::string(hud_message(false, false, true, 1)) == "WINGMATE DOWN");
    CHECK(std::string(hud_message(false, false, true, 0)) == "WINGMATE OUT");
    CHECK(std::string(hud_message(true, true, false, 0)) == "SPECTATING");
}

static void test_browse_report() {
    // State 4 is both "confirmed, exiting" (result still running, 0xFFFFFF) and "backed out" (result 0xFFFFFE): only the first may make the client confirm.
    CHECK(browse_report(4, 0xFFFFFFu) == 4);
    CHECK(browse_report(4, 0xFFFFFEu) == 2);
    CHECK(browse_report(3, 0xFFFFFFu) == 3);
    CHECK(browse_report(2, 0xFFFFFEu) == 2);
}

static void test_craft_barrier() {
    CraftBarrier b;
    CHECK(!b.released());
    b.pick(1);
    CHECK(!b.released());
    b.on_remote(0);
    CHECK(b.released());
    // back_out_clears_ready: the other player backing out re-arms the wait, and a new pick is needed.
    b.on_remote(-1);
    CHECK(!b.released());
    b.on_remote(2);
    CHECK(b.released());
    b.back();
    CHECK(!b.released() && b.local == -1);
}

static void test_craft_barrier_rounds() {
    // A pick left over from a round both backed out of must not launch the next one alone.
    CraftBarrier b;
    b.begin(1);
    CHECK(b.on_remote(3, 1));
    b.begin(2);
    b.pick(0);
    CHECK(!b.released() && !b.left());
    CHECK(!b.on_remote(3, 1));
    CHECK(!b.released());
    CHECK(b.on_remote(4, 2));
    CHECK(b.released());

    // A back-out of the last round that arrives late does not back this one out.
    b.begin(3);
    CHECK(!b.on_remote(-1, 2));
    CHECK(!b.left());

    // The partner picked, or backed out, while this side still loads the hangar.
    CraftBarrier early;
    CHECK(early.on_remote(2, 1));
    early.begin(1);
    CHECK(!early.left());
    early.pick(0);
    CHECK(early.released());
    CHECK(early.on_remote(-1, 2));
    early.begin(2);
    CHECK(early.left());

    // The partner is a round ahead: this side leaves the old hangar, and their pick waits for it in the new one.
    CHECK(early.on_remote(5, 3));
    early.pick(0);
    CHECK(early.left() && !early.released());
    early.begin(3);
    early.pick(0);
    CHECK(early.released());

    // The round byte wraps.
    CHECK(round_newer(0, 255) && !round_newer(255, 0) && !round_newer(7, 7));
}

static void test_lent_upgrades() {
    // The client owns 0x200, the host 0x200 and 0xC00; 0x1 stands for the word's other bits.
    LentUpgrades u;
    CHECK(u.lend(0x201, 0xE00) == 0xE01 && u.lent == 0xC00);
    CHECK(u.settle(0xE01) == 0xE01);
    CHECK(u.give_back(0xE01) == 0x201 && u.lent == 0);

    // Picking up one on loan (0x400) keeps it, and the other stays usable until the mission ends.
    CHECK(u.lend(0x201, 0xE00) == 0xE01);
    CHECK(u.collect(0xE01) == 0x201);
    CHECK(u.settle(0x601) == 0xE01 && u.lent == 0x800);
    CHECK(u.give_back(0xE01) == 0x601);

    // The mission ends on the pickup's own frame.
    CHECK(u.lend(0x201, 0xE00) == 0xE01 && u.collect(0xE01) == 0x201);
    CHECK(u.give_back(0x601) == 0x601);
}

static void test_hangar_took() {
    CHECK(!hangar_took(0) && !hangar_took(1) && !hangar_took(kHangarTurning) && !hangar_took(kHangarAtRest) && !hangar_took(4));
    CHECK(hangar_took(5) && hangar_took(8));
}

static void test_puppet_model() {
    CHECK(puppet_model(0) == 0);
    CHECK(puppet_model(1) == 1);
    CHECK(puppet_model(5) == 5);
    CHECK(puppet_model(7) == 7);
    CHECK(puppet_model(6) == -1);
    CHECK(puppet_model(8) == -1);
    CHECK(puppet_model(-1) == -1);
    CHECK(std::string(wingman_model_name(1)) == "wmywng" && std::string(wingman_model_name(7)) == "t16");
    CHECK(wingman_model_name(8) == nullptr && wingman_model_name(-1) == nullptr);
}

static void test_level_entry_wire() {

    // Host unlocked to 18 (mod levels from 19), client to 15 (from 16): the first mod level is 19 there, 16 here.
    CHECK(entry_to_wire(19, 19) == 0x80);
    CHECK(entry_from_wire(entry_to_wire(19, 19), 16) == 16);
    CHECK(entry_from_wire(entry_to_wire(20, 19), 16) == 17);
    CHECK(entry_from_wire(entry_to_wire(12, 19), 16) == 12);
    CHECK(entry_from_wire(-1, 16) == -1);
}

static void test_pad2_bytes_idle_when_recording_ends() {
    uint8_t out[6] = {1, 2, 3, 4, 5, 6};
    pad2_bytes(nullptr, out);
    const uint8_t want[6] = {0, 0, 0, 0, 1, 0};
    CHECK(memcmp(out, want, 6) == 0);
}

static float dot3(const Vec3& a, const Vec3& b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

// World Y points down: level flight along +Z has body-down = +Y and right = down x fwd = +X.
static ImposterCraft level_craft() {
    ImposterCraft c;
    c.pos = {10.0f, 50.0f, 20.0f};
    c.fwd = {0.0f, 0.0f, 1.0f};
    c.down = {0.0f, 1.0f, 0.0f};
    return c;
}

static const float kDt = 1.0f / 30.0f;

static ImposterCraft imposter_fly_once(ImposterCraft c, const ImposterPad& in) {
    imposter_fly(c, in, ImposterWorld{}, kDt);
    return c;
}

static void test_poly_trig_matches_small_angles() {
    const float xs[] = {0.0f, 0.01f, -0.05f, 0.1f, 0.2f};
    for (float x : xs) {
        CHECK(std::fabs(poly_sin(x) - std::sin(x)) < 1e-5f);
        CHECK(std::fabs(poly_cos(x) - std::cos(x)) < 1e-5f);
    }
}

static void test_asin_a_matches_asin() {
    const float xs[] = {0.0f, 0.3f, -0.6f, 0.7f, 0.8f, -0.95f, 0.999f};
    for (float x : xs) {
        CHECK(std::fabs(asin_a(x) - std::asin(x)) < 2e-3f);
    }
    CHECK(asin_a(1.0f) == 1.5707964f);
    CHECK(asin_a(-1.0f) == -1.5707964f);
}

static void test_imposter_cruises_straight_with_no_input() {
    ImposterCraft c = level_craft();
    for (int i = 0; i < 30; ++i) {
        imposter_fly(c, ImposterPad{}, ImposterWorld{}, kDt);
    }
    CHECK(std::fabs(c.speed - 2.625f) < 1e-6f);
    CHECK(std::fabs(c.pos.z - (20.0f + 2.625f)) < 1e-3f);
    CHECK(std::fabs(c.pos.x - 10.0f) < 1e-4f);
    CHECK(std::fabs(c.pos.y - 50.0f) < 1e-4f);
}

static void test_imposter_stick_dead_zone() {
    ImposterPad in;
    in.stick_x = 7;
    in.stick_y = -7;
    ImposterCraft c = imposter_fly_once(level_craft(), in);
    CHECK(c.fwd.x == 0.0f && c.fwd.y == 0.0f && c.fwd.z == 1.0f);
}

static void test_imposter_full_right_stick_yaws_and_rolls() {
    ImposterPad in;
    in.stick_x = 75;
    const ImposterCraft c = imposter_fly_once(level_craft(), in);
    const float heading = std::atan2(c.fwd.x, c.fwd.z) * 57.29578f;
    CHECK(std::fabs(heading - 2.7648f) < 0.02f);
    const Vec3 right = {c.down.y * c.fwd.z - c.down.z * c.fwd.y, c.down.z * c.fwd.x - c.down.x * c.fwd.z, c.down.x * c.fwd.y - c.down.y * c.fwd.x};
    CHECK(std::fabs(std::fabs(std::asin(right.y) * 57.29578f) - 2.268f) < 0.05f);
}

static void test_imposter_stick_up_pitches_nose_down() {
    ImposterPad in;
    in.stick_y = 80;
    const ImposterCraft c = imposter_fly_once(level_craft(), in);
    CHECK(std::fabs(c.fwd.y - std::sin(2.0736f / 57.29578f)) < 1e-3f);
    ImposterWorld inv;
    inv.settings = 0x3 | 0x4;
    ImposterCraft d = level_craft();
    imposter_fly(d, in, inv, kDt);
    CHECK(d.fwd.y < 0.0f);
}

static void test_imposter_hold_rotation_button() {
    ImposterPad in;
    in.stick_x = 75;
    in.stick_y = 80;
    in.freeze = true;
    const ImposterCraft c = imposter_fly_once(level_craft(), in);
    CHECK(c.fwd.x == 0.0f && c.fwd.y == 0.0f && c.fwd.z == 1.0f);
}

static void test_imposter_auto_rolls_level() {
    ImposterCraft c = level_craft();
    const float s = 0.5f;
    const float k = 0.8660254f;
    c.down = {s, k, 0.0f};
    for (int i = 0; i < 120; ++i) {
        imposter_fly(c, ImposterPad{}, ImposterWorld{}, kDt);
    }
    const Vec3 right = {c.down.y * c.fwd.z - c.down.z * c.fwd.y, c.down.z * c.fwd.x - c.down.x * c.fwd.z, c.down.x * c.fwd.y - c.down.y * c.fwd.x};
    CHECK(std::fabs(right.y) < 0.05f);
}

static void test_imposter_brake_and_boost() {
    ImposterPad brake;
    brake.brake = true;
    ImposterCraft c = level_craft();
    for (int i = 0; i < 10; ++i) {
        imposter_fly(c, brake, ImposterWorld{}, kDt);
    }
    CHECK(std::fabs(c.speed - 2.25f) < 1e-6f);
    imposter_fly(c, ImposterPad{}, ImposterWorld{}, kDt);
    CHECK(std::fabs(c.speed - 2.4375f) < 1e-6f);
    ImposterPad boost;
    boost.boost = true;
    ImposterCraft d = level_craft();
    for (int i = 0; i < 300; ++i) {
        imposter_fly(d, boost, ImposterWorld{}, kDt);
        CHECK(d.speed <= 3.75f);
    }
    CHECK(d.speed == 3.75f);
}

static void test_imposter_sfoils_close_for_speed_and_stiffer_turns() {
    ImposterCraft c = level_craft();
    ImposterPad toggle;
    toggle.foil = true;
    imposter_fly(c, toggle, ImposterWorld{}, kDt);
    CHECK(c.foil_t > 0.0f && !c.foil_closed);
    for (int i = 0; i < 40; ++i) {
        imposter_fly(c, ImposterPad{}, ImposterWorld{}, kDt);
    }
    CHECK(c.foil_closed && c.foil_t == 1.0f);
    CHECK(std::fabs(c.speed - 5.625f) < 1e-5f);
    ImposterPad right;
    right.stick_x = 75;
    const ImposterCraft turned = imposter_fly_once(c, right);
    const float heading = std::atan2(turned.fwd.x, turned.fwd.z) * 57.29578f;
    CHECK(std::fabs(heading - 2.7648f * (1.28f * 1.28f) / (1.6f * 1.6f)) < 0.02f);
}

static void test_imposter_brake_opens_sfoils() {
    ImposterCraft c = level_craft();
    c.foil_t = 1.0f;
    c.foil_closed = true;
    c.speed = 5.625f;
    c.target = 5.625f;
    ImposterPad brake;
    brake.brake = true;
    imposter_fly(c, brake, ImposterWorld{}, kDt);
    CHECK(c.foil_t < 1.0f && c.foil_closed);
    for (int i = 0; i < 40; ++i) {
        imposter_fly(c, ImposterPad{}, ImposterWorld{}, kDt);
    }
    CHECK(!c.foil_closed && c.foil_t == 0.0f);
    CHECK(c.speed <= 3.75f);
}

static void test_imposter_frame_stays_orthonormal() {
    ImposterCraft c = level_craft();
    for (int i = 0; i < 3766; ++i) {
        ImposterPad in;
        in.stick_x = (int8_t)((i * 37) % 151 - 75);
        in.stick_y = (int8_t)((i * 53) % 161 - 80);
        imposter_fly(c, in, ImposterWorld{}, kDt);
    }
    CHECK(std::fabs(dot3(c.fwd, c.fwd) - 1.0f) < 1e-4f);
    CHECK(std::fabs(dot3(c.down, c.down) - 1.0f) < 1e-4f);
    CHECK(std::fabs(dot3(c.fwd, c.down)) < 1e-4f);
}

static void test_imposter_stays_above_ground() {
    ImposterPad dive;
    dive.stick_y = 80;
    ImposterWorld w;
    w.ground_y = 52.0f;
    ImposterCraft c = level_craft();
    for (int i = 0; i < 200; ++i) {
        imposter_fly(c, dive, w, kDt);
        CHECK(c.pos.y <= 52.0f - 0.02f + 1e-4f);
    }
}

// The same 30 steps a second and the same smoothing at every frame rate, with a step on the first frame.
static void test_tick_clock_any_rate() {

    for (int hz : { 30, 60, 144, 240 }) {
        TickClock clock;
        const float dt = 1.0f / (float)hz;
        float blended = 0.0f;
        int steps = 0;

        CHECK(clock.advance(dt));

        for (int i = 0; i < hz * 10; ++i) {
            steps += clock.advance(dt) ? 1 : 0;
        }

        CHECK(steps >= 299 && steps <= 301);

        for (int i = 0; i < hz; ++i) {
            blended += (1.0f - blended) * step_blend(0.05f, dt);
        }

        CHECK(std::fabs(blended - 0.7854f) < 0.002f);
    }

    // The puppet's guns fire as often at 240 as at 30.
    TickClock clock;
    uint16_t cooldown = 0;
    int shots = 0;

    for (int i = 0; i < 240 * 7; ++i) {
        shots += imposter_fire(true, clock.advance(1.0f / 240.0f), &cooldown) ? 1 : 0;
    }

    CHECK(shots >= 29 && shots <= 36);
}

static void test_imposter_fire_cooldown() {
    uint16_t cd = 0;
    CHECK(imposter_fire(true, true, &cd));
    CHECK(cd == 6);
    int shots = 1;
    for (int i = 0; i < 12; ++i) {
        shots += imposter_fire(true, true, &cd) ? 1 : 0;
    }
    CHECK(shots == 2);
    uint16_t idle = 3;
    CHECK(!imposter_fire(false, true, &idle));
    CHECK(idle == 2);
}

static void test_imposter_atst_record() {
    std::vector<uint8_t> ram(kRdramSpan, 0xCC);
    build_imposter_atst_record(ram.data(), Vec3{1.0f, 2.0f, 3.0f});
    auto b = [&](uint32_t a) { return ram[(a - 0x80000000u) ^ 3]; };
    auto w = [&](uint32_t a) { return (uint32_t)b(a) << 24 | (uint32_t)b(a + 1) << 16 | (uint32_t)b(a + 2) << 8 | b(a + 3); };
    CHECK(b(kImposterRec + 0x0) == 0x00 && b(kImposterRec + 0x1) == 0x1F);
    CHECK(w(kImposterRec + 0x10) == 0x3F800000u);
    CHECK(w(kImposterRec + 0x28) == 0x3CA3D70Au && w(kImposterRec + 0x30) == 0x3CA3D70Au);

    // No path: +0x8C points at the '-' name.
    CHECK(w(kImposterRec + 0x8C) == 0xF0u && b(kImposterRec + 0xF0) == '-');
    CHECK(w(kImposterRec + 0x90) == 0x3EC7AE14u);
    CHECK(w(kImposterRec + 0x6C) == 1000u);
    CHECK(std::fabs(atst_walk_phase(0.75f, 0.5f, 1.0f) - 0.25f) < 1e-6f);
    CHECK(atst_walk_phase(0.5f, 3.0f, 0.0f) == 0.5f);
}

static void test_imposter_record_layout() {
    std::vector<uint8_t> ram(kRdramSpan, 0xCC);
    build_imposter_record(ram.data(), Vec3{1.0f, 2.0f, 3.0f});
    auto b = [&](uint32_t a) { return ram[(a - 0x80000000u) ^ 3]; };
    auto w = [&](uint32_t a) { return (uint32_t)b(a) << 24 | (uint32_t)b(a + 1) << 16 | (uint32_t)b(a + 2) << 8 | b(a + 3); };
    CHECK(b(kImposterRec + 0x0) == 0x00 && b(kImposterRec + 0x1) == 0x27);
    CHECK(b(kImposterRec + 0x6) == 0xFF && b(kImposterRec + 0x7) == 0xFF);
    CHECK(w(kImposterRec + 0x0C) == 0x800A9028u);
    CHECK(w(kImposterRec + 0x10) == 0x3F800000u);
    CHECK(w(kImposterRec + 0x18) == 0x40400000u);
    CHECK(w(kImposterRec + 0x28) == 0x3C656042u);
    CHECK(w(kImposterRec + 0x30) == 0x3C656042u);
    CHECK(b(kImposterRec + 0x34) == 0xFF && b(kImposterRec + 0x35) == 0xFF);
    CHECK(w(kImposterRec + 0x54) == 0x80000000u);
    CHECK(w(kImposterRec + 0x6C) == 1000u);
    CHECK(w(kImposterRec + 0x70) == 1000u);
    CHECK(w(kImposterRec + 0x74) == 1000u);
    CHECK(w(kImposterRec + 0x78) == 0u);
    CHECK(w(kImposterRec + 0x88) == 0u);
    CHECK(w(kImposterRec + 0x90) == 7u);
    CHECK(w(kImposterRec + 0x94) == 0xF0u);
    CHECK(w(kImposterRec + 0xAC) == 0u);
    CHECK(b(kImposterRec + 0xF0) == '-' && b(kImposterRec + 0xF1) == 0);
    CHECK(b(kImposterRec + 0xFF) == 0);
    CHECK(w(kImposterRec + 0xEC) == 0x40280000u);
    CHECK(w(kImposterRec + 0xF4) == 0x40280000u);
    CHECK(w(kImposterRec + 0xF8) == 0u);
    CHECK(b(kImposterRec + 0x100) == 0xCC);
}

static void test_clear_imposter_record_zeroes_only_the_record() {
    std::vector<uint8_t> ram(kRdramSpan, 0xCC);
    clear_imposter_record(ram.data());
    for (uint32_t i = 0; i < 0x100; ++i) {
        CHECK(ram[(kImposterRec + i - 0x80000000u) ^ 3] == 0);
    }
    CHECK(ram[(kImposterRec + 0x100 - 0x80000000u) ^ 3] == 0xCC);
    CHECK(ram[(kImposterRec - 1 - 0x80000000u) ^ 3] == 0xCC);
}

static void test_imposter_spawn_pos_is_unfused() {
    volatile float rx = 0.1f, rz = 0.3f, one_five = 1.5f;
    const float mx = rx * one_five;
    const float mz = rz * one_five;
    const Vec3 p = imposter_spawn_pos(Vec3{1.0f, 2.0f, 3.0f}, Vec3{0.1f, 0.7f, 0.3f});
    CHECK(p.x == 1.0f + mx);
    CHECK(p.y == 2.0f);
    CHECK(p.z == 3.0f + mz);
}

static void put_be16(std::vector<uint8_t>& ram, uint32_t a, uint16_t v);

static void test_npc_pool_room() {
    std::vector<uint8_t> ram(kRdramSpan, 0);
    put_be32(ram, 0x80130BC8u, 300);
    put_be16(ram, 0x80130BB4u, 0x128);
    CHECK(npc_pool_room(ram.data()));
    put_be16(ram, 0x80130BB4u, 0xFFFF);
    CHECK(!npc_pool_room(ram.data()));
    put_be16(ram, 0x80130BB4u, 0x128);
    put_be32(ram, 0x80130BC8u, 0xFFFFFFFFu);
    CHECK(!npc_pool_room(ram.data()));
}

static void test_imposter_spawn_ok_rejects_failed_spawns() {
    CHECK(imposter_spawn_ok(75, 0x8021E418u, 0x8035833Cu, 0x80300000u));
    CHECK(!imposter_spawn_ok(0xFFFF, 0x8021E418u, 0x8035833Cu, 0x80300000u));
    // The slot table has 0x800 entries (a busy level hands out slots like 0x128 and 0x201); 0xFFFF is the failure value.
    CHECK(imposter_spawn_ok(0x201, 0x8021E418u, 0x8035833Cu, 0x80300000u));
    CHECK(imposter_spawn_ok(kNpcSlots - 1, 0x8021E418u, 0x8035833Cu, 0x80300000u));
    CHECK(!imposter_spawn_ok(kNpcSlots, 0x8021E418u, 0x8035833Cu, 0x80300000u));
    CHECK(!imposter_spawn_ok(75, 0, 0x8035833Cu, 0x80300000u));
    CHECK(!imposter_spawn_ok(75, 0x8021E418u, 0, 0x80300000u));
    CHECK(!imposter_spawn_ok(75, 0x8021E418u, 0x8035833Cu, 0));
    CHECK(!imposter_spawn_ok(75, 0x80800000u, 0x8035833Cu, 0x80300000u));
    CHECK(!imposter_spawn_ok(75, 0x8021E418u, 0x7FFFFFF0u, 0x80300000u));
}

static float len3(const Vec3& v) {
    return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

static PuppetState puppet_at(float x, float vx) {
    PuppetState s;
    s.pos = {x, 0, 0};
    s.fwd = {0, 0, 1};
    s.down = {0, 1, 0};
    s.vel = {vx, 0, 0};
    return s;
}

static void test_puppet_holds_reset_pose_without_target() {
    Puppet p;
    p.reset(puppet_at(5, 0));
    CHECK(!p.has_target());
    CHECK(p.step(1.0, 1.0f / 30).pos.x == 5.0f);
}

static void test_puppet_extrapolates_and_caps_coast() {
    Puppet p;
    p.reset(puppet_at(0, 0));
    p.on_state(puppet_at(0, 10), 0.0);
    PuppetState s;
    for (int i = 1; i <= 90; ++i) s = p.step(i / 30.0, 1.0f / 30);
    CHECK(std::fabs(s.pos.x - 5.0f) < 0.1f);
}

static void test_puppet_blends_small_errors_and_snaps_big_ones() {
    Puppet p;
    p.reset(puppet_at(0, 0));
    p.on_state(puppet_at(2, 0), 0.0);
    const float first = p.step(1.0 / 30, 1.0f / 30).pos.x;
    CHECK(first > 0.0f && first < 2.0f);
    PuppetState s;
    for (int i = 2; i <= 30; ++i) s = p.step(i / 30.0, 1.0f / 30);
    CHECK(std::fabs(s.pos.x - 2.0f) < 0.01f);
    p.on_state(puppet_at(100, 0), 1.0);
    CHECK(p.step(1.0 + 1.0 / 30, 1.0f / 30).pos.x == 100.0f);
}

static void test_play_clock_steps_evenly_through_uneven_frames() {
    PlayClock c;
    // The first frame starts on wall time.
    CHECK(c.advance(10.0, 1.0 / 30) == 10.0);
    // Frames arriving 10 ms early or late still step about one game frame, only easing toward wall time.
    const double a = c.advance(10.0 + 1.0 / 30 + 0.010, 1.0 / 30);
    CHECK(a > 10.0 + 1.0 / 30 && a < 10.0 + 1.0 / 30 + 0.002);
    const double b = c.advance(10.0 + 2.0 / 30 - 0.010, 1.0 / 30);
    CHECK(b > a + 1.0 / 30 - 0.003 && b < a + 1.0 / 30 + 0.001);
    // A long gap (a pause) jumps to wall time.
    CHECK(c.advance(20.0, 1.0 / 30) == 20.0);
}

static void test_skip_share_stops_once_the_skip_took() {
    // START keeps pulsing until the skip lands (the game counted it, or one pulse for the launch), then nothing carries into the loading or the next scene.
    SkipShare k;
    k.on_remote(0x0101);
    CHECK(k.press(1.0, true, 0x0101));
    CHECK(!k.pulsed(1.0 + SkipShare::kPulseS * 0.5));
    CHECK(k.pulsed(1.0 + SkipShare::kPulseS * 1.5));
    CHECK(k.press(1.0 + SkipShare::kPulseS * 4.5, true, 0x0101));
    k.landed();
    CHECK(!k.press(1.0 + SkipShare::kPulseS * 6.5, true, 0x0101));
    CHECK(!k.pulsed(2.0));
}

static void test_skip_share_presses_start_until_the_cinematic_ends() {
    SkipShare k;
    CHECK(!k.press(0.0, true, 0x0101));
    k.on_remote(0x0101);
    // Not in a cutscene yet (still loading): no press, but the skip waits.
    CHECK(!k.press(1.5, false, 0x0100));
    // The cutscene starts: START pulses (pressed, then released, then pressed again) so the game sees fresh presses.
    CHECK(k.press(2.0, true, 0x0101));
    CHECK(!k.press(2.0 + SkipShare::kPulseS * 1.5, true, 0x0101));
    CHECK(k.press(2.0 + SkipShare::kPulseS * 2.5, true, 0x0101));
    // The cutscene ended: the skip is used up and a later cutscene plays.
    CHECK(!k.press(3.0, false, 0x0101));
    CHECK(!k.press(4.0, true, 0x0102));
}

static void test_skip_share_lands_on_its_own_scene() {
    // A skip for a later scene waits however long this side takes to reach it, and skips nothing before it.
    SkipShare k;
    k.on_remote(0x0203);
    CHECK(!k.press(0.0, true, 0x0201));
    CHECK(!k.press(60.0, true, 0x0202));
    CHECK(k.press(61.0, true, 0x0203));
    // A skip for a scene this side already finished is dropped, not carried into the next one.
    SkipShare late;
    late.on_remote(0x0201);
    CHECK(!late.press(0.0, true, 0x0202));
    CHECK(!late.press(1.0, true, 0x0201));
    // A skip for this scene that arrives after it ended waits, then drops when the next scene starts.
    SkipShare ended;
    ended.on_remote(0x0105);
    CHECK(!ended.press(0.0, false, 0x0105));
    CHECK(!ended.press(1.0, true, 0x0106));
    // A new phase (mission init) passes every scene of the last one; the phase byte wraps.
    SkipShare wrap;
    wrap.on_remote(0x0001);
    CHECK(!wrap.press(0.0, true, 0xFF05));
    CHECK(wrap.press(1.0, true, 0x0001));
}

static void test_puppet_axes_stay_orthonormal_through_a_reversal() {
    Puppet p;
    p.reset(puppet_at(0, 0));
    PuppetState t = puppet_at(0, 0);
    t.fwd = {0, 0, -1};
    p.on_state(t, 0.0);
    PuppetState s;
    for (int i = 1; i <= 60; ++i) {
        s = p.step(i / 30.0, 1.0f / 30);
        CHECK(std::fabs(len3(s.fwd) - 1.0f) < 1e-3f && std::fabs(len3(s.down) - 1.0f) < 1e-3f);
        CHECK(std::fabs(s.fwd.x * s.down.x + s.fwd.y * s.down.y + s.fwd.z * s.down.z) < 1e-3f);
    }
    CHECK(s.fwd.z < -0.999f);
}

static void test_puppet_turns_smoothly_for_small_heading_changes() {
    Puppet p;
    p.reset(puppet_at(0, 0));
    PuppetState t = puppet_at(0, 0);
    t.fwd = {0.2588190f, 0, 0.9659258f};
    p.on_state(t, 0.0);
    const PuppetState s = p.step(1.0 / 30, 1.0f / 30);
    CHECK(s.fwd.x > 0.01f && s.fwd.x < 0.25f);
}

static void put_str(std::vector<uint8_t>& ram, uint32_t a, const char* s) {
    for (size_t i = 0; i <= strlen(s); ++i) put_u8(ram, a + (uint32_t)i, (uint8_t)s[i]);
}

static void put_be16(std::vector<uint8_t>& ram, uint32_t a, uint16_t v) {
    put_u8(ram, a, (uint8_t)(v >> 8));
    put_u8(ram, a + 1, (uint8_t)v);
}

static void test_puppet_snap_jumps_to_target() {
    Puppet p;
    p.reset(puppet_at(0, 0));
    p.on_state(puppet_at(5, 0), 0.0);
    p.snap();
    CHECK(p.step(0.0, 1.0f / 30).pos.x == 5.0f);
}

static void test_mesh_loaded_walks_the_name_hash() {
    std::vector<uint8_t> ram(kRdramSpan, 0);
    for (uint32_t b = 0; b < 25; ++b) put_be16(ram, 0x801394B0u + b * 2, 0xFFFF);
    // "wmywng" sums to 681, bucket 681 % 25 = 6; chain: entry 3 ("abc") -> entry 5 ("wmywng").
    put_be16(ram, 0x801394B0u + 6 * 2, 3);
    put_be16(ram, 0x80139020u + 3 * 12, 5);
    put_be32(ram, 0x80139020u + 3 * 12 + 4, 0x80200000u);
    put_str(ram, 0x80200000u, "abc");
    put_be16(ram, 0x80139020u + 5 * 12, 0xFFFF);
    put_be32(ram, 0x80139020u + 5 * 12 + 4, 0x80200010u);
    put_str(ram, 0x80200010u, "wmywng");
    CHECK(mesh_loaded(ram.data(), "wmywng"));
    CHECK(!mesh_loaded(ram.data(), "wmxwng"));
    CHECK(!mesh_loaded(ram.data(), "wmywn"));
    CHECK(wingman_model(ram.data()) == 1);
    for (uint32_t b = 0; b < 25; ++b) put_be16(ram, 0x801394B0u + b * 2, 0xFFFF);
    CHECK(wingman_model(ram.data()) == -1);
}

static void test_team_triggers_first_enter_last_exit() {
    TeamTriggers t;
    CHECK(t.on_edge(0, 5, true));
    CHECK(!t.on_edge(1, 5, true));
    CHECK(!t.on_edge(0, 5, false));
    CHECK(t.on_edge(1, 5, false));
    CHECK(t.on_edge(1, 5, true));
}

static void test_team_triggers_ignore_repeats_and_strays() {
    TeamTriggers t;
    CHECK(!t.on_edge(1, 7, false));
    CHECK(t.on_edge(1, 7, true));
    CHECK(!t.on_edge(1, 7, true));
    CHECK(t.on_edge(0, 8, true));
    CHECK(t.on_edge(1, 7, false));
}

static void test_team_triggers_forget_and_reset() {
    TeamTriggers t;
    CHECK(t.on_edge(1, 3, true));
    t.forget(1);
    CHECK(t.on_edge(0, 3, true));
    t.reset();
    CHECK(t.on_edge(1, 3, true));
}

static void test_hash_imposter_covers_record_and_block() {
    std::vector<uint8_t> ram(kRdramSpan, 0);
    const uint64_t a = hash_imposter(ram.data());
    ram[(kImposterRec + 0x10 - 0x80000000u) ^ 3] = 1;
    const uint64_t b = hash_imposter(ram.data());
    CHECK(a != b);
    put_be32(ram, kImposterRec + 0xE0, 0x80200000u);
    const uint64_t c = hash_imposter(ram.data());
    ram[(0x80200004u - 0x80000000u) ^ 3] = 7;
    CHECK(hash_imposter(ram.data()) != c);
}

static void test_r4_relocates_with_its_own_delta() {
    CHECK(relocated(0x80138930u) == 0x80B58930u);
    CHECK(relocated(0x80138D0Fu) == 0x80B58D0Fu);
    CHECK(relocated(0x8013892Fu) == 0x8013892Fu);
    CHECK(relocated(0x80138D10u) == 0x80138D10u);
    std::vector<uint8_t> ram(kRdramSpan, 0);
    poison_moved(ram.data());
    auto at = [&](uint32_t a) { return ram[(a - 0x80000000u) ^ 3]; };
    CHECK(at(0x80138930u) == kRelocPoison);
    CHECK(at(0x80138D0Fu) == kRelocPoison);
    CHECK(at(0x80138D10u) == 0);
}
static void test_relocated_maps_only_moved_ranges() {
    CHECK(relocated(0x80138058u) == 0x80B38058u);
    CHECK(relocated(0x80138060u) == 0x80B38060u);
    CHECK(relocated(0x80138837u) == 0x80B38837u);
    CHECK(relocated(0x80138838u) == 0x80138838u);
    CHECK(relocated(0x80138E5Bu) == 0x80138E5Bu);
    CHECK(relocated(0x80138E90u) == 0x80B38E90u);
    CHECK(relocated(0x8013901Fu) == 0x80B3901Fu);
    CHECK(relocated(0x80139020u) == 0x80139020u);
    CHECK(relocated(0x80137DB8u) == 0x80137DB8u);
}
static void test_poison_covers_only_moved_ranges() {
    std::vector<uint8_t> ram(kRdramSpan, 0);
    poison_moved(ram.data());
    CHECK(first_unpoisoned(ram.data()) == 0);
    auto at = [&](uint32_t a) { return ram[(a - 0x80000000u) ^ 3]; };
    CHECK(at(0x80138057u) == 0);
    CHECK(at(0x80138058u) == kRelocPoison);
    CHECK(at(0x80138837u) == kRelocPoison);
    CHECK(at(0x80138838u) == 0);
    CHECK(at(0x80138E5Bu) == 0);
    CHECK(at(0x80138E5Cu) == kRelocPoison);
    CHECK(at(0x8013901Fu) == kRelocPoison);
    CHECK(at(0x80139020u) == 0);
}
static void test_first_unpoisoned_reports_lowest_write() {
    std::vector<uint8_t> ram(kRdramSpan, 0);
    poison_moved(ram.data());
    ram[(0x80138E90u - 0x80000000u) ^ 3] = 0;
    ram[(0x80138061u - 0x80000000u) ^ 3] = 0;
    CHECK(first_unpoisoned(ram.data()) == 0x80138061u);
    ram[(0x80138061u - 0x80000000u) ^ 3] = kRelocPoison;
    CHECK(first_unpoisoned(ram.data()) == 0x80138E90u);
}
static void test_hash_reads_relocated_objective_counts() {
    std::vector<uint8_t> ram(kRdramSpan, 0);
    const FrameHash a = hash_frame(ram.data());
    ram[(0x80B38060u - 0x80000000u) ^ 3] = 1;
    const FrameHash b = hash_frame(ram.data());
    CHECK(a.combined != b.combined);
    ram[(0x80138060u - 0x80000000u) ^ 3] = 1;
    const FrameHash c = hash_frame(ram.data());
    CHECK(b.combined == c.combined);
}
static void test_objective_ledger_settles_only_unconfirmed_writes() {
    ObjectiveLedger l;
    int32_t counts[ObjectiveLedger::kSlots] = {};
    uint8_t bools[ObjectiveLedger::kSlots] = {};
    l.snapshot(counts, bools, 0.0);
    // A client kill the host then counts: nothing owed.
    l.dropped_count(3, 1, 1.0);
    counts[3] = 1;
    l.snapshot(counts, bools, 1.2);
    // A host kill whose snapshot came before the mirrored death: the credit pays it.
    counts[3] = 2;
    l.snapshot(counts, bools, 2.0);
    l.dropped_count(3, 1, 2.1);
    // A write the host never showed within the window is its call, not owed.
    l.dropped_count(4, 1, 2.5);
    l.snapshot(counts, bools, 6.0);
    // The host goes silent right after two kills and a boolean.
    l.dropped_count(3, 1, 6.1);
    l.dropped_count(3, 2, 6.2);
    l.dropped_bool(7, 1, 6.2);
    l.dropped_count(5, -1, 6.2);
    const ObjectiveLedger::Owed o = l.settle();
    CHECK(o.counts.size() == 1 && o.counts.at(3) == 3);
    CHECK(o.bools.size() == 1 && o.bools.at(7) == 1);
    CHECK(l.settle().counts.empty());
}
int main() {
    // The relocation tests use the mod's table, as rs64_mp_register installs it.
    set_moved_ranges({std::begin(kMovedRanges), std::end(kMovedRanges)});
    test_relocated_maps_only_moved_ranges();
    test_r4_relocates_with_its_own_delta();
    test_poison_covers_only_moved_ranges();
    test_first_unpoisoned_reports_lowest_write();
    test_hash_reads_relocated_objective_counts();
    test_objective_ledger_settles_only_unconfirmed_writes();
#ifdef _WIN32
    // Report failed checks on stderr instead of the Debug CRT's modal dialog.
    _set_error_mode(_OUT_TO_STDERR);
    _set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
#endif
    test_poly_trig_matches_small_angles();
    test_asin_a_matches_asin();
    test_imposter_cruises_straight_with_no_input();
    test_imposter_stick_dead_zone();
    test_imposter_full_right_stick_yaws_and_rolls();
    test_imposter_stick_up_pitches_nose_down();
    test_imposter_hold_rotation_button();
    test_imposter_auto_rolls_level();
    test_imposter_brake_and_boost();
    test_imposter_sfoils_close_for_speed_and_stiffer_turns();
    test_imposter_brake_opens_sfoils();
    test_imposter_frame_stays_orthonormal();
    test_imposter_stays_above_ground();
    test_tick_clock_any_rate();
    test_imposter_fire_cooldown();
    test_imposter_record_layout();
    test_imposter_atst_record();
    test_clear_imposter_record_zeroes_only_the_record();
    test_imposter_spawn_pos_is_unfused();
    test_imposter_spawn_ok_rejects_failed_spawns();
    test_npc_pool_room();
    test_puppet_holds_reset_pose_without_target();
    test_puppet_extrapolates_and_caps_coast();
    test_puppet_blends_small_errors_and_snaps_big_ones();
    test_puppet_axes_stay_orthonormal_through_a_reversal();
    test_puppet_turns_smoothly_for_small_heading_changes();
    test_skip_share_stops_once_the_skip_took();
    test_play_clock_steps_evenly_through_uneven_frames();
    test_skip_share_presses_start_until_the_cinematic_ends();
    test_skip_share_lands_on_its_own_scene();
    test_mesh_loaded_walks_the_name_hash();
    test_puppet_snap_jumps_to_target();
    test_pad2_bytes_masks_start_and_marks_connected();
    test_pad2_bytes_idle_when_recording_ends();
    test_shared_life_outcomes();
    test_spectate_pad_keeps_only_start();
    test_glider_angles_round_trip();
    test_craft_frame_round_trip();
    test_craft_barrier();
    test_craft_barrier_rounds();
    test_hangar_took();
    test_lent_upgrades();
    test_browse_report();
    test_hud_message();
    test_interp_puppet_midpoint_and_extrapolation();
    test_interp_puppet_extrapolates_the_sent_track_not_the_sent_velocity();
    test_interp_puppet_ignores_jitter();
    test_puppet_model();
    test_level_entry_wire();
    test_team_triggers_first_enter_last_exit();
    test_team_triggers_ignore_repeats_and_strays();
    test_team_triggers_forget_and_reset();
    test_hash_imposter_covers_record_and_block();
    printf("mp_core_test OK\n");
    return 0;
}
