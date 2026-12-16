// Laser Power: the player's laser damage is a u16 per difficulty row at +0x38 in data/weapon_info, read only by dispatchCueByCategory when the bolt's owner is the player.
// loadWeaponsHobObjects reloads the table at every mission start, so writing it there never compounds.

#include "rs64_api.h"
#include "recompconfig.h"

#define WEAPON_INFO (*(volatile unsigned int*)0x8013961Cu)
#define PLAYER_LASER_ROWS 4

RECOMP_HOOK_RETURN("loadWeaponsHobObjects") void laser_power_apply(void) {
    volatile unsigned short* damage = (volatile unsigned short*)(WEAPON_INFO + 0x38);
    unsigned int value = recomp_get_config_u32("damage");

    if (WEAPON_INFO == 0 || value == 0) {
        return;
    }

    for (int row = 0; row < PLAYER_LASER_ROWS; row++) {
        damage[row] = (unsigned short)value;
    }
}
