#ifndef RS64_RECORDER_H
#define RS64_RECORDER_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

// The "ls.recorder" host-API service: what a mission recording needs from a mod whose simulation reads more than the pad and the clock (co-op's messages).
// The game publishes it before mods init; look it up with get_service. Game thread only.
#define RS64_RECORDER_SERVICE "ls.recorder"
// Bump only when a field is appended; existing fields never change.
#define RS64_RECORDER_VERSION 1

typedef struct rs64_recorder {
    uint32_t version;
    uint32_t size;
    // Nonzero while a co-op mission records.
    int (*recording)(void);
    // Adds one line to the recording for this mission frame: a kind (C the co-op state the mission starts with, N a message received, O one sent, T the frame's clock, L the link lost or closed, H a unit's health, E the mission result) and its bytes.
    void (*event)(char kind, const void* data, uint32_t size);
    // The pad this frame really flies with, when the mod replaced the one the game read (a scripted test).
    void (*set_pad)(const uint8_t pad[6]);
    // Nonzero while a co-op recording replays: the mod takes its state, messages and clock from next instead of a partner.
    int (*replaying)(void);
    // The next line of this kind recorded up to the current mission frame, each handed out once in order: its byte count with up to cap bytes copied to out, or -1 when there is none yet.
    int (*next)(char kind, void* out, uint32_t cap);
} rs64_recorder;

#ifdef __cplusplus
}
#endif
#endif
