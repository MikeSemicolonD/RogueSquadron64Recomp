# Make a custom level

A new mission, shown in SELECT LEVEL after the last unlocked level, with its own ground, enemies, objectives, briefing, crawl, cutscenes, models and textures. Its medals are saved apart from the game's progress.

## 1. Start the level

Open a stock level in **Levels** and pick:

- **New level from this one**: a full copy.
- **New blank level**: a player start on flat ground and a blank 3-second intro and ending. Pick a **Flying level** (your craft, with the original's sky, ground textures and music) or a **Walker level** (you walk an AT-ST, on the AT-ST level's ground and sky).

It opens in the editor, ready to build. Rename it in Level settings.

The stock level it starts from, its *template*, sets the sky, ground textures and starting map size ([map size](Make-a-Level-Mod#reshape-the-ground) makes it bigger).

A walker level plays like the CHICKEN passcode: no craft select, no approved craft, and the game goes back to SELECT GAME when it ends. **New level from this one** on *AT-ST (CHICKEN passcode)* in the Levels list makes a walker copy of that level.

## 2. Level settings

**Level settings…** opens beside the level and saves as you go.

![The Level settings window for a new level](images/level-settings.png)

- **Title** and **description** for SELECT LEVEL.
- **Id** (under the title): what the game knows the level by, as in `--boot-target level:<id>`. It's set when the level is made and stays when you rename it, since players' medals are saved under it.
- **Picture**: the hologram on SELECT LEVEL. The camera button lets you frame a shot in the 3D view: fly to it, then click or press **Enter** to take it (**Esc** cancels). The folder button loads any image and crops it to fit. Without one, it shows the original level's picture.
- **Briefing**: a game voice line, or **Import recording…** (`.wav`, `.mp3`).
- **Approved craft**: the hangar shows every owned ship, but only approved ones launch. A walker level has none.
- **Medals**: time, kills, accuracy and friendlies saved per medal, kept per save slot.
- **Opening crawl** and **starting song**.

### Objectives

Your objectives (1 to 4) replace the template's mission. In the editor, click **Objectives…** to open them beside the level; they save as you go. **Add objective**, then click units in the view (**Esc** when done). Change the goal or its pause-screen line (up to 40 characters) if you like:

| Goal | What it does |
| --- | --- |
| Destroy units | Done when every picked unit is destroyed |
| Reach an area | Done when the player enters the trigger area you click in the view. The add icon makes one where you look |
| Survive for | Done when the minutes pass |
| Protect a unit | Fails if the unit is destroyed |
| Finish within | Fails when the minutes run out |

The level is won when every Destroy, Reach and Survive objective is done, so it needs one of those.

![An objective: destroy the relay droid](images/level-objectives.png)

Under each objective's **Voice and camera**:

- **When done**: a voice line or your recording, with subtitle. Protect and Finish within play it on failure.
- **Camera**: a level camera the game cuts to then.
- **Pause screen**: what the pause screen reads aloud for this line.

[Rules](Make-a-Level-Mod#rules-when-this-happens-do-that) can also complete, fail or react to objectives.

## 3. Build it

- [Reshape the ground](Make-a-Level-Mod#reshape-the-ground)
- [Place things](Make-a-Level-Mod#move-add-and-remove-things), [enemies and flags](Make-a-Level-Mod#enemies-and-flags), [flight paths](Make-a-Level-Mod#flight-paths)
- [Triggers, music, cutscenes](Make-a-Level-Mod#trigger-areas-music-and-cutscenes) and rules
- [Models and textures](Make-a-Model-Mod): a level and its custom ship export together
- [Crawl, intro and ending](Make-a-Cutscene-Mod): a blank level's start empty

**Play in game** starts in your level ([Saving, testing and sharing](Saving-Testing-and-Sharing)).

## Example: a short hunt on Tatooine

1. Open Ambush at Mos Eisley and pick **New blank level**, then **Flying level**.
2. **Level settings…**: title *Desert Hunt*, a description, the X-wing approved.
3. In Objects mode, **Add to level** → *TIE fighter* (from another level), click three spots ahead of the start. They attack on their own; **New path** gives one a route.
4. **Objectives…**, **Add objective**, click all three in the view.
5. Set the medals and **Play in game**.

![Desert Hunt in the game: the X-wing turns into the three TIE fighters over the flat desert](images/custom-level-flight.png)

The last kill ends the mission:

![The medal screen for Desert Hunt: mission complete, 3 enemies destroyed, no medal](images/custom-level-debrief.png)

To make the player land too, look at the outpost spot, add a **Reach an area** objective and click its add icon. Set the area's **Radius** in Events mode.

## Try the example

[desert-hunt.zip](files/desert-hunt.zip) is Desert Hunt as exported, plus `desert_hunt.rec`, a recorded run that downs the three TIEs.

1. Unzip it into the game's `mods` folder and check it's on in the **Mods** window (**F6**).
2. Play it from **SELECT LEVEL**, or open the Explorer's export next to yours to compare.
3. To watch the recorded run, start the game from its folder with:

   ```sh
   RogueSquadron64Recomp.exe --boot-target level:desert_hunt --replay mods/desert-hunt/desert_hunt.rec --keep-running
   ```

   It flies the run and stays on the medal screen. Your own runs record the same way with `--record <file.rec>`, using your level's **Id** from Level settings.

A new ship for the hangar is made in the Models tab: [Add a new ship to the hangar](Make-a-Model-Mod#add-a-new-ship-to-the-hangar).
