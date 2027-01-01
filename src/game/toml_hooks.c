// Bodies of the [[patches.hook]] entries in rogue_squadron.toml, one function per hook site, named rs64_th_<func>_<before_vram or entry>.
// The toml text only calls them: { if (f(rdram, ctx)) return; } when the body can return from the game function (return 1), else { f(rdram, ctx); }.
// Compiled in the RecompiledFuncs target, so bodies see rdram, ctx, the MEM_* macros and funcs.h exactly as they did inside the recompiled function.
#include "recomp.h"
#include "../../RecompiledFuncs/funcs.h"
#include "rs64_toml_hooks.h"
#include "rs64/host_api.h"
#include "../util/host_ram_map.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
// zmemcpy entry: the host copy replaces the whole body.
int rs64_th_zmemcpy_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_zmemcpy_host(rdram, ctx);

    return 1;
}

// loadDatFile, after the level's opkg and opkg2
void rs64_th_loadDatFile_800472E8(uint8_t* rdram, recomp_context* ctx)
{
    rs64_load_level_packages(rdram, ctx);
}

// applyAccountUnlocksToSettings, at its exit
void rs64_th_applyAccountUnlocksToSettings_8006E198(uint8_t* rdram, recomp_context* ctx)
{
    (void)ctx;
    rs64_sound_settings_loaded(rdram);
}

// resetMixerVolumesAndFlags entry
void rs64_th_resetMixerVolumesAndFlags_entry(uint8_t* rdram, recomp_context* ctx)
{
    (void)rdram;
    (void)ctx;
    rs64_sound_settings_restored();
}

// cinematicLoopBody entry
void rs64_th_cinematicLoopBody_entry(uint8_t* rdram, recomp_context* ctx)
{
    // Cinematic is running, so attribution is over: clear g_current_scene here
    // (the NTSC N64-logo branch that would clear it is skipped) or the
    // attribution VI redirect steals the cinematic's swaps.
    g_current_scene = -1;

    rs64_state_cutscene_note((uint32_t)ctx->r4, (uint32_t)ctx->r5);

    // Periodic yield to break the cinematic thread-starvation stall.
    rs64_cine_yield();

    rs64_nav_menu_seed(rdram);

    if (rs64_dbg_hooks_on()) {
        static int s_count = 0;
        ++s_count;

        if (s_count <= 4 || (s_count & 63) == 0)
        {
            rs64_dbg_log4("800A5D80 a0 a1 a2 count", (unsigned)ctx->r4, (unsigned)ctx->r5, (unsigned)ctx->r6, (unsigned)s_count);
        }
    }
}

// load_asset_with_malloc_flags 0x80064884
void rs64_th_load_asset_with_malloc_flags_80064884(uint8_t* rdram, recomp_context* ctx) {

    uint32_t buf_ptr = (uint32_t)ctx->r2;

    if (buf_ptr >= 0x80000000u && buf_ptr < 0x80800000u) {
        int32_t* word_ptr = (int32_t*)(rdram + (buf_ptr - 0x80000000u));

        if (*word_ptr == 0) {
            *word_ptr = -1;
        }
    }
}

// viRetraceHandlerThread 0x800198E8
void rs64_th_viRetraceHandlerThread_800198E8(uint8_t* rdram, recomp_context* ctx)
{

    static int s_count = 0;
    int n = ++s_count;

    if (n <= 4 || (n & 63) == 0)
    {
        rs64_dbg_log4("game_frame_iter", n, 0, 0, 0);
    }

    // All-displayed deadlock rescue: buffers all in state 5 with none in 1-4 is
    // an illegal steady state (5->0 demotion can't fire, producer can't alloc) =
    // the cinematic freeze. After it persists 32 consumer passes, demote the 5s
    // to 0. r22 = buffer-state base (0x80128EAC).
    static int s_persist = 0;
    static unsigned s_rescued = 0;
    unsigned cnt = (unsigned)MEM_BU(ctx->r22, -0X1);

    if (cnt > 3) cnt = 3;

    int fives = 0, inflight = 0;
    unsigned k;

    for (k = 0; k < cnt; ++k) {
        unsigned st = (unsigned)MEM_BU(ctx->r22, -0X4 + (int)k);

        if (st == 5) ++fives; else if (st >= 1 && st <= 4) ++inflight;
    }

    if (cnt >= 2 && fives >= 2 && inflight == 0) {
        if (++s_persist >= 32)
        {
            s_persist = 0;
            ++s_rescued;

            for (k = 0; k < cnt; ++k)
                if ((unsigned)MEM_BU(ctx->r22, -0X4 + (int)k) == 5) MEM_B(-0X4 + (int)k, ctx->r22) = 0;

            rs64_dbg_log4("bufstuck_rescue", s_rescued, 0, 0, 0);
        }
    } else {
        s_persist = 0;
    }
}

// submitGfxFrame 0x8000C07C
void rs64_th_submitGfxFrame_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_pause_frame_point();
    rs64_rate_submit(rdram);
    rs64_hook_event(RS64_HOOK_LOGIC_FRAME, rdram, ctx, 0, 0, 0);
}

// runMenuModelViewerScreen 0x800C29F8
void rs64_th_runMenuModelViewerScreen_800C29F8(uint8_t* rdram, recomp_context* ctx)
{

    static int n = 0;

    if (rs64_dbg_hooks_on() && ++n <= 40) {
        rs64_dbg_log4("attrib_iter n f22x1k f24x1k", (unsigned)n, (unsigned)(ctx->f22.fl * 1000.0f), (unsigned)(ctx->f24.fl * 1000.0f), 0);
    }

    rs64_attrib_wait_vi_yield(rdram, ctx);

    // Skip Any Cutscene: A, B or START during the fade-in or hold ($s2 0/1) starts the fade-out (2).
    if ((uint32_t)ctx->r18 < 2 && rs64_skip_any_cutscene() && (MEM_W(0, 0x8013A960) & 0xD000) != 0) {
        ctx->r18 = 2;
    }
}

// tickFormatMessageWorker 0x800B380C
void rs64_th_tickFormatMessageWorker_800B380C(uint8_t* rdram, recomp_context* ctx)
{

    ctx->r6 = (gpr)(int32_t)rs64_format_reply_slot(rdram, ctx, (uint32_t)ctx->r6);
}

// initVideoSubsystem 0x8001A2EC
void rs64_th_initVideoSubsystem_8001A2EC(uint8_t* rdram, recomp_context* ctx) {

    rs64_fb_cpu_cleared(rdram, (uint32_t)ctx->r17, (uint32_t)ctx->r16);
}

// updateXwingFlightControls 0x800B48EC
void rs64_th_updateXwingFlightControls_800B48EC(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r17 + 0xE8, (uint32_t)ctx->r18 + 0x14, 0x800A58C4, 0x800A58D0, 0x800A58DC, (uint32_t)ctx->r18 + 0x4, 0.0f, 0.0f);
}

// updateAwingFlightControls 0x800B5D54
void rs64_th_updateAwingFlightControls_800B5D54(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r18 + 0xE8, 0, 0x800A5A44, 0x800A5A4C, 0x800A5A54, 0, 0.0f, 0.0f);
}

// updateYwingFlightControls 0x800B7984
void rs64_th_updateYwingFlightControls_800B7984(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r16 + 0xE8, 0, 0x800A5B88, 0, 0x800A5B90, 0, 1.0f / 3.0f, 0.0f);
}

// updateVwingFlightControls 0x800B9280
void rs64_th_updateVwingFlightControls_800B9280(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f24.fl = rs64_throttle_hook(rdram, ctx->f24.fl, (uint32_t)ctx->r21 + 0xE8, 0, 0x800A5CB0, 0x800A5CB8, 0x800A5CC0, (uint32_t)ctx->r21 + 0x190, 0.0f, 0.0f);
}

// updateFalconFlightControls 0x800BA8F4
void rs64_th_updateFalconFlightControls_800BA8F4(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r17 + 0xE8, (uint32_t)ctx->r18 + 0x4, 0x800A5DD8, 0x800A5DE0, 0x800A5DE8, 0, 0.0f, 0.0f);
}

// updateTieInterceptorFlightControls 0x800BC190
void rs64_th_updateTieInterceptorFlightControls_800BC190(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r17 + 0xE8, (uint32_t)ctx->r18 + 0x4, 0x800A5F40, 0x800A5F48, 0x800A5F50, 0, 0.0f, 0.0f);
}

// updateT16FlightControls 0x800BD148
void rs64_th_updateT16FlightControls_800BD148(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r17 + 0xE8, (uint32_t)ctx->r18 + 0x4, 0x800A604C, 0x800A6054, 0x800A605C, 0, 0.0f, 0.0f);
}

// updateNabooStarfighterFlightControls 0x800BDEB0
void rs64_th_updateNabooStarfighterFlightControls_800BDEB0(uint8_t* rdram, recomp_context* ctx)
{

    ctx->f20.fl = rs64_throttle_hook(rdram, ctx->f20.fl, (uint32_t)ctx->r18 + 0xE8, 0, 0x800A6144, 0x800A6150, 0x800A6154, 0, 0.0f, 0.0f);
}

// updateSnowSpeederFlightControls 0x800ABDA0
void rs64_th_updateSnowSpeederFlightControls_800ABDA0(uint8_t* rdram, recomp_context* ctx)
{

    const int half = MEM_BU(0x2D, ctx->r18) != 0;
    const uint16_t held = MEM_HU(0, (gpr)(int32_t)0x80130B88);
    const uint16_t brakes = MEM_HU(0x14, (gpr)(int32_t)0x8010BE18) | MEM_HU(0x16, (gpr)(int32_t)0x8010BE18);

    const float speed = rs64_throttle_hook(rdram, ctx->f22.fl, (uint32_t)ctx->r19 + 0xE8, 0, half ? 0x800A5318 : 0x800A531C, half ? 0x800A5308 : 0x800A530C, half ? 0x800A5328 : 0x800A532C, 0, 0.0f, 1.0f / 3.0f);

    if (!(held & brakes)) ctx->f22.fl = speed;
}

// Set just before the render paths call the view test; the view test takes it on entry, so its gameplay callers keep the exact test.
static int s_render_view_test_next;
static int s_render_view_test;

// While recording or replaying, the render paths' own tests stay stock so game state never depends on the display settings; a second draw-only pass applies the widening.
static int s_npc_draw_only_pass;
static uint32_t s_npc_view_args[4];

// ROGUESQ_LOG_POP: where the last view test put the object, 1.0 being the 4:3 screen edge.
static float s_view_nx, s_view_ny;
static int s_view_seen;

// The render view test's edge slopes (|x| / z, |y| / z), 0 until one has run.
static float s_view_slope_x, s_view_slope_y;

void rs64_npc_draw_only_mark(int on) {
    s_npc_draw_only_pass = on;
}

// Set while an object the sphere test rejected is drawn because its model box reaches the view: the test's projected position goes to the screen centre.
static int s_npc_box_visible;

void rs64_npc_box_visible_mark(int on) {
    s_npc_box_visible = on;
}

// Set just before the effect handlers' view tests, which take the draw distance far plane like the render paths. Saved $ra can't tell callers apart: jal doesn't write r31.
static int s_effect_view_test_next;
static int s_effect_view_test;

// Set when the last view test failed the game's own far plane; such an object passes only through the draw distance.
static int s_past_stock_far;

// Set for a view test that fails outright: a bomb out of the active range in a recording or replay.
static int s_effect_cull_next;
static int s_effect_cull;

