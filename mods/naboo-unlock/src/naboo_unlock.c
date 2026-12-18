// Naboo Unlock: the hangar shows the Naboo starfighter when gGameSettings+0x28 holds a key, and load_hmt_and_hob decrypts the ship with it.
// The key is the CRC of the !YNGWIE! passcode, what the game stores once that code is typed after HALIFAX?.

#include "rs64_api.h"

#define NABOO_KEY 0x050FE09Cu

static volatile unsigned int* const nabooKey = (volatile unsigned int*)0x80130B68;

RECOMP_HOOK("hangarInitialize") void nabooUnlockHangar(void) {
    *nabooKey = NABOO_KEY;
}
