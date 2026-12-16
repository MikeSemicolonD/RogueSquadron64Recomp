# Make a level mod

Change a mission's ground, objects, enemy routes and events. For a new mission, see [Make a custom level](Make-a-Custom-Level).

## Open the editor

1. In **Levels**, pick a level.
2. Click the **pencil** at the top of the view. Nothing touches the game until you export.
3. Pick an edit mode (Tab cycles, Objects first):
   - **Objects**: buildings, turrets, enemies, wingmen and the rest.
   - **Events**: trigger areas, music regions and rules.
   - **Paths**: the routes units fly and the events along them.
   - **Terrain**: shape and paint the ground.

![Ambush at Mos Eisley open in the level editor, in Objects mode](images/level-objects.png)

## Reshape the ground

In Terrain mode, pick a **Tool** and drag:

![The Terrain mode panel](images/level-terrain.png)

- **Raise**, **Lower**, **Flatten**, **Smooth**, with **Radius** and **Strength**.
- **Paint texture** paints the picked swatch, and **Soft paint** blends it over the ground with soft edges. **Pick texture** or **Alt+drag** picks one up. **Ctrl+click** more swatches to paint a mix: each tile takes one of them at random. The list above the swatches shows another level's textures: click one to add it to this level and paint with it.
- With **Soft paint**, the **Blend edges** button beside the brush shapes softens every border between two textures under the brush instead of painting one. Paint tiles with **Paint texture** first, then brush over where they meet.
- The two shape buttons make the brush round or square. Flatten's **Height** sets the level (empty: where you start).
- Keys: **1**-**7** tools, **[** **]** brush size, **Shift+drag** swaps Raise and Lower.
- **Objects follow** keeps things on the ground. **Show tiles** outlines tiles.

**Export** saves a grey heightmap PNG (white is high); **Import** loads any image back. The **map size** button beside **Water, fog and clouds** shows the map's edges (yellow) and the flight area (red), each with a handle on every side. Drag a yellow side out to grow the map that way, up to 128 x 128 cells of 2 units; the outline shows the new size, and the map is made when you turn the button off. The ground continues from the old edge. Growing the -X or -Z side moves everything in the level over with the old ground, including its cutscenes and this mod's level lights. The game's own lights for that level move too on a stock level; a mod level's don't. Drag a red side to move where the craft is turned back.

A level holds 8191 different ground tiles; a bar shows use once a level passes 80%. Unused tiles are dropped near the limit, and a stroke past it is undone. Smoother shapes use fewer.

## Move, add and remove things

In Objects or Events mode:

- **Click** to select; **right-click** picks from everything under the cursor.
- **Shift+click** adds an item to the selection or takes it out. **Shift+drag** draws a box and adds every item whose middle is inside it. **Double-click** a unit on a path, or a path, to select its whole route (only the paths the marker filter shows). A selection moves, rotates and scales as one: **Global** about its centre, **Local** each item in place, a path about its own middle. **F** frames it, **Ctrl+D** copies every item in it and selects the copies, and **Delete** removes them, each as one undo step. A unit copied with its path flies the copy, so double-click a fighter and press Ctrl+D to copy it with its whole route.
- **W**, **E**, **R** move, rotate, scale; **X** toggles world / local axes, **F** focuses the view on it. The panel has exact values.
- **Name** renames it; rules, camera shots and paths follow. The player start and names a stock script uses can't change.
- **Ctrl+D** duplicates, **Delete** removes (refused, with the reason, if the mission needs it).
- The link button at the top of the panel opens a window beside it listing the selected object's objectives and level events: its rules, when it spawns and what destroying it spawns. It stays open for each object you pick until you press it again.

**Add to level** (the bar along the bottom, which scrolls sideways): pick an item and click where it goes, or drag it in by its grip. Enemies keep placing until **Esc**. A flying enemy hovers at the height the level's own flyers use, shown by the cursor; hold **Shift** and move the mouse up or down to change it. An item whose tooltip says *From another level* is copied from that mission. A **Camera** is added at your view.

## Enemies and flags

A unit that doesn't start in the level has a **Spawns** level event saying when it enters: when a flag is set (by a trigger area being entered, a unit being destroyed or a level event), or **When an object is destroyed** (pick the condition, then the object). **+ Add…**, *Spawns later, not at the start* adds one. Power-ups and the troopers that pour out of a destroyed bunker work this way. A power-up also has a **When picked up** event that picks the upgrade it gives: advanced lasers, missiles, torpedoes, bombs or shields, or seeker missiles, torpedoes or cluster missiles. A unit's **When destroyed** level event lists what destroying it spawns and the cutscenes that play; click it to change them, or add one with **+ Add…** (in the list or that window). Troopers that appear in a ground-unit area show it as **Area**. Units from other levels, including turrets and vehicles, are in **Add to level**.

**Side** sets which side a unit fights on: Rebel, Imperial or Civilian. A Rebel unit shows as friendly on the radar, isn't counted as a kill, and its attack orders pick targets from the Imperial side; a Rebel TIE whose path ends in an attack goes after the nearest Imperial unit instead of you. The rule action **Switch unit side** changes it during the mission, for any unit but probe droids, radar dishes, power generators, buildings and the World Devastator. An attack order (a path event) goes after the unit it names first, while that unit is alive; **Goes after** picks what it goes after next, or with none named: the player, ground units, craft, buildings and turrets, special targets, everything, or nothing more.

