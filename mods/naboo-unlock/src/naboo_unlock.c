// Naboo Unlock: the hangar shows the Naboo starfighter when gGameSettings+0x28 holds a key, and load_hmt_and_hob decrypts the ship with it.
// The key is the CRC of the !YNGWIE! passcode, what the game stores once that code is typed after HALIFAX?.

#include "rs64_api.h"
#include "recompconfig.h"

#define NABOO_KEY 0x050FE09Cu

static volatile unsigned int* const nabooKey = (volatile unsigned int*)0x80130B68;

RECOMP_HOOK("hangarInitialize") void nabooUnlockHangar(void) {
    *nabooKey = NABOO_KEY;
}

// The sound effect table: 12-byte entries {u16 id, u16 macro, u8 max voices, u8 priority, ...}, sorted by id.
static volatile unsigned char* const fxTable = (volatile unsigned char*)0x8013CC80;
static volatile unsigned int* const fxCount = (volatile unsigned int*)0x80140800;

#define NABOO_SHOT_SOUND 0x71u
#define SHOT_PRIORITY_ORIGINAL 0x28u
// Under the game's top priority (0x41), above the explosions and fire of a busy fight.
#define SHOT_PRIORITY_RAISED 0x40u

// The sound effect start: a0 is the sound id.
RECOMP_HOOK("bsearchFactor5TableByU16Key") void nabooShotPriority(unsigned int id) {

    if ((id & 0xFFFF) != NABOO_SHOT_SOUND) return;

    for (unsigned int i = 0; i < *fxCount; i++) {

        volatile unsigned char* e = fxTable + i * 12;

        if (((e[0] << 8) | e[1]) == NABOO_SHOT_SOUND) {
            e[5] = recomp_get_config_u32("shot") ? SHOT_PRIORITY_RAISED : SHOT_PRIORITY_ORIGINAL;
            return;
        }
    }
}