// randomBurstNpcHandlerVariant 0x8004093C
void rs64_th_randomBurstNpcHandlerVariant_8004093C(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// sprayEffectEmitterNpcHandler 0x8005E1A4 (emitter in $s0, position at +0x90). A TIE bomber's bomb (sprite id from loadTieBomberSprite at +0x12) out of the
// active range in a recording or replay belongs to a bomber that is respawned at its start every 21 frames and not drawn, so the bomb is not drawn either.
void rs64_th_sprayEffectEmitterNpcHandler_8005E1A4(uint8_t* rdram, recomp_context* ctx) {

    union { uint32_t u; float f; } bx, bz, px, pz, range_sq, range_scale;
    const gpr emitter = ctx->r16;

    s_effect_view_test_next = 1;

    if (!rs64_ls_session() || MEM_HU(0x12, emitter) != MEM_HU(0, (gpr)(int32_t)0x80139738))
    {
        return;
    }

    bx.u = (uint32_t)MEM_W(0x90, emitter);
    bz.u = (uint32_t)MEM_W(0x98, emitter);
    px.u = (uint32_t)MEM_W(0, (gpr)(int32_t)0x80137DC0);
    pz.u = (uint32_t)MEM_W(0, (gpr)(int32_t)0x80137DC8);
    range_sq.u = (uint32_t)MEM_W(0, (gpr)(int32_t)0x8003A7D8);
    range_scale.u = (uint32_t)MEM_W(0, (gpr)(int32_t)0x8003A7D4);

    const float dx = (bx.f - px.f) * range_scale.f;
    const float dz = (bz.f - pz.f) * range_scale.f;

    s_effect_cull_next = range_sq.f < dx * dx + dz * dz;
}

// updateWalkerParticlePositions 0x8005A9B8
void rs64_th_updateWalkerParticlePositions_8005A9B8(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// randomlyScaledEffectNpcHandler 0x800607D8
void rs64_th_randomlyScaledEffectNpcHandler_800607D8(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// randomlyScaledColoredEffectNpcHandler 0x80060C40
void rs64_th_randomlyScaledColoredEffectNpcHandler_80060C40(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// minimalRandomNpcHandler 0x80060FE0
void rs64_th_minimalRandomNpcHandler_80060FE0(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// explosionEffectNpcHandler 0x80074520
void rs64_th_explosionEffectNpcHandler_80074520(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// randomParticleWithParentNpcHandler 0x800751AC
void rs64_th_randomParticleWithParentNpcHandler_800751AC(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// heavyRandomBurstNpcHandler 0x80075AF4
void rs64_th_heavyRandomBurstNpcHandler_80075AF4(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// heavyMechSubEffectNpcHandler 0x80079958
void rs64_th_heavyMechSubEffectNpcHandler_80079958(uint8_t* rdram, recomp_context* ctx) {

    s_effect_view_test_next = 1;
}

// addNpcToVisibilityBucket 0x80057D84
void rs64_th_addNpcToVisibilityBucket_80057D84(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test_next = 1;
}

// addNpcToVisibilityBucket 0x80057E08
void rs64_th_addNpcToVisibilityBucket_80057E08(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test_next = 1;
}

// addNpcToVisibilityBucket 0x80057E48
void rs64_th_addNpcToVisibilityBucket_80057E48(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test_next = 1;
}


// checkAndReturnByteFlagAsU8's arguments (view, instance, unit, scale): addNpcToVisibilityBucket's own.
static uint32_t s_pre_test_args[4];

// checkAndReturnByteFlagAsU8 entry: the view test walkers and other large units run before their render path, a render test like the rest.
void rs64_th_checkAndReturnByteFlagAsU8_entry(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test_next = 1;
    s_pre_test_args[0] = (uint32_t)ctx->r4;
    s_pre_test_args[1] = (uint32_t)ctx->r5;
    s_pre_test_args[2] = (uint32_t)ctx->r6;
    s_pre_test_args[3] = (uint32_t)ctx->r7;
}

// checkAndReturnByteFlagAsU8 0x80059424 (its view test returned): in a recording or replay the unit's render path stays stock, so one the stock test
// drops gets the draw-only pass at the pose its render path last built, while that pose is still within 1.5 units of the unit.
void rs64_th_checkAndReturnByteFlagAsU8_80059424(uint8_t* rdram, recomp_context* ctx) {

    const uint32_t inst = s_pre_test_args[1];
    const uint32_t unit = s_pre_test_args[2];

    if ((ctx->r2 & 0xFF) || !rs64_ls_any_session() || inst < 0x80000000u || inst >= 0x80800000u || unit < 0x80000000u || unit >= 0x80800000u)
    {
        return;
    }

    union { uint32_t u; float f; } ix, iz, ux, uz;

    ix.u = (uint32_t)MEM_W(0x4C, (gpr)(int32_t)inst);
    iz.u = (uint32_t)MEM_W(0x54, (gpr)(int32_t)inst);
    ux.u = (uint32_t)MEM_W(0x0, (gpr)(int32_t)unit);
    uz.u = (uint32_t)MEM_W(0x8, (gpr)(int32_t)unit);

    if ((ix.f - ux.f) * (ix.f - ux.f) + (iz.f - uz.f) * (iz.f - uz.f) > 2.25f)
    {
        return;
    }

    rs64_npc_draw_only_pass(rdram, ctx, s_pre_test_args);
}

// advanceNpcOnCurvedPath 0x8006C010: the view test of a ground mark (a destroyed structure's scorch), a render test like the rest.
void rs64_th_advanceNpcOnCurvedPath_8006C010(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test_next = 1;
}

// advanceNpcOnCurvedPath 0x8006C018 (the mark's view test returned in $v0): in a recording or replay a mark the stock test drops is tested again widened,
// and if it passes its node ($s1 + 0x20) joins the render list ($s3) as the function's own tail does, without its fade, terrain ray or random numbers.
void rs64_th_advanceNpcOnCurvedPath_8006C018(uint8_t* rdram, recomp_context* ctx) {

    const uint32_t mark = (uint32_t)ctx->r17;
    const uint32_t list = (uint32_t)ctx->r19;

    // A mark with no object to follow ($s2 = 0, placed from its own position at +0x60) is a scorch, not a craft's shadow: the renderer keeps it under ray-traced shadows.
    if (ctx->r18 == 0) rs64_f5_note_ground_mark(mark + 0x20);

    if ((ctx->r2 & 0xFF) || !rs64_ls_any_session() || list == 0 || MEM_H(0x1E, (gpr)(int32_t)mark) == 0)
    {
        return;
    }

    // The mark's matrix (+0x3C) is built only by the stock tail; one never shown yet is all zero and its inverse is NaN.
    if (MEM_W(0x3C, (gpr)(int32_t)mark) == 0 && MEM_W(0x40, (gpr)(int32_t)mark) == 0 && MEM_W(0x44, (gpr)(int32_t)mark) == 0)
    {
        return;
    }

    const recomp_context saved = *ctx;

    ctx->r4 = ctx->r20;
    ctx->r5 = 0;
    ctx->r6 = ADD32(ctx->r29, 0x18);
    ctx->r7 = (gpr)(int32_t)0x3F800000;
    ctx->r29 = ADD32(ctx->r29, -0x40);
    MEM_W(0x10, ctx->r29) = 0;
    s_render_view_test_next = 1;
    rs64_npc_draw_only_mark(1);
    transformVec3ToNpcLocalWithScale(rdram, ctx);
    rs64_npc_draw_only_mark(0);

    const int seen = (ctx->r2 & 0xFF) != 0;

    *ctx = saved;

    if (!seen)
    {
        return;
    }

    const uint32_t node = mark + 0x20u;
    const uint32_t head = (uint32_t)MEM_W(0, (gpr)(int32_t)list);

    MEM_W(0x20, (gpr)(int32_t)mark) = (int32_t)head;

    if (head)
    {
        MEM_W(0x4, (gpr)(int32_t)head) = (int32_t)node;
    }

    MEM_W(0, (gpr)(int32_t)list) = (int32_t)node;
    MEM_W(0x24, (gpr)(int32_t)mark) = 0;
}

// transformVec3ToNpcLocalWithScale entry
void rs64_th_transformVec3ToNpcLocalWithScale_entry(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test = s_render_view_test_next && (s_npc_draw_only_pass || !rs64_ls_any_session());
    s_render_view_test_next = 0;
    s_effect_view_test = s_effect_view_test_next;
    s_effect_view_test_next = 0;
    s_effect_cull = s_effect_cull_next;
    s_effect_cull_next = 0;
    s_past_stock_far = 0;
}

// Render-path view test, RT shadows on: true when the object (camera space at sp+0x10, radius r) is within the shadow keep distance in any direction.
// In VR the keep distance is the far plane and every direction counts, since the head can look anywhere; menus and cutscenes drive no gameplay, so there every test counts.
static int shadow_keep(uint8_t* rdram, recomp_context* ctx, float r)
{

    const int vr = (s_render_view_test || s_effect_view_test || (g_active_overlay > 0)) && rs64_vr_active();
    union { uint32_t u; float f; } far_plane;

    far_plane.u = (uint32_t)MEM_W(0x28, ctx->r17);

    // The far plane is a depth, so the view's corners reach past it in distance: 1.6 covers a 100 degree diagonal.
    const float d = vr ? far_plane.f * rs64_draw_dist() * 1.6f : (s_render_view_test ? rs64_shadow_keep_dist() : 0.0f);
    union { uint32_t u; float f; } x, y, z;

    if (!(d > 0.0f))
    {
        return 0;
    }

    x.u = (uint32_t)MEM_W(0x10, ctx->r29);
    y.u = (uint32_t)MEM_W(0x14, ctx->r29);
    z.u = (uint32_t)MEM_W(0x18, ctx->r29);

    if (!((x.f * x.f + y.f * y.f + z.f * z.f) < (d + r) * (d + r)))
    {
        return 0;
    }

    if (vr)
    {
        return 1;
    }

    // The margins cover the view slopes and the object having moved since they were read.
    const float p[3] = { x.f, y.f, z.f };
    float view[9];

    for (int i = 0; i < 9; ++i)
    {
        union { uint32_t u; float f; } m;
        m.u = (uint32_t)MEM_W(i * 4, ctx->r16);
        view[i] = m.f;
    }

    return rs64_shadow_caster_reaches_view(p, r * 1.25f, view, s_view_slope_x * 1.1f, s_view_slope_y * 1.1f);
}

// Moves a kept object to the screen centre at the near plane (sp+0x10/0x14/0x18), so the rest of the test passes; the caller's depth out was already written.
static void shadow_keep_centre(uint8_t* rdram, recomp_context* ctx)
{

    MEM_W(0x10, ctx->r29) = 0;
    MEM_W(0x14, ctx->r29) = 0;
    MEM_W(0x18, ctx->r29) = MEM_W(0x24, ctx->r17);
}

// transformVec3ToNpcLocalWithScale 0x8001DD70: the sphere test's behind-the-camera check ($f0 = z + r); the near clamp that follows stores near when $f4 < near.
void rs64_th_transformVec3ToNpcLocalWithScale_8001DD70(uint8_t* rdram, recomp_context* ctx)
{

    if (!shadow_keep(rdram, ctx, ctx->f22.fl))
    {
        return;
    }

    shadow_keep_centre(rdram, ctx);
    ctx->f0.fl = 1.0f;
    ctx->f4.fl = 0.0f;
}

// transformVec3ToNpcLocalWithScale 0x8001E064: the point test's behind-the-camera check ($f2 = z, reused as the projection depth).
void rs64_th_transformVec3ToNpcLocalWithScale_8001E064(uint8_t* rdram, recomp_context* ctx)
{

    if (!shadow_keep(rdram, ctx, 0.0f))
    {
        return;
    }

    shadow_keep_centre(rdram, ctx);
    ctx->f2.u32l = (uint32_t)MEM_W(0x24, ctx->r17);
}

// transformVec3ToNpcLocalWithScale 0x8001DEA0: the sphere test's projected x, y and radius ($f10, $f12, $f22); shrinking them widens its field of view.
void rs64_th_transformVec3ToNpcLocalWithScale_8001DEA0(uint8_t* rdram, recomp_context* ctx) {

    s_view_nx = ctx->f10.fl / (ctx->f0.fl * ctx->f2.fl);
    s_view_ny = ctx->f12.fl / ctx->f6.fl;
    s_view_seen = 1;

    if (s_render_view_test || s_effect_view_test || !rs64_ls_session()) {
        ctx->f2.fl *= rs64_cull_widen();
        ctx->f12.fl /= rs64_cull_widen_y();
    }

    if (s_render_view_test) {
        const float m = rs64_shadow_cull_margin();
        union { uint32_t u; float f; } z;

        ctx->f10.fl /= m;
        ctx->f12.fl /= m;
        ctx->f22.fl /= m;

        // $f20 is the projection scale over depth, so this is the view's edge slope as this test applies it.
        z.u = (uint32_t)MEM_W(0x18, ctx->r29);
        const float scale = ctx->f20.fl * z.f;

        if (scale > 1e-4f)
        {
            s_view_slope_x = ctx->f0.fl * ctx->f2.fl * m / scale;
            s_view_slope_y = m / scale;
        }
    }

    if (s_npc_box_visible) {
        ctx->f10.fl = 0.0f;
        ctx->f12.fl = 0.0f;
    }
}

// transformVec3ToNpcLocalWithScale 0x8001E168: the point test's projected x ($f8) and the scale its y is projected with next ($f20).
void rs64_th_transformVec3ToNpcLocalWithScale_8001E168(uint8_t* rdram, recomp_context* ctx) {

    if (s_render_view_test || s_effect_view_test || !rs64_ls_session()) {
        ctx->f2.fl *= rs64_cull_widen();
        ctx->f20.fl /= rs64_cull_widen_y();
    }

    if (s_render_view_test) {
        const float m = rs64_shadow_cull_margin();

        ctx->f8.fl /= m;
        ctx->f20.fl /= m;
    }

    if (s_npc_box_visible) {
        ctx->f8.fl = 0.0f;
        ctx->f20.fl = 0.0f;
    }
}

// Units out of the active range for 21 frames are destroyed and respawned at their start, a loop the stock far plane hid: their range test
// widens with the draw distance in normal play, so a unit in view stays where it is. Units out of view keep the stock range, or the ones left behind fill the object pool.
static int s_unit_active_range = 0;

// isNpcWithinActiveReferenceRange entry
void rs64_th_isNpcWithinActiveReferenceRange_80047D40(uint8_t* rdram, recomp_context* ctx)
{

    s_unit_active_range = 1;
}

// isPointXzWithinRangeOfRef 0x80047DF0: the squared range ($f0) against the squared distance ($f2).
void rs64_th_isPointXzWithinRangeOfRef_80047DF0(uint8_t* rdram, recomp_context* ctx)
{

    const float d = rs64_draw_dist();

    if (s_unit_active_range && d > 1.0f && !rs64_ls_session() && rs64_unit_keeps_far_range(rdram, (uint32_t)ctx->r5)) ctx->f0.fl *= d * d;

    s_unit_active_range = 0;
}

// setupCameraMatrices 0x80016CE0
void rs64_th_setupCameraMatrices_80016CE0(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_draw_dist();
}

// setupCameraMatrices 0x80016D50
void rs64_th_setupCameraMatrices_80016D50(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_draw_dist();
}

// drawSubtitleText 0x80015EF8
void rs64_th_drawSubtitleText_80015EF8(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_mark_element(rdram, ctx);
}

// drawSubtitleText 0x80016C08
void rs64_th_drawSubtitleText_80016C08(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_element_restore(rdram);
}

// handleHUD 0x800C1424
void rs64_th_handleHUD_800C1424(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_layout_show(rdram, ctx);
}

// runPauseMenuStateMachine 0x800C3C74
void rs64_th_runPauseMenuStateMachine_800C3C74(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_layout_hide_emblem(rdram, ctx);
}

// refreshEffectObjectCamerasAndState 0x80053148
void rs64_th_refreshEffectObjectCamerasAndState_80053148(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_shift_radar(rdram, ctx);
}

// The view test's far check ($f2 = depth < $f0 = far): scaled by the draw distance for the render and effect callers.
static void far_check(recomp_context* ctx)
{

    s_past_stock_far |= !(ctx->f2.fl < ctx->f0.fl);

    if (s_render_view_test || s_effect_view_test) ctx->f0.fl *= rs64_draw_dist();

    if (s_effect_cull) ctx->f0.fl = 0.0f;
}

// The view test's camera-space box (+-125 per axis, the reach of convertMat3x4ToN64Mtx's fixed point): widened by the draw distance for the
// render callers, whose far translations RT64 takes from the far-matrix table. Notes an object outside the stock box (camera space at sp+0x10, radius r).
static float view_box_scale(uint8_t* rdram, recomp_context* ctx, float r)
{

    union { uint32_t u; float f; } v;

    for (int i = 0; i < 3; ++i) {
        v.u = (uint32_t)MEM_W(0x10 + 4 * i, ctx->r29);
        s_past_stock_far |= (v.f - r < -125.0f) || (v.f + r > 125.0f);
    }

    return s_render_view_test ? fmaxf(rs64_draw_dist(), 1.0f) : 1.0f;
}

// transformVec3ToNpcLocalWithScale 0x8001DCEC: the sphere test's low bound ($f2), radius $f22.
void rs64_th_transformVec3ToNpcLocalWithScale_8001DCEC(uint8_t* rdram, recomp_context* ctx)
{
    ctx->f2.fl *= view_box_scale(rdram, ctx, ctx->f22.fl);
}

// transformVec3ToNpcLocalWithScale 0x8001DD38: the sphere test's high bound ($f2).
void rs64_th_transformVec3ToNpcLocalWithScale_8001DD38(uint8_t* rdram, recomp_context* ctx)
{

    if (s_render_view_test) ctx->f2.fl *= fmaxf(rs64_draw_dist(), 1.0f);
}

// transformVec3ToNpcLocalWithScale 0x8001DFF4: the point test's low bound ($f0).
void rs64_th_transformVec3ToNpcLocalWithScale_8001DFF4(uint8_t* rdram, recomp_context* ctx)
{
    ctx->f0.fl *= view_box_scale(rdram, ctx, 0.0f);
}

// transformVec3ToNpcLocalWithScale 0x8001E034: the point test's high bound ($f0).
void rs64_th_transformVec3ToNpcLocalWithScale_8001E034(uint8_t* rdram, recomp_context* ctx)
{

    if (s_render_view_test) ctx->f0.fl *= fmaxf(rs64_draw_dist(), 1.0f);
}

// Camera-space translations an N64 matrix can't hold (t * 2^24 must fit 32 bits, so |t| < 128), 16 bytes per slot by matrix address:
// address, x, y, z. RT64's op_01_matrix takes the translation from a slot whose address matches.
#define RS64_FAR_MTX_TABLE RS64_HR_FAR_MTX
#define RS64_FAR_MTX_SLOTS 0x1000u
_Static_assert(RS64_FAR_MTX_TABLE + RS64_FAR_MTX_SLOTS * 16 <= RS64_HR_FAR_MTX_END, "far matrix table outgrew its host RAM range");

// convertMat3x4ToN64Mtx 0x80018DEC: translation in $f4/$f6/$f8, destination in $a0. Out of range: saved to the table and clamped for the pack.
void rs64_th_convertMat3x4ToN64Mtx_80018DEC(uint8_t* rdram, recomp_context* ctx)
{

    static int s_registered;
    const uint32_t dst = (uint32_t)ctx->r4;
    const gpr slot = (gpr)(int32_t)(RS64_FAR_MTX_TABLE + ((dst >> 6) & (RS64_FAR_MTX_SLOTS - 1)) * 16);
    fpr* t[3] = { &ctx->f4, &ctx->f6, &ctx->f8 };
    int outside = 0;

    for (int i = 0; i < 3; ++i) {
        outside |= !(fabsf(t[i]->fl) < 127.0f);
    }

    if (!outside) {
        if ((uint32_t)MEM_W(0, slot) == dst) MEM_W(0, slot) = 0;

        return;
    }

    if (!s_registered) {
        rs64_snapshot_add_range(RS64_FAR_MTX_TABLE - 0x80000000u, RS64_FAR_MTX_TABLE - 0x80000000u + RS64_FAR_MTX_SLOTS * 16);
        s_registered = 1;
    }

    MEM_W(0, slot) = (int32_t)dst;

    for (int i = 0; i < 3; ++i) {
        MEM_W(4 + 4 * i, slot) = (int32_t)t[i]->u32l;
        t[i]->fl = fminf(fmaxf(t[i]->fl, -127.0f), 127.0f);
    }
}

// transformVec3ToNpcLocalWithScale 0x8001DDA0
void rs64_th_transformVec3ToNpcLocalWithScale_8001DDA0(uint8_t* rdram, recomp_context* ctx)
{
    far_check(ctx);
}

// transformVec3ToNpcLocalWithScale 0x8001E078
void rs64_th_transformVec3ToNpcLocalWithScale_8001E078(uint8_t* rdram, recomp_context* ctx)
{
    far_check(ctx);
}

// selectMeshLodAndSubmitForRender 0x80058264: the model's per-frame flag toggle runs when $v1 == 0x80000; skipped for an object past the game's far plane.
void rs64_th_selectMeshLodAndSubmitForRender_80058264(uint8_t* rdram, recomp_context* ctx)
{

    if (s_past_stock_far) {
        ctx->r3 = 0;
    }
}

// Objects past the game's far plane drawn with the far-plane scale: their instance matrix (+0x28) rotation rows as the culled path built them,
// put back once the frame's scene graph has been converted, so gameplay reads the stock matrix.
#define RS64_INFLATED_MAX 256
static struct { uint32_t addr; uint32_t rows[9]; } s_inflated[RS64_INFLATED_MAX];
static int s_inflated_count;

// selectMeshLodAndSubmitForRender 0x80058304: after the instance matrix ($s1+0x28) is built with scale $f22. An object past the game's far plane
// gets the scale a drawn object has at the far plane ($f22 + $f20) for this frame's draw only.
void rs64_th_selectMeshLodAndSubmitForRender_80058304(uint8_t* rdram, recomp_context* ctx)
{

    const gpr m = ctx->r17 + 0x28;
    union { uint32_t u; float f; } v;

    if (!s_past_stock_far || s_inflated_count >= RS64_INFLATED_MAX || !(ctx->f22.fl != 0.0f))
    {
        return;
    }

    const float k = (ctx->f22.fl + ctx->f20.fl) / ctx->f22.fl;

    s_inflated[s_inflated_count].addr = (uint32_t)m;

    for (int i = 0; i < 9; ++i) {
        v.u = (uint32_t)MEM_W(4 * i, m);
        s_inflated[s_inflated_count].rows[i] = v.u;
        v.f *= k;
        MEM_W(4 * i, m) = (int32_t)v.u;
    }

    s_inflated_count++;
}

// runInMissionFrame 0x800FAC68
void rs64_th_runInMissionFrame_800FAC68(uint8_t* rdram, recomp_context* ctx) {

    rs64_standins_submit(rdram, ctx);
}

// setupCameraMatrices 0x800178E4: the scene graph has been converted to the display list, so the radar node and the inflated matrices go back.
void rs64_th_setupCameraMatrices_800178E4(uint8_t* rdram, recomp_context* ctx)
{

    rs64_hud_radar_restore(rdram);

    for (int n = 0; n < s_inflated_count; ++n) {
        for (int i = 0; i < 9; ++i) {
            MEM_W(4 * i, (gpr)(int32_t)s_inflated[n].addr) = (int32_t)s_inflated[n].rows[i];
        }
    }

    s_inflated_count = 0;
}

// selectMeshLodAndSubmitForRender 0x800582F0: a drawn object's instance matrix scale gains a depth term ($f0); collision reads that matrix, so an
// object past the game's far plane keeps the culled path's scale (the 0x80058304 hook draws it inflated).
void rs64_th_selectMeshLodAndSubmitForRender_800582F0(uint8_t* rdram, recomp_context* ctx)
{

    if (s_past_stock_far) {
        ctx->f0.fl = 0.0f;
    }
}

// addNpcToVisibilityBucket 0x80057C90
void rs64_th_addNpcToVisibilityBucket_80057C90(uint8_t* rdram, recomp_context* ctx)
{

    if (s_npc_draw_only_pass)
    {
        return;
    }

    s_npc_view_args[0] = (uint32_t)ctx->r4;
    s_npc_view_args[1] = (uint32_t)ctx->r5;
    s_npc_view_args[2] = (uint32_t)ctx->r6;
    s_npc_view_args[3] = (uint32_t)ctx->r7;
    s_view_seen = 0;

    rs64_f5_cable_submit((uint32_t)MEM_W(0, (gpr)(int32_t)0x8010B6E0), (uint32_t)ctx->r5, (uint32_t)MEM_W(0, (gpr)(int32_t)0x8010B6E8));
}

// LOD depth ($f2): divided by the draw distance; an object kept behind the camera for shadows (negative depth) uses its distance, not the closest LOD.
static void lod_depth(recomp_context* ctx)
{

    if ((ctx->f2.fl < 0.0f) && ((rs64_shadow_keep_dist() > 0.0f) || rs64_vr_active())) ctx->f2.fl = -ctx->f2.fl;

    ctx->f2.fl /= rs64_draw_dist();
}

// addNpcToVisibilityBucket 0x80057EAC
void rs64_th_addNpcToVisibilityBucket_80057EAC(uint8_t* rdram, recomp_context* ctx) {

    lod_depth(ctx);
}

// selectMeshLodAndSubmitForRender 0x8005813C
void rs64_th_selectMeshLodAndSubmitForRender_8005813C(uint8_t* rdram, recomp_context* ctx) {

    lod_depth(ctx);
}

// buildVisibleTerrainGridAroundCamera 0x8004392C
void rs64_th_buildVisibleTerrainGridAroundCamera_8004392C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_terrain_dist();
}

// scanConvertTriangleToSpanTable 0x800425D8
void rs64_th_scanConvertTriangleToSpanTable_800425D8(uint8_t* rdram, recomp_context* ctx) {

    ctx->r12 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r12);
}

// scanConvertTriangleToSpanTable 0x800425E0
void rs64_th_scanConvertTriangleToSpanTable_800425E0(uint8_t* rdram, recomp_context* ctx) {

    ctx->r8 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r8);
}

// scanConvertTriangleToSpanTable 0x800425E8
void rs64_th_scanConvertTriangleToSpanTable_800425E8(uint8_t* rdram, recomp_context* ctx) {

    ctx->r7 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r7);
}

// scanConvertTriangleToSpanTable 0x80042720
void rs64_th_scanConvertTriangleToSpanTable_80042720(uint8_t* rdram, recomp_context* ctx) {

    ctx->r12 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r12);
}

// scanConvertTriangleToSpanTable 0x80042728
void rs64_th_scanConvertTriangleToSpanTable_80042728(uint8_t* rdram, recomp_context* ctx) {

    ctx->r8 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r8);
}

// scanConvertTriangleToSpanTable 0x80042730
void rs64_th_scanConvertTriangleToSpanTable_80042730(uint8_t* rdram, recomp_context* ctx) {

    ctx->r7 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r7);
}

// rasterizeEdgeXSpansAscending 0x80042000
void rs64_th_rasterizeEdgeXSpansAscending_80042000(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansAscending 0x80042050
void rs64_th_rasterizeEdgeXSpansAscending_80042050(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansAscending 0x80042078
void rs64_th_rasterizeEdgeXSpansAscending_80042078(uint8_t* rdram, recomp_context* ctx) {

    ctx->r3 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r3);
}

// rasterizeEdgeXSpansAscending 0x800420A4
void rs64_th_rasterizeEdgeXSpansAscending_800420A4(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansAscending 0x800420CC
void rs64_th_rasterizeEdgeXSpansAscending_800420CC(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansDescending 0x80042174
void rs64_th_rasterizeEdgeXSpansDescending_80042174(uint8_t* rdram, recomp_context* ctx) {

    ctx->r3 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r3);
}

// rasterizeEdgeXSpansDescending 0x800421A0
void rs64_th_rasterizeEdgeXSpansDescending_800421A0(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansDescending 0x800421CC
void rs64_th_rasterizeEdgeXSpansDescending_800421CC(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansDescending 0x80042224
void rs64_th_rasterizeEdgeXSpansDescending_80042224(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// rasterizeEdgeXSpansDescending 0x80042274
void rs64_th_rasterizeEdgeXSpansDescending_80042274(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r2);
}

// binPolygonIntoTerrainGrid 0x80042A4C
void rs64_th_binPolygonIntoTerrainGrid_80042A4C(uint8_t* rdram, recomp_context* ctx) {

    ctx->r10 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r10);
}

// binPolygonIntoTerrainGrid 0x80042A54
void rs64_th_binPolygonIntoTerrainGrid_80042A54(uint8_t* rdram, recomp_context* ctx) {

    ctx->r9 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r9);
}

// streamTerrainGridCellsByDistance 0x80042CF4
void rs64_th_streamTerrainGridCellsByDistance_80042CF4(uint8_t* rdram, recomp_context* ctx) {

    ctx->r13 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r13);
}

// streamTerrainGridCellsByDistance 0x80042D24
void rs64_th_streamTerrainGridCellsByDistance_80042D24(uint8_t* rdram, recomp_context* ctx) {

    ctx->r10 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r10);
}

// streamTerrainGridCellsByDistance 0x80042D4C
void rs64_th_streamTerrainGridCellsByDistance_80042D4C(uint8_t* rdram, recomp_context* ctx) {

    ctx->r14 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r14);
}

