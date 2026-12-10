// Always Gold Medals: getMissionMedal is only called from the success debrief, so every completed mission earns gold.
// The debrief then saves it, recomputes the rank and runs the medal unlocks as for a real gold.

#include "rs64_api.h"

#define MEDAL_GOLD 3

RECOMP_PATCH unsigned char getMissionMedal(unsigned char level, void* stats) {
    return MEDAL_GOLD;
}
