'use strict';

// Model and ship editing: texture replacement, image pickers, craft model import and custom hangar ships.
async function findTexture(id, name)
{
  const t = (await loadModel(id)).hmt.textures.find((x) => x.name === name);

  if (!t)
    throw new Error(`No texture ${name} in ${id}`);

  return t;
}

async function downloadTexture(id, name)
{
  const t = await findTexture(id, name);
  const c = elem('canvas');

  c.width = t.w;
  c.height = t.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(t.rgba), t.w, t.h), 0, 0);
  c.toBlob((b) => saveBlob(b, `${name}.png`), 'image/png');
}

function pickImage(accept = 'image/*') {
  return new Promise((resolve) => {
    const input = elem('input');

    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

// A question with one button per answer; resolves to the picked value, or null when closed with Cancel or Escape.
function askChoice(question, answers) {
  const d = elem('dialog', { className: 'panel levelDialog' });
  const row = elem('div', { className: 'actions' });

  return new Promise((res) => {
    for (const [value, label, tip] of answers)
    {
      const b = elem('button', { textContent: label, title: tip ?? '' });

      b.onclick = () => {
        res(value);
        d.close();
      };

      row.append(b);
    }

    const cancel = elem('button', { textContent: 'Cancel' });

    cancel.onclick = () => d.close();
    row.append(cancel);

    d.onclose = () => {
      d.remove();
      res(null);
    };

    d.append(elem('b', { textContent: question }), ...answers.map(([, label, tip]) => elem('small', { textContent: `${label}: ${tip}` })), row);
    document.body.append(d);
    d.showModal();
  });
}

// Import options for a craft: the nose direction, and the canopy and exhaust options the craft has parts for.
function askCraftImport(file, hob, engines, object, trails = [])
{
  const d = elem('dialog', { className: 'panel levelDialog' });
  const names = hob.objects[object].lods[0].flat().map((p) => p.name ?? '');
  const hasPart = (prefix) => names.some((n) => n.startsWith(prefix));

  const row = (text, ...inputs) => {
    const l = elem('label', { textContent: text });

    l.append(...inputs);

    return l;
  };

  const nose = elem('select', { title: 'The way the front of the model points in your file' });

  nose.append(new Option('+Z (Blender\'s default)', '+z'), new Option('-Z', '-z'));

  const glass = elem('input', { type: 'checkbox' });
  const exhaust = elem('select');
  const colour = elem('input', { type: 'color', value: '#20ff20', hidden: true });

  exhaust.append(new Option('Stock', 'stock'), new Option('Colour', 'colour'), new Option('None', 'none'));

  exhaust.onchange = () => {
    colour.hidden = exhaust.value !== 'colour';
  };

  const rows = [elem('b', { textContent: `Import ${file}` }), row('Nose ', nose)];

  if (hasPart('wnd_'))
    rows.push(row('Hide cockpit glass ', glass));

  if (hasPart('eng_'))
    rows.push(row('Exhaust ', exhaust, colour));

  if (engines.length)
    rows.push(elem('small', { textContent: `Flames and engine glows move to the model's ${engines.length} eng_ markers` }));

  if (trails.length && hob.objects[object].hardpoints.some((h) => h.name.startsWith('trl')))
    rows.push(elem('small', { textContent: `Contrails move to the model's ${trails.length} trl_ markers` }));

  const go = elem('button', { textContent: 'Import' });
  const cancel = elem('button', { textContent: 'Cancel' });

  cancel.onclick = () => d.close();

  return new Promise((res) => {
    go.onclick = () => {
      const tint = exhaust.value === 'colour' ? parseInt(colour.value.slice(1), 16) : undefined;

      res({ plusZ: nose.value === '+z', noGlass: glass.checked, exhaust: exhaust.value === 'none' ? 'none' : tint });
      d.close();
    };

    d.onclose = () => {
      d.remove();
      res(null);
    };

    const actions = elem('div', { className: 'actions' });

    actions.append(go, cancel);
    d.append(...rows, actions);
    document.body.append(d);
    d.showModal();
  });
}

// Highest face count tested in the game; it crashes when the faces fill its display list pool.
const CRAFT_MAX_FACES = 1500;

// Replaces a player craft's geometry with a .glb (hobImportCraft). Each of the model's textures takes one of the craft's free texture
// slots, the most used texture the largest slot; untextured faces share a white slot.
// shortcut: textures beyond the craft's free slots reuse the last slot; pack them into fewer images (an atlas) if that shows.
async function importCraftModel()
{
  const id = selected;

  if (selectedLevel || !id)
  {
    alert('Open a model in the Models tab first.');

    return;
  }

  const object = (await loadModel(id)).hob.objects.length === 1 ? 0 : selectedObj;

  if (object < 0)
  {
    alert('This file holds several models: pick one in the list first.');

    return;
  }

  const file = await pickImage('.glb,model/gltf-binary');

  if (!file)
    return;

  busy('Importing model...');

  try {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const gltf = await new GLTFLoader().parseAsync(await file.arrayBuffer(), '');

    gltf.scene.updateMatrixWorld(true);

    const model = await loadModel(id);
    const slots = craftImportSlots(model.hob, model.hmt, object);

    // A package object whose every texture other models also draw takes the import in its colours only, on a material of its own body.
    const flatMat = model.hob.objects[object].lods[0].flat().find((p) => !p.name && p.faces.length)?.faces[0].mat;
    const shared = 'Every texture this model draws is shared with other models in the level, so the import can\'t bring its own textures. Import it in its colours only?';

    if (!slots.length && (flatMat == null || !confirm(shared)))
      return;

    const tris = [];
    const v = new THREE.Vector3();
    const engines = [];
    const trails = [];

    // The craft's named parts (engine glows glw_, flames eng_, glass wnd_) stay its own, so a mesh under one of those names, as an
    // exported model brings them back, is left out rather than added as solid faces.
    const ownParts = new Set([...model.hob.objects[object].partNames.values()].filter(Boolean));

    gltf.scene.traverse((o) => {
      if (!o.isMesh && !o.children.length && /^eng_/i.test(o.name))
        engines.push(o.getWorldPosition(new THREE.Vector3()).toArray());

      if (!o.isMesh && !o.children.length && /^trl_/i.test(o.name))
        trails.push(o.getWorldPosition(new THREE.Vector3()).toArray());

      if (!o.isMesh || ownParts.has(o.name))
        return;

      // A mesh (or a parent) named after a craft node, e.g. wngrot_a, goes into that node's part so it keeps animating.
      let node = '';

      for (let p = o; p && !node; p = p.parent)
        if (model.hob.objects[object].nodeNames.has(p.name))
          node = p.name;

      const g = o.geometry;
      const pos = g.attributes.position;
      const uv = g.attributes.uv;
      const col = g.attributes.color;
      const idx = g.index;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const groups = g.groups.length ? g.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];

      for (const gr of groups) {
        const m = mats[gr.materialIndex] || mats[0];
        const mc = m.color ?? { r: 1, g: 1, b: 1 };

        for (let i = gr.start; i + 2 < gr.start + gr.count; i += 3)
        {
          const t = { p: [], uv: [], rgba: [], node, map: m.map ?? null };

          for (let k = 0; k < 3; k++)
          {
            const vi = idx ? idx.getX(i + k) : i + k;

            v.fromBufferAttribute(pos, vi).applyMatrix4(o.matrixWorld);
            t.p.push([v.x, v.y, v.z]);
            t.uv.push(uv ? [uv.getX(vi), uv.getY(vi)] : [0.5, 0.5]);

            const c = [mc.r, mc.g, mc.b].map((x, a) => Math.round(255 * Math.min(1, x * (col ? col.getComponent(vi, a) : 1))));

            t.rgba.push(((c[0] << 24) | (c[1] << 16) | (c[2] << 8) | 0xff) >>> 0);
          }

          tris.push(t);
        }
      }
    });

    if (!tris.length)
      throw new Error('That file has no meshes');

    busy(null);

    const options = await askCraftImport(file.name, model.hob, engines, object, trails);

    if (!options)
      return;

    busy('Importing model...');

    const uses = new Map();

    for (const t of tris)
      uses.set(t.map, (uses.get(t.map) || 0) + 1);

    const ranked = [...uses.keys()].sort((a, b) => uses.get(b) - uses.get(a));
    const slotOf = new Map(ranked.map((m, i) => [m, slots[Math.min(i, slots.length - 1)]]));

    for (const t of tris)
      if (slots.length)
        t.mat = slotOf.get(t.map).mat;
      else
        [t.mat, t.uv] = [flatMat, null];

    const dv = await rom.read(id + '_HOB');
    const out = hobImportCraft(u8(dv), model.hob, tris, { mat: slots[0]?.mat ?? flatMat, engines, trails, object, ...options });
    const faces = parseHOB(new DataView(out.buffer, out.byteOffset, out.byteLength)).objects[object].lods[0].flat().reduce((s, p) => s + p.faces.length, 0);

    if (faces > CRAFT_MAX_FACES)
      throw new Error(`${file.name} has ${faces} faces after import and the game runs out of memory above ${CRAFT_MAX_FACES}. Reduce it (Blender: Decimate modifier) and import again.`);

    const images = ranked.slice(0, slots.length).map((map) => {
      const { tex } = slotOf.get(map);
      const c = elem('canvas');

      c.width = tex.w;
      c.height = tex.h;

      const ctx = c.getContext('2d');

      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, tex.w, tex.h);

      if (map?.image)
        ctx.drawImage(map.image, 0, 0, tex.w, tex.h);

      return [tex, ctx.getImageData(0, 0, tex.w, tex.h).data];
    });

    await editAsset(id + '_HOB', () => out);

    if (images.length)
    {
      await editAsset(id + '_HMT', (bytes) => {
        for (const [tex, rgba] of images)
          encodeTexture(bytes, tex, rgba, model.hmt.textures);
      });
    }

    modelCache.delete(id);
    clearCaches();

    // A new ship's HUD icons, blueprint and shadow follow its model.
    const ship = modShips.find((s) => id === `data/pl_crafts/${s.id}`);

    if (ship)
      await shipPictures(ship);

    // A ship's .glb with an animation: its first clip becomes the special button's (engaged at its end), on the parts it names.
    if (ship && gltf.animations.length)
    {
      const placement = craftImportPlacement(model.hob, tris, options.plusZ ?? true, object);
      const bytes = shipClipFromGltf(gltf, model.hob.objects[object], placement);

      if (bytes)
        await editAsset(`mod/assets/pl_crafts/a_${ship.id}`, () => bytes, `${ship.name}: special animation`);

      // The model's animation list is built once per model: rebuild it so the new clip shows.
      $('optAnim').dataset.id = '';
    }

    await showModel(id, selectedObj, true);
  } catch (e) {
    alert(e.message);
  } finally {
    busy(null);
  }
}

// The glb's special-button animation (one named "special", else the explorer's own X-wing / shuttle closing sweep, else the first),
// sampled at 30 per second (at most 64 keys): each object it moves that is named after a part of obj, as a turn and move from the pose the model was imported in. Null when it moves none.
function shipClipFromGltf(gltf, obj, placement)
{
  const byName = (n) => gltf.animations.find((a) => a.name.toLowerCase() === n);
  const clip = byName('special') ?? byName('sfoils_close') ?? byName('wings_lower') ?? gltf.animations[0];
  const moved = new Set(clip.tracks.map((t) => t.name.split('.')[0]));
  const parts = [];

  gltf.scene.traverse((o) => {
    if (obj.nodeNames.has(o.name) && moved.has(o.name))
      parts.push({
        o,
        node: obj.nodeNames.get(o.name),
        q0: o.getWorldQuaternion(new THREE.Quaternion()),
        p0: o.getWorldPosition(new THREE.Vector3()),
        samples: []
      });
  });

  if (!parts.length)
    return null;

  const mixer = new THREE.AnimationMixer(gltf.scene);
  const keys = Math.min(64, Math.max(2, Math.round(clip.duration * 30) + 1));

  // Once, held at the end: a repeating action wraps to the first frame at exactly its duration.
  const action = mixer.clipAction(clip);

  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();

  for (let k = 0; k < keys; k++)
  {
    const t = k / (keys - 1);

    mixer.setTime(t * clip.duration);
    gltf.scene.updateMatrixWorld(true);

    for (const p of parts)
    {
      const q = p.o.getWorldQuaternion(new THREE.Quaternion()).multiply(p.q0.clone().invert());
      const d = p.o.getWorldPosition(new THREE.Vector3()).sub(p.p0);

      p.samples.push({ t, q: [q.x, q.y, q.z, q.w], d: d.toArray() });
    }
  }

  mixer.stopAllAction();

  return craftClipBake(obj, placement, new Map(parts.map((p) => [p.node, { origin: p.p0.toArray(), samples: p.samples }])), Math.round(clip.duration * 1000));
}

$('btnImport').onclick = importCraftModel;

// A model drawn from above with its nose up, filling a w x h picture with a small margin, as the HUD icons show the craft: RGBA, top row
// first, its brightness stretched so the lightest part is white. lines draws its edges in white, as the AVAILABLE CRAFT blueprints do.
async function topViewPixels(id, w, h, lines = false)
{
  const model = await loadModel(id);
  const mesh = buildObject(model.hob.objects[0], model, id, { tris: 0, verts: 0, parts: 0 });
  const stage = new THREE.Scene();

  if (lines)
  {
    const edge = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true });

    mesh.traverse((o) => {
      if (o.isMesh)
        o.material = edge;
    });
  }

  stage.add(mesh);
  mesh.updateWorldMatrix(true, true);

  const box = new THREE.Box3().setFromObject(mesh);
  const size = box.getSize(new THREE.Vector3());
  const mid = box.getCenter(new THREE.Vector3());
  const unit = Math.max(size.x / w, size.z / h) * 0.55;
  const lens = new THREE.OrthographicCamera(-unit * w, unit * w, unit * h, -unit * h, 0.01, size.y + 20);

  // The game's Y points down, so above is -Y.
  lens.position.set(mid.x, box.min.y - 10, mid.z);
  lens.up.set(0, 0, 1);
  lens.lookAt(mid);

  // Drawn 4x larger and averaged down. A GPU read-back row must be a multiple of 256 bytes, so the big picture is 64-pixel aligned.
  const big = 4;
  const bw = Math.ceil((w * big) / 64) * 64;
  const bh = h * big;
  const target = new THREE.RenderTarget(bw, bh, { samples: 4 });
  const held = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();

  lens.left = -unit * w * (bw / (w * big));
  lens.right = unit * w * (bw / (w * big));
  lens.updateProjectionMatrix();
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.render(stage, lens);
  renderer.setRenderTarget(held);
  renderer.setClearColor(clear, alpha);

  const read = await renderer.readRenderTargetPixelsAsync(target, 0, 0, bw, bh);

  target.dispose();

  // The w * big middle columns of the big picture, averaged into w x h; lines take each block's brightest so thin edges stay lit.
  const out = new Uint8Array(w * h * 4);
  const x0 = (bw - w * big) >> 1;

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 4; c++)
      {
        let sum = 0;
        let most = 0;

        for (let dy = 0; dy < big; dy++)
          for (let dx = 0; dx < big; dx++)
          {
            const v = read[((y * big + dy) * bw + x0 + x * big + dx) * 4 + c];

            sum += v;
            most = Math.max(most, v);
          }

        out[(y * w + x) * 4 + c] = lines ? most : sum / (big * big);
      }

  let top = 1;

  for (let i = 0; i < w * h; i++)
    if (out[i * 4 + 3])
      top = Math.max(top, out[i * 4], out[i * 4 + 1], out[i * 4 + 2]);

  for (let i = 0; i < w * h * 4; i++)
    if (i % 4 !== 3)
      out[i] = Math.min(255, (out[i] * 255) / top);

  return out;
}

