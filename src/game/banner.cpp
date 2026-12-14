#include "game/banner.h"

#include <cfloat>
#include <chrono>
#include <cstdio>
#include <mutex>
#include "imgui/imgui.h"
#include "stb/stb_image.h"

namespace rs64::banner {
namespace {
std::mutex s_mutex;
Queue s_queue;

// Nearest-pixel scale of the file's image to kImageSize square; empty if it will not load.
std::vector<uint32_t> load_image(const char* path)
{

    std::vector<uint32_t> out;
    int w = 0;
    int h = 0;
    stbi_uc* px = path && *path ? stbi_load(path, &w, &h, nullptr, 4) : nullptr;

    if (!px) return out;

    out.resize(kImageSize * kImageSize);

    for (int y = 0; y < kImageSize; ++y)
    {
        for (int x = 0; x < kImageSize; ++x)
        {
            const stbi_uc* p = px + ((y * h / kImageSize) * w + x * w / kImageSize) * 4;
            out[y * kImageSize + x] = IM_COL32(p[0], p[1], p[2], p[3]);
        }
    }

    stbi_image_free(px);

    return out;
}

double now_seconds()
{
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
}

int show(const char* text, const char* image_path, float seconds)
{

    if (!text || !*text || !(seconds > 0)) return -1;

    Item item{ text, load_image(image_path), seconds };

    if (image_path && *image_path && item.rgba.empty()) {
        fprintf(stderr, "[banner] image did not load: %s\n", image_path);
    }

    std::lock_guard<std::mutex> lock(s_mutex);

    s_queue.push(std::move(item));

    return 0;
}

void draw()
{

    std::lock_guard<std::mutex> lock(s_mutex);
    const Item* item = s_queue.current(now_seconds());

    if (!item)
    {
        return;
    }

    const ImGuiIO& io = ImGui::GetIO();
    ImDrawList* dl = ImGui::GetForegroundDrawList();
    ImFont* font = ImGui::GetFont();
    const float text_size = io.DisplaySize.y / 30.0f;
    const float pad = text_size * 0.5f;
    const float image = item->rgba.empty() ? 0.0f : text_size * 2.0f;
    const ImVec2 ts = font->CalcTextSizeA(text_size, FLT_MAX, 0.0f, item->text.c_str());
    const float w = pad + image + (image > 0 ? pad : 0.0f) + ts.x + pad;
    const float h = pad + (image > ts.y ? image : ts.y) + pad;
    // Hung from the top edge, so a text banner clears the front-end page titles below it.
    const ImVec2 p0(io.DisplaySize.x * 0.5f - w * 0.5f, 0.0f);

    dl->AddRectFilled(p0, ImVec2(p0.x + w, p0.y + h), IM_COL32(0, 0, 0, 190), pad * 0.5f, ImDrawFlags_RoundCornersBottom);

    const float cell = image / kImageSize;

    for (int y = 0; image > 0 && y < kImageSize; ++y)
    {
        for (int x = 0; x < kImageSize; ++x)
        {
            const ImVec2 c(p0.x + pad + x * cell, p0.y + (h - image) * 0.5f + y * cell);
            dl->AddRectFilled(c, ImVec2(c.x + cell, c.y + cell), item->rgba[y * kImageSize + x]);
        }
    }

    const float tx = p0.x + pad + image + (image > 0 ? pad : 0.0f);

    dl->AddText(font, text_size, ImVec2(tx, p0.y + (h - ts.y) * 0.5f), IM_COL32(255, 230, 120, 255), item->text.c_str());
}

}
