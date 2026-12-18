// Free Abort: the main loop takes a life after an aborted mission (result 0) and ends the game at none.
// It calls syncMissionUnlockBitsToSettings just before that for every non-success ending, so a life refunded there cancels the abort's.

#include "rs64_api.h"

#define LIVES (*(volatile unsigned char*)0x80130B10u)
#define MISSION_RESULT (*(volatile unsigned char*)0x80130B14u)
#define RESULT_ABORT 0

RECOMP_HOOK("syncMissionUnlockBitsToSettings") void free_abort_refund(void) {
    if (MISSION_RESULT == RESULT_ABORT && LIVES < 0xFF) {
        LIVES = LIVES + 1;
    }
}