A flag is a switch in the mission: something sets it (an area entered, a unit destroyed) and every unit waiting for it spawns. A trigger area sets one with **Set flag** in its **When entered** level event; **New flag…** makes one with a name.

A rule can also bring in a new wave of enemies: the **Spawn** action. It starts with your last kind, count (up to 8) and path, and a **side** makes the wave Rebel or Civilian instead of Imperial; change them or click a path in the view with the pin, then **Create wave**.

The **Level-wide events** list shows every flag the level uses, such as *When flag 2 is set, spawn …*. Click one to give it a name (the name replaces the number everywhere), see what sets it, and spawn more units with it: search, tick the units, or tick **All shown**, then **Spawn**. The spawn pickers in **When destroyed** work the same way. Flags that only the stock mission reads, with no name and nothing spawning, are folded under **Stock mission** as *Flags the stock mission reads*.

Below them, **Stock mission** lists the level's own mission script as rules, read from your ROM: what it does at the start, what it checks every frame, and what it does when each flag or counter is reached. Open a row to see its actions. A flag's window says which stock rules set it and what the mission does when it is set.

An opened row has two buttons: **Edit** copies the rule into your mod's rules, where you change it in the script view, and **Remove** takes it out of the mission. Your mod then holds only those changes; the game reads the rest of the mission from the player's own copy.

## Flight paths

Pick a path in the unit's panel. *(then attacks the player)* marks paths ending in an attack run. **Copy from another level…** (type to search by level, path or craft) or **New path** add one; both end in an attack, since a path leading nowhere crashes the game.

In Paths mode, drag a path's points (**Shift+drag**: height, **Ctrl+click**: add after, **Alt+click**: delete, minimum 4). Craft fly from the second point to the second-last.

**Loop** sends craft round the path again: it closes the path's shape and makes the path continue into itself, the way the game's own looping paths do (many other paths only look closed). A loop never reaches the end, so it replaces **At the end: attack the player**. On a looping path, a path event's **Along** percentage carries on past 100% from 0%. The box is off when the path always continues into another one first.

## Trigger areas, music and cutscenes

In Events mode:

- A **trigger area** triggers when something ticked under **Entered by** (in its **Event trigger** section, above its level events: the player or any unit) comes within its **Radius**; tick several and **Save**. Copied triggers start entered by the player, radius 10 or more.
- A **music region** changes the music when the player enters its inner box, can switch to an action song when an objective calls for it, and ends when they leave the outer box.
- What entering an area does is one **When entered** level event: play a cutscene the first time it fires (in co-op both players see it unless set **Personal**), destroy objects, or start a wave. Click it to change them, or add one with **+ Add…**.

Every kind of marker is explained in the [Level reference](Level-Events), or click **?** on the item.

## Rules: "when this happens, do that"

Select a trigger area, path or unit and pick **+ Add…**, *Another level event* on the **Level events** list beside its panel (for a path, click **+**). The **Level events** window opens on that object; pick from **+ Add rule**:

- something enters or leaves an area
- a unit passes a path point
- a unit is destroyed or drops below some health
- the mission starts, or a time after
- an objective is done or failed

Pick actions from **+ Add action**. They run in order:

- play a voice line or recording
- show a message
- change the music
- release a wave (**Spawn**)
- cut to a camera, or destroy a unit
- win or fail the mission or an objective
- wait

Type in a voice line or song box to search it, and press ▶ beside it to hear your pick.

A rule fires once unless set to repeat. The list beside the object's panel then shows each rule that names it, searchable once it is long; click one to open it in the window beside the list. **Level-wide events** (bottom right, under the level buttons) switches the list to the level-wide events (the mission start, timers, objectives), with **+** to add one and a script button for the whole `rules.txt` as text; a rule whose object was deleted shows there in red, and Export mod warns. Selecting an object switches back.

![The Level-wide events list beside the Level events window, open on a flag](images/level-events.png)

### Example: hold the bridge

On a copy of Ambush at Mos Eisley:

1. In Events mode, select a trigger area on the way in and click the link button at the top of the panel. Name the area `bridge_entry`, set off by *The player*.
2. **+ Add…**, *Another level event* on its Level events list, then **+ Add rule**: *Something enters this area*.
3. **+ Add action**: *Show message*, `Hold the bridge!`, 4 seconds.
4. **+ Add action**: *Spawn*, pick a path, **Create wave**.
5. In Objects mode, name a probe droid `relay_droid`.
6. **+ Add…**, *Another level event* on its Level events list, **+ Add rule**: *This unit is destroyed*, **+ Add action**: *Win the mission*.

![The bridge_entry rule: a message, then a wave of four TIE fighters](images/level-rules-example.png)

A custom level can use a [Destroy units objective](Make-a-Custom-Level#objectives) instead.

## Lights

Right-click the ground, **Add light here**, then drag the bulb to move it. In Objects mode, clicking a bulb opens the **Ray-traced lights** list, and so does the list button on the **Ray-traced lights** row of the Markers list.

## Finish

[Try it in the game and export it](Saving-Testing-and-Sharing).
