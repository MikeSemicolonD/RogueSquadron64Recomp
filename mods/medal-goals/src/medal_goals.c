// Medal Goals: the mission's stats against the best medal its clock still allows, judged as the debrief does.

#include "rs64_api.h"

#define MISSION_SECONDS (*(volatile float*)0x80130BA4)
#define SHOTS           (*(volatile unsigned int*)0x80130B7C)
#define HITS            (*(volatile unsigned int*)0x80130B80)
#define KILLS           (*(volatile unsigned short*)0x80130B84)
#define FRIENDLIES      (*(volatile unsigned char*)0x80130B86)
#define BONUS           (*(volatile unsigned char*)0x80130B87)
// The game's own HUD fade: 0 hides it in the pause menu and in cutscenes.
#define HUD_FADE        (*(volatile float*)0x8010BFDC)

#define LEFT   -218.0f
#define TOP    -130.0f
#define SIZE   0.8f
#define ROW    15.0f
// rs64_hud_text's flat font, which has % and /.
#define PLAIN   1

// The dark panel behind the text, wide enough for the longest accuracy row.
#define PAD         5.0f
#define PANEL_WIDTH 147.0f
#define PANEL_ALPHA 130

#define WHITE  0xFFFFFFu
#define GREEN  0x60FF60u
#define RED    0xFF6050u
#define BLACK  0x000000u

enum { GOAL_SECONDS, GOAL_KILLS, GOAL_ACCURACY, GOAL_FRIENDLIES, GOAL_BONUS, GOAL_COUNT };

struct Row {
    const char* id;
    char text[32];
    unsigned int rgb;
};

static struct Row rows[1 + GOAL_COUNT];
static int rowCount;

static char* putText(char* at, const char* s) {
    while (*s) {
        *at++ = *s++;
    }

    *at = 0;

    return at;
}

static char* putNumber(char* at, unsigned int n) {
    if (n >= 10) {
        at = putNumber(at, n / 10);
    }

    *at++ = (char)('0' + n % 10);
    *at = 0;

    return at;
}

static char* putTime(char* at, unsigned int seconds) {
    at = putNumber(at, seconds / 60);
    *at++ = ':';
    *at++ = (char)('0' + seconds % 60 / 10);

    return putNumber(at, seconds % 10);
}

static void addRow(const char* id, const char* text, unsigned int rgb) {
    struct Row* row = &rows[rowCount++];

    row->id = id;
    row->rgb = rgb;
    putText(row->text, text);
}

static void drawRows(void) {
    rs64_hud_box("medal_goals.panel", LEFT - PAD, TOP - PAD, PANEL_WIDTH, ROW * (float)rowCount + PAD, BLACK, PANEL_ALPHA);

    for (int i = 0; i < rowCount; i++) {
        rs64_hud_text(rows[i].id, rows[i].text, LEFT, TOP + ROW * (float)i, 0, SIZE, rows[i].rgb, 0, PLAIN);
    }
}

static void addCount(const char* id, const char* label, unsigned int have, const char* between, unsigned int need, const char* unit) {
    char text[32];
    char* at = putText(text, label);

    if (need == 0) {
        return;
    }

    at = putNumber(at, have);
    at = putText(at, between);
    at = putNumber(at, need);
    putText(at, unit);
    addRow(id, text, have >= need ? GREEN : WHITE);
}

RECOMP_CALLBACK("*", rs64_on_hud_draw) void medal_goals_draw(void) {
    static const char* const names[] = { "BRONZE", "SILVER", "GOLD" };
    static const unsigned int colors[] = { 0xE09050u, 0xD0D8E8u, 0xFFD040u };
    unsigned int goal[GOAL_COUNT];
    unsigned int seconds = (unsigned int)MISSION_SECONDS;
    unsigned int accuracy = 0;
    char text[32];
    char* at;
    int tier = 3;

    if (HUD_FADE <= 0.0f || rs64_in_cutscene()) {
        return;
    }

    while (rs64_medal_goal(tier, goal) && seconds > goal[GOAL_SECONDS] && tier > 1) {
        tier--;
    }

    if (!rs64_medal_goal(tier, goal)) {
        return;
    }

    if (SHOTS != 0) {
        accuracy = HITS * 100u / SHOTS;
    }

    if (accuracy > 100) {
        accuracy = 100;
    }

    rowCount = 0;
    addRow("medal_goals.name", names[tier - 1], colors[tier - 1]);

    at = putText(text, "TIME ");
    at = putTime(at, seconds);
    at = putText(at, "/");
    putTime(at, goal[GOAL_SECONDS]);
    addRow("medal_goals.time", text, seconds > goal[GOAL_SECONDS] ? RED : WHITE);

    addCount("medal_goals.kills", "KILLS ", KILLS, "/", goal[GOAL_KILLS], "");
    // A percentage to stay above, not a count to reach.
    addCount("medal_goals.accuracy", "ACCURACY ", accuracy, "% (MIN ", goal[GOAL_ACCURACY], "%)");

    // Most missions count the friendlies only as they end, so until then the row is just the goal.
    if (FRIENDLIES == 0 && goal[GOAL_FRIENDLIES] != 0) {
        at = putText(text, "SAVE ");
        putNumber(at, goal[GOAL_FRIENDLIES]);
        addRow("medal_goals.friendlies", text, WHITE);
    } else {
        addCount("medal_goals.friendlies", "SAVED ", FRIENDLIES, "/", goal[GOAL_FRIENDLIES], "");
    }

    addCount("medal_goals.bonus", "BONUS ", BONUS, "/", goal[GOAL_BONUS], "");

    drawRows();
}