// A ship's HUD icons (both sizes), AVAILABLE CRAFT blueprint and shadow drawn from its model, their textures named after the ship's place in
// ships.json.
async function shipPictures(ship)
{
  const model = `data/pl_crafts/${ship.id}`;
  const tag = '~' + Math.max(0, modShips.findIndex((s) => s.id === ship.id));

  for (const size of ['ov', '1v'])
  {
    const path = `data/ov/${size}_${ship.id}`;
    const { w, h } = hudIconSize(await rom.read(path));
    const rgba = await topViewPixels(model, w, h);

    await editAsset(path, (b) => texFileRename(hudIconWrite(b, rgba), tag), `${ship.name}: HUD icon`);
  }

  const blueprint = `data/blueprints/${ship.id}`;
  const { w, h } = hudIconSize(await rom.read(blueprint));
  const rgba = await topViewPixels(model, w, h, true);

  await editAsset(blueprint, (b) => texFileRename(blueprintWrite(b, rgba), tag), `${ship.name}: blueprint`);

  // The shadow: its first image holds the craft's left half from above, nose up, as 4-bit coverage (the game mirrors it).
  const shadow = `data/pl_crafts/s_${ship.id}`;
  const half = hudIconSize(await rom.read(shadow));
  const top = await topViewPixels(model, half.w * 2, half.h);
  const cover = new Uint8Array(half.w * half.h * 4).fill(255);

  for (let y = 0; y < half.h; y++)
    for (let x = 0; x < half.w; x++)
      cover[(y * half.w + x) * 4 + 3] = top[(y * half.w * 2 + x) * 4 + 3];

  await editAsset(shadow, (b) => texFileRename(blueprintWrite(b, cover), tag), `${ship.name}: shadow`);
}

