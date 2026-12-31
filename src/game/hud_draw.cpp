// Text, boxes and radar dots mods draw on the mission HUD, with the game's own fonts and overlay list.
#include "game/hud_draw.h"
#include "lockstep/lockstep_core.h"
#include "rs64/host_api.h"
#include "rs64_toml_hooks.h"
#include "util/mips_call.h"
#include <algorithm>

using namespace rs64::mips;

namespace {
// The mission font's handle, its text line limit, and the 2D overlay list's head.
constexpr uint32_t kFont = 0x80139014u;
constexpr uint32_t kFontTable = 0x8009FC10u;
constexpr uint32_t kFontLineLimit = 20;
// hatten13, the results screen's font: the subtitle font's cell size without its shading, and it has % and /.
constexpr uint32_t kPlainFont = 8;
constexpr uint32_t kPlainGlyphs = 255;
constexpr uint32_t kOverlayHead = 0x80138D28u;
constexpr uint32_t kView = 0x80138D20u;
constexpr size_t kMaxText = 255;
constexpr int kBoxes = 4;
// A box is one solid texture this big, scaled.
constexpr uint32_t kBoxTexture = 8;

struct TextFont {
    rs64::hud::Lines lines;
    uint32_t first_line = 0;
};

// By RS64_HUD_FONT_*.
TextFont s_fonts[2];
rs64::hud::Lines s_boxes;
uint32_t s_box_elements[kBoxes] = {};
bool s_drawing = false;
uint32_t s_radar = 0;
uint32_t s_radar_center = 0;

void set_look(uint8_t* rdram, uint32_t element, float x, float y, float scale_x, float scale_y, uint32_t rgb)
{

    wf(rdram, element + 0x18u, x);
    wf(rdram, element + 0x1Cu, y);
    wf(rdram, element + 0x24u, scale_x);
    wf(rdram, element + 0x28u, scale_y);

    for (uint32_t c = 0; c < 3; ++c) {
        wb(rdram, element + 0x2Cu + c, (uint8_t)(rgb >> (16 - 8 * c)));
    }
}

// Joins the frame's overlay list, whose elements hold +0 next and +4 previous.
void link(uint8_t* rdram, uint32_t element)
{

    const uint32_t head = rw(rdram, kOverlayHead);

    ww(rdram, element, head);

    if (head) ww(rdram, head + 4u, element);

    ww(rdram, element + 4u, 0);
    ww(rdram, kOverlayHead, element);
}

// How far left of x the laid-out line starts: its glyphs' x are s16 pairs at +0x10, and its width is the last one plus an average advance.
float align_offset(const uint8_t* rdram, uint32_t line, int align)
{

    const uint32_t n = rh(rdram, line + 0x8u);
    const uint32_t xy = rw(rdram, line + 0x10u);

    if (align == RS64_HUD_LEFT || n < 2 || !rs64::hud::in_ram(xy)) return 0.0f;

    const float last = (float)(int16_t)rh(rdram, xy + 4u * (n - 1));
    const float width = last + last / (float)(n - 1);

    return align == RS64_HUD_RIGHT ? width : width * 0.5f;
}

void lay_out(uint8_t* rdram, recomp_context* ctx, uint32_t font, uint32_t line, const std::string& text, int spacing)
{

    // The font's own gap between letters, widened only while this text is laid out.
    const uint32_t gap = rw(rdram, kFontTable + 4u * font) + 0x8u;
    const uint16_t gap_was = rh(rdram, gap);

    // The string only has to live through the layout call, so it sits on the game's stack, clear of the callee's argument area.
    const gpr sp = ctx->r29;
    const uint32_t buffer = (uint32_t)sp - 0x110u;

    ctx->r29 = (gpr)(int32_t)((uint32_t)sp - 0x120u);
    wstr(rdram, buffer, text);
    wh(rdram, gap, (uint16_t)(gap_was + spacing));
    mips_call(rdram, ctx, 0x80063CFCu, {font, buffer, line, (uint32_t)-0x100}, {0u});
    mips_call(rdram, ctx, 0x80061C74u, {font, line, 0xFFu});
    wh(rdram, gap, gap_was);
    ctx->r29 = sp;
}
}