// buildGridCellMeshForFace 0x80043534
void rs64_th_buildGridCellMeshForFace_80043534(uint8_t* rdram, recomp_context* ctx) {

    ctx->r8 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r8);
}

// buildGridCellMeshForFace 0x8004368C
void rs64_th_buildGridCellMeshForFace_8004368C(uint8_t* rdram, recomp_context* ctx) {

    ctx->r7 = (gpr)(int32_t)rs64_tgrid_base((uint32_t)ctx->r7);
}

// loadLevelAssets 0x800453C8
void rs64_th_loadLevelAssets_800453C8(uint8_t* rdram, recomp_context* ctx) {

    rs64_tgrid_clear(rdram);
}

// buildVisibleTerrainGridAroundCamera 0x80043A84
void rs64_th_buildVisibleTerrainGridAroundCamera_80043A84(uint8_t* rdram, recomp_context* ctx) {

    rs64_tgrid_clamp_polygon(rdram);
}

// loadLevelAssets 0x800453D8
void rs64_th_loadLevelAssets_800453D8(uint8_t* rdram, recomp_context* ctx) {

    ctx->r16 = (gpr)(int32_t)rs64_tgrid_budget((uint32_t)ctx->r16);
}

// loadLevelAssets 0x800454D0
void rs64_th_loadLevelAssets_800454D0(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_level_load(rdram, ctx->f0.fl);
}

// setViewStateBytesAndFadeScale entry
void rs64_th_setViewStateBytesAndFadeScale_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_fog_color(rdram, ctx);
}

// loadLevelAssets 0x800454F8
void rs64_th_loadLevelAssets_800454F8(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_clear_color(ctx);
}

// slotEffectHandlerDispatch 0x800A72B0
void rs64_th_slotEffectHandlerDispatch_800A72B0(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_clear_color(ctx);
}

// runInMissionFrame 0x800FAD6C
void rs64_th_runInMissionFrame_800FAD6C(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_clear_color(ctx);
}

// loadSkyHorizonHob 0x8005B184
void rs64_th_loadSkyHorizonHob_8005B184(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_horizon_color(rdram, (uint32_t)ctx->r17);
}

// loadPlayerStartPosition 0x800B0060
void rs64_th_loadPlayerStartPosition_800B0060(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_flight_bounds(rdram);
}

// initGridLayerFromLevelData entry
void rs64_th_initGridLayerFromLevelData_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_level_set(0);
}

// initGridLayerFromLevelData 0x80045818
void rs64_th_initGridLayerFromLevelData_80045818(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_level_set(1);
}

// updatePlayerCraftPhysics 0x800B2910
void rs64_th_updatePlayerCraftPhysics_800B2910(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_probe(1);
}

// updatePlayerCraftPhysics 0x800B2918
void rs64_th_updatePlayerCraftPhysics_800B2918(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_probe(0);
}

// tickCutsceneObject 0x800AF38C
void rs64_th_tickCutsceneObject_800AF38C(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_probe(1);
}

// tickCutsceneObject 0x800AF394
void rs64_th_tickCutsceneObject_800AF394(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_probe(0);
}

// tickCutsceneObject 0x800AF428
void rs64_th_tickCutsceneObject_800AF428(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_probe(1);
}

// tickCutsceneObject 0x800AF430
void rs64_th_tickCutsceneObject_800AF430(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_probe(0);
}

// sampleTerrainAtNpcPosition 0x80069830
void rs64_th_sampleTerrainAtNpcPosition_80069830(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_swept(rdram, ctx);
}

// sampleTerrainAtNpcPosition 0x800698B0
void rs64_th_sampleTerrainAtNpcPosition_800698B0(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_swept_out(rdram, ctx);
}

// sampleTerrainSurfaceAtWorldXz 0x80068A88
void rs64_th_sampleTerrainSurfaceAtWorldXz_80068A88(uint8_t* rdram, recomp_context* ctx) {

    rs64_water_ground(rdram, ctx);
}

// cinematicSplineWalkerNpcHandler 0x8005C2F0
void rs64_th_cinematicSplineWalkerNpcHandler_8005C2F0(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_clouds_load(rdram, ctx);
}

// updateWalkerParticlePositions entry
void rs64_th_updateWalkerParticlePositions_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_env_clouds_tick(rdram, ctx);
}

// computeGridLayerScrollOffset 0x800456D4
void rs64_th_computeGridLayerScrollOffset_800456D4(uint8_t* rdram, recomp_context* ctx) {

    const float td = rs64_terrain_dist();
    ctx->f0.fl *= td * td;
}

// setupCutsceneLevel 0x800A6D3C
void rs64_th_setupCutsceneLevel_800A6D3C(uint8_t* rdram, recomp_context* ctx) {

    rs64_cutscene_level_load(1);
}

// setupCutsceneLevel 0x800A6D44
void rs64_th_setupCutsceneLevel_800A6D44(uint8_t* rdram, recomp_context* ctx) {

    rs64_cutscene_level_load(0);
}

// streamTerrainGridCellsByDistance 0x80042DDC
void rs64_th_streamTerrainGridCellsByDistance_80042DDC(uint8_t* rdram, recomp_context* ctx) {

    rs64_tgrid_budget_probe((uint32_t)ctx->r7, (uint32_t)ctx->r2);
}

// buildVisibleTerrainGridAroundCamera 0x80043A8C
void rs64_th_buildVisibleTerrainGridAroundCamera_80043A8C(uint8_t* rdram, recomp_context* ctx)
{

    rs64_terrain_full_band(rdram);

    rs64_terrain_grid_log(MEM_W(0, (gpr)(int32_t)0x80132DB0), MEM_W(0, (gpr)(int32_t)0x80132DB4), MEM_W(0, (gpr)(int32_t)0x80132DB8), MEM_W(0, (gpr)(int32_t)0x80132DBC), MEM_HU(0, (gpr)(int32_t)0x80130C4C), MEM_HU(0, (gpr)(int32_t)0x80136DF8), MEM_HU(0, (gpr)(int32_t)0x80136DFA));
}

// setupCameraMatrices 0x800170D0
void rs64_th_setupCameraMatrices_800170D0(uint8_t* rdram, recomp_context* ctx) {

    rs64_fog_color_note(rdram);
    ctx->f4.fl *= rs64_fog_dist();
}

// setupCameraMatrices 0x80017168
void rs64_th_setupCameraMatrices_80017168(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_fog_dist();
}

// cutsceneActorNpcHandler 0x80044924
void rs64_th_cutsceneActorNpcHandler_80044924(uint8_t* rdram, recomp_context* ctx) {

    rs64_fog_probe(rdram);
}

// linkDirectionalTrailSegments 0x8005B418
void rs64_th_linkDirectionalTrailSegments_8005B418(uint8_t* rdram, recomp_context* ctx)
{
    if ((rs64_cull_widen() > 1.0f) || rs64_vr_active()) {
        ctx->r7 = 0;
        ctx->r6 = 7;
    }
}

// buildVisibleTerrainGridAroundCamera 0x8004395C
void rs64_th_buildVisibleTerrainGridAroundCamera_8004395C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f6.fl *= rs64_cull_widen();
}

// addNpcToVisibilityBucket 0x8005804C (exit): an object the stock test rejected gets the widened draw-only pass.
void rs64_th_addNpcToVisibilityBucket_8005804C(uint8_t* rdram, recomp_context* ctx) {

    if (s_npc_draw_only_pass)
    {
        return;
    }

    const int drawn = (ctx->r2 != 0) || (rs64_ls_any_session() && rs64_npc_draw_only_pass(rdram, ctx, s_npc_view_args)) || rs64_npc_box_pass(rdram, ctx, s_npc_view_args);

    if (drawn)
    {
        rs64_unit_drawn_note(rdram, s_npc_view_args[2]);
    }

    rs64_pop_note(rdram, ctx, s_npc_view_args[1], s_npc_view_args[2], drawn, s_view_seen, s_view_nx, s_view_ny);
}

// projectModelBoundsToScreen 0x80065FE4: the corner just moved to camera space ($s0, x first).
void rs64_th_projectModelBoundsToScreen_80065FE4(uint8_t* rdram, recomp_context* ctx) {

    union { uint32_t u; float f; } x;

    x.u = (uint32_t)MEM_W(0, ctx->r16);
    x.f /= rs64_cull_widen();
    MEM_W(0, ctx->r16) = (int32_t)x.u;
}

// projectModelBoundsToScreen entry: returns 1 (visible) in VR.
int rs64_th_projectModelBoundsToScreen_entry(uint8_t* rdram, recomp_context* ctx)
{

    if (!rs64_vr_active())
    {
        return 0;
    }

    ctx->r2 = 1;
    return 1;
}

// timeSnapshotFiller 0x8000BF40: the snapshot ($s0) holds the time since the last frame (+0x20) and the VI period (+0x1C). A fixed step sets one paced frame:
// the period times the VIs a frame waits for (0x80128EAF), which every caller's rounding keeps as is.
void rs64_th_timeSnapshotFiller_8000BF40(uint8_t* rdram, recomp_context* ctx)
{

    union { uint32_t u; float f; } period, step;

    if (!rs64_fixed_step())
    {
        return;
    }

    period.u = (uint32_t)MEM_W(0x1C, ctx->r16);
    step.f = period.f * (float)MEM_BU(0, 0x80128EAF);

    MEM_W(0x20, ctx->r16) = (int32_t)step.u;
}

// updateHangarBayScene 0x800AD68C: the camera's roll (a1), which banks it into each swing; VR keeps the horizon level.
void rs64_th_updateHangarBayScene_800AD68C(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_vr_active())
    {
        ctx->r5 = 0;
    }
}

// updateHangarBayScene 0x800AD72C: the camera position (a1-a3) with the idle bob on x and z; VR uses the eye at 0x800CD810 without it.
void rs64_th_updateHangarBayScene_800AD72C(uint8_t* rdram, recomp_context* ctx)
{

    if (!rs64_vr_active())
    {
        return;
    }

    ctx->r5 = MEM_W(0, 0x800CD810);
    ctx->r7 = MEM_W(8, 0x800CD810);
}

// refreshEffectObjectCamerasAndState 0x80053090: the cockpit root ($v0, camera entry $s1 +0x6C) about to be drawn. Its model (the root's first child,
// world position at +0x40) slides with the stick while the cockpit camera stays fixed to the craft; VR puts both back on the craft (active view node
// +0x70 is the craft matrix, position +0x24).
void rs64_th_refreshEffectObjectCamerasAndState_80053090(uint8_t* rdram, recomp_context* ctx)
{

    if (!rs64_vr_active())
    {
        return;
    }

    rs64_cockpit_mark();

    const uint32_t cockpit = (uint32_t)ctx->r2;
    const uint32_t model = (uint32_t)MEM_W(0, cockpit);
    const uint32_t view = (uint32_t)MEM_W(4, ctx->r17);
    const uint32_t craft = view ? (uint32_t)MEM_W(0x70, view) : 0;

    if (!craft)
    {
        return;
    }

    MEM_W(0x40, cockpit) = MEM_W(0x24, craft);
    MEM_W(0x44, cockpit) = MEM_W(0x28, craft);
    MEM_W(0x48, cockpit) = MEM_W(0x2C, craft);

    if (model)
    {
        MEM_W(0x40, model) = MEM_W(0x24, craft);
        MEM_W(0x44, model) = MEM_W(0x28, craft);
        MEM_W(0x48, model) = MEM_W(0x2C, craft);
    }
}

// initPlayerCraftMovementMode 0x800B3838: the start view (STANDARD, 2) was just stored at $s0 + 0x1C8; STARTING VIEW replaces it.
void rs64_th_initPlayerCraftMovementMode_800B3838(uint8_t* rdram, recomp_context* ctx)
{

    rs64_start_view(rdram, ctx);
}

// updateMultiNodeAudioListeners 0x80050A98 (the view-switch handler's exit): VIEW IN / VIEW OUT snap instead of blending.
void rs64_th_updateMultiNodeAudioListeners_80050A98(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;
    rs64_view_snap(rdram);
}

// updatePlayerCraftPhysics 0x800B20D4: $f20 is the stick turn's roll rate (the R roll takes another path).
void rs64_th_updatePlayerCraftPhysics_800B20D4(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_auto_bank_off(rdram)) {
        ctx->f20.fl = 0.0f;
    }
}

// updatePlayerCraftPhysics 0x800B22B8: a turn against the bank was just halved ($f22 *= $f0); level wings read as banked right, so a flat turn left would always be.
void rs64_th_updatePlayerCraftPhysics_800B22B8(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_auto_bank_off(rdram)) {
        ctx->f22.fl /= ctx->f0.fl;
    }
}

// updatePlayerCraftPhysics 0x800B31A0: $f6 is the bank the stick asks for, which the 60-degree clamp then rolls the craft toward.
void rs64_th_updatePlayerCraftPhysics_800B31A0(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_auto_bank_off(rdram)) {
        ctx->f6.fl = 0.0f;
    }
}

// spawnScatteredDebrisParticles 0x80052074: the spin-out camera is set (or the cockpit kept); VR swaps in the crash camera.
void rs64_th_spawnScatteredDebrisParticles_80052074(uint8_t* rdram, recomp_context* ctx)
{

    rs64_vr_death_camera(rdram, ctx);
}

// runMenuShipSelectScreen 0x800C14A8
void rs64_th_runMenuShipSelectScreen_800C14A8(uint8_t* rdram, recomp_context* ctx)
{

    rs64_credits_wait_vi_cadence(rdram, ctx);
}

// menuOverlayInit entry
int rs64_th_menuOverlayInit_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_dbg_log4("menuOverlayInit", (unsigned)ctx->r5, (unsigned)ctx->r6, 0, 0);
    g_current_scene = (int)(unsigned)ctx->r5;

    if (rs64_nav_skip_front_end(rdram)) return 1;

    // Skip Intro: the boot attribution screens (action 9) are left out.
    if (ctx->r5 == 9 && rs64_skip_intro())
    {
        g_current_scene = -1;
        return 1;
    }

    rs64_mod_levels_menu((int)ctx->r5);
    rs64_ships_menu((int)ctx->r5);

    return 0;
}

// mainBootstrapWorker entry
void rs64_th_mainBootstrapWorker_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_worker_stack_entry((uint32_t)ctx->r29);
}

// musyxKeyOnVoice entry
int rs64_th_musyxKeyOnVoice_entry(uint8_t* rdram, recomp_context* ctx)
{

    return MEM_HU(ctx->r4, 0X60) == 0 ? 1 : 0;
}

// musyxSynthFrame 0x8009138C: $v1 = the ring write index, $s4 = where to stop
void rs64_th_musyxSynthFrame_8009138C(uint8_t* rdram, recomp_context* ctx)
{

    uint32_t write = (uint32_t)ctx->r3;

    ctx->r20 = rs64_audio_ring_stop(&write, MEM_BU(0, (gpr)(int32_t)0x801496F0));
    ctx->r3 = write;
    MEM_H(0, (gpr)(int32_t)0x80149988) = (int16_t)write;
}

// musyxSynthFrame 0x80091798
void rs64_th_musyxSynthFrame_80091798(uint8_t* rdram, recomp_context* ctx) {

    uint32_t cb = (uint32_t)(uint64_t)ctx->r2;

    if (cb >= 0x80000400u && cb < 0x80110000u) {
        ctx->r4 = ctx->r16;   // delay slot: a0 = s0
        LOOKUP_FUNC(ctx->r2)(rdram, ctx);
    }
}

// loadOverlay 0x80000B3C
void rs64_th_loadOverlay_80000B3C(uint8_t* rdram, recomp_context* ctx) {

    rs64_load_overlay((unsigned int)ctx->r16);
    rs64_rate_reset(rdram);
}

// buildAndRegisterDefaultMaterial 0x80018098: the free list head was just set
void rs64_th_buildAndRegisterDefaultMaterial_80018098(uint8_t* rdram, recomp_context* ctx) {

    (void)ctx;
    rs64_grow_dl_pool(rdram);
}

// rs_malloc 0x80001C74
void rs64_th_rs_malloc_80001C74(uint8_t* rdram, recomp_context* ctx)
{

    gpr addr = ctx->r18;
    gpr size = ctx->r16;
    uint32_t addr32 = (uint32_t)addr;
    uint32_t size32 = (uint32_t)size;

    if ((addr32 & 0xE0000000u) == 0x80000000u && addr32 < 0x80800000u && size32 > 0 && size32 < 0x100000u && addr32 + size32 <= 0x80800000u)
    {
        for (uint32_t i = 0; i < size32; ++i) MEM_B(i, addr) = 0;
    }
}

