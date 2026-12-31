#ifndef RS64_HOST_API_H
#define RS64_HOST_API_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

// Bump only when a field is appended to rs64_host_api; existing fields never change.
#define RS64_HOST_API_VERSION 16

// A hook handler returns CONTINUE to fall through to the game's code, RETURN to make the hooked function return now (set ctx->r2 first if it returns a value).
enum { RS64_HOOK_CONTINUE = 0, RS64_HOOK_RETURN = 1 };

// Registration (add_hook, add_text_source, add_input_filter, add_action, add_condition, add_key_handler, add_quit_handler) works only during rs64_mod_init; flags (set_flag, get_flag) are runtime and may be set/read any time.
// Stable hook ids (docs/engine/modding-host-api.md lists each one's site and register contract). Never renumber.
typedef enum rs64_hook_id {
    RS64_HOOK_NONE = 0,
    RS64_HOOK_MENU_INPUT = 1,            // menuControllerInput 0x800B4CA8, after the pad poll: pressed word 0x8013A960 + 4*port may be edited
    RS64_HOOK_MENU_PILOT_CHOSEN = 2,     // menuControllerInput 0x800B5428: a pilot was confirmed on the account screen
    RS64_HOOK_MENU_FRAME = 3,            // updateMenuPerFrame entry: once per front-end frame
    RS64_HOOK_MISSION_INIT = 4,          // initMission 0x800FA28C: before the level loads
    RS64_HOOK_MISSION_FRAME_DT = 5,      // runInMissionFrame 0x800FA7D0: ctx->f20 = frame dt (seconds), may be replaced
    RS64_HOOK_MISSION_FRAME_PADS = 6,    // runInMissionFrame 0x800FA7D8: after the pad read, before the simulation
    RS64_HOOK_SONG_ACTIVE = 7,           // tickSongFadeTimer 0x800EE82C: ctx->r2 = isSongHandleActive result, may be replaced
    RS64_HOOK_SPEECH_RESPONSE_2 = 8,     // requestSpeechResponseMode2 0x800FBB08: ctx->r2 = speech idle (1) / busy (0), may be replaced
    RS64_HOOK_SPEECH_RESPONSE_1 = 9,     // requestSpeechResponseMode1 0x800FBB64: as RS64_HOOK_SPEECH_RESPONSE_2
    RS64_HOOK_MISSION_FRAME_NPCS = 10,   // runInMissionFrame 0x800FA94C: before the NPC tick pass
    RS64_HOOK_MISSION_END = 11,          // endMissionCleanup 0x800FB9E4: the mission is being torn down
    RS64_HOOK_TRANSITION_REQUEST = 12,   // requestMissionTransitionMode 0x800FB190: a0 = requested mode; RETURN with r2 = 0 refuses it
    RS64_HOOK_FREEZE_CHECK_A = 13,       // runInMissionFrame 0x800FA8E4: set r2 = 0 to keep the world running (pause/freeze test)
    RS64_HOOK_FREEZE_CHECK_B = 14,       // runInMissionFrame 0x800FACA8: as RS64_HOOK_FREEZE_CHECK_A
    RS64_HOOK_CUTSCENE_FREEZE_CHECK = 15,// cutsceneActorNpcHandler 0x80044970: as RS64_HOOK_FREEZE_CHECK_A
    RS64_HOOK_OBJECTIVE_COUNT = 16,      // datItemSetObjectiveBooleanCount 0x80065914: RETURN drops the update
    RS64_HOOK_RESULT_FAIL = 17,          // setHudEnableBit4 0x800C7738: mission failure request; RETURN drops it
    RS64_HOOK_RESULT_SUCCESS = 18,       // setHudEnableBit8 0x800C776C: mission success request; RETURN drops it
    RS64_HOOK_WINGMAN_TICK = 19,         // npcWingmanUpdate 0x800D9A00: post-state join, s3 = ctx, s2 = action (3 = tick), s1 = &dt
    RS64_HOOK_NPC_ACTIVATION = 20,       // isNpcWithinActiveReferenceRange 0x80047D9C: s0 = the NPC being range-tested
    RS64_HOOK_GRID_STREAM = 21,          // lookupActivePlayerCraftGridCell 0x80047E44: the player's terrain cell lookup
    RS64_HOOK_MISSION_SELECT_INIT = 22,  // drawRadarIcon 0x800C5E84 (menu overlay): mission select screen built
    RS64_HOOK_MISSION_CONFIRMED = 23,    // drawRadarIcon 0x800C5ED8 (menu overlay): s0 = the confirmed level, may be replaced
    RS64_HOOK_MISSION_SELECT_FONTS = 24, // initCraftSelectScreen 0x800AF0D0 (menu overlay): fontAlloc args (a2 = slot count) may be raised
    RS64_HOOK_MISSION_SELECT_TICK = 25,  // tickCraftSelectScreen 0x800AF3EC (menu overlay): once per mission-select frame
    RS64_HOOK_CRAFT_SELECT_INIT = 26,    // hangarInitialize 0x800AAC44 (menu overlay): a2 = font slot count, may be raised
    RS64_HOOK_CRAFT_SELECT_TICK = 27,    // runHangarSelectionFrame 0x800AADD8 (menu overlay): after its pad poll
    RS64_HOOK_CRAFT_ASSETS = 28,         // initMission 0x800FA5BC: after choosePlayerCraftAssets (extra meshes may load here)
    RS64_HOOK_HUD_FONTS = 29,            // initVoiceSubtitleSystem 0x80055B08: subtitle fontAlloc, a2 = slot count, may be raised
    RS64_HOOK_HUD_DRAW = 30,             // runInMissionFrame 0x800FAC70: 2D overlay list is built for this frame
    RS64_HOOK_RADAR = 31,                // renderRadarMinimap 0x800C6290: after placeRadarDots, s0 = radar, s2 = centre
    // Host-dispatched (no toml site): the built-in named in each comment runs them from inside its own body.
    RS64_HOOK_MENU_PAD = 32,             // inside RS64_HOOK_MENU_INPUT's built-in, before mod-page row navigation: pressed word 0x8013A960 may be edited; flag menu_page_shown = 1 while a mod page is up
    RS64_HOOK_MAIN_MENU = 33,            // rs64_menu_install_main: the main menu is being built; ctx is NULL
    // toml sites again.
    RS64_HOOK_POWERUP_TOUCH = 34,        // npcPowerUpUpdate 0x800EBD20: before the touch test, s1 = the power-up (s1+4 its DAT record), f4 = squared distance to player 1, f0 = squared radius; f4 = 0 collects it
    RS64_HOOK_POWERUP_COLLECT = 35,      // npcPowerUpUpdate 0x800EBD34: s1 = the power-up being collected, a1 = its pickup sound's position, may be replaced
    RS64_HOOK_TRIGGER_EFFECT = 36,       // applyDatObjectiveTriggerEffect 0x80065980: a0 = DAT trigger event, a1 = 1 enter / 0 exit, s0 = the caller's trigger-list entry (player 1's list is 0x80137DF0); RETURN drops the effect
    RS64_HOOK_WALKER_TRIPPED = 37,       // npcAtAtUpdate 0x800CED7C: an AT-AT accepts a tow-cable trip (action 9, kind 0xE); s1 = its ext (+0x34 DAT item), s0 = the message. Never RETURN (mid-function)
    RS64_HOOK_ATST_TICK = 38,            // updatePlayerAtStBehavior entry: the player's AT-ST is about to read the pads (0x80130B88) and stick (0x8010BDD8); a0 = the walker, a1 = dt (float bits); RETURN skips its walk/turn/head/fire step
    RS64_HOOK_DEBRIEF_PAD = 39,          // runMenuRandomBackdropScreen 0x800BFC4C (menu overlay debrief): v0 = the pressed buttons its continue check reads (A/START 0x9000 leave the screen); may be edited. Never RETURN (mid-function)
    RS64_HOOK_FRONT_END = 40,            // mainGameLoop 0x8003E138: the front end is about to start, a1 = menu overlay state (1 mission select, 2 menus), a2 = the menu state 2 opens (4 = ELITE ROGUES after a game over); may be edited. Never RETURN (mid-function)
    RS64_HOOK_WINGMAN_DRAW = 41,         // npcWingmanUpdate 0x800D9A90: a wingman just added its model to the render list; s3 = the NPC, s1 = the render info (what the tow-cable renderer 0x800ADD5C takes as a0). Never RETURN (mid-function)
    RS64_HOOK_NPC_HIT = 42,              // v8. slotDispatcherIter 0x8003E8DC entry, a HIT (action 5) only: a0 = the target NPC slot, a2 = the message (+2 u16 the shooter's slot, player 1 = u16 0x80137DBA; +4 weapon category; +6 damage). Observe only, never RETURN
    RS64_HOOK_SPEECH_CLIP = 43,          // playSpeechClip 0x80066EE4 entry: a voice clip starts; a0 = the clip, a1-a3 its playback arguments (a2 = the volume as float bits). Observe only, never RETURN
    // v9, host-dispatched with a copy of the game's registers: a0-a2 carry the values below, edits are dropped, RETURN is ignored. Each is also an rs64_on_* event.
    RS64_HOOK_FRAME = 44,                // osViSwapBuffer: every frame the game presents, in any state (menus, cutscenes, missions); a0 = the framebuffer
    RS64_HOOK_STATE_CHANGED = 45,        // osViSwapBuffer: the classified game state changed; a0 = the new state number, a1 = the old one (state_id() names it)
    RS64_HOOK_CUTSCENE = 46,             // osViSwapBuffer: a cutscene started (a0 = 1) or ended (a0 = 0)
    RS64_HOOK_UNIT_DESTROYED = 47,       // a unit's death effect starts; a0 = its DAT record, a1 = its name (char*, KSEG0)
    RS64_HOOK_AREA_CROSSED = 48,         // a trigger area's effect runs; a0 = its DAT record, a1 = 1 entered / 0 left, a2 = its name
    RS64_HOOK_PATH_POINT = 49,           // an NPC reached a path event; a0 = the event's DAT record, a1 = its name
    RS64_HOOK_OBJECTIVE_STATE = 50,      // a mod level's own objective changed; a0 = the objective (1-4), a1 = 1 done / 0 failed
    RS64_HOOK_MISSION_READY = 51,        // the first mission frame, once the level's objects are loaded (object_by_name works from here)
    // v10, toml sites at function entry (RETURN skips the function).
    RS64_HOOK_SONG_START = 52,           // playSongById: a0 = the song id (u16), may be replaced by another loaded song; RETURN skips it (r2 = -1)
    RS64_HOOK_SOUND_3D = 53,             // play3DSoundEvent: a positioned sound effect starts; a0 = the emitting object or 0, a1 = its position (float[3]*); the sound id is the u16 at sp+0x1A and its volume (0-127) the byte at sp+0x1F, both may be rewritten; RETURN mutes it (r2 = -1)
    RS64_HOOK_PLAYER_DAMAGE = 54,        // applyPlayerCraftDamage: a0 = the player's craft record (player 1 is 0x80137DBC), a1 = the damage as float bits, may be replaced; RETURN takes none
    RS64_HOOK_PLAYER_FIRE = 55,          // a player craft fires its lasers: each craft's fire function (the X-wing's playerXwingFireBlaster and its A-wing, V-wing, Falcon, TIE, T-16 and Naboo counterparts) or, for the Y-wing and snowspeeder, the fire check in their weapon tick; a0 = the weapon context (its first word the player), a1 = the hardpoint; RETURN skips the shot
    // v11
    RS64_HOOK_CAMERA = 56,               // setupCameraMatrices entry: a camera's projection is set up; a0 = the camera (+0x20 FOV in degrees, +0x24 near, +0x28 far, +0x10/+0x14 viewport size), may be edited. Gameplay view tests use these cameras too. Never RETURN
    // v12
    RS64_HOOK_NPC_ATST_TICK = 57,        // npcAtStUpdate entry: an NPC AT-ST's update; a0 = its NPC context, a1 = the action (3 = tick), a2 = &dt; RETURN (r2 = 1) skips the update
    RS64_HOOK_ATST_FIRE = 58,            // spawnPlayerAtStCannonFire entry: a walker fires one gun; a0 = the walker's block (+0x30 its model, +0x72 its NPC slot), a1 = the gun (0 its model node "a", else node "b"); RETURN skips the shot
    RS64_HOOK_DAT_SPAWN = 59,            // setupNpcUpdateFunctions entry: a DAT record's unit spawns, at level load or when grid streaming brings it in range (including a destroyed unit's record it queued again); a0 = the record (+0 its type, +6 its NPC slot once spawned); RETURN skips the spawn
    RS64_HOOK_MISSION_FRAME_CAMERA = 60, // runInMissionFrame 0x800FAAC4: the simulation has run and the views are about to read their camera nodes (view 0's at *(0x80138D1C), matrix at +0x28, the camera's own transform); the node may be edited to move the camera. Never RETURN (mid-function)
    // v14
    RS64_HOOK_LOGIC_FRAME = 61,          // submitGfxFrame entry: once per game frame in every state, on the thread that ran the frame's logic, once it is done. Game state read here is whole; RS64_HOOK_FRAME runs on the retrace thread alongside the logic
    RS64_HOOK_COUNT
} rs64_hook_id;

