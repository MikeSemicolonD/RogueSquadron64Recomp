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
    // Adds one line to the recording for this mission frame: a kind (N a message received, O one sent, T the frame's clock, L the link lost) and its bytes.
    void (*event)(char kind, const void* data, uint32_t size);
    // The pad this frame really flies with, when the mod replaced the one the game read (a scripted test).
    void (*set_pad)(const uint8_t pad[6]);
} rs64_recorder;

#ifdef __cplusplus
}
#endif
#endif