// saveServiceWorker 0x8006F2CC
int rs64_th_saveServiceWorker_8006F2CC(uint8_t* rdram, recomp_context* ctx) {
    return 1;
}

// cinematicLoopBody 0x800A6084: $f0 is the speech volume from the overlay's strength.
void rs64_th_cinematicLoopBody_800A6084(uint8_t* rdram, recomp_context* ctx)
{
    (void)rdram;

    if (rs64_cut_fade_active())
        ctx->f0.fl = 1.0f;
}

// spawnCutsceneEffectsAndCues 0x800A8AB8: $v1 is the event's type.
void rs64_th_spawnCutsceneEffectsAndCues_800A8AB8(uint8_t* rdram, recomp_context* ctx)
{
    (void)rdram;

    if ((uint32_t)ctx->r3 == 0x17)
        rs64_cut_fade_request();
}

// cinematicLoopBody 0x800A6024
void rs64_th_cinematicLoopBody_800A6024(uint8_t* rdram, recomp_context* ctx)
{
    // Freeze watchdog: host poll dumps the stack if no tick for 2s.
    static unsigned s_watchdog_count = 0;
    rs64_cine_iter_tick(++s_watchdog_count);

    rs64_cine_pause_point(rdram);
    rs64_cut_fade_tick(rdram, ctx);

    // Diagnostic: iterations + gate/cineState. ROGUESQ_LOG_HOOKS=1.
    if (rs64_dbg_hooks_on()) {
        static int s_count = 0;
        int n = ++s_count;

        if (n <= 4 || (n & 127) == 0)
        {

            // gate (0x800A6268): 0x800B0B28 < cutscene[0x44]-0xA
            unsigned gateCtr = (unsigned)MEM_W(0XB28, S32(0X800B << 16));
            unsigned cutscene  = (unsigned)MEM_W(0X1904, S32(0X800B << 16));
            unsigned cuts_44 = 0;

            if (cutscene >= 0x80000000u && cutscene < 0x80800000u) {
                cuts_44 = (unsigned)MEM_W(0X44, (int64_t)(int32_t)cutscene);
            }

            unsigned cineState = (unsigned)MEM_W(0X934, S32(0X800B << 16));
            rs64_dbg_log4("cineLoopIter n gateCtr cuts44 cineState", n, gateCtr, cuts_44, cineState);
        }
    }
}

// waitForMusyXAudioTaskDone 0x80091ED0
void rs64_th_waitForMusyXAudioTaskDone_80091ED0(uint8_t* rdram, recomp_context* ctx) {
    osYieldThread_recomp(rdram, ctx);
}

// anyAudioSlotActive entry
void rs64_th_anyAudioSlotActive_entry(uint8_t* rdram, recomp_context* ctx) {
    osYieldThread_recomp(rdram, ctx);
}

// shutdownMusyXVoices 0x8009BCEC
void rs64_th_shutdownMusyXVoices_8009BCEC(uint8_t* rdram, recomp_context* ctx) {
    osYieldThread_recomp(rdram, ctx);
}

// setActiveRenderListPtr entry: no camera clear list, so emitFrameRdpInitDl clears the whole screen.
void rs64_th_setActiveRenderListPtr_entry(uint8_t* rdram, recomp_context* ctx) {

    ctx->r4 = 0;
}

// reclaimDisplayListChunk entry
void rs64_th_reclaimDisplayListChunk_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_wait_gfx_parse_yield(rdram, ctx);
}

// drainMeshReleaseQueue entry
void rs64_th_drainMeshReleaseQueue_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_wait_gfx_parse_yield(rdram, ctx);
}

// heapFreeListInsert entry
void rs64_th_heapFreeListInsert_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_wait_gfx_parse_yield(rdram, ctx);
}

// beginFrameDLChunk entry
void rs64_th_beginFrameDLChunk_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_wait_gfx_parse_yield(rdram, ctx);
}

// emitFrameRdpInitDl entry
void rs64_th_emitFrameRdpInitDl_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_wait_gfx_parse_yield(rdram, ctx);
}

// setupMenuData 0x800BAF70
void rs64_th_setupMenuData_800BAF70(uint8_t* rdram, recomp_context* ctx) {

    const int n = rs64_menu_install_main(rdram);

    // A mod page (id 13+) skipped the per-menu builders with $s3 = 0; the tail's active-mask loop counts $s3, not +0x95.
    if (n >= 0) ctx->r19 = n;
}

// applyLevelScreenAndCameraSettings entry
void rs64_th_applyLevelScreenAndCameraSettings_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_menu_hires_apply(rdram);
}

// A volume slider end label ($a1) is centred on x ($a3), so one longer than the game's 3-letter OFF/MAX moves out by half its extra width (about 8 units a letter).
static int slider_label_shift(uint8_t* rdram, recomp_context* ctx)
{

    int len = 0;

    while (len < 32 && MEM_BU(len, ctx->r5) != 0) len++;

    return len > 3 ? (len - 3) * 4 : 0;
}

// menuControllerInput 0x800B7620: draws the slider's low-end label.
void rs64_th_menuControllerInput_800B7620(uint8_t* rdram, recomp_context* ctx) {

    ctx->r7 = (gpr)(int32_t)((int32_t)ctx->r7 - slider_label_shift(rdram, ctx));
}

// menuControllerInput 0x800B7640: draws the slider's high-end label.
void rs64_th_menuControllerInput_800B7640(uint8_t* rdram, recomp_context* ctx) {

    ctx->r7 = (gpr)(int32_t)((int32_t)ctx->r7 + slider_label_shift(rdram, ctx));
}

// menuControllerInput 0x800B51B8
void rs64_th_menuControllerInput_800B51B8(uint8_t* rdram, recomp_context* ctx) {

    rs64_menu_confirm_sound(rdram, ctx);
    rs64_menu_confirm_main(rdram);
    rs64_nav_menu_page(rdram);
}

// bsearchFactor5TableByU16Key entry
int rs64_th_bsearchFactor5TableByU16Key_entry(uint8_t* rdram, recomp_context* ctx)
{

    return rs64_menu_sfx_swap(ctx);
}

// menuControllerInput 0x800B4CA8
int rs64_th_menuControllerInput_800B4CA8(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MENU_INPUT, rdram, ctx)) return 1;

    return 0;
}

// menuControllerInput 0x800B5428
int rs64_th_menuControllerInput_800B5428(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MENU_PILOT_CHOSEN, rdram, ctx)) return 1;

    return 0;
}

// updateMenuPerFrame entry
int rs64_th_updateMenuPerFrame_entry(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MENU_FRAME, rdram, ctx)) return 1;

    return 0;
}

// initAllPlayersHudTracking entry
void rs64_th_initAllPlayersHudTracking_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_controls_force_luke(rdram);
}

// controllerSettingsScreen entry
int rs64_th_controllerSettingsScreen_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_controls_menu_active();
}

// loadControllerModel 0x800C4BD8
void rs64_th_loadControllerModel_800C4BD8(uint8_t* rdram, recomp_context* ctx) {

    rs64_controls_load_models(rdram, ctx);
}

// initOrUpdatePauseScreenDim 0x800C2660
void rs64_th_initOrUpdatePauseScreenDim_800C2660(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_slider_load(rdram, ctx);
}

// initOrUpdatePauseScreenDim 0x800C27CC
void rs64_th_initOrUpdatePauseScreenDim_800C27CC(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_slider_store(rdram, ctx);
}

// initOrUpdatePauseScreenDim 0x800C2844: the cursor steps up
void rs64_th_initOrUpdatePauseScreenDim_800C2844(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_list_step(rdram, ctx, -1);
}

// initOrUpdatePauseScreenDim 0x800C28D0: the cursor steps down
void rs64_th_initOrUpdatePauseScreenDim_800C28D0(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_list_step(rdram, ctx, 1);
}

// runPauseMenuStateMachine 0x800C3418
void rs64_th_runPauseMenuStateMachine_800C3418(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_slider_bar(rdram, ctx);
}

// runPauseMenuStateMachine 0x800C3314
void rs64_th_runPauseMenuStateMachine_800C3314(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_slider_ends(rdram, ctx);
}

// easeT16AnimationKeyframe entry
int rs64_th_easeT16AnimationKeyframe_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_controls_menu_active();
}

// menuControllerInput 0x800B5920
void rs64_th_menuControllerInput_800B5920(uint8_t* rdram, recomp_context* ctx) {

    rs64_slider_redirect(rdram, (unsigned)ctx->r29);
}

// menuControllerInput 0x800B4E64
void rs64_th_menuControllerInput_800B4E64(uint8_t* rdram, recomp_context* ctx)
{

    rs64_menu_input_state(rdram, ctx);
}

// menuControllerInput entry: the front end's rand calls pick the backdrops.
void rs64_th_menuControllerInput_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_nav_menu_seed(rdram);
}

// menuControllerInput 0x800B5274: the rand that steps the backdrop on a page change.
void rs64_th_menuControllerInput_800B5274(uint8_t* rdram, recomp_context* ctx)
{

    rs64_nav_menu_seed(rdram);
}

// menuControllerInput 0x800B6700
void rs64_th_menuControllerInput_800B6700(uint8_t* rdram, recomp_context* ctx)
{

    rs64_wheel_typed(rdram, ctx);
}

// menuControllerInput 0x800B6DE8
void rs64_th_menuControllerInput_800B6DE8(uint8_t* rdram, recomp_context* ctx)
{

    rs64_wheel_typed(rdram, ctx);
}

// menuControllerInput 0x800B6DA4
void rs64_th_menuControllerInput_800B6DA4(uint8_t* rdram, recomp_context* ctx)
{

    rs64_passcode_row(rdram, ctx);
}

// menuControllerInput 0x800B5830
void rs64_th_menuControllerInput_800B5830(uint8_t* rdram, recomp_context* ctx)
{

    (void)rdram;

    rs64_set_language((int)ctx->r2);
}

// loadTxtFile entry
void rs64_th_loadTxtFile_entry(uint8_t* rdram, recomp_context* ctx)
{

    const int lang = rs64_language();

    if (lang >= 0) MEM_B(0x6, (gpr)(int32_t)0x80130B40u) = (int8_t)lang;

    rs64_menu_text_language((int)MEM_BU(0x6, (gpr)(int32_t)0x80130B40u));

    rs64_lang_txt_file(rdram, (uint32_t)ctx->r4, (int)ctx->r5);
}

// buildAndRegisterDefaultMaterial 0x80017D04
void rs64_th_buildAndRegisterDefaultMaterial_80017D04(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_texture_pool(rdram);
}

// initTextureLUTAndAllocBuffers 0x8001E304
void rs64_th_initTextureLUTAndAllocBuffers_8001E304(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_record_tables(rdram);
}

// initTextureMaterialPools entry
void rs64_th_initTextureMaterialPools_entry(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_record_tables_release(rdram);
}

// initTextureMaterialPools 0x80022920
void rs64_th_initTextureMaterialPools_80022920(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_record_tables(rdram);
}

// destroyTextureLUTs entry
void rs64_th_destroyTextureLUTs_entry(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_record_tables_release(rdram);
}

// buildAndRegisterDefaultMaterial 0x80017D94
void rs64_th_buildAndRegisterDefaultMaterial_80017D94(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_slot_tables(rdram);
}

// freeRenderSubsystemResources entry
void rs64_th_freeRenderSubsystemResources_entry(uint8_t* rdram, recomp_context* ctx)
{

    (void)ctx;

    rs64_lang_slot_tables_release(rdram);
}

// loadCharTextureSet entry
void rs64_th_loadCharTextureSet_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_lang_font_load(rdram, (unsigned)ctx->r5);
}

// loadCharTextureSet 0x80061A54
void rs64_th_loadCharTextureSet_80061A54(uint8_t* rdram, recomp_context* ctx)
{

    rs64_lang_font_loaded(rdram, (unsigned)ctx->r16, (unsigned)ctx->r20);
}

// integrateTieInterceptorPhysics entry
void rs64_th_integrateTieInterceptorPhysics_entry(uint8_t* rdram, recomp_context* ctx)
{

    (void)rdram;

    // 0.095 s * 10.5 columns/s (D_800A6C30) stays under one column per tick.
    union { uint32_t u; float f; } dt = { (uint32_t)ctx->r5 };

    if (dt.f > 0.095f) {
        dt.f = 0.095f;
        ctx->r5 = (gpr)(int32_t)dt.u;
    }
}

// playerTieInterceptorMainUpdate 0x800BCE00
void rs64_th_playerTieInterceptorMainUpdate_800BCE00(uint8_t* rdram, recomp_context* ctx)
{
    // Wipe strip at W->0x14: faces at +0xBC (stride 0x34, st words +0x14..+0x20 in vertex order 0,1,3,2), vertices at +0xA7C (xyz floats, 4 per face).
    // Vertices are in tile units centred on the picture (tile edges on integers); the builder rewrites x, y and s every call, t only once.
    // The game maps each 64x32 tile to texels 0..63 x 0..31 and its camera lands the strip a fraction of a native pixel off the static tiles; Scale/Offset are fitted from RenderDoc against the texrect grid.
    const gpr w = ctx->r22;
    const gpr strip = MEM_W(w, 0x14);
    const uint32_t faces = (uint32_t)MEM_W(strip, 0xB8);

    if (faces == 0 || faces > 64)
    {
        return;
    }

    static const int StOrder[4] = { 0, 1, 3, 2 };
    const float SRawPerTile = 4161.1f;
    const float TRawFull = 4228.2f;
    const float ScaleX = 1.00179f, OffsetX = 0.00438f, ScaleY = 1.00122f, OffsetY = 0.0055f;

    // Bilinear centres texels on integers; the point-sampled static texrects sample at each output pixel's corner, so line up at half a texel minus half an output pixel.
    const float SOffsetTexels = 0.5f - 0.5f / rs64_res_scale(), TOffsetTexels = SOffsetTexels;
    const float Push = 0.003f;
    const float half = (float)MEM_HU(MEM_W(MEM_W(w, 0x4), 0xC), 0x8) * 0.5f;
    union { uint32_t u; float f; } v;

    float lo = 1e30f, hi = -1e30f;

    for (uint32_t i = 0; i < faces * 4; i++) {
        v.u = (uint32_t)MEM_W(strip, 0xA7C + i * 12);
        lo = (v.f < lo) ? v.f : lo;
        hi = (v.f > hi) ? v.f : hi;
    }

    for (uint32_t f = 0; f < faces; f++)
    {
        const gpr st = strip + 0xBC + f * 0x34 + 0x14;
        v.u = (uint32_t)MEM_W(strip, 0xA7C + f * 4 * 12);
        const float colStart = floorf(v.f - (float)MEM_HU(st, StOrder[0] * 4) / 4096.0f + 0.5f);

        for (int j = 0; j < 4; j++)
        {
            const uint32_t vx = 0xA7C + (f * 4 + j) * 12;
            const gpr stj = st + StOrder[j] * 4;
            v.u = (uint32_t)MEM_W(strip, vx);
            float x = v.f;
            x += (x == lo) ? -Push : ((x == hi) ? Push : 0.0f);
            x = (x < -half) ? -half : ((x > half) ? half : x);
            MEM_H(stj, 0) = (int16_t)lrintf((x - colStart - SOffsetTexels / 64.0f) * SRawPerTile);

            if (MEM_HU(stj, 2) == 0)
            {
                MEM_H(stj, 2) = (int16_t)lrintf(-TRawFull * TOffsetTexels / 32.0f);
            } else if (MEM_HU(stj, 2) == 0x1000) {
                MEM_H(stj, 2) = (int16_t)lrintf(TRawFull - TRawFull * TOffsetTexels / 32.0f);
            }

            v.f = x * ScaleX + OffsetX;
            MEM_W(strip, vx) = (int32_t)v.u;
            v.u = (uint32_t)MEM_W(strip, vx + 4);
            v.f = v.f * ScaleY + OffsetY;
            MEM_W(strip, vx + 4) = (int32_t)v.u;
        }
    }
}

// getGameOrFrontText 0x800558C4
void rs64_th_getGameOrFrontText_800558C4(uint8_t* rdram, recomp_context* ctx)
{
    unsigned s = rs64_gof_override(rdram, (unsigned)ctx->r4);

    if (!s) s = rs64_ships_text(rdram, (unsigned)ctx->r4);

    if (!s) s = rs64_lang_text(rdram, (uint32_t)ctx->r4, (uint32_t)(ctx->r3 + ctx->r2));

    if (s)
    {
        ctx->r3 = 0;
        ctx->r2 = (gpr)(int32_t)s;
    }
}

// initOrUpdatePauseScreenDim entry
void rs64_th_initOrUpdatePauseScreenDim_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_pause_install(rdram, ctx);
    rs64_pause_hover_sound(rdram, ctx);
}

// runPauseMenuStateMachine 0x800C3550
void rs64_th_runPauseMenuStateMachine_800C3550(uint8_t* rdram, recomp_context* ctx)
{

    unsigned v = rs64_pause_label_for(rdram, MEM_HU(0x2, ctx->r20), (unsigned)ctx->r20 - 2);

    if (v) ctx->r2 = (gpr)(int32_t)v;
}

// initOrUpdatePauseScreenDim 0x800C2458
void rs64_th_initOrUpdatePauseScreenDim_800C2458(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_confirm(rdram, MEM_HU(0x4, ctx->r18));
}

// runPauseMenuStateMachine 0x800C32B4: a toggle row's sprintf("%s\n%sAAA", label, ON/OFF) ($s4 + 0 = its label textId). The STEREO row takes
// a plain row's format at 0x800A666C instead, so it shows only its label, which names the mode.
void rs64_th_runPauseMenuStateMachine_800C32B4(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_pause_sound_row(MEM_HU(0x0, ctx->r20))) ctx->r5 = (gpr)(int32_t)0x800A666C;
}

// runPauseMenuStateMachine 0x800C32E0, the toggle row just laid out ($s1 = its text object, glyph count at +0x8, glyph x/y pairs at +0x10): the
// STEREO row is centered like a plain row, x = -(the first trailing 'A' marker's x) / 2. The glyph pool is shared, so this is the last point it can be read.
void rs64_th_runPauseMenuStateMachine_800C32E0(uint8_t* rdram, recomp_context* ctx)
{

    if (!rs64_pause_sound_row(MEM_HU(0x0, ctx->r20))) return;

    const gpr lines = (gpr)MEM_W(0x10, ctx->r17);
    const int half = -(int)MEM_H((MEM_HU(0x8, ctx->r17) - 2) * 4, lines) / 2;
    const float x = (float)half;

    MEM_W(0x18, ctx->r17) = *(const int32_t*)&x;
}

// runPauseMenuStateMachine 0x800C3800, the alignment pass ($s7 = the row record, $a0 its flags): the STEREO row skips the toggle column and keeps its x.
void rs64_th_runPauseMenuStateMachine_800C3800(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_pause_sound_row(MEM_HU(0x2, ctx->r23))) ctx->r4 &= ~(gpr)0xE;
}

// initOrUpdatePauseScreenDim 0x800C258C: a sound-word toggle row is about to flip bit $a1, and bit 7 (mono) is the STEREO row.
void rs64_th_initOrUpdatePauseScreenDim_800C258C(uint8_t* rdram, recomp_context* ctx)
{

    if ((int32_t)ctx->r5 == 7) rs64_sound_mode_step(rdram);
}