// The hangar craft (SHIP_TEMPLATES key) whose exterior model id is, null for any other model.
const shipTemplateOf = (id) => Object.entries(SHIP_TEMPLATES).find(([, t]) => t.model === id)?.[0] ?? null;

// A new hangar ship that flies as the open craft: its ships.json entry, a copy of the craft's model named after it and its hangar records.
// Opens the copy, ready for Import model.
async function newShip(named = null)
{
  const template = shipTemplateOf(selected);

  if (!template)
  {
    alert('Open a hangar craft\'s model (the X-wing, say) in the Models tab first.');

    return null;
  }

  const ships = shipsParse(await virtualText(MOD_SHIPS));
  const name = (named ?? prompt('Name of the new ship, as the hangar shows it', 'New ship'))?.trim();

  if (!name)
    return null;

  const taken = [...rom.assets.keys()].map((k) => k.split('/').pop().replace(/_(HOB|HMT)$/, ''));
  const ship = shipNew(ships, name, template, taken, await rom.read(HANGAR_DAT));

  if (!ship)
  {
    alert(`The hangar has room for ${SHIP_MAX} new ships, and they are all taken.`);

    return null;
  }

  await historyGroup(`New ship: ${ship.name}`, async () => {
    await editText(MOD_SHIPS, shipsWrite([...ships, ship]), `New ship: ${ship.name}`);
    await applyModLevels();
    await editAsset(`data/pl_crafts/${ship.id}_HOB`, (b) => hobSetObjectName(b, ship.id), `New ship: ${ship.name}`);
    await editAsset(`data/pl_crafts/${ship.id}_HMT`, (b) => hmtOwnTextures(b, ship.id), `New ship: ${ship.name}`);
    await editAsset('data/frontend/hangar/dat', (b) => shipHangarAdd(b, ship), `New ship: ${ship.name} in the hangar`);
    await shipPictures(ship);
  });

  await showModel(`data/pl_crafts/${ship.id}`);

  return ship;
}

