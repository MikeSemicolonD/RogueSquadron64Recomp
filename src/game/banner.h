// Banners from mods (host API banner): one line of text and an optional 32x32 image at the top of the window, one at a time, drawn by the ImGui layer.
#pragma once
#include <cstdint>
#include <deque>
#include <string>
#include <vector>

namespace rs64::banner {

constexpr int kImageSize = 32;

struct Item {
    std::string text;

    // kImageSize * kImageSize RGBA8 pixels, or empty.
    std::vector<uint32_t> rgba;
    float seconds = 0;
};

class Queue {
public:
    bool push(Item item)
    {

        if (item.text.empty() || !(item.seconds > 0)) return false;

        items_.push_back(std::move(item));

        return true;
    }

    // The banner showing at now (seconds, any steady clock), or nullptr; the next one starts when the last runs out.
    const Item* current(double now)
    {

        if (!items_.empty() && started_ && now >= start_ + items_.front().seconds)
        {
            items_.pop_front();
            started_ = false;
        }

        if (items_.empty()) return nullptr;

        if (!started_) {
            start_ = now;
            started_ = true;
        }

        return &items_.front();
    }

private:
    std::deque<Item> items_;
    double start_ = 0;
    bool started_ = false;
};

// Any thread: queues text with the image at image_path (a PNG or JPEG, scaled to 32x32; NULL or unreadable = text only). 0 queued, -1 bad arguments.
int show(const char* text, const char* image_path, float seconds);

// The ImGui render hook: draws the current banner.
void draw();

}