// initOrUpdatePauseScreenDim 0x800C214C: $s2 = the array for HUD+0xD6A ($s1 = HUD).
void rs64_th_initOrUpdatePauseScreenDim_800C214C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r18 = (gpr)(int32_t)rs64_pause_array_for(rdram, MEM_BU(0xD6A, ctx->r17), (unsigned)ctx->r18);
}

// initOrUpdatePauseScreenDim 0x800C24A8: $s0 = the array a confirmed link ($s2) opens.
void rs64_th_initOrUpdatePauseScreenDim_800C24A8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r16 = (gpr)(int32_t)rs64_pause_array_for(rdram, MEM_HU(0x4, ctx->r18), (unsigned)ctx->r16);
}

// runPauseMenuStateMachine 0x800C2A74 / 0x800C3794: $s7 = the array for HUD+0xD6A ($fp = HUD).
void rs64_th_runPauseMenuStateMachine_800C2A74(uint8_t* rdram, recomp_context* ctx) {
    ctx->r23 = (gpr)(int32_t)rs64_pause_array_for(rdram, MEM_BU(0xD6A, ctx->r30), (unsigned)ctx->r23);
}

void rs64_th_runPauseMenuStateMachine_800C3794(uint8_t* rdram, recomp_context* ctx) {
    ctx->r23 = (gpr)(int32_t)rs64_pause_array_for(rdram, MEM_BU(0xD6A, ctx->r30), (unsigned)ctx->r23);
}

// runPauseMenuStateMachine 0x800C2B0C / 0x800C2B30: on the first line ($s6 == 0) $v0 is the HUD's glyph id pool (+0x564) / x/y pool (+0x7C6); later lines
// chain on from the line before. The pools live in RS64_HR_PAUSE_GLYPHS (0x280 ids, then 0x280 x/y pairs), so menu_elements can use their room.
_Static_assert(0x280 * 6 <= RS64_HR_PAUSE_GLYPHS_END - RS64_HR_PAUSE_GLYPHS, "pause glyph pools outgrew their host RAM range");

void rs64_th_runPauseMenuStateMachine_800C2B0C(uint8_t* rdram, recomp_context* ctx)
{

    if (ctx->r22 == 0) ctx->r2 = (gpr)(int32_t)RS64_HR_PAUSE_GLYPHS;
}

void rs64_th_runPauseMenuStateMachine_800C2B30(uint8_t* rdram, recomp_context* ctx)
{

    if (ctx->r22 == 0) ctx->r2 = (gpr)(int32_t)(RS64_HR_PAUSE_GLYPHS + 0x280 * 2);
}

// initOrUpdatePauseScreenDim 0x800C23EC / 0x800C240C: B in a submenu, before and after the game resets HUD+0xD6A to the root.
void rs64_th_initOrUpdatePauseScreenDim_800C23EC(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_back_begin(rdram, (unsigned)ctx->r17);
}

void rs64_th_initOrUpdatePauseScreenDim_800C240C(uint8_t* rdram, recomp_context* ctx) {

    rs64_pause_back_end(rdram, (unsigned)ctx->r17);
}

// traverseSceneGraphRecursive 0x800155E4
void rs64_th_traverseSceneGraphRecursive_800155E4(uint8_t* rdram, recomp_context* ctx) {

    rs64_f5_map_node((unsigned)ctx->r4, (unsigned)ctx->r18);
}

// renderLitMeshFaceGroup 0x800137D4
void rs64_th_renderLitMeshFaceGroup_800137D4(uint8_t* rdram, recomp_context* ctx) {

    rs64_f5_map_sprite((unsigned)ctx->r5, (unsigned)ctx->r18);
}

// renderLitMeshFaceGroup 0x80014620
void rs64_th_renderLitMeshFaceGroup_80014620(uint8_t* rdram, recomp_context* ctx) {

    rs64_f5_map_sprite((unsigned)ctx->r17, (unsigned)ctx->r18);
}

// renderLitMeshFaceGroup 0x800138A4
void rs64_th_renderLitMeshFaceGroup_800138A4(uint8_t* rdram, recomp_context* ctx) {

    rs64_f5_map_sprite((unsigned)ctx->r5, (unsigned)ctx->r18);
}

// renderLitMeshFaceGroup 0x800146F0
void rs64_th_renderLitMeshFaceGroup_800146F0(uint8_t* rdram, recomp_context* ctx) {

    rs64_f5_map_sprite((unsigned)ctx->r17, (unsigned)ctx->r18);
}

// buildOrientedFaceGeometry 0x80012F14
void rs64_th_buildOrientedFaceGeometry_80012F14(uint8_t* rdram, recomp_context* ctx) {

    rs64_f5_map_sprite((unsigned)ctx->r18, (unsigned)ctx->r19);
}

// initMission 0x800FA28C
int rs64_th_initMission_800FA28C(uint8_t* rdram, recomp_context* ctx) {

    rs64_camera_shots_mission_start(rdram);
    rs64_rules_mission_start(rdram);
    rs64_ships_mission_reset();

    if (rs64_hook(RS64_HOOK_MISSION_INIT, rdram, ctx)) return 1;

    return 0;
}

// runInMissionFrame 0x800FA7D0
int rs64_th_runInMissionFrame_800FA7D0(uint8_t* rdram, recomp_context* ctx) {

    rs64_camera_shots_frame(rdram, ctx);
    rs64_rules_frame(rdram, ctx);

    if (rs64_hook(RS64_HOOK_MISSION_FRAME_DT, rdram, ctx)) return 1;

    ctx->f20.fl = rs64_rate_frame(rdram, ctx->f20.fl);

    return 0;
}

// setHudFlagBit40AndStoreArg 0x800C7884: the mission script's cut to a level camera, which a mod's replace line can change.
int rs64_th_setHudFlagBit40AndStoreArg_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_mission_log(rdram, ctx, "camera", 1);

    return rs64_camera_shots_script_cut(rdram, ctx);
}

// applyDatObjectiveTriggerEffect 0x80065A0C
void rs64_th_applyDatObjectiveTriggerEffect_80065A0C(uint8_t* rdram, recomp_context* ctx)
{

    rs64_camera_shots_trigger(rdram, (uint32_t)ctx->r4, (uint32_t)ctx->r5);
    rs64_rules_area(rdram, ctx, (uint32_t)ctx->r4, (uint32_t)ctx->r5);
}

// runInMissionFrame 0x800FA7D8
int rs64_th_runInMissionFrame_800FA7D8(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MISSION_FRAME_PADS, rdram, ctx)) return 1;

    rs64_mission_camera_skip_frame(MEM_HU(0, 0x80130B88));

    return 0;
}

// tickSongFadeTimer 0x800EE82C
int rs64_th_tickSongFadeTimer_800EE82C(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_SONG_ACTIVE, rdram, ctx)) return 1;

    return 0;
}

// isRumbleSlotActive 0x80003178
void rs64_th_isRumbleSlotActive_80003178(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = (gpr)(int32_t)rs64_ls_rumble_active(rdram, (uint32_t)ctx->r2);
}

// requestSpeechResponseMode2 0x800FBB08
int rs64_th_requestSpeechResponseMode2_800FBB08(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_SPEECH_RESPONSE_2, rdram, ctx)) return 1;

    return 0;
}

// requestSpeechResponseMode1 0x800FBB64
int rs64_th_requestSpeechResponseMode1_800FBB64(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_SPEECH_RESPONSE_1, rdram, ctx)) return 1;

    return 0;
}

// runInMissionFrame 0x800FA94C
int rs64_th_runInMissionFrame_800FA94C(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MISSION_FRAME_NPCS, rdram, ctx)) return 1;

    return 0;
}

// runInMissionFrame 0x800FAAC4
void rs64_th_runInMissionFrame_800FAAC4(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_MISSION_FRAME_CAMERA, rdram, ctx);
    rs64_mission_camera(rdram);
}

// endMissionCleanup 0x800FB9E4
int rs64_th_endMissionCleanup_800FB9E4(uint8_t* rdram, recomp_context* ctx) {

    rs64_rules_mission_end();

    if (rs64_hook(RS64_HOOK_MISSION_END, rdram, ctx)) return 1;

    return 0;
}

// requestMissionTransitionMode 0x800FB190
int rs64_th_requestMissionTransitionMode_800FB190(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_TRANSITION_REQUEST, rdram, ctx)) return 1;

    return 0;
}

// runInMissionFrame 0x800FA8E4
int rs64_th_runInMissionFrame_800FA8E4(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_FREEZE_CHECK_A, rdram, ctx)) return 1;

    return 0;
}

// runInMissionFrame 0x800FACA8
int rs64_th_runInMissionFrame_800FACA8(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_FREEZE_CHECK_B, rdram, ctx)) return 1;

    return 0;
}

// cutsceneActorNpcHandler 0x80044970
int rs64_th_cutsceneActorNpcHandler_80044970(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_CUTSCENE_FREEZE_CHECK, rdram, ctx)) return 1;

    return 0;
}

// datItemSetObjectiveBooleanCount 0x80065914
int rs64_th_datItemSetObjectiveBooleanCount_80065914(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_OBJECTIVE_COUNT, rdram, ctx)) return 1;

    return 0;
}

// setHudEnableBit4 0x800C7738
int rs64_th_setHudEnableBit4_800C7738(uint8_t* rdram, recomp_context* ctx) {

    rs64_mission_log(rdram, ctx, "fail", 0);

    if (rs64_hook(RS64_HOOK_RESULT_FAIL, rdram, ctx)) return 1;

    return 0;
}

// setHudEnableBit8 0x800C776C
int rs64_th_setHudEnableBit8_800C776C(uint8_t* rdram, recomp_context* ctx) {

    rs64_mission_log(rdram, ctx, "win", 0);

    if (rs64_hook(RS64_HOOK_RESULT_SUCCESS, rdram, ctx)) return 1;

    return 0;
}

// The mission script's own calls, for ROGUESQ_LOG_MISSION: the stock script and the stock rules make them alike.
void rs64_th_setObjectiveBoolean_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "flag", 2);
}

void rs64_th_increaseObjectiveCount_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "counter", 2);
}

void rs64_th_setObjectiveCount_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "counter=", 2);
}

void rs64_th_playObjectiveVoiceLine1_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "voice", 1);
}

void rs64_th_playObjectiveVoiceLine2_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "voice", 2);
}

void rs64_th_activateObjectiveCompleteFlag_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "objective done", 1);
}

void rs64_th_setObjectiveHiddenFlag_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "objective hidden", 2);
}

void rs64_th_setObjectiveTimer_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "timer", 2);
}

// setObjectiveBooleans: a0 = a zero-ended list of flags, a1 = the value; logged as one "flag" line each, as setObjectiveBoolean is.
void rs64_th_setObjectiveBooleans_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "flags", 2);
}

void rs64_th_delegateToLevelStageTick_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_mission_log(rdram, ctx, "song", 2);
}

// checkObjectiveHandles: the stock rules' watchers run where the script's handlers are polled.
void rs64_th_checkObjectiveHandles_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_stock_rules_watch(rdram, ctx);
}

// npcWingmanUpdate 0x800D9A00
int rs64_th_npcWingmanUpdate_800D9A00(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_WINGMAN_TICK, rdram, ctx)) return 1;

    return 0;
}

// isNpcWithinActiveReferenceRange 0x80047D9C
int rs64_th_isNpcWithinActiveReferenceRange_80047D9C(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_NPC_ACTIVATION, rdram, ctx)) return 1;

    rs64_unit_range_note(rdram, (uint32_t)ctx->r16, (ctx->r2 & 0xFF) != 0);

    return 0;
}

// lookupActivePlayerCraftGridCell 0x80047E44
int rs64_th_lookupActivePlayerCraftGridCell_80047E44(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_GRID_STREAM, rdram, ctx)) return 1;

    return 0;
}

// drawRadarIcon 0x800C5E84
int rs64_th_drawRadarIcon_800C5E84(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MISSION_SELECT_INIT, rdram, ctx)) return 1;

    rs64_mod_levels_select_open(rdram, ctx);

    return 0;
}

// drawRadarIcon 0x800C5ED8
int rs64_th_drawRadarIcon_800C5ED8(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_hook(RS64_HOOK_MISSION_CONFIRMED, rdram, ctx)) return 1;

    rs64_mod_levels_select_confirm(rdram, ctx);

    return 0;
}

// drawRadarIcon 0x800C5EE0
void rs64_th_drawRadarIcon_800C5EE0(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_select_close();
}

// initCraftSelectScreen 0x800AF18C / handleCraftSelectInput 0x800AFDDC: v0 = the entry's title.
void rs64_th_initCraftSelectScreen_800AF18C(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_text(rdram, ctx, 0);
}
void rs64_th_handleCraftSelectInput_800AFDDC(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_text(rdram, ctx, 0);
}

// handleCraftSelectInput 0x800AFB58: v0 = the entry's description.
void rs64_th_handleCraftSelectInput_800AFB58(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_text(rdram, ctx, 1);
}

// initCraftSelectScreen 0x800AF270 / handleCraftSelectInput 0x800AF878: a2 = the preview image's level number.
void rs64_th_initCraftSelectScreen_800AF270(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_preview(rdram, ctx, 0);
}
void rs64_th_handleCraftSelectInput_800AF878(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_preview(rdram, ctx, 0x58BC);
}

// getAvailablePlayerCraftFlags{Consider,Ignore}Unlocks entry: a0 = level; a mod level's approved craft are returned in v0.
int rs64_th_getAvailablePlayerCraftFlagsConsiderUnlocks_entry(uint8_t* rdram, recomp_context* ctx) {

    uint32_t v = (uint32_t)ctx->r4;
    int m = rs64_mod_levels_craft(&v);
    ctx->r4 = v;

    if (m < 0) return 0;

    ctx->r2 = m;

    return 1;
}
int rs64_th_getAvailablePlayerCraftFlagsIgnoreUnlocks_entry(uint8_t* rdram, recomp_context* ctx) {

    uint32_t v = (uint32_t)ctx->r4;
    int m = rs64_mod_levels_craft(&v);
    ctx->r4 = v;

    if (m < 0) return 0;

    ctx->r2 = m;

    return 1;
}

// hangarInitialize's call: a1 = the craft the hangar starts on, s1 = level.
void rs64_th_runHangarMenuFromOverlay_800C68A4(uint8_t* rdram, recomp_context* ctx) {

    int c = rs64_mod_levels_first_craft((uint32_t)ctx->r17);

    if (c >= 0) ctx->r5 = c;
}

// Mod level debrief and progress (see rogue_squadron.toml).
void rs64_th_postLevelStatScreen_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_debrief_begin(rdram, (uint32_t)ctx->r5);
    rs64_rl_debrief_level((uint32_t)ctx->r5);
}
void rs64_th_postLevelStatScreen_800C092C(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_medal_earned((int)(uint8_t)ctx->r2);
    rs64_rl_medal(rdram, (int)(uint8_t)ctx->r2);
}
void rs64_th_postLevelStatScreen_800C09C4(uint8_t* rdram, recomp_context* ctx)
{

    rs64_rl_rank(rdram, (int)(uint8_t)ctx->r2);

    if (rs64_mod_levels_debriefing()) ctx->r2 = MEM_BU((int32_t)0x80130B11, 0);
}
void rs64_th_postLevelStatScreen_800C0A78(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_title(rdram, ctx);
}
void rs64_th_postLevelStatScreen_800C0A9C(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_title(rdram, ctx);
}
int rs64_th_highScoreBubbleSort_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_mod_levels_debriefing();
}
int rs64_th_unlockMissleUpgradeOnLevelCompletion_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_mod_levels_debriefing();
}
int rs64_th_unlockLevelsAndCraftsBasedOnMedalsEarned_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_mod_levels_debriefing();
}
int rs64_th_loadAccountDataIntoStruct_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_mod_levels_debriefing();
}
int rs64_th_generateUnlockString_entry(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_mod_levels_debriefing()) return 0;

    ctx->r2 = 0;

    return 1;
}
void rs64_th_runMenuRandomBackdropScreen_800BF9E4(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_debrief_end(rdram);
}

// npcWingmanUpdate 0x800D9A90: a wingman's model went into the render list
void rs64_th_npcWingmanUpdate_800D9A90(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_WINGMAN_DRAW, rdram, ctx);
}

// slotDispatcherIter entry: only HITs (action 5) reach the hook, the dispatcher runs for every NPC message
void rs64_th_slotDispatcherIter_entry(uint8_t* rdram, recomp_context* ctx) {

    if ((uint32_t)ctx->r5 == 5u) {
        rs64_hook(RS64_HOOK_NPC_HIT, rdram, ctx);
    }
}

// playSpeechClip entry: a voice clip starts
void rs64_th_playSpeechClip_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_SPEECH_CLIP, rdram, ctx);
}

// playSongById / play3DSoundEvent entry: a skip returns -1, as when nothing plays
int rs64_th_playSongById_entry(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = -1;

    return rs64_hook(RS64_HOOK_SONG_START, rdram, ctx);
}

int rs64_th_play3DSoundEvent_entry(uint8_t* rdram, recomp_context* ctx) {

    ctx->r2 = -1;

    return rs64_hook(RS64_HOOK_SOUND_3D, rdram, ctx);
}

// applyPlayerCraftDamage entry: a0 = the craft's record (health at +0xC0), a1 = the damage as float bits, v0 = 1 when it dies.
int rs64_th_applyPlayerCraftDamage_entry(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_PLAYER_DAMAGE, rdram, ctx)) return 1;

    // A mission camera sequence (mission mode 7) holds the craft still. Dying there stops the sequence's countdown while the wreck never falls, so neither the sequence nor the respawn would end.
    union { uint32_t bits; float value; } health = { MEM_W(0xC0, ctx->r4) }, damage = { (uint32_t)ctx->r5 };

    if (MEM_W(-0x35E0, (gpr)(int32_t)0x80110000) != 7 || damage.value < health.value) return 0;

    ctx->r2 = 0;

    return 1;
}

// Each player craft's laser fire function: one bolt from one hardpoint
int rs64_th_player_fire_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_hook(RS64_HOOK_PLAYER_FIRE, rdram, ctx);
}

// setupCameraMatrices entry: a camera's projection
void rs64_th_setupCameraMatrices_entry(uint8_t* rdram, recomp_context* ctx)
{
    rs64_hook(RS64_HOOK_CAMERA, rdram, ctx);
}

// npcAtStUpdate entry: an NPC AT-ST's update
int rs64_th_npcAtStUpdate_entry(uint8_t* rdram, recomp_context* ctx)
{
    return rs64_hook(RS64_HOOK_NPC_ATST_TICK, rdram, ctx);
}

// spawnPlayerAtStCannonFire entry: a walker fires one gun
int rs64_th_spawnPlayerAtStCannonFire_entry(uint8_t* rdram, recomp_context* ctx)
{
    return rs64_hook(RS64_HOOK_ATST_FIRE, rdram, ctx);
}

// tallyMidDetailObject entry: a unit is destroyed (a0 = its context)
void rs64_th_tallyMidDetailObject_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_log_kill(rdram, (uint32_t)ctx->r4);
}