$('btnNewShip').onclick = () => newShip();

const HANGAR_DAT = 'data/frontend/hangar/dat';

// The hangar floor from above: the scene's ships and props, the line the camera looks along (camroute_1) and the open ship; a click puts
// the ship on the camera's line through it (as far from the camera as its craft stands from its own) and Place moves it there.
async function placeShip(at = null)
{
  const ship = modShips.find((s) => selected === `data/pl_crafts/${s.id}`);

  if (!ship)
    return;

  const dat = shipHangarRemove(await rom.read(HANGAR_DAT), ship.id);
  const items = parseDAT(dvOf(dat)).items;
  const skip = /^(floor_|int_|ceiling|hangar|roof|stars|planet|transport|camstart|camwatch)/;
  const things = items.filter((i) => i.type === 0 && i.pos && !skip.test(i.name));
  const crafts = new Set(Object.values(SHIP_TEMPLATES).map((t) => t.record));
  const look = splineAt(dvOf(dat), items.find((i) => i.name === 'camroute_1'));
  let spot = at ? shipSpotAt(dat, at) : null;
  let stand = spot ? shipStandAt(dat, ship.template, spot) : null;

  if (at)
    return applyShipSpot(ship, spot);

  const size = 360;
  const xs = things.map((i) => i.pos[0]);
  const zs = things.map((i) => i.pos[2]);
  const [x0, x1, z0, z1] = [Math.min(...xs) - 4, Math.max(...xs) + 4, Math.min(...zs) - 4, Math.max(...zs) + 4];
  const scale = size / Math.max(x1 - x0, z1 - z0);
  const toMap = (x, z) => [(x - x0) * scale, (z - z0) * scale];
  const d = elem('dialog', { className: 'panel levelDialog' });
  const c = elem('canvas', { className: 'hangarMap', width: size, height: size, title: 'Click where the ship should stand' });
  const go = elem('button', { textContent: 'Place', disabled: true });
  const cancel = elem('button', { textContent: 'Cancel' });
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  const draw = () => {
    const g = c.getContext('2d');

    g.fillStyle = css('--bg');
    g.fillRect(0, 0, size, size);
    g.strokeStyle = css('--line');
    g.beginPath();

    for (let k = 0; k <= 100; k++) {
      const p = look(k / 100);

      g[k ? 'lineTo' : 'moveTo'](...toMap(p[0], p[2]));
    }

    g.stroke();
    g.font = '10px sans-serif';

    for (const i of things)
    {
      const [x, y] = toMap(i.pos[0], i.pos[2]);
      const craft = crafts.has(i.name) || modShips.some((s) => s.id === i.name);

      g.fillStyle = craft ? css('--obj') : css('--dim');
      g.fillRect(x - (craft ? 4 : 2), y - (craft ? 4 : 2), craft ? 8 : 4, craft ? 8 : 4);

      if (craft)
        g.fillText(i.name, x + 6, y + 3);
    }

    if (stand) {
      const [x, y] = toMap(stand[0], stand[2]);

      g.fillStyle = css('--accent');
      g.beginPath();
      g.arc(x, y, 6, 0, Math.PI * 2);
      g.fill();
      g.fillText(ship.name, x + 8, y + 3);
    }
  };

  c.onclick = (e) => {
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * size;
    const y = ((e.clientY - r.top) / r.height) * size;

    spot = shipSpotAt(dat, [x / scale + x0, y / scale + z0]);
    stand = shipStandAt(dat, ship.template, spot);
    go.disabled = false;
    draw();
  };

  cancel.onclick = () => d.close();

  go.onclick = async () => {
    d.close();
    await applyShipSpot(ship, spot);
  };

  d.onclose = () => d.remove();

  const actions = elem('div', { className: 'actions' });

  actions.append(go, cancel);
  d.append(elem('b', { textContent: `Place ${ship.name} in the hangar` }), c, elem('small', { textContent: 'Squares are the hangar\'s craft and props; the line is where the camera looks.' }), actions);
  document.body.append(d);
  draw();
  d.showModal();
}

