// rt64_render_context.h — public surface of rt64_render_context.cpp: the
// RendererContext factory (used by main.cpp) and the host hooks around it.
#ifndef RS64_RT64_RENDER_CONTEXT_H
#define RS64_RT64_RENDER_CONTEXT_H

#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>
#include "ultramodern/renderer_context.hpp"

namespace recomp {
    std::unique_ptr<ultramodern::renderer::RendererContext>
    create_render_context(uint8_t* rdram, ultramodern::renderer::WindowHandle window, bool developer_mode);
}

// Nonzero while RT64's F1 developer inspector is open. Declared here for the
// input layer, which releases mouse-steering capture when the inspector is up.
extern "C" int rs64_rt64_inspector_open(void);

// RT64's average interval between presented frames in ms (0 before the first present).
extern "C" double rs64_rt64_present_ms(void);

// Logs run time and average fps per mission; the quit paths call it before _Exit, which skips atexit.
extern "C" void rs64_log_run_summary(void);

// Hands RT64's light preset library the built-in presets, each enabled mod's roguesq_lights.json in mod order, then the one next to the exe;
// later files override same-named presets. Call once mods are known (after recomp::start_game).
void rs64_queue_light_presets();

// The texture packs folder (texture_packs beside mods), the packs in it by file name, and the loaded one's ("" = none).
std::filesystem::path rs64_texture_packs_dir();
std::vector<std::string> rs64_texture_pack_names();
std::string rs64_texture_pack_active();
// Saves the pick ("" = none) and loads it on the next frame.
void rs64_texture_pack_pick(const std::string& name);
// SDL thread: a file or folder dropped on the window. A texture pack is copied into the folder (replacing one of its name) and loaded; false = not a pack.
bool rs64_texture_pack_dropped(const char* utf8_path);

// Android lifecycle: stop presenting before the OS destroys the window, and move RT64's swap chain to the new window on
// return. resume returns false (and stays suspended) until SDL has a live native window with a size.
extern "C" void rs64_render_suspend_surface(void);
extern "C" bool rs64_render_resume_surface(void);
extern "C" bool rs64_render_surface_suspended(void);

#endif // RS64_RT64_RENDER_CONTEXT_H