// setupNpcUpdateFunctions entry: a DAT record's unit spawns
int rs64_th_setupNpcUpdateFunctions_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_log_dat_spawn(rdram, (uint32_t)ctx->r4);

    return rs64_hook(RS64_HOOK_DAT_SPAWN, rdram, ctx);
}

// A fire check inside a craft's weapon tick ($v1 = the fire buttons): the fire handlers see a0 = the weapon context, a1 = the hardpoint, on a copy of the registers; a skip clears $v1.
static void rs64_fire_gate(uint8_t* rdram, recomp_context* ctx, uint32_t weapon, uint32_t hardpoint)
{

    if (ctx->r3 == 0) return;

    recomp_context c = *ctx;

    c.r4 = (gpr)(int32_t)weapon;
    c.r5 = (gpr)(int32_t)hardpoint;

    if (rs64_th_player_fire_entry(rdram, &c)) ctx->r3 = 0;
}

// spawnTexturedExplosionBurst 0x800B7F18 (Y-wing): s3 = the weapon context, s1 = the player record (+0x158 the next hardpoint)
void rs64_th_spawnTexturedExplosionBurst_800B7F18(uint8_t* rdram, recomp_context* ctx)
{
    rs64_fire_gate(rdram, ctx, (uint32_t)ctx->r19, (uint32_t)MEM_HU(0x158, ctx->r17) & 1u);
}

// tickCinematicEffectObject 0x800AC884 (snowspeeder): s1 = the weapon context; both guns fire together
void rs64_th_tickCinematicEffectObject_800AC884(uint8_t* rdram, recomp_context* ctx)
{
    rs64_fire_gate(rdram, ctx, (uint32_t)ctx->r17, 0u);
}

// mainGameLoop 0x8003E138: the front end is about to start
void rs64_th_mainGameLoop_8003E138(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_FRONT_END, rdram, ctx);
    rs64_nav_front_end_next();
}

// runMenuRandomBackdropScreen 0x800BFC4C: the debrief's continue check
void rs64_th_runMenuRandomBackdropScreen_800BFC4C(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_DEBRIEF_PAD, rdram, ctx);
}
void rs64_th_mainGameLoop_8003E424(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_mod_levels_playing()) ctx->r5 = ctx->r16;
}
void rs64_th_mainGameLoop_8003E444(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_mod_levels_playing()) ctx->r3 = 0x10;
}
void rs64_th_applyPlayerSlotAnimChannelKeyframe_800B1FD4(uint8_t* rdram, recomp_context* ctx)
{

    int m = rs64_mod_levels_entry_medal(rdram, (uint32_t)ctx->r18 - 0x80130B10u);

    if (m >= 0) ctx->r3 = m;
}

// setupCraftAnimationFlagSet 0x800B9334: the mod level medals beside the profile's medal totals.
void rs64_th_setupCraftAnimationFlagSet_800B9334(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_select_game(rdram, ctx);
}

// applyCraftSlotAnimations 0x800C5694: SELECT GAME's medal alpha is set
void rs64_th_applyCraftSlotAnimations_800C5694(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_select_game_alpha(rdram, ctx);
}

// runHangarMenuFromOverlay entry: a walker level skips AVAILABLE CRAFT and the hangar, as if a craft were picked (v0 = 1).
int rs64_th_runHangarMenuFromOverlay_entry(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_mod_levels_walker_pick()) return 0;

    ctx->r2 = 1;

    return 1;
}

// getLevelIntroCrawlId entry / buildModelViewerTextPage 0x800CA77C: a mod level's opening crawl.
int rs64_th_getLevelIntroCrawlId_entry(uint8_t* rdram, recomp_context* ctx) {

    // The crawl's planet pan-down flies the squadron's craft: stock models, like a cutscene.
    rs64_ships_cutscene_begin();

    int c = rs64_mod_levels_crawl_id((int)(ctx->r4 & 0xFF));

    if (c == -2) return 0;

    ctx->r2 = c < 0 ? 0xFF : c;

    return 1;
}
void rs64_th_buildModelViewerTextPage_800CA77C(uint8_t* rdram, recomp_context* ctx) {

    uint32_t s = rs64_mod_levels_crawl_text(rdram);

    if (s) ctx->r2 = (gpr)(int32_t)s;
}

// setModelViewerObjectTransform entry: a crawl file's keyed camera (v0 = the camera matrix).
int rs64_th_setModelViewerObjectTransform_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_crawl_camera(rdram, ctx);
}

// runModelViewerLoop 0x800CA080: the pan's camera drop f26 follows a crawl file's keyed camera.
void rs64_th_runModelViewerLoop_800CA080(uint8_t* rdram, recomp_context* ctx) {

    rs64_crawl_drop(rdram, ctx);
}

// find_manifest_entry entry: a1 = the asset path looked up in manifest slot a0.
void rs64_th_find_manifest_entry_entry(uint8_t* rdram, recomp_context* ctx)
{

    ctx->r5 = (gpr)(int32_t)rs64_mod_levels_lookup(rdram, (uint32_t)ctx->r5);
    ctx->r5 = (gpr)(int32_t)rs64_ships_lookup(rdram, (uint32_t)ctx->r5);
}

// startSlotLoopAnimWithVoiceSync 0x800B1C00 / 0x800B1D18: v0 = the briefing voice id.
void rs64_th_startSlotLoopAnimWithVoiceSync_800B1C00(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_voice(rdram, ctx);
}
void rs64_th_startSlotLoopAnimWithVoiceSync_800B1D18(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_voice(rdram, ctx);
}

// allocAndConfigureNewVoice 0x8009B114 (s3 = speech index, s2 = rate) / 0x8009B1F4 (a1 = stream address): a mod level's briefing recording.
void rs64_th_allocAndConfigureNewVoice_8009B114(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_brief_rate(ctx);
}
void rs64_th_allocAndConfigureNewVoice_8009B1F4(uint8_t* rdram, recomp_context* ctx) {

    rs64_mod_levels_brief_stream(rdram, ctx);
}

// initCraftSelectScreen 0x800AF0D0
int rs64_th_initCraftSelectScreen_800AF0D0(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MISSION_SELECT_FONTS, rdram, ctx)) return 1;

    return 0;
}

// tickCraftSelectScreen 0x800AF3EC
int rs64_th_tickCraftSelectScreen_800AF3EC(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_MISSION_SELECT_TICK, rdram, ctx)) return 1;

    return 0;
}

// hangarInitialize 0x800AAC44
int rs64_th_hangarInitialize_800AAC44(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_CRAFT_SELECT_INIT, rdram, ctx)) return 1;

    return 0;
}

// runHangarSelectionFrame 0x800AADD8
int rs64_th_runHangarSelectionFrame_800AADD8(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_CRAFT_SELECT_TICK, rdram, ctx)) return 1;

    return 0;
}

// Custom hangar ships (hangar_ships.cpp): hangarInitialize entry copies the stop tables and fills the bay table's spare bytes.
void rs64_th_hangarInitialize_entry(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_hangar_begin(rdram, ctx);
}

// The Naboo starfighter decrypt's name test (v0 = 0 decrypts).
void rs64_th_load_hmt_and_hob_800565FC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_hmt_decrypt_test((uint32_t)ctx->r2);
}

// Confirm's test of the showing craft (v0 = 1 << craft) against the level's unlocked craft (v1).
void rs64_th_updateHangarBayScene_800AC120(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_confirm_mask(rdram, (uint32_t)ctx->r3);
}

// The object array's allocation (a0 = its bytes): room for the ships.
void rs64_th_hangarInitialize_800A9684(uint8_t* rdram, recomp_context* ctx) {
    (void)rdram;
    ctx->r4 = (gpr)(int32_t)rs64_ships_object_bytes((uint32_t)ctx->r4);
}

// After the koelsch object: the ships' objects, a0 the running object count.
void rs64_th_hangarInitialize_800A98C4(uint8_t* rdram, recomp_context* ctx) {
    ctx->r4 = (gpr)(int32_t)rs64_ships_add_objects(rdram, (uint32_t)ctx->r4 & 0xFFFFu);
}

// Before the stock ship models load.
void rs64_th_hangarInitialize_800AA1CC(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_load_models(rdram, ctx);
}

// Per-bay setup loops (s2 the bay) run on through the ships' bays.
void rs64_th_hangarInitialize_800AAB58(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_bay_loop((uint32_t)ctx->r18);
}

void rs64_th_dispatchOverlaySetupByParentAssetName_80053D30(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_setup_type(rdram, (uint32_t)ctx->r16, (int)(int16_t)ctx->r3);
}

// The bay setup loop's shadow index read (v0 = its address).
void rs64_th_hangarInitialize_800AABE4(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_bay_shadow(rdram, (uint32_t)ctx->r2);
}

void rs64_th_hangarInitialize_800AABFC(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_bay_shadow_tex(ctx);
}

// The per-craft player updates, before they allocate the player's craft context.
void rs64_th_player_craft_context(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_player_context();
}

// The per-craft gun aims, at their lock-on search call (a3 = range, 0x10($sp) = cone cosine).
void rs64_th_player_craft_aim(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_aim(rdram, ctx);
}

// The shared craft physics step (a0 = the flight record, a1 = dt): a ship's boost and S-foils.
void rs64_th_updatePlayerCraftPhysics_entry(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_behaviours(rdram, ctx);
}

// Cutscene actor sound and S-foil type reads: the ship's actor reads as its template.
void rs64_th_emit3DSoundsForActiveNpcs_800A9DF8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_cutscene_sound_flags(rdram, (uint32_t)ctx->r3, (uint32_t)ctx->r2);
}

void rs64_th_emit3DSoundsForActiveNpcs_800A9E14(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_cutscene_sound_type(rdram, (uint32_t)ctx->r2, (uint32_t)ctx->r3);
}

void rs64_th_applyCutsceneSlotMaterialOverrides_800AA588(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_cutscene_wing_type(rdram, (uint32_t)ctx->r7, (uint32_t)ctx->r3);
}

void rs64_th_tickCutsceneActionSlots_800AA6F8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r17 = (gpr)(int32_t)rs64_ships_cutscene_wing_type(rdram, (uint32_t)ctx->r2, (uint32_t)ctx->r17);
}

void rs64_th_vwing_boost_gate(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_special_gate(ctx, 3);
}

void rs64_th_updateXwingFlightControls_800B499C(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_special_gate(ctx, 0);
}

// allocateAndInitCraftNpcContext 0x8006BD7C: s0 = the context's shadow texture.
void rs64_th_allocateAndInitCraftNpcContext_8006BD7C(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_context_shadow(rdram, ctx);
}

// AVAILABLE CRAFT: the blueprint loader, the layout and the per-frame draw run on through the ships after the nine stock craft.
void rs64_th_bridgeLoadShipBlueprints_800B1714(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_bp_name(rdram, ctx);
}

void rs64_th_bridgeLoadShipBlueprints_800B17D4(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_bp_load_next(rdram, ctx);
}

// s0 = the level, s4 = the level's craft mask, s6 = the unlocked craft mask. A ship counts as unlocked whenever the level allows its template.
void rs64_th_layoutMenuTextRow_800B1858(uint8_t* rdram, recomp_context* ctx)
{

    ctx->r20 = (gpr)(int32_t)rs64_ships_craft_mask(rdram, ctx, (uint32_t)ctx->r16, (uint32_t)ctx->r20);
    ctx->r22 = (gpr)(int32_t)((uint32_t)ctx->r22 | ((uint32_t)ctx->r20 & ~0x1FFu));
}

void rs64_th_layoutMenuTextRow_800B187C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)rs64_ships_craft_loop((uint32_t)ctx->r16);
}

void rs64_th_layoutMenuTextRow_800B19B4(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_bp_layout_next(ctx);
}

// v0 = the craft mask of the level at 0x800CDAC1.
void rs64_th_runScriptedCraftCinematicEvent_800B1204(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_craft_mask(rdram, ctx, MEM_BU(0x800CDAC1, 0), (uint32_t)ctx->r2);
}

void rs64_th_runScriptedCraftCinematicEvent_800B12E0(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_bp_draw_next(ctx);
}

// walkMeshdef0List entry: a0 = the object name a model is looked up by.
void rs64_th_walkMeshdef0List_entry(uint8_t* rdram, recomp_context* ctx) {
    ctx->r4 = (gpr)(int32_t)rs64_ships_model_name(rdram, (uint32_t)ctx->r4);
}

// The per-frame ship pose loop (s4 the slot): the ships' slots read host data in place of the 8-entry tables.
void rs64_th_composeNpcOrientationMatrix_800AB238(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_slot_object((uint32_t)ctx->r2);
}

void rs64_th_composeNpcOrientationMatrix_800AB278(uint8_t* rdram, recomp_context* ctx) {
    ctx->r4 = (gpr)(int32_t)rs64_ships_bay_word((uint32_t)ctx->r4);
}

void rs64_th_composeNpcOrientationMatrix_800AB314(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_bay_word((uint32_t)ctx->r2);
}

void rs64_th_composeNpcOrientationMatrix_800AB338(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_slot_extents(rdram, (uint32_t)ctx->r2);
}

void rs64_th_composeNpcOrientationMatrix_800AB468(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_slot_loop(rdram, (uint32_t)ctx->r20 & 0xFFu);
}

// The per-bay word clear (v0 = 0x800CDA20 + 4 * (bay - 1)): past the stock eight it would land on the object counts.
void rs64_th_hangarInitialize_800AAC08(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_bay_word((uint32_t)ctx->r2);
}

void rs64_th_hangarInitialize_800AAC10(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_bay_loop((uint32_t)ctx->r18);
}

void rs64_th_updateHangarBayScene_800AC274(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_bay_loop((uint32_t)ctx->r17 & 0xFFFFu);
}

// Turning right / left, after the stock step stored the stop.
void rs64_th_updateHangarBayScene_800AC304(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_turn(rdram, 1);
}

void rs64_th_updateHangarBayScene_800AC390(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_turn(rdram, -1);
}

// The turn's locked-craft test (v0 = the new stop's craft).
void rs64_th_updateHangarBayScene_800AC310(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_turn_craft(rdram, (uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800AC39C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_turn_craft(rdram, (uint32_t)ctx->r2);
}

// The turn start's bay -> stop search (s1), which covers the stock eight.
void rs64_th_updateHangarBayScene_800ABC84(uint8_t* rdram, recomp_context* ctx) {
    ctx->r17 = (gpr)(int32_t)rs64_ships_stop_of_bay(rdram, (int)ctx->r17);
}

// After the stock camstart / camwatch points are read: the ships' bays get theirs.
void rs64_th_hangarInitialize_800AA9A8(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_cam_fill(rdram, ctx);
}

// The per-bay camera start (a1) and look-at (v0, after a2 took the fixed end point from it) array bases.
void rs64_th_updateHangarBayScene_800ABE4C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r5 = (gpr)(int32_t)rs64_ships_cam_base((uint32_t)ctx->r5);
}

void rs64_th_updateHangarBayScene_800ACA04(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_cam_base((uint32_t)ctx->r2);
}

// initSceneForMission entry: a cinematic's scene setup begins.
void rs64_th_initSceneForMission_entry(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_cutscene_begin();
}

// processCutsceneActions return (a0 = the cutscene): the player's actor named by event 18.
void rs64_th_processCutsceneActions_800AD21C(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_cutscene_actors(rdram, (uint32_t)ctx->r4);
}

// spawnCutsceneObjectsFromList's shadow flag test and shadow record for actor s7.
void rs64_th_spawnCutsceneObjectsFromList_800A8228(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = rs64_ships_cutscene_shadow_flags((int)(int16_t)ctx->r23, (uint32_t)ctx->r2);
}

void rs64_th_spawnCutsceneObjectsFromList_800A8248(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_cutscene_shadow_record(rdram, (int)(int16_t)ctx->r23, (uint32_t)ctx->r2);
}

// spawnCutsceneObjectsFromList's craft context for actor s7.
void rs64_th_spawnCutsceneObjectsFromList_800A8254(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_cutscene_shadow((int)(int16_t)ctx->r23);
}

// npcWingmanUpdate's model lookup (a0 = the wingman model's name): a co-op puppet's ship.
void rs64_th_npcWingmanUpdate_800D94A4(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_puppet_mesh(rdram, ctx);
}

// The hangar's craft line (a0 = its sound id).
void rs64_th_craftSelectionVoiceLineHelper_800AE3A4(uint8_t* rdram, recomp_context* ctx) {
    rs64_ships_craft_line(rdram, ctx);
}

// The climb's per-bay rate entry (v0).
void rs64_th_updateHangarBayScene_800ACEC0(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_climb_rate(rdram, (uint32_t)ctx->r2);
}

// The take-off target base (a0 = camwatch + 12, indexed by bay - 1).
void rs64_th_updateHangarBayScene_800ACA30(uint8_t* rdram, recomp_context* ctx) {
    ctx->r4 = (gpr)(int32_t)rs64_ships_cam_base((uint32_t)ctx->r4);
}

// The hangar's result (s0): a craft id, 0xFFFFFE for back.
void rs64_th_runHangarMenuFromOverlay_800C68C8(uint8_t* rdram, recomp_context* ctx) {

    if ((uint32_t)ctx->r16 != 0xFFFFFEu) rs64_ships_confirm(rdram);
}

// The per-stop table bases (lui/addiu of 0x800CC404 stop -> bay, 0x800CC40C stop -> craft, 0x800CC414 / 0x800CC430 the route
// positions), re-pointed at the host copies that hold the ships' stops.
void rs64_th_hangarInitialize_800A9488(uint8_t* rdram, recomp_context* ctx) {
    ctx->r4 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r4);
}

// The bay -> craft table bases (0x800CC3F8): the host copy with the ships' bays.
void rs64_th_hangarInitialize_800A945C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_hangarInitialize_800AAA54(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_hangarInitialize_800AACE4(uint8_t* rdram, recomp_context* ctx) {
    ctx->r17 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r17);
}

void rs64_th_composeNpcOrientationMatrix_800AB40C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