// A ship moved to a spot: its stop in ships.json and its hangar records rebuilt there.
async function applyShipSpot(ship, spot)
{
  const ships = shipsParse(await virtualText(MOD_SHIPS));
  const own = ships.find((s) => s.id === ship.id);

  own.stop = spot.stop;
  own.pos = spot.pos;

  await historyGroup(`${ship.name}: place in hangar`, async () => {
    await editText(MOD_SHIPS, shipsWrite(ships), `${ship.name}: place in hangar`);
    await applyModLevels();
    await editAsset(HANGAR_DAT, (b) => shipHangarAdd(shipHangarRemove(b, ship.id), own, spot), `${ship.name}: place in hangar`);
  });

  return own;
}

$('btnPlaceShip').onclick = () => placeShip();

// The ship's own hangar line, pl_crafts/v_<id>, played instead of its craft's.
$('btnShipLine').onclick = () => {
  const ship = modShips.find((s) => selected === `data/pl_crafts/${s.id}`);

  if (!ship)
    return;

  const d = elem('dialog', { className: 'panel levelDialog' });
  const close = elem('button', { textContent: 'Close' });
  const { row, note } = recordingControls(`mod/assets/pl_crafts/v_${ship.id}`, 'craft', () => {});
  const actions = elem('div', { className: 'actions' });

  close.onclick = () => d.close();
  d.onclose = () => d.remove();
  actions.append(close);
  d.append(elem('b', { textContent: `${ship.name}: craft line` }), elem('small', { textContent: 'Plays in the hangar when the ship comes into view.' }), row, note, actions);
  document.body.append(d);
  d.showModal();
};

