'use strict';

// Deleting from a level: removing an item, a path or a path event, and what still names it.
// Level item placement: every DAT item has its position at +0x10 (game space, Y down); placed objects (type 0) and zones (type 6)
// add an Euler rotation in degrees at +0x1C, then scale (type 0) or box size (type 6) at +0x28. Values are rewritten in place.
const PLACE_FIELDS = [['Position', 0x10, 'pos'], ['Rotation°', 0x1C, 'rot'], ['Scale', 0x28, 'scale'], ['Size', 0x28, 'size']];

// Placed objects (type 0) only: mission scripts find objects by name (getLevelDatItemByName), so adding one or dropping one from the
// list is safe unless something names it. Zones and triggers refer to each other by index, so they are not added or removed here.
const BLOB_START = 0x144340;

function nameUses(bytes, name, skipFrom, skipTo)
{
  const pat = new TextEncoder().encode(name);
  let n = 0;

  for (let i = bytes.indexOf(pat[0]); i >= 0 && i + pat.length < bytes.length; i = bytes.indexOf(pat[0], i + 1))
  {
    if (i >= skipFrom && i < skipTo)
      continue;

    let k = 0;

    while (k < pat.length && bytes[i + k] === pat[k])
      k++;

    // A whole word: the name is followed by a terminator or list separator (activator lists are "a|b|c").
    if (k === pat.length && (bytes[i + k] === 0 || bytes[i + k] === 0x7C))
      n++;
  }

  return n;
}

// keepCaches: the edit changed only the level's objects, so its textures, materials and terrain are still good and need no rebuild.
async function reloadLevel(dir, keepCaches = false) {
  $('info').hidden = true;

  if (!keepCaches)
    clearCaches();

  keepPlacing = dir === selected;

  try {
    await showLevel(dir, true);
  } finally {
    keepPlacing = false;
  }

  if (markerMode())
    fillAddKinds();

  if (editMode === 'objects')
    fillAddEnemies();

  syncObjectives();
  syncLevelSettings();
}

// The scene item with its record as the DAT has it now: the scene still holds the old offsets while it rebuilds after an edit that moved records.
const recordNow = (dv, it) => ({ ...it, ...parseDAT(dv).items.find((x) => x.type === it.type && x.index === it.index && !x.pathEvent) });

async function deleteItem(item)
{
  const dir = selected;
  const dv = await rom.read(dir + '/dat');

  // A music region and its trigger area go together.
  const it = recordNow(dv, item.musicRegion ?? item);
  const trigger = it.musicTrigger;

  if (it.name && nameUses(romBytes.subarray(0, BLOB_START), it.name, 0, 0))
  {
    alert(`"${it.name}" is named by the mission's script, so deleting it could break the mission. Move it away instead.`);

    return;
  }

  if (it.type === 3 || it.pathEvent)
    return deletePathItem(dir, it);

  const bytes = u8(dv);

  // A unit's own path (no other unit flies it, and the mission's script doesn't name it) can go with it.
  const all = parseDAT(dv).items;
  const pathName = it.type === 0 ? npcPathGet(dv, it) : '';
  const spline = pathName && all.find((x) => x.type === 3 && x.name === pathName);
  const shared = spline && all.some((x) => x.type === 0 && x.offset !== it.offset && npcPathGet(dv, x) === pathName);
  const ownPath = spline && !shared && !nameUses(romBytes.subarray(0, BLOB_START), pathName, 0, 0);
  const dropPath = ownPath && confirm(`Also delete its path "${pathName}"? No other unit flies it.`);

  // A path going with it doesn't count as something that mentions it.
  const inPath = dropPath && it.name ? nameUses(bytes.subarray(spline.offset, spline.offset + dv.getUint32(spline.offset + 8)), it.name, 0, 0) : 0;
  const refs = it.name ? nameUses(bytes, it.name, it.offset, it.offset + dv.getUint32(it.offset + 8)) - inPath : 0;

  if (refs && !confirm(`Other items in this level mention "${it.name}" (${refs}x: triggers, paths or areas). Delete it anyway?`))
    return;

  const goals = (modLevelOf(dir)?.objectives ?? []).filter((o) => objectiveTargets(dv, o).some((t) => t.offset === it.offset));
  const last = goals.find((o) => o.goal !== 'protect' && objectiveTargets(dv, o).length === 1);

  if (last)
  {
    alert(`This is the last target of the objective "${last.text}", so the mission could never be won. Remove that objective first.`);

    return;
  }

  const left = new Map(goals.filter((o) => o.goal === 'destroy').map((o) => [o.counter, objectiveTargets(dv, o).length - 1]));

  try {
    await historyGroup(`Delete ${it.name || 'item'}`, async () => {
      await arrowsForget(dir, it);

      // Zones and triggers are referred to by index: the rest are renumbered.
      await editAsset(dir + '/dat', (b) => (it.type === 0 ? datRemoveUnit(b, it.index) : datRemoveIndexed(b, it.type, it.index)));

      if (dropPath)
        await editAsset(dir + '/dat', (b) => {
          const s = parseDAT(dvOf(b)).items.find((x) => x.type === 3 && x.name === pathName);

          return s ? datRemoveIndexed(b, 3, s.index) : b;
        });

      if (it.type === 0)
        await syncPackages(dir);

      if (trigger)
        await editAsset(dir + '/dat', (b) => datRemoveIndexed(b, 6, trigger.index - (trigger.index > it.index ? 1 : 0)));

      if (!left.size)
        return;

      await editModLevels((levels) => {
        for (const o of levels.find((x) => 'data/level/' + x.folder === dir).objectives)
          if (o.goal === 'destroy' && left.has(o.counter))
            o.count = Math.min(o.count ?? Infinity, left.get(o.counter));
      }, 'Recount objective');
    });
  } catch (e) {
    alert(`${e.message}, so it cannot be deleted. Move it away instead.`);

    return;
  }

  await reloadLevel(dir);
}

// A path goes with the events only it fires; a path event leaves its path. A craft on a missing path, or at the end of one that leads
// nowhere, crashes the game, so a path something still uses is refused and the attack at a path's end asks first.
async function deletePathItem(dir, it)
{
  const dv = await rom.read(dir + '/dat');
  const bytes = u8(dv);
  const items = parseDAT(dv).items;

  if (it.type === 3)
  {
    const user = it.name && items.find((x) => x.offset !== it.offset && nameUses(bytes.subarray(x.offset, x.offset + dv.getUint32(x.offset + 8)), it.name, 0, 0));

    if (user)
      return alert(`${user.name ? `"${user.name}"` : 'Another item'} ${user.type === 3 ? 'continues into' : 'uses'} this path, and a craft sent to a missing path crashes the game. Give it another path first.`);
  }
  else
  {
    const at = items.find((x) => x.type === 3 && x.events?.some((e) => e.trigger === it.index))?.events.find((e) => e.trigger === it.index).at;
    const endAttack = it.sub === 0x4E && !it.pathEvent.target && at >= 0.9;

    if (endAttack && !confirm('A craft that reaches the end of a path that leads nowhere crashes the game. Delete this only if the path continues into another one or the craft is sent off it before the end. Delete the attack?'))
      return;
  }

  try {
    await editAsset(dir + '/dat', (b) => (it.type === 3 ? datRemovePath(b, it.index) : datRemovePathEvent(b, it.index)), `Delete ${it.name || (it.type === 3 ? 'path' : 'path event')}`);
  } catch (e) {
    return alert(`${e.message}, so it cannot be deleted.`);
  }

  await reloadLevel(dir);
}

const canDelete = (it) => [0, 3, 6, 7].includes(it.type);