// ctx is the game's recomp_context*; rdram is the game's RDRAM base.
typedef int (*rs64_hook_fn)(uint32_t hook, uint8_t* rdram, void* ctx, void* user);
// Returns a NUL-terminated menu string (uppercase menu font); the pointer must stay valid until the next call.
typedef const char* (*rs64_text_fn)(void* user);
// Pad of `port` after the host read it: buttons (N64 bits), stick -1..1; filters may change them.
typedef void (*rs64_input_fn)(int port, uint16_t* buttons, float* x, float* y, void* user);
// A menu action or leave_action named in roguesq_menu.json.
typedef void (*rs64_action_fn)(void* user);
// A menu exit_when condition: non-zero = met.
typedef int (*rs64_condition_fn)(void* user);
// Typed or pasted text (utf8 non-NULL, key 0), or Backspace / Enter / copy (utf8 NULL, key '\b' / '\r' / 3: Ctrl+C, the field's text goes to set_clipboard); return 1 to take the event from the game.
typedef int (*rs64_key_fn)(const char* utf8, int key, void* user);
typedef void (*rs64_event_fn)(void* user);
typedef uint64_t (*rs64_hash_fn)(const uint8_t* rdram, void* user);
// A level rules action: the rule's parameters as count key/value strings (numbers as their JSON text), on the game thread.
typedef void (*rs64_rule_action_fn)(uint8_t* rdram, void* ctx, const char* const* keys, const char* const* values, int count, void* user);
// A level rules check `name(arg)`: its value, compared as written (`shields(player) < 30`) or true when non-zero; arg may be "". On the game thread.
typedef double (*rs64_rule_condition_fn)(uint8_t* rdram, void* ctx, const char* arg, void* user);