// The ship's abilities (ships.json "behaviours" and "special"): the special button is the X-wing's S-foils, the V-wing's boost, none or
// its own settings; the aim assist is the A-wing's.
const SHIP_SPECIALS = [
  ['none', 'None'],
  ['sfoils', 'S-foils (X-wing)'],
  ['boost', 'Boost (V-wing)'],
  ['custom', 'Your own'],
];

$('btnShipAbilities').onclick = async () => {
  const ship = modShips.find((s) => selected === `data/pl_crafts/${s.id}`);

  if (!ship)
    return;

  const have = new Set(shipBehaviours(ship));
  const d = elem('dialog', { className: 'panel levelDialog' });
  const close = elem('button', { textContent: 'Close' });
  const actions = elem('div', { className: 'actions' });
  const own = ship.special ?? {};
  const kind = ship.special ? 'custom' : (have.has('sfoils') ? 'sfoils' : (have.has('boost') ? 'boost' : 'none'));
  const special = selectOf(SHIP_SPECIALS, kind, { title: 'What the special button does' });

  const mode = selectOf([
    ['toggle', 'Toggle'],
    ['timed', 'Timed']
  ], own.mode ?? 'toggle', { title: 'Toggle: a press engages, a press or the brake releases. Timed: engaged for a while, then a cooldown' });

  const num = (value, min, max, step, title) => elem('input', { type: 'number', value, min, max, step, title, style: 'width:4.5em' });
  const speed = num(own.speed ?? 1.5, 0.25, 3, 0.05, 'Speed while engaged: times the craft\'s speed (toggle) or its top speed (timed)');
  const seconds = num(own.seconds ?? 1, 0.1, 60, 0.1, 'Seconds to engage (toggle) or seconds engaged (timed)');
  const cooldown = num(own.cooldown ?? 0, 0, 120, 0.5, 'Seconds before it can engage again (timed)');
  const guns = elem('input', { type: 'checkbox', checked: own.guns === false, title: 'The guns don\'t fire while it is engaged' });
  const aim = elem('input', { type: 'checkbox', checked: have.has('aim') });
  const custom = elem('div', { className: 'lookRow' }, mode, ' x', speed, ' ', seconds, 's ', cooldown, 's ', elem('label', { title: guns.title }, guns, ' guns off'));

  const sync = () => {
    custom.hidden = special.value !== 'custom';
    cooldown.hidden = mode.value !== 'timed';
  };

  const save = async () => {
    const ships = shipsParse(await virtualText(MOD_SHIPS));
    const entry = ships.find((s) => s.id === ship.id);

    entry.behaviours = [...(['sfoils', 'boost'].includes(special.value) ? [special.value] : []), ...(aim.checked ? ['aim'] : [])];

    if (special.value === 'custom')
      entry.special = {
        mode: mode.value,
        speed: +speed.value,
        seconds: +seconds.value,
        cooldown: mode.value === 'timed' ? +cooldown.value : 0,
        guns: !guns.checked
      };
    else
      delete entry.special;

    await editText(MOD_SHIPS, shipsWrite(ships), `${ship.name}: abilities`);
    await applyModLevels();
  };

  for (const input of [special, mode, speed, seconds, cooldown, guns, aim])
    input.onchange = () => {
      // A new mode starts from its preset's numbers: the S-foils' 1 s at 1.5x, the boost's 6 s at 4/3 of top speed and 6 s cooldown.
      if (input === mode)
        [speed.value, seconds.value, cooldown.value] = mode.value === 'timed' ? [1.33, 6, 6] : [1.5, 1, 0];

      sync();
      save();
    };

  sync();
  d.append(
    elem('label', { title: special.title }, 'Special button ', special),
    custom,
    elem('label', { title: 'Shots home in on targets in a wider cone' }, aim, ' Strong aim assist (A-wing)')
  );

  // The special button's animation: the ship's own (baked from its imported model) or its craft's.
  const clip = await rom.read(`mod/assets/pl_crafts/a_${ship.id}`).catch(() => null);
  const anim = clip?.byteLength ? parseAnim(clip) : null;
  const names = [...((await loadModel(selected)).hob.objects[0].nodeNames ?? new Map())];
  const moved = anim ? anim.tracks.map((t, i) => (t ? (names.find(([, n]) => n === i + 1)?.[0] ?? `part ${i + 1}`) : null)).filter(Boolean) : [];

  d.append(elem('small', { textContent: moved.length ? `Special animation: your model's, moving ${moved.join(', ')}.` : 'Special animation: the craft\'s own. An animation in an imported model replaces it.' }));

  // The ship's own rules (pl_crafts/<id>_rules.txt): run with the level's while it flies.
  const rulesBtn = elem('button', { textContent: 'Rules…', title: 'Rules that run while this ship flies: the special button\'s events and craft actions' });

  rulesBtn.onclick = () => shipRules(ship);
  close.onclick = () => d.close();
  d.onclose = () => d.remove();
  actions.append(rulesBtn, close);
  d.prepend(elem('b', { textContent: `${ship.name}: abilities` }));
  d.append(actions);
  document.body.append(d);
  d.showModal();
};

