// Ghost co-op HUD, radar dot and puppet pose hooks.
#include "session/ghost_internal.h"
#include "util/debug_logs.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

using namespace rs64::ghost;
using namespace rs64::ls;
using rs64::mips::rw;
using rs64::mips::ww;
using rs64::mips::rf;

static constexpr uint32_t kWhite = 0xFFFFFF;

// RS64_HOOK_RADAR: the other player's dot.
extern "C" void rs64_ghost_radar(uint8_t* rdram, recomp_context*)
{

    Ghost& s = g();

    if (!s.in_session || s.despawned || !s.puppet_shown)
    {
        return;
    }

    const float pos[3] = {s.puppet_pos.x, s.puppet_pos.y, s.puppet_pos.z};

    rs64::mp::api()->hud_radar_dot(rdram, pos);
}

// When the other player left (now_s), so WINGMATE LEFT times out; forgotten at mission start.
static double s_left_at = -1.0;

// The wingmate line in the menu's language (host flag text_language: 0 English, 1 German, 2 French).
static std::string hud_text(const std::string& en)
{

    struct Row { const char* en; const char* de; const char* fr; };

    static const Row kRows[] = {
        { "SPECTATING", "ZUSCHAUEN", "SPECTATEUR" },
        { "WINGMATE LEFT", "FLUGPARTNER WEG", "AILIER PARTI" },
        { "WINGMATE DOWN", "FLUGPARTNER ABGESCHOSSEN", "AILIER ABATTU" },
        { "WINGMATE OUT", "FLUGPARTNER RAUS", "AILIER ELIMINE" },
    };

    const int lang = rs64::mp::flag("text_language");

    for (const Row& r : kRows)
    {
        if (en == r.en) return lang == 1 ? r.de : lang == 2 ? r.fr : r.en;
    }

    return en;
}

extern "C" void rs64_ghost_hud_reset()
{
    s_left_at = -1.0;
}

// RS64_HOOK_HUD_DRAW: the co-op message line at the top of the screen and the other player's name over their ship.
extern "C" void rs64_ghost_hud_draw(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();

    if (!s.in_session) {
        s_left_at = -1.0;
        return;
    }

    if (s.peer_left && s_left_at < 0.0) {
        s_left_at = now_s();
    }

    const bool left_recent = s.peer_left && now_s() - s_left_at < 5.0;

    // A player who left is no longer down: their last state (down, out) must not come back once WINGMATE LEFT times out.
    const std::string msg = hud_text(rs64::ls::hud_message(s.out, left_recent, s.remote_down && s.remote_in && !s.peer_left, rb(rdram, kLives)));
    const float h = (float)(int32_t)rw(rdram, 0x80138D20u + 0x14u);

    rs64::mp::api()->hud_text(rdram, ctx, "multiplayer.message", msg.c_str(), 0.0f, -h * 0.5f + 28.0f, RS64_HUD_CENTER, 1.0f, kWhite, 0, RS64_HUD_FONT_GAME);

    if (s.despawned || !s.puppet_shown)
    {
        return;
    }

    // A walker's position is at its feet: the label goes over its head (kAtStLabelHeight along its up axis, puppet_up being its down vector).
    Vec3 p = s.puppet_pos;

    if (rb(rdram, 0x80130B40u) == rs64::ls::kAtStLevel) {
        p = {p.x - s.puppet_up.x * kAtStLabelHeight, p.y - s.puppet_up.y * kAtStLabelHeight, p.z - s.puppet_up.z * kAtStLabelHeight};
    }

    // The other player's pilot name 30 units above their ship on screen.
    const float pos[3] = {p.x, p.y, p.z};
    float at[2];

    if (rs64::mp::api()->hud_world_to_screen(rdram, pos, at))
    {
        rs64::mp::api()->hud_text(rdram, ctx, "multiplayer.name", s.remote_name.c_str(), at[0], at[1] - 30.0f, RS64_HUD_CENTER, 1.0f, kWhite, 0, RS64_HUD_FONT_GAME);
    }
}

// The imposter's tick: the pose to show this frame (0 = hold the current pose, seeded from it until the first state arrives).
extern "C" int rs64_ghost_puppet(const float seed[9], float dt, float out[12]) {
    Ghost& s = g();

    // Shot down: no streamed pose, so the game's own death plays where it was hit.
    if (!s.in_session || s.despawned || s.puppet_dying >= 0)
    {
        return 0;
    }

    if (!s.puppet.has_target()) {
        PuppetState at;
        at.pos = {seed[0], seed[1], seed[2]};
        at.fwd = {seed[3], seed[4], seed[5]};
        at.down = {seed[6], seed[7], seed[8]};
        s.puppet.reset(at);
        return 0;
    }

    const PuppetState p = s.puppet.step(s.play_clock.advance(now_s(), dt), dt);
    const Vec3* parts[4] = {&p.pos, &p.fwd, &p.down, &p.vel};

    for (int i = 0; i < 4; ++i) {
        out[i * 3 + 0] = parts[i]->x;
        out[i * 3 + 1] = parts[i]->y;
        out[i * 3 + 2] = parts[i]->z;
    }

    s.puppet_shown = true;
    s.puppet_pose = p;
    s.puppet_pos = p.pos;
    s.puppet_up = p.down;
    return 1;
}

// The other player's S-foils for their puppet, 0 closed .. 250 open.
extern "C" int rs64_ghost_remote_foil(void) {
    return g().remote_foil;
}

// The other player's walker: head turn and pitch, per-gun shot counts and walk cycle position from their STATE.
extern "C" void rs64_ghost_remote_walker(float head[2], uint8_t shots[2], float* walk)
{

    const Ghost& s = g();
    memcpy(head, s.remote_head, sizeof(s.remote_head));
    memcpy(shots, s.remote_shots, sizeof(s.remote_shots));
    *walk = s.remote_walk;
}

// RS64_HOOK_ATST_FIRE (a0 = the firing walker's block, a1 = the gun): this player's own shots are counted for STATE; the other player's walker firing on this side is not.
extern "C" void rs64_ghost_atst_fire(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();

    if (!s.in_session || (uint32_t)ctx->r4 != player_ext(rdram))
    {
        return;
    }

    s.shots[ctx->r5 ? 1 : 0]++;
}