// v1 = the bay's craft, tested against the TIE (6) and Naboo starfighter (8) to hide them while locked; s2 = the bay.
void rs64_th_composeNpcOrientationMatrix_800AB414(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_shown_craft((uint32_t)ctx->r18, (uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AC038(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AC8FC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AC9AC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800AD0C4(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AD894(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800AD9FC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_runHangarSelectionFrame_800AAF18(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_runHangarSelectionFrame_800AAF74(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AB6BC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AB728(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AB7B0(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800AB800(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AB938(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AB9AC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800ABAE4(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800ABC50(uint8_t* rdram, recomp_context* ctx) {
    ctx->r5 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r5);
}

void rs64_th_updateHangarBayScene_800ABCB8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800ABCDC(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800ABD0C(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800ABDA8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800AC108(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r2);
}

void rs64_th_updateHangarBayScene_800AC2D8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r8 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r8);
}

void rs64_th_updateHangarBayScene_800AC364(uint8_t* rdram, recomp_context* ctx) {
    ctx->r8 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r8);
}

void rs64_th_updateHangarBayScene_800AC3F0(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

void rs64_th_updateHangarBayScene_800AC444(uint8_t* rdram, recomp_context* ctx) {
    ctx->r3 = (gpr)(int32_t)rs64_ships_table((uint32_t)ctx->r3);
}

// The crew voice line helper's stop -> bay: a ship's stop speaks its template's line (the voice tables hold the stock bays).
void rs64_th_craftSelectionVoiceLineHelper_800AE2A8(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_voice_table((uint32_t)ctx->r2);
}

void rs64_th_craftSelectionVoiceLineHelper_800AE360(uint8_t* rdram, recomp_context* ctx) {
    ctx->r2 = (gpr)(int32_t)rs64_ships_voice_table((uint32_t)ctx->r2);
}

// initMission 0x800FA5BC
int rs64_th_initMission_800FA5BC(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_CRAFT_ASSETS, rdram, ctx)) return 1;

    return 0;
}

// initVoiceSubtitleSystem 0x80055B08
int rs64_th_initVoiceSubtitleSystem_80055B08(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_HUD_FONTS, rdram, ctx)) return 1;

    rs64_hud_draw_fonts(rdram, ctx);

    return 0;
}

// runInMissionFrame 0x800FAC70
int rs64_th_runInMissionFrame_800FAC70(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_draw_open(1);

    const int done = rs64_hook(RS64_HOOK_HUD_DRAW, rdram, ctx);

    rs64_hud_draw_open(0);

    return done;
}

// renderRadarMinimap 0x800C6290
int rs64_th_renderRadarMinimap_800C6290(uint8_t* rdram, recomp_context* ctx) {

    rs64_hud_radar_open(ctx);

    const int done = rs64_hook(RS64_HOOK_RADAR, rdram, ctx);

    rs64_hud_radar_open(0);

    return done;
}

// npcPowerUpUpdate 0x800EBD20
void rs64_th_npcPowerUpUpdate_800EBD20(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_POWERUP_TOUCH, rdram, ctx);
}

// npcPowerUpUpdate 0x800EBD34
void rs64_th_npcPowerUpUpdate_800EBD34(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_POWERUP_COLLECT, rdram, ctx);
}

// applyDatObjectiveTriggerEffect 0x80065980
int rs64_th_applyDatObjectiveTriggerEffect_80065980(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_TRIGGER_EFFECT, rdram, ctx)) return 1;

    return 0;
}

// npcAtAtUpdate 0x800CED7C
void rs64_th_npcAtAtUpdate_800CED7C(uint8_t* rdram, recomp_context* ctx) {

    rs64_hook(RS64_HOOK_WALKER_TRIPPED, rdram, ctx);
}

static int16_t s_ring_move_x = 0;
static int16_t s_ring_move_y = 0;

static int16_t clamp_s16(int32_t v)
{

    const int32_t top = (v < 32767) ? v : 32767;

    return (int16_t)((top > -32768) ? top : -32768);
}

static int32_t pin_rect_edge(int32_t ul, int32_t size, int32_t limit)
{

    const int32_t highest = limit - size;
    const int32_t below = (ul < highest) ? ul : highest;

    return (below > 0) ? below : 0;
}

// drawTextGlyphRect entry ($s3 is still the caller's HUD element; a1-a3 and sp+0x10 are ulx, uly, lrx, lry in 10.2)
void rs64_th_drawTextGlyphRect_entry(uint8_t* rdram, recomp_context* ctx)
{

    const uint32_t element = (uint32_t)ctx->r19;

    if ((element != 0x8010CA58u) && (element != 0x8010CA88u) && (element != 0x8010CAB8u))
    {
        return;
    }

    const int32_t ulx = (int32_t)ctx->r5;
    const int32_t uly = (int32_t)ctx->r6;
    const int32_t width = (int32_t)ctx->r7 - ulx;
    const int32_t height = MEM_W(0x10, ctx->r29) - uly;
    const int32_t px = pin_rect_edge(ulx, width, MEM_W(0, (gpr)(int32_t)0x8011A838) * 4);
    const int32_t py = pin_rect_edge(uly, height, MEM_W(0, (gpr)(int32_t)0x8011A83C) * 4);

    s_ring_move_x = clamp_s16(ulx - px);
    s_ring_move_y = clamp_s16(uly - py);
    ctx->r5 = (gpr)px;
    ctx->r6 = (gpr)py;
    ctx->r7 = (gpr)(px + width);
    MEM_W(0x10, ctx->r29) = py + height;
}

// drawTextGlyphRect 0x80015984: a moved ring's S and T (always 0 for a whole ring) carry the move, so the renderer never has to read the position from RDRAM, which the game may have overwritten.
void rs64_th_drawTextGlyphRect_80015984(uint8_t* rdram, recomp_context* ctx)
{

    if ((s_ring_move_x != 0) || (s_ring_move_y != 0))
    {
        MEM_W(-8, (gpr)MEM_W(0, (gpr)(int32_t)0x8011DC58)) = (int32_t)(((uint32_t)(uint16_t)s_ring_move_x << 16) | (uint16_t)s_ring_move_y);
    }

    s_ring_move_x = 0;
    s_ring_move_y = 0;
}

// updatePlayerAtStBehavior entry
int rs64_th_updatePlayerAtStBehavior_entry(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_hook(RS64_HOOK_ATST_TICK, rdram, ctx)) return 1;

    return 0;
}

// updatePlayerAtStBehavior 0x800D1AE0 ($s1 = the walker)
void rs64_th_updatePlayerAtStBehavior_800D1AE0(uint8_t* rdram, recomp_context* ctx) {

    union { float f; uint32_t u; } yaw, pitch;

    if (!rs64_atst_head(&yaw.f, &pitch.f)) return;

    MEM_W(0x68, ctx->r17) = yaw.u;
    MEM_W(0x48, ctx->r17) = yaw.u;
    MEM_W(0x6C, ctx->r17) = pitch.u;
    MEM_W(0x4C, ctx->r17) = pitch.u;
}

// mainGameLoop 0x8003E10C
void rs64_th_mainGameLoop_8003E10C(uint8_t* rdram, recomp_context* ctx) {

    uint32_t lv = (uint32_t)ctx->r4, kd = (uint32_t)ctx->r5;
    rs64_nav_boot_cutscene(rdram, &lv, &kd);
    ctx->r4 = (gpr)(int32_t)lv;
    ctx->r5 = (gpr)(int32_t)kd;
}

// Skip Intro: gMissionState+0x21 skips the boot intro call. It also picks the front end's SELECT LEVEL return, so 0x8003E114 clears it again.
static int s_intro_skipped = 0;

// mainGameLoop 0x8003E0DC
void rs64_th_mainGameLoop_8003E0DC(uint8_t* rdram, recomp_context* ctx) {

    static int s_done = 0;

    if (s_done) return;

    s_done = 1;

    if (!rs64_skip_intro() || MEM_BU(0x21, 0x80130B10) != 0) return;

    MEM_BU(0x21, 0x80130B10) = 1;
    s_intro_skipped = 1;
}

// cinematicLoopBody 0x800A615C: a0 is whether START skips the cutscene. Skip Any Cutscene sets it for mission intros and outros and the boot intro (level 0x13), not the other special scenes.
void rs64_th_cinematicLoopBody_800A615C(uint8_t* rdram, recomp_context* ctx) {

    const int32_t kind = MEM_W(0x8C, ctx->r29);

    if ((kind != 2 || (uint32_t)ctx->r21 == 0x13) && rs64_skip_any_cutscene()) ctx->r4 = 1;
}

// cinematicLoopBody 0x800A60DC: f22 is the playhead (0..1, clamped), from which gateCtr is set. The sound test holds it while paused and loops it.
void rs64_th_cinematicLoopBody_800A60DC(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_sound_test_active()) ctx->f22.fl = rs64_sound_test_time(ctx->f22.fl);
}

// cinematicLoopBody 0x800A6208: v0 is the pressed buttons its skip test masks with 0xD000 (always tested in the theater). The sound test lets START and B through and adds them at 5:00.
void rs64_th_cinematicLoopBody_800A6208(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_sound_test_active()) ctx->r2 = (gpr)rs64_sound_test_buttons((uint32_t)ctx->r2);
}

// tickSpeechSubsystem entry: the sound test's cutscene has no voice lines, so its speech state (0x80139C70) is never initialized and the tick replays clip 0 every few frames, a knock. The sound test has no speech.
int rs64_th_tickSpeechSubsystem_entry(uint8_t* rdram, recomp_context* ctx) {
    return rs64_sound_test_active();
}

// menuSubtype02Handler entry: the theater screen, reached through the SOUND TEST button's sub-type 26 confirm. It takes the theater entry's own exit (gGameSettings flag 0x400, 0x800C3720) without showing the screen.
int rs64_th_menuSubtype02Handler_entry(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_sound_test_armed()) return 0;

    MEM_W(0x10, 0x80130B40) = MEM_W(0x10, 0x80130B40) | 0x400;

    return 1;
}

// mainGameLoop 0x8003E1A0: the theater's first cutscene call, cinematicLoopBody(level, 0, 0), plays the sound test's slot instead.
void rs64_th_mainGameLoop_8003E1A0(uint8_t* rdram, recomp_context* ctx) {

    const int level = rs64_sound_test_start();

    if (level >= 0) ctx->r4 = (gpr)level;
}

// mainGameLoop 0x8003E1A8: once the sound test returns, flag 0x800 ends the theater loop and the front end comes back.
void rs64_th_mainGameLoop_8003E1A8(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_sound_test_finish()) MEM_W(0x10, ctx->r19) = MEM_W(0x10, ctx->r19) | 0x800;
}

// runModelViewerLoop 0x800CA4BC: v0 is the crawl's seen bit, which lets A/START end it.
void rs64_th_runModelViewerLoop_800CA4BC(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_skip_any_cutscene()) ctx->r2 = 1;
}

// advanceMissionObjectiveStageWhenModeOne 0x800FBDFC: v0 is the respawn's step, about to be stored plus one.
void rs64_th_advanceMissionObjectiveStageWhenModeOne_800FBDFC(uint8_t* rdram, recomp_context* ctx) {

    if (ctx->r2 != 0) ctx->r2 -= 1;
}

// updateEffectObjectOrientationQuat 0x8004E1C0: reached only for the camera shot driving the view (flag 0x20), s2's +0xEC is its remaining hold. A skipped sequence runs it out every frame, so the game cuts through the chain to its own end.
void rs64_th_updateEffectObjectOrientationQuat_8004E1C0(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_mission_camera_tick()) MEM_W(0xEC, ctx->r18) = 0;
}

// destroyEffectObjectAndAssets 0x80052DCC: $v0 is getLevelDatItemByName's next shot. With none, take the function's own no-next-shot exit (L_80052E98) and its epilogue.
int rs64_th_destroyEffectObjectAndAssets_80052DCC(uint8_t* rdram, recomp_context* ctx)
{

    if (ctx->r2 != 0)
    {
        return 0;
    }

    MEM_W(-0x3620, (gpr)(int32_t)0x80110000) |= 0x80;
    ctx->r31 = MEM_W(0x20, ctx->r29);
    ctx->r19 = MEM_W(0x1C, ctx->r29);
    ctx->r18 = MEM_W(0x18, ctx->r29);
    ctx->r17 = MEM_W(0x14, ctx->r29);
    ctx->r16 = MEM_W(0x10, ctx->r29);
    ctx->r29 = ADD32(ctx->r29, 0x28);

    return 1;
}

// mainGameLoop 0x8003E114
void rs64_th_mainGameLoop_8003E114(uint8_t* rdram, recomp_context* ctx) {

    if (s_intro_skipped)
    {
        MEM_BU(0x21, 0x80130B10) = 0;
        s_intro_skipped = 0;
    }

    rs64_nav_boot_cutscene_done();
}

// findManifestEntryByName 0x8000496C
void rs64_th_findManifestEntryByName_8000496C(uint8_t* rdram, recomp_context* ctx) {

    rs64_asset_overrides_patch(rdram, (uint32_t)ctx->r20);
}

// freeManifestSegmentAssets 0x80004A0C / 0x80004A80 (the rs_free calls)
void rs64_th_freeManifestSegmentAssets_80004A0C(uint8_t* rdram, recomp_context* ctx)
{

    ctx->r4 = (gpr)(int32_t)rs64_asset_manifest_to_free((uint32_t)ctx->r4);
}
void rs64_th_freeManifestSegmentAssets_80004A80(uint8_t* rdram, recomp_context* ctx)
{

    ctx->r4 = (gpr)(int32_t)rs64_asset_manifest_to_free((uint32_t)ctx->r4);
}

// Mod level objectives: initializeObjectiveTracking / checkComplexObjectives ($f12 = dt) / calculateFriendliesSaved entries skip the
// template's handlers; the pause list's line text (v0 at 0x800C2F1C, s4 -> its index) is the level's own.
int rs64_th_initializeObjectiveTracking_entry(uint8_t* rdram, recomp_context* ctx) {

    return rs64_mod_levels_objectives_init(rdram, ctx);
}
int rs64_th_checkComplexObjectives_entry(uint8_t* rdram, recomp_context* ctx)
{

    return rs64_mod_levels_objectives_tick(rdram, ctx);
}
int rs64_th_calculateFriendliesSaved_entry(uint8_t* rdram, recomp_context* ctx)
{

    return rs64_mod_levels_objectives_friendlies(rdram, ctx);
}
void rs64_th_runPauseMenuStateMachine_800C2F1C(uint8_t* rdram, recomp_context* ctx)
{

    rs64_mod_levels_objective_text(rdram, ctx);
}

// initOrUpdatePauseScreenDim 0x800C227C: the voice the pause screen reads the current objective line with (a0, less 0x2C0).
void rs64_th_initOrUpdatePauseScreenDim_800C227C(uint8_t* rdram, recomp_context* ctx)
{

    rs64_mod_levels_pause_voice(rdram, ctx);
}

// initMission entry: a mod level's starting song (per-level song table 0x8010B2EC).
void rs64_th_initMission_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_mod_levels_music(rdram);
}

// updateDestructionDebrisNpc 0x8006D6F0 / npcPowerGeneratorUpdate 0x80078CC8: a unit's death effect (v1 = its DAT record).
void rs64_th_updateDestructionDebrisNpc_8006D6F0(uint8_t* rdram, recomp_context* ctx)
{

    rs64_rules_destroyed(rdram, ctx);
}
void rs64_th_npcPowerGeneratorUpdate_80078CC8(uint8_t* rdram, recomp_context* ctx)
{

    rs64_rules_destroyed(rdram, ctx);
}

// getVoiceText entry (a0 = text id) / 0x80055A10 (the text decrypted): a level-rule message replaces a blank line's text.
void rs64_th_getVoiceText_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_rules_voice_text_id(ctx);
    rs64_lang_voice_id((uint32_t)ctx->r4);
}
void rs64_th_getVoiceText_80055A10(uint8_t* rdram, recomp_context* ctx)
{

    rs64_lang_voice_text(rdram);
    rs64_rules_voice_text(rdram);
}

// updateNpcEffectIntensity entry (a1 = the path event an NPC reached).
void rs64_th_updateNpcEffectIntensity_entry(uint8_t* rdram, recomp_context* ctx)
{

    rs64_rules_path(rdram, ctx, (uint32_t)ctx->r5);
}

// selectMeshLodAndSubmitForRender 0x80058104
void rs64_th_selectMeshLodAndSubmitForRender_80058104(uint8_t* rdram, recomp_context* ctx) {

    s_render_view_test_next = 1;
}

// ---- Mission frame rate: per-frame steps scaled to the frame's share of a 30 Hz step ----

static int s_rate_jolt_reset;