namespace rs64::hud {

int draw_text(uint8_t* rdram, void* c, const char* id, const char* text, float x, float y, int align, float size, uint32_t rgb, int spacing, int font_choice)
{

    if (!*id || !std::isfinite(x) || !std::isfinite(y) || align < RS64_HUD_LEFT || align > RS64_HUD_RIGHT || !(size > 0.0f && size <= 4.0f) || spacing < 0 || spacing > 32 || font_choice < RS64_HUD_FONT_GAME || font_choice > RS64_HUD_FONT_PLAIN) return -1;

    if (!s_drawing) return -2;

    if (!*text) return 0;

    TextFont& used = s_fonts[font_choice];
    const int i = used.lines.take(id);

    if (i < 0) return -3;

    Lines::Line& state = used.lines.lines[i];

    auto* ctx = (recomp_context*)c;
    const uint32_t font = font_choice == RS64_HUD_FONT_PLAIN ? kPlainFont : rh(rdram, rs64::ls::relocated(kFont));
    const uint32_t line = used.first_line + (uint32_t)i;
    const std::string shown = std::string(text).substr(0, kMaxText);

    if (state.text != shown || state.spacing != spacing)
    {
        lay_out(rdram, ctx, font, line, shown, spacing);
        state.text = shown;
        state.spacing = spacing;
    }

    const uint32_t element = mips_call(rdram, ctx, 0x80063C3Cu, {font, line}).v0;

    if (!in_ram(element)) return -3;

    state.element = element;
    state.x = x;
    state.align = align;

    set_look(rdram, element, x - align_offset(rdram, element, align) * size, y, size, size, rgb);
    link(rdram, element);

    return 0;
}

int draw_box(uint8_t* rdram, const char* id, float x, float y, float width, float height, uint32_t rgb, int alpha)
{

    const bool fits = width > 0.0f && width <= 1024.0f && height > 0.0f && height <= 1024.0f;

    if (!*id || !std::isfinite(x) || !std::isfinite(y) || !fits || alpha < 0 || alpha > 255) return -1;

    if (!s_drawing) return -2;

    const int i = s_boxes.take(id);

    if (i < 0) return -3;

    const uint32_t element = s_box_elements[i];

    set_look(rdram, element, x, y, width / (float)kBoxTexture, height / (float)kBoxTexture, rgb);
    wb(rdram, element + 0x2Fu, (uint8_t)alpha);
    link(rdram, element);

    return 0;
}

int text_edge(uint32_t element, float width)
{

    for (const TextFont& f : s_fonts)
    {
        for (const Lines::Line& line : f.lines.lines)
        {
            if (line.element != element || line.frame != f.lines.frame) continue;

            if (line.align == RS64_HUD_LEFT && line.x < -width / 6.0f) return -1;

            return line.align == RS64_HUD_RIGHT && line.x > width / 6.0f ? 1 : 0;
        }
    }

    return 0;
}

int world_to_screen(uint8_t* rdram, const float pos[3], float out[2])
{

    Camera camera;

    for (uint32_t i = 0; i < 12; ++i) {
        camera.m[i] = rf(rdram, kView + 0x2Cu + 4u * i);
    }

    camera.fov_degrees = rf(rdram, kView + 0x20u);
    camera.near_plane = rf(rdram, kView + 0x24u);
    camera.width = (float)(int32_t)rw(rdram, kView + 0x10u);
    camera.height = (float)(int32_t)rw(rdram, kView + 0x14u);

    return project(camera, pos, out) ? 1 : 0;
}

int radar_dot(uint8_t* rdram, const float pos[3])
{

    if (!s_radar) return -2;

    return plot_radar_dot(rdram, s_radar, s_radar_center, pos) ? 1 : 0;
}

} // namespace rs64::hud

// initVoiceSubtitleSystem 0x80055B08, after the mods: a2 = the mission font's line count. The shared lines follow the ones the game and older mods number themselves.
// The plain font and the boxes load here too; their textures need the texture table room lang.cpp reserves while a mod draws on the HUD.
extern "C" void rs64_hud_draw_fonts(uint8_t* rdram, recomp_context* ctx)
{

    s_fonts[RS64_HUD_FONT_GAME] = {};
    s_fonts[RS64_HUD_FONT_PLAIN] = {};
    s_boxes = {};

    if (!rs64_mods_draw_hud()) return;

    mips_call(rdram, ctx, 0x800613C0u, {0u, kPlainFont, (uint32_t)rs64::hud::Lines::kMax, kPlainGlyphs});
    s_fonts[RS64_HUD_FONT_PLAIN].lines.reset(rs64::hud::Lines::kMax);

    int boxes = 0;

    // The game's own maker of solid HUD elements (its pause dimmer is one).
    while (boxes < kBoxes)
    {
        const uint32_t element = mips_call(rdram, ctx, 0x800638C4u, {kBoxTexture, kBoxTexture}).v0;

        if (!rs64::hud::in_ram(element)) break;

        s_box_elements[boxes++] = element;
    }

    s_boxes.reset(boxes);

    const uint32_t taken = (uint32_t)ctx->r6;
    const uint32_t total = std::max(taken, std::min(taken + (uint32_t)rs64::hud::Lines::kMax, kFontLineLimit));

    s_fonts[RS64_HUD_FONT_GAME].first_line = taken;
    s_fonts[RS64_HUD_FONT_GAME].lines.reset((int)(total - taken));
    ctx->r6 = (gpr)(int32_t)total;
}

// Around RS64_HOOK_HUD_DRAW, the only time a line can join the frame's overlay list.
extern "C" void rs64_hud_draw_open(int open)
{

    s_drawing = open != 0;

    if (!open) return;

    ++s_boxes.frame;

    for (TextFont& f : s_fonts) ++f.lines.frame;
}

// Around RS64_HOOK_RADAR (s0 = the radar, s2 = its center); a null ctx closes it.
extern "C" void rs64_hud_radar_open(recomp_context* ctx)
{

    const uint32_t radar = ctx ? (uint32_t)ctx->r16 : 0u;
    const uint32_t center = ctx ? (uint32_t)ctx->r18 : 0u;
    const bool ok = rs64::hud::in_ram(radar, 0x80800000u) && rs64::hud::in_ram(center);

    s_radar = ok ? radar : 0u;
    s_radar_center = ok ? center : 0u;
}