// A ship's rules.txt as text, checked like a level's with the craft actions and special-button events (and loaded mods' actions).
async function shipRules(ship)
{
  const path = `mod/assets/pl_crafts/${ship.id}_rules.txt`;
  const d = elem('dialog', { className: 'panel levelDialog' });
  const close = elem('button', { textContent: 'Close' });
  const ctx = { objects: {}, objectives: false, ext: [...CRAFT_RULE_EXT, ...ruleExt] };
  const example = 'when custom special_engaged every time\n    message 3 Boost!\n    craft.speed times=1.2\nend\n\nwhen custom special_released every time\n    craft.speed times=1\nend\n';

  const code = codeBox({
    value: await virtualText(path),
    rows: 14,
    placeholder: example,
    title: 'This ship\'s rules: when … [if …], one action a line, end',
    check: (t) => rulesScriptCheck(t, ctx),
    complete: (t, c) => rulesComplete(t, c, ctx),
    onChange: (t) => editText(path, t, `${ship.name}: rules`)
  });

  close.onclick = () => d.close();
  d.onclose = () => d.remove();
  d.append(elem('b', { textContent: `${ship.name}: rules` }), elem('small', { textContent: 'They run with the level\'s rules while the ship flies. Events: custom special_engaged, special_released, special_ready, fire_locked. Actions: craft.speed times=, craft.guns on=, craft.animation at=, craft.ready.' }), code, elem('div', { className: 'actions' }, close));
  document.body.append(d);
  d.showModal();
}

async function replaceTexture(id, name) {
  const file = await pickImage();

  if (!file)
    return;

  try {
    const t = await findTexture(id, name);
    const textures = (await loadModel(id)).hmt.textures;
    const c = elem('canvas');

    c.width = t.w;
    c.height = t.h;

    const g = c.getContext('2d');

    g.drawImage(await createImageBitmap(file), 0, 0, t.w, t.h);

    const rgba = g.getImageData(0, 0, t.w, t.h).data;

    await editAsset(id + '_HMT', (bytes) => encodeTexture(bytes, t, rgba, textures));
    modelCache.delete(id);
    clearCaches();

    if (selectedLevel)
      await showLevel(selected, true);
    else
      await showModel(selected, selectedObj, true);
  } catch (e) {
    alert(e.message);
  }
}