// hud_text: which part of the text sits at x.
enum { RS64_HUD_LEFT = 0, RS64_HUD_CENTER = 1, RS64_HUD_RIGHT = 2 };
// hud_text's font: the subtitles' (shaded, no % or /) or the results screen's (flat, a little narrower, with % and /).
enum { RS64_HUD_FONT_GAME = 0, RS64_HUD_FONT_PLAIN = 1 };

typedef struct rs64_host_api {
    uint32_t version;
    uint32_t size;
    void (*log)(const char* line);
    int (*add_hook)(uint32_t hook, rs64_hook_fn fn, void* user);
    int (*add_text_source)(const char* name, rs64_text_fn fn, void* user);
    int (*add_input_filter)(rs64_input_fn fn, void* user);
    void (*set_flag)(const char* name, int value);
    int (*get_flag)(const char* name);
    // Calls the recompiled function at vram (a0-a3 = args, stack words at sp+0x10.., f12, f14), restoring every register after; returns v0, f0 into *f0_out when non-null.
    uint32_t (*call)(uint8_t* rdram, void* ctx, uint32_t vram, const uint32_t* args, uint32_t nargs, const uint32_t* stack, uint32_t nstack, float f12, float f14, float* f0_out);
    // RDRAM allocation the game can read (KSEG0 address), never freed.
    uint32_t (*alloc)(uint8_t* rdram, uint32_t size);
    const char* (*state_id)(void);
    int (*in_cutscene)(void);
    // v2
    int (*add_action)(const char* name, rs64_action_fn fn, void* user);
    int (*add_condition)(const char* name, rs64_condition_fn fn, void* user);
    int (*add_key_handler)(rs64_key_fn fn, void* user);
    // Runs on window close or the menu QUIT, just before the process exits.
    int (*add_quit_handler)(rs64_event_fn fn, void* user);
    // Cutscenes skipped so far (only grows).
    uint32_t (*cutscene_skips)(void);
    // Lets the other game threads run; from a hook only (never host-sleep in a hook).
    void (*yield)(uint8_t* rdram, void* ctx);
    void (*request_quit)(void);
    // on = SDL text input (and a phone's keyboard) on. text_input, screen_keyboard_shown and any_key_held: call from the game thread (a hook handler).
    void (*text_input)(int on);
    // -1 = no on-screen keyboard on this platform, else 1 while it is up.
    int (*screen_keyboard_shown)(void);
    int (*any_key_held)(void);
    // The exe's directory with a trailing separator, "" if unknown.
    const char* (*base_path)(void);
    // v3: a named table one mod publishes for another (e.g. "mp.transport", include/rs64/mp_transport.h). add_service only before the registry seals, first provider wins; get_service any time, NULL if none.
    int (*add_service)(const char* name, const void* table);
    const void* (*get_service)(const char* name);
    // v4: a frame-hash part (lockstep hash files), appended after the base parts and counted only while flag gate_flag is non-zero; only before the registry seals.
    int (*add_hash_part)(const char* name, const char* gate_flag, rs64_hash_fn fn, void* user);
    // A host-RAM range (KSEG0, above the game's 8 MB) the mod keeps game records in, so guards such as the NPC health patch accept pointers into it.
    int (*add_valid_ram)(uint32_t addr, uint32_t size);
    // v5: game data [lo, hi) the mod moved to lo + delta (its instruction_patches.json repoints the game's code), so host code that reads it (lockstep hashes, rs64_relocated for .nrm mods) follows; only before the registry seals, no overlaps.
    int (*add_moved_range)(uint32_t lo, uint32_t hi, uint32_t delta);
    // v6: a level rules action a rules.txt line names ("<name> key=value ..."), only before the registry seals; fire_rule_event raises a rule "custom" when (name, object) any time.
    int (*add_rule_action)(const char* name, rs64_rule_action_fn fn, void* user);
    int (*fire_rule_event)(const char* name, const char* object);
    // v7: the level map's cell (col, row): its 25 heights (s8, the HMP's units) and texture id (an lv_X_TEX index). terrain_set_cell writes the game's own map, so
    // its height queries (collision) and the renderer follow; tex < 0 keeps the texture. Neighbouring cells share edge heights: keep them equal or the legacy renderer shows cracks. The legacy renderer shows a texture change once the cell restreams.
    // Game thread (a hook). 0 = ok, -1 no map, -2 out of range, -3 too many tiles.
    int (*terrain_get_cell)(uint8_t* rdram, uint32_t col, uint32_t row, int8_t heights[25], uint16_t* tex);
    int (*terrain_set_cell)(uint8_t* rdram, uint32_t col, uint32_t row, const int8_t heights[25], int tex);
    // v8: puts text on the system clipboard (a key handler's copy, key 3). Any thread.
    void (*set_clipboard)(const char* utf8);
    // v8: the game time one mission frame covers, in seconds: 1/30 at the game's own rate, 1/60 when TARGET FPS runs 60 logic frames a second.
    float (*frame_seconds)(void);
    // v9: where a game field lives now (a per-player field the co-op mod moved); other addresses pass through.
    uint32_t (*relocated)(uint32_t address);
    // v9, missions only, game thread (a hook): the level object named name (its DAT record, KSEG0) or 0; its health 0-100 (-1 when there is none); destroy_object kills it as a lethal hit would (0 = done, -1 none, -2 already destroyed).
    uint32_t (*object_by_name)(uint8_t* rdram, void* ctx, const char* name);
    float (*object_health)(uint8_t* rdram, void* ctx, const char* name);
    int (*destroy_object)(uint8_t* rdram, void* ctx, const char* name);
    // v9: runs one level rules action line as rules.txt writes it ("message 4 Hold the bridge", "music 92", "shake seconds=2"), built-in or a mod's. Missions only, game thread.
    // 0 = ran, -1 the line does not read (or is a wait), -2 no mission is running, -3 no action of that name.
    int (*run_rule_line)(uint8_t* rdram, void* ctx, const char* line);
    // v9: level rules variables (every mod's rules for the level share them; they start at 0 each mission). Game thread.
    int32_t (*rule_var_get)(const char* name);
    void (*rule_var_set)(const char* name, int32_t value);
    // v9: a check level rules can test as name(arg); only before the registry seals, first wins. A rule using a check no mod added is skipped.
    int (*add_rule_condition)(const char* name, rs64_rule_condition_fn fn, void* user);
    // v9: seconds of game time since the mission started (0 outside one).
    float (*mission_seconds)(void);
    // v9: a mod's config option (its mod.json config_schema): 1 and *out for a number or enum, 0 if not set or not a number. config_string: the text of a string option, "" if none; valid until the next call.
    int (*config_number)(const char* mod_id, const char* option, double* out);
    const char* (*config_string)(const char* mod_id, const char* option);
    // v10: non-zero while the keyboard key named key is down (SDL key names: "F7", "K", "Left Shift"). Let players pick the key through a string config option.
    int (*key_down)(const char* key);
    // v10: a folder for the mod's own files beside the game's settings (mod_data/<mod_id>/ with a trailing separator), created on first use; "" if it cannot be.
    const char* (*mod_data_dir)(const char* mod_id);
    // v10: the pilot (save slot, 0-based) chosen on the account screen, -1 before one is.
    int (*save_slot)(void);
    // v11: a ray-traced light preset set while the game runs: preset_json is one preset object as in roguesq_lights.json's "presets" (level, mesh or sprite, lights, ...), NULL or "" removes it.
    // It replaces a file preset of the same name and shows from the next frame, so calling it every frame moves a light. Prefix name with your mod's id. Any thread. 0, -1 for a null name, -2 for JSON that is not an object with a lights array.
    int (*light_set)(const char* name, const char* preset_json);
    // v12, missions only, game thread (a hook): spawns a copy of the level unit named template (its DAT record, current health and settings included) at pos, named name (NULL keeps the template's), through the game's own unit spawner.
    // The copy is the template's kind (a path-following unit follows the same path) and is not one of the level's objects, so object_by_name and level rules do not find it; RS64_HOOK_UNIT_DESTROYED reports its death. Up to 48 a mission, local to this game (co-op does not share it).
    // Returns the NPC slot, or -1 no such unit, -2 no mission, -3 no room (48 spawned this mission, or the game's NPC pool is full), -4 not a unit that can be copied, -5 the spawn failed.
    int (*spawn_unit)(uint8_t* rdram, void* ctx, const char* template_name, const char* name, const float pos[3]);
    // v12: turns and moves the drawn view relative to the game's camera: yaw left and pitch up in degrees, offset in game camera axes and units (x right, y down, z forward); all zero = the game's own view. It lasts until changed.
    // It moves only what is drawn: the game still culls and aims from its own camera, so a large turn shows the edge of what the game drew, and replays stay exact. Ignored while a VR headset or ROGUESQ_VR_FAKE_YAW drives the view. Any thread.
    void (*camera_view)(float yaw_degrees, float pitch_degrees, const float offset[3]);
    // v13: a banner at the top of the window: one line of text and the 32x32 image at image_path (a PNG or JPEG file, scaled; NULL or unreadable shows text only) for seconds, after any queued before it. Any thread. 0 queued, -1 for empty text or seconds <= 0.
    int (*banner)(const char* text, const char* image_path, float seconds);
    // v15: the enabled mods that change what happens in a mission (not display, menu, input, language or light mods), one line each: id, version and display name separated by tabs. Valid until the next call on the same thread.
    const char* (*gameplay_mods)(void);
    // v16: one line of text on the mission HUD in the game's font, for this frame only: call it every frame from RS64_HOOK_HUD_DRAW. id names the line and is drawn once a frame (prefix it with your mod's id); a line whose text did not change costs almost nothing.
    // x and y are in the 512x448 HUD from the screen center, y down; align is RS64_HUD_LEFT, _CENTER or _RIGHT; size scales the font (1 = the subtitles', at most 4); rgb is 0xRRGGBB; spacing adds font pixels between letters (0 = the subtitles', at most 32); font is RS64_HUD_FONT_GAME or _PLAIN.
    // Left-aligned text in the left third and right-aligned text in the right third move out with the player's HUD TO EDGES, like the game's own HUD.
    // Up to 255 characters, and 12 lines a frame in each font shared by every mod.
    // 0 drawn (or empty text), -1 bad arguments, -2 not in RS64_HOOK_HUD_DRAW, -3 no line free or this id was drawn already.
    int (*hud_text)(uint8_t* rdram, void* ctx, const char* id, const char* text, float x, float y, int align, float size, uint32_t rgb, int spacing, int font);
    // v16: a solid box on the mission HUD for this frame, from RS64_HOOK_HUD_DRAW, in hud_text's coordinates with x and y its top left corner; alpha is 0 (clear) to 255. Draw it before the plain font's text to put it behind.
    // One whose left edge is in the left or right third follows HUD TO EDGES. 4 a frame, shared by every mod; same id rule and return values as hud_text.
    int (*hud_box)(uint8_t* rdram, const char* id, float x, float y, float width, float height, uint32_t rgb, int alpha);
    // v16, missions only: where the map position pos shows on the HUD, in hud_text's coordinates (it can be past the screen's edges). 1 with out set, 0 when it is behind the camera.
    int (*hud_world_to_screen)(uint8_t* rdram, const float pos[3], float out[2]);
    // v16: a purple dot on the radar at the map position pos for this frame, from RS64_HOOK_RADAR only. 1 drawn, 0 outside the radar's range (or it is full), -2 not in RS64_HOOK_RADAR.
    int (*hud_radar_dot)(uint8_t* rdram, const float pos[3]);
    // v16: what the current level's medal asks for: tier 1 bronze, 2 silver, 3 gold; out = at most seconds, then at least kills, accuracy (%), friendlies saved and bonus pickups. A mod level's own goals included.
    // 1 with out set, 0 when the level has no such medal (the AT-ST level, and Beggar's Canyon, whose medal is the race's place).
    int (*medal_goal)(uint8_t* rdram, int tier, uint32_t out[5]);
} rs64_host_api;

// Mods dispatch after the built-ins, in mod-load order. During rs64_mod_init `call` and `yield` have no usable game ctx and init runs inside rs64_hook's static initializer (yielding can deadlock other game threads entering rs64_hook): do not use them there (alloc is fine).
// A native mod library exports this as a recomp function: r4 = const rs64_host_api*, r5 = RS64_HOST_API_VERSION the host implements; return r2 = 0 to accept (non-zero refuses) and r3 = the RS64_HOST_API_VERSION the mod was built against (0 = 1). The host skips and rolls back a mod that refuses or was built for a newer API.
#define RS64_MOD_INIT_EXPORT "rs64_mod_init"

#ifdef __cplusplus
}
#endif
#endif