// updateXwingFlightControls 0x800B48F4: speed-up step
void rs64_th_updateXwingFlightControls_800B48F4(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateXwingFlightControls 0x800B4924: slow-down step
void rs64_th_updateXwingFlightControls_800B4924(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateAwingFlightControls 0x800B5D5C: speed-up step
void rs64_th_updateAwingFlightControls_800B5D5C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateAwingFlightControls 0x800B5D8C: slow-down step
void rs64_th_updateAwingFlightControls_800B5D8C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateYwingFlightControls 0x800B798C: speed-up step
void rs64_th_updateYwingFlightControls_800B798C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateYwingFlightControls 0x800B79BC: slow-down step
void rs64_th_updateYwingFlightControls_800B79BC(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateVwingFlightControls 0x800B9288: speed-up step
void rs64_th_updateVwingFlightControls_800B9288(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateVwingFlightControls 0x800B92B8: slow-down step
void rs64_th_updateVwingFlightControls_800B92B8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateFalconFlightControls 0x800BA8FC: speed-up step
void rs64_th_updateFalconFlightControls_800BA8FC(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateFalconFlightControls 0x800BA92C: slow-down step
void rs64_th_updateFalconFlightControls_800BA92C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateTieInterceptorFlightControls 0x800BC198: speed-up step
void rs64_th_updateTieInterceptorFlightControls_800BC198(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateTieInterceptorFlightControls 0x800BC1C8: slow-down step
void rs64_th_updateTieInterceptorFlightControls_800BC1C8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateT16FlightControls 0x800BD150: speed-up step
void rs64_th_updateT16FlightControls_800BD150(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateT16FlightControls 0x800BD180: slow-down step
void rs64_th_updateT16FlightControls_800BD180(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateT16FlightControls 0x800BCF58: the target speed's brake step ($f0)
void rs64_th_updateT16FlightControls_800BCF58(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updateT16FlightControls 0x800BCFD0: its boost step ($f0, throttle amount x 0.6)
void rs64_th_updateT16FlightControls_800BCFD0(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updateT16FlightControls 0x800BD114: its recovery step to cruise ($f0)
void rs64_th_updateT16FlightControls_800BD114(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updateNabooStarfighterFlightControls 0x800BDD84: the target speed's brake step ($f0)
void rs64_th_updateNabooStarfighterFlightControls_800BDD84(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updateNabooStarfighterFlightControls 0x800BDE00: its boost step ($f0, throttle amount x $f24)
void rs64_th_updateNabooStarfighterFlightControls_800BDE00(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updateNabooStarfighterFlightControls 0x800BDE84: its recovery step to cruise ($f20 += $f24; $f24 is the boost factor too, so $f20 takes the difference)
void rs64_th_updateNabooStarfighterFlightControls_800BDE84(uint8_t* rdram, recomp_context* ctx) {

    ctx->f20.fl += ctx->f24.fl * (rs64_rate_scale() - 1.0f);
}

// updateNabooStarfighterFlightControls 0x800BDEB8: speed-up step
void rs64_th_updateNabooStarfighterFlightControls_800BDEB8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateNabooStarfighterFlightControls 0x800BDEE8: slow-down step
void rs64_th_updateNabooStarfighterFlightControls_800BDEE8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updateSnowSpeederFlightControls 0x800ABDA8: speed-up step
void rs64_th_updateSnowSpeederFlightControls_800ABDA8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updateSnowSpeederFlightControls 0x800ABDD8: slow-down step
void rs64_th_updateSnowSpeederFlightControls_800ABDD8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl *= rs64_rate_scale();
}

// updatePlayerCraftPhysics 0x800B2358: jolt impulse added to the angle at 0xD4
void rs64_th_updatePlayerCraftPhysics_800B2358(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// updatePlayerCraftPhysics 0x800B2374: jolt decay step
void rs64_th_updatePlayerCraftPhysics_800B2374(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updatePlayerCraftPhysics 0x800B2388: jolt decay step
void rs64_th_updatePlayerCraftPhysics_800B2388(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updatePlayerCraftPhysics 0x800B23AC: jolt impulse already added to the angle at 0xD0
void rs64_th_updatePlayerCraftPhysics_800B23AC(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_rate_scale() != 1.0f) ctx->f2.fl -= ctx->f0.fl * (1.0f - rs64_rate_scale());
}

// updatePlayerCraftPhysics 0x800B23C8: jolt decay step
void rs64_th_updatePlayerCraftPhysics_800B23C8(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updatePlayerCraftPhysics 0x800B23DC: jolt decay step
void rs64_th_updatePlayerCraftPhysics_800B23DC(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updatePlayerCraftPhysics 0x800B27F0: the offsets at 0xDC / 0xE0 are being reset, so this frame's impulse is their whole value
void rs64_th_updatePlayerCraftPhysics_800B27F0(uint8_t* rdram, recomp_context* ctx) {

    s_rate_jolt_reset = 1;
}

// updatePlayerCraftPhysics 0x800B2824: jolt impulses already added to the offsets at 0xDC ($f4) and 0xE0 ($f2)
void rs64_th_updatePlayerCraftPhysics_800B2824(uint8_t* rdram, recomp_context* ctx) {

    const float keep = s_rate_jolt_reset ? 0.0f : 1.0f - rs64_rate_scale();
    fpr side;

    side.u32l = (uint32_t)MEM_W(0x14C, ctx->r19);

    if (keep != 0.0f) {
        ctx->f4.fl -= side.fl * keep;
        ctx->f2.fl -= ctx->f0.fl * keep;
    }

    s_rate_jolt_reset = 0;
}

// updatePlayerDeathSpiral 0x800B0EF4: roll rate ramp
void rs64_th_updatePlayerDeathSpiral_800B0EF4(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updatePlayerDeathSpiral 0x800B0F14: roll rate ramp
void rs64_th_updatePlayerDeathSpiral_800B0F14(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updatePlayerDeathSpiral 0x800B0BB0: fall speed growth factor in $f2
void rs64_th_updatePlayerDeathSpiral_800B0BB0(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl = rs64_rate_drag(ctx->f2.fl);
}

// updatePlayerVehicleByControlMode 0x8004D738: follow-speed dead zone; $f20 is the camera's step time
void rs64_th_updatePlayerVehicleByControlMode_8004D738(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_rate_scale() != 1.0f) ctx->f8.fl *= ctx->f20.fl * 30.0f;
}

// updatePlayerVehicleByControlMode 0x8004D5A4: +0xA4 keeps the shortest frame time seen; reset it to this frame's, capped at 1/30 s as on the N64.
void rs64_th_updatePlayerVehicleByControlMode_8004D5A4(uint8_t* rdram, recomp_context* ctx) {

    const float step = fminf(ctx->f20.fl, 1.0f / 30.0f);
    uint32_t bits;

    memcpy(&bits, &step, 4);
    MEM_W(0xA4, ctx->r18) = bits;
}

// updatePlayerVehicleByControlMode 0x8004D6EC: $f0 = distance to the follow point minus the hold distance (+0x94, nonzero for the Falcon), about to be made absolute.
// The absolute value gives a second resting point on the follow point itself, which the fly-in lands in above 30 fps: the camera then steps past it every
// frame and bumps the hull. Closer than the hold distance, the camera stops chasing.
void rs64_th_updatePlayerVehicleByControlMode_8004D6EC(uint8_t* rdram, recomp_context* ctx)
{

    if (rs64_rate_scale() != 1.0f && ctx->f0.fl < 0.0f)
    {
        ctx->f0.fl = 0.0f;
    }
}

// The chase camera is drawn just after its follow step, so at 30 fps the picture shows it one 1/30 s step ahead of where it measured its distance.
// Above 30 the step is shorter and the camera looks farther back; the drawn position (+0x4C, the view matrix's translation) gets the rest of a 30 fps step.
static uint32_t s_cam_step_owner;
static float s_cam_step[3];

// The camera given the step last frame, and the step: the drawn position is copied back into the follow state (+0x10) between updates, so it is taken out again.
static uint32_t s_cam_drawn_owner;
static float s_cam_drawn_step[3];

// updatePlayerVehicleByControlMode entry (a0 = the camera): undoes last frame's drawn step where the follow state took it on.
void rs64_th_updatePlayerVehicleByControlMode_entry(uint8_t* rdram, recomp_context* ctx)
{

    const gpr cam = ctx->r4;
    int copied = 1;

    if (s_cam_drawn_owner == 0 || s_cam_drawn_owner != (uint32_t)cam)
    {
        return;
    }

    for (int i = 0; i < 3; ++i) {
        copied &= MEM_W(0x10 + 4 * i, cam) == MEM_W(0x4C + 4 * i, cam);
    }

    if (copied)
    {
        union { uint32_t u; float f; } p;

        for (int i = 0; i < 3; ++i) {
            p.u = (uint32_t)MEM_W(0x10 + 4 * i, cam);
            p.f -= s_cam_drawn_step[i];
            MEM_W(0x10 + 4 * i, cam) = (int32_t)p.u;
        }
    }

    s_cam_drawn_owner = 0;
}

// updatePlayerVehicleByControlMode 0x8004D7D8: the follow step just moved the camera by speed (+0x98) x dt ($f20) along the clamped offset at sp+0x70.
void rs64_th_updatePlayerVehicleByControlMode_8004D7D8(uint8_t* rdram, recomp_context* ctx)
{

    union { uint32_t u; float f; } speed, d;
    float len;

    s_cam_step_owner = 0;
    speed.u = (uint32_t)MEM_W(0x98, ctx->r18);

    if (!rs64_rate_camera_step((uint32_t)ctx->r18, speed.f, ctx->f20.fl, &len))
    {
        return;
    }

    for (int i = 0; i < 3; ++i) {
        d.u = (uint32_t)MEM_W(0x70 + 4 * i, ctx->r29);
        s_cam_step[i] = len * d.f;
    }

    s_cam_step_owner = (uint32_t)ctx->r18;
}

// updatePlayerVehicleByControlMode 0x8004DAE0: the drawn position is final unless the camera snaps onto its object next, which rebuilds it.
void rs64_th_updatePlayerVehicleByControlMode_8004DAE0(uint8_t* rdram, recomp_context* ctx)
{

    union { uint32_t u; float f; } p;

    if (s_cam_step_owner != (uint32_t)ctx->r18)
    {
        return;
    }

    for (int i = 0; i < 3; ++i) {
        p.u = (uint32_t)MEM_W(0x4C + 4 * i, ctx->r18);
        p.f += s_cam_step[i];
        MEM_W(0x4C + 4 * i, ctx->r18) = (int32_t)p.u;
        s_cam_drawn_step[i] = s_cam_step[i];
    }

    s_cam_drawn_owner = s_cam_step_owner;
    s_cam_step_owner = 0;
}

// npcGroundTroopUpdate 0x800E830C: $v1 = the shooting keyframe (4 fires)
void rs64_th_npcGroundTroopUpdate_800E830C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r3 = 0;
}

// tickObjectAnimSubstruct 0x800F0DF0: $f0 = shot timer +0xC after this frame's step
void rs64_th_tickObjectAnimSubstruct_800F0DF0(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick() && ctx->f0.fl <= 0.0f) ctx->f0.fl = 1e-6f;
}

// tickObjectAnimSubstruct 0x800F0E30: $f0 = shot delay +0x10 after this frame's step
void rs64_th_tickObjectAnimSubstruct_800F0E30(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick() && ctx->f0.fl <= 0.0f) ctx->f0.fl = 1e-6f;
}

// audioCueDispatcherNpcHandler 0x8005CE14: a laser bolt's per-frame lifetime step ($f2 = 0.2)
void rs64_th_audioCueDispatcherNpcHandler_8005CE14(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// audioCueDispatcherNpcHandler 0x8005CE24: the bolt's +0xFC frame countdown ($v1 - 1)
void rs64_th_audioCueDispatcherNpcHandler_8005CE24(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r3 += 1;
}

// steerOrientationTowardTarget 0x8005F3D4: acceleration step
void rs64_th_steerOrientationTowardTarget_8005F3D4(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// steerOrientationTowardTarget 0x8005F3E4: acceleration already added to the speed
void rs64_th_steerOrientationTowardTarget_8005F3E4(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_rate_scale() != 1.0f) ctx->f2.fl -= ctx->f0.fl * (1.0f - rs64_rate_scale());
}

// npcWingmanSteerToward 0x800D9010: 0.9 drag
void rs64_th_npcWingmanSteerToward_800D9010(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl = rs64_rate_drag(ctx->f0.fl);
}

// npcWingmanSteerToward 0x800D9038: 0.96 drag
void rs64_th_npcWingmanSteerToward_800D9038(uint8_t* rdram, recomp_context* ctx) {

    ctx->f4.fl = rs64_rate_drag(ctx->f4.fl);
}

// updateProbeDroidHopState 0x800CA8B4: velocity drag
void rs64_th_updateProbeDroidHopState_800CA8B4(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl = rs64_rate_drag(ctx->f0.fl);
}

// updateProbeDroidHopState 0x800CA99C: 0.98 decay of the hop multiplier
void rs64_th_updateProbeDroidHopState_800CA99C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl = rs64_rate_drag(ctx->f2.fl);
}

// updateProbeDroidHopState 0x800CA9C4: hop multiplier
void rs64_th_updateProbeDroidHopState_800CA9C4(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl = rs64_rate_drag(ctx->f2.fl);
}

// npcPowerUpUpdate 0x800EBEA0: shrink step
void rs64_th_npcPowerUpUpdate_800EBEA0(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// npcTurretUpdate 0x800C9A64: out-of-range frame count
void rs64_th_npcTurretUpdate_800C9A64(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcProbeDriod 0x800CB51C: out-of-range frame count
void rs64_th_npcProbeDriod_800CB51C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcAtAtUpdate 0x800CE688: out-of-range frame count
void rs64_th_npcAtAtUpdate_800CE688(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcAtStUpdate 0x800D096C: out-of-range frame count
void rs64_th_npcAtStUpdate_800D096C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcShuttleUpdate 0x800D4640: out-of-range frame count
void rs64_th_npcShuttleUpdate_800D4640(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcDebrisFieldUpdate 0x800D5930: out-of-range frame count
void rs64_th_npcDebrisFieldUpdate_800D5930(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcTankDroidUpdate 0x800D7214: out-of-range frame count
void rs64_th_npcTankDroidUpdate_800D7214(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcWingmanUpdate 0x800D9A38: out-of-range frame count
void rs64_th_npcWingmanUpdate_800D9A38(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcTieVariantUpdate 0x800DBC3C: out-of-range frame count
void rs64_th_npcTieVariantUpdate_800DBC3C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcRadarDishUpdate 0x800DCD98: out-of-range frame count
void rs64_th_npcRadarDishUpdate_800DCD98(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcGroundTransportUpdate 0x800DF690: out-of-range frame count
void rs64_th_npcGroundTransportUpdate_800DF690(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// handleRayShieldedNpcDestroy 0x800E42BC: out-of-range frame count
void rs64_th_handleRayShieldedNpcDestroy_800E42BC(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcWaterCraftUpdate 0x800E6D88: out-of-range frame count
void rs64_th_npcWaterCraftUpdate_800E6D88(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcGroundTroopUpdate 0x800E843C: out-of-range frame count
void rs64_th_npcGroundTroopUpdate_800E843C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// tickCraftWithPhasedDestruction 0x800E96C4: out-of-range frame count
void rs64_th_tickCraftWithPhasedDestruction_800E96C4(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcAtPtUpdate 0x800EB2AC: out-of-range frame count
void rs64_th_npcAtPtUpdate_800EB2AC(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcPowerUpUpdate 0x800EBF34: out-of-range frame count
void rs64_th_npcPowerUpUpdate_800EBF34(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// datItemActorNpcHandler 0x800ED104: out-of-range frame count
void rs64_th_datItemActorNpcHandler_800ED104(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// updateDestructionDebrisNpc 0x8006CEE8: out-of-range frame count
void rs64_th_updateDestructionDebrisNpc_8006CEE8(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcPowerGeneratorUpdate 0x80078264: out-of-range frame count
void rs64_th_npcPowerGeneratorUpdate_80078264(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// npcShieldUpdate 0x8007B2B0: out-of-range frame count
void rs64_th_npcShieldUpdate_8007B2B0(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// executeActorType4Effect 0x800F8694: frames spent in the timed state
void rs64_th_executeActorType4Effect_800F8694(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// executeActorType4Effect 0x800F870C: 20-frame manoeuvre hold
void rs64_th_executeActorType4Effect_800F870C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// executeActorType4Effect 0x800F8410: $s7 = the run, $v0 = player 0's down flag; nonzero takes the branch that flies at the run's +0xA0
void rs64_th_executeActorType4Effect_800F8410(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_attack_run_target(rdram, (uint32_t)ctx->r23)) ctx->r2 = 1;
}

// executeActorType4Effect 0x800F90FC: random heading wobble: $f4 = turn rate * dt, $v0 = rand; a full 30 Hz step on tick frames, none in between
void rs64_th_executeActorType4Effect_800F90FC(uint8_t* rdram, recomp_context* ctx) {

    if (rs64_rate_tick()) {
        ctx->f4.fl /= rs64_rate_scale();
    } else {
        ctx->r2 = 64;
    }
}

// npcTieVariantSteerToward 0x800DA8CC: death spin angle
void rs64_th_npcTieVariantSteerToward_800DA8CC(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// computeRandomizedOrientationFrame 0x800F3730: the height weave's transition step.
void rs64_th_computeRandomizedOrientationFrame_800F3730(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// computeRandomizedOrientationFrame 0x800F3914: the roll weave's transition step.
void rs64_th_computeRandomizedOrientationFrame_800F3914(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// computeRandomizedOrientationFrame 0x800F3B84: the fraction of the heading error turned per frame; can exceed 1 on fast craft.
void rs64_th_computeRandomizedOrientationFrame_800F3B84(uint8_t* rdram, recomp_context* ctx) {

    if (ctx->f0.fl < 1.0f)
    {
        ctx->f0.fl = 1.0f - rs64_rate_drag(1.0f - ctx->f0.fl);
        return;
    }

    ctx->f0.fl *= rs64_rate_scale();
}


// getViModePeriod entry: milliseconds per video tick, while a mission runs the video clock away from 60 Hz.
int rs64_th_getViModePeriod_entry(uint8_t* rdram, recomp_context* ctx) {

    const uint32_t hz = rs64_vi_rate();

    if (hz == 60)
    {
        return 0;
    }

    ctx->f0.fl = 1000.0f / (float)hz;

    return 1;
}

// cinematicLoopBody 0x800A602C: the cutscene frame's dt, from cinematicComputeDt.
void rs64_th_cinematicLoopBody_800A602C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl = rs64_nav_menu_dt(rs64_rate_frame(rdram, ctx->f0.fl));
}

// cinematicStageAdvancer 0x800AF5A8: frames held at full black after the ending fade.
void rs64_th_cinematicStageAdvancer_800AF5A8(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// slotEffectHandlerDispatch 0x800A7228: black frames left after a camera cut.
void rs64_th_slotEffectHandlerDispatch_800A7228(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 += 1;
}

// minimalRandomNpcHandler 0x80060F38: the puff's per-frame growth factor ($f0 = 1.1).
void rs64_th_minimalRandomNpcHandler_80060F38(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl = rs64_rate_drag(ctx->f0.fl);
}

// npcVortexUpdate 0x80081E04: the per-frame turn in degrees ($f12 = 2) added to the vortex angle.
void rs64_th_npcVortexUpdate_80081E04(uint8_t* rdram, recomp_context* ctx) {

    ctx->f12.fl *= rs64_rate_scale();
}

// advanceWrappingPhaseAccumulator 0x800C6710: a menu frame's dt, returned in $f0.
void rs64_th_advanceWrappingPhaseAccumulator_800C6710(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl = rs64_nav_menu_dt(rs64_rate_frame(rdram, ctx->f0.fl));
}

// menuControllerInput 0x800B7900 / 0x800B793C: a held volume key has just stepped the level ($v0) by one; only 30 Hz ticks keep it.
void rs64_th_menuControllerInput_800B7900(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 += 1;
}

void rs64_th_menuControllerInput_800B793C(uint8_t* rdram, recomp_context* ctx) {

    if (!rs64_rate_tick()) ctx->r2 -= 1;
}

// playerVwingMainUpdate (menu overlay) 0x800BA018: the SELECT GAME insignia's fixed spin step ($f2)
void rs64_th_playerVwingMainUpdate_800BA018(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// playerVwingMainUpdate (menu overlay) 0x800BA04C: its eased spin step ($f0)
void rs64_th_playerVwingMainUpdate_800BA04C(uint8_t* rdram, recomp_context* ctx) {

    ctx->f0.fl *= rs64_rate_scale();
}

// updateHangarBayScene 0x800AB8F4 / 0x800ABAA0: the bay's two speeds step toward their target by $f2 per frame.
void rs64_th_updateHangarBayScene_800AB8F4(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

void rs64_th_updateHangarBayScene_800ABAA0(uint8_t* rdram, recomp_context* ctx) {

    ctx->f2.fl *= rs64_rate_scale();
}

// runModelViewerLoop 0x800CA51C, where the crawl ends: $s0 holds the A/START that ended it early (0 when it ran out).
void rs64_th_runModelViewerLoop_800CA51C(uint8_t* rdram, recomp_context* ctx) {

    if ((ctx->r16 & 0xFF) != 0 && rs64_crawl_playing()) {
        rs64_scene_skipped("crawl_skips");
    }
}

// load_level_hmp entry: $a1 is the level's folder, which its Soft paint file is named after.
void rs64_th_load_level_hmp_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_paint_level_dir(rdram, (uint32_t)ctx->r5);
}

// loadLevelTextureCache 0x800483A8, just after level/tex is opened.
void rs64_th_loadLevelTextureCache_800483A8(uint8_t* rdram, recomp_context* ctx) {

    rs64_paint_open(rdram, ctx);
}

void rs64_th_teardownGridLayerWorker_entry(uint8_t* rdram, recomp_context* ctx) {

    rs64_paint_close(rdram, ctx);
}

// The terrain texture worker's read (setupAssetDma 0x80049688): $v1 is the _TEX field, $a2 the level/tex file, $a3 field * 65 (the delay slot makes it x 2080).
// A painted field reads its entry from the level's paint file; one that can't be loaded falls back to the bank's first texture.
void rs64_th_hudDisplayUpdateWorker_80049688(uint8_t* rdram, recomp_context* ctx) {

    uint32_t handle = 0;
    uint32_t index = 0;
    const int painted = rs64_paint_dma((uint32_t)ctx->r3 & 0xFFFFu, &handle, &index);

    if (painted > 0) {
        ctx->r6 = (gpr)(int32_t)handle;
        ctx->r7 = (gpr)(int32_t)(index * 65u);
    } else if (painted < 0) {
        ctx->r7 = 0;
    }
}
