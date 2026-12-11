'use strict';

// The cutscene timeline: a ruler, a band per camera shot, and the events in lanes, under the playback controls.
function cutFreeView()
{
  $('cutCam').checked = false;
  $('cutCam').onchange();
  controls.enabled = true;
}

// While editing, dragging the view leaves the cutscene camera; a plain click still picks. The controls listen from the press so the drag carries over.
let cutViewDrag = null;

canvas.addEventListener('pointerdown', (e) => {
  if (!cutEditing || !cut || !$('cutCam').checked || gizmo.axis)
    return;

  cutViewDrag = [e.clientX, e.clientY];
  controls.enabled = true;
}, true);

canvas.addEventListener('pointermove', (e) => {
  if (!cutViewDrag || Math.hypot(e.clientX - cutViewDrag[0], e.clientY - cutViewDrag[1]) < 4)
    return;

  cutViewDrag = null;
  cutFreeView();
}, true);

addEventListener('pointerup', () => (cutViewDrag = null), true);

// ---- Cutscene timeline: a ruler, a band per camera shot, and the events in lanes, under the playback controls ----
const TL_LANES = [['camera', 'Camera'], ['audio', 'Audio'], ['action', 'Action'], ['scene', 'Scene']];
const tlHidden = new Set();

const TL_KIND = {
  0: 'Voice',
  1: 'Music',
  2: 'Music stop',
  3: 'Sound',
  5: 'Effect',
  6: 'Appear',
  7: 'Disappear',
  8: 'Weapon fire',
  10: 'End transition',
  11: 'S-foils',
  12: 'Voice stop',
  13: 'Walk rate',
  15: 'Fireworks / debris',
  16: 'NPC burst',
  17: 'Draw range',
  19: 'Smoothing',
  20: 'NPCs cleared',
  21: 'Effect flag',
  22: 'Render pass',
  23: 'Fade in',
  24: 'Fog'
};

// What each event's four parameters mean (spawnCutsceneEffectsAndCues, processCutsceneActions; see cutEventInfo): [label, tooltip].
const CUT_PARAM_NAMES = {
  0: [['Voice line', 'The voice id it plays (with its subtitle)']],
  1: [['Song', 'A cue of the cutscene song table'], ['Volume', '1-127']],
  2: [['Channel', 'The music channel it stops (0-3)']],
  3: [['Sound', 'An entry of the cutscene sound table'], ['Volume', '1-127'], ['Pan', '1-127, 64 centre']],
  4: [['Camera', 'The camera it cuts to']],
  5: [['Actor', 'Where the effect spawns'], null, ['Effect', 'The effect id']],
  6: [['Actor', 'The actor that appears']],
  7: [['Actor', 'The actor that disappears']],
  8: [
    ['Actor', 'The actor that fires'],
    ['Weapon', 'Weapon category (the bolt model and colour)'],
    ['Speed x10', 'Bolt speed in tenths (0 = 2.5)'],
    ['Sound', 'The firing sound']
  ],
  11: [['Actor', 'The actor whose S-foils move'], ['Angle', 'The angle the S-foils move to, in degrees'], ['Frames', 'How long the move takes']],
  13: [['Actor', 'The walker'], ['Rate x10', 'Walk animation rate in tenths']],
  15: [['Emitter', 'Which fireworks or debris case']],
  17: [['Flying low', 'How far the level draws while the camera is low'], ['Flying high', 'How far the level draws while the camera is high']],
  18: [['Actor', 'The actor that becomes the mission\'s craft']],
  19: [['Flag', 'Key smoothing on (1) or off (0)']],
  21: [['Flag', 'Effect parameter flag']],
  22: [['On', 'Extra render pass on (1) or off (0)']],
  24: [
    ['Colour', 'The fog colour it blends to'],
    ['Far view', 'What the fog does when the player raises the cutscene draw distance'],
    ['Blend frames', 'How long it takes to blend from the fog before (0 changes at once)'],
    ['Starts at x1000', 'Where the fog begins, in thousandths of the view distance (0 keeps it)']
  ],
};

// Parameters the game reads from their low byte with 0 standing for a default ("type:param" -> it): music and sound volume (full) and
// sound pan (centre). The panel shows and writes the value that plays, so a stored 0 never reads as silence.
const CUT_BYTE_PARAMS = { '1:1': 0x7f, '3:1': 0x7f, '3:2': 0x40 };

// Parameters stored with an offset ("type:param" -> it): the S-foils angle is kept plus 180. The panel shows and takes the plain value.
const CUT_PARAM_OFFSETS = { '11:1': 180 };

// Voice ids with a recording: an id mapped to speech 0 plays a one-frame silence.
const cutVoiceIds = () => [...(audioBank?.voiceMap ?? [])].map((speech, v) => (speech ? v : -1)).filter((v) => v >= 0);

// A new event with none of its kind to copy: a stock cutscene's usual music and sound volume and pan, and the first voice line that has a recording.
const cutNewParams = (type) => ({
  0: [cutVoiceIds()[0] ?? 0, 0, 0, 0],
  1: [0, 0x7d, 0, 0],
  3: [0, 0x64, 0x40, 0],
  24: [0xff000000, 0xff, 30, 0]
})[type] ?? [0, 0, 0, 0];

function cutEventInfo(e, data)
{
  const actor = (i) => (data.actors[i] ? cutActorTitle(data.actors, i) : 'actor ' + i);
  const p = e.p;

  switch (e.type)
  {
    case 0: {
      const text = voiceLine(p[0]);

      return ['audio', '#6be0d0', `Voice line ${p[0]}${text ? `: "${text}"` : ''}`];
    }
    case 1: {
      const id = cutSong(e);
      const row = audioBank?.music.find((m) => m.index === id);

      return ['audio', '#f0a24a', `Music: ${row?.name ?? 'song ' + id} at volume ${p[1] & 0xff || 0x7f}`];
    }
    case 2: return ['audio', '#a0703a', `Music stops (channel ${p[0] & 3})`];
    case 3: {
      const id = (romBytes[CUT_SFX + p[0] * 2] << 8) | romBytes[CUT_SFX + p[0] * 2 + 1];

      return [
        'audio',
        '#9ad0ff',
        `Sound: ${audioBank?.sfx.find((r) => r.index === id)?.label ?? 'sfx ' + hex(id)} (volume ${p[1] & 0xff || 0x7f}, pan ${p[2] & 0xff || 0x40})`
      ];
    }
    case 5: return ['action', '#ffb347', `Spawn effect ${p[2]} at ${actor(p[0])}`];
    case 6: return ['action', '#e6edf7', `${actor(p[0])} appears`];
    case 7: return ['action', '#8a8f9c', `${actor(p[0])} disappears`];
    case 8: return ['action', '#ff4a3a', `${actor(p[0])} fires (weapon category ${p[1]}, speed ${p[2] ? p[2] / 10 : 2.5})`];
    case 11: return ['action', '#c792ff', `${actor(p[0] & 0xffff)} S-foils move to ${p[1] - 180} deg over ${p[2]} frames`];
    case 13: return ['action', '#9be37a', `${actor(p[0])} walk rate ${p[1] / 10}`];
    case 15: return [
      'action',
      '#ffb347',
      FIREWORK_EMITTERS[p[0]] ? `Fireworks: a rocket every 0.3 s for ${FIREWORK_EMITTERS[p[0]].life} s` : `Debris field (case ${p[0]})`
    ];
    case 16: return ['action', '#ffb347', 'NPC burst along a path'];
    case 20: return ['action', '#8a8f9c', 'Spawned NPCs cleared'];
    case 10: return ['scene', '#ffffff', 'Ending transition can start'];
    case 12: return ['audio', '#a0703a', 'Stop a voice'];
    case 17: return ['scene', '#9aa3b5', `Draw range ${p[0]} flying low, ${p[1]} flying high`];
    case 24: return [
      'scene',
      '#7fb0c8',
      `Fog ${p[0] === 0xff000000 ? 'colour kept' : '#' + (p[0] & 0xffffff).toString(16).padStart(6, '0')} over ${p[2]} frames`
    ];
    case 19: return ['scene', '#5b6bd8', `Key smoothing flag ${p[0]}`];
    case 21: return ['scene', '#5b6bd8', `Effect parameter flag ${p[0]}`];
    case 22: return ['scene', '#5b6bd8', `Extra render pass ${p[0] ? 'on' : 'off'}`];
    default: return null;
  }
}

function buildCutTimeline(data)
{
  // Events timed past the last frame sit at the end (drawn hollow: they play after the cutscene).
  const tl = $('cutTimeline');
  const at = (f) => `${(Math.min(f, data.frames) / data.frames) * 100}%`;

  tl.textContent = '';

  const ruler = elem('div', { className: 'tlRuler' });
  const step = data.realLength > 40 ? 10 : (data.realLength > 15 ? 5 : 2);

  // Game seconds: a cutscene the game speeds up has its seconds closer together where it runs faster.
  for (let s = 0; s <= data.realLength; s += 1)
  {
    const x = `${(data.frameAt(s) / data.frames) * 100}%`;

    ruler.append(elem('i', { style: `left:${x}` }));

    if (s % step === 0)
      ruler.append(elem('span', { textContent: s + 's', style: `left:${x}` }));
  }

  tl.append(elem('span'), ruler);

  const tracks = {};

  for (const [key, label] of TL_LANES)
  {
    const name = elem('span', {
      className: 'tlName' + (tlHidden.has(key) ? ' off' : ''),
      textContent: label,
      title: `Show or hide the ${label.toLowerCase()} markers`
    });

    const track = elem('div', { className: 'tlTrack' + (tlHidden.has(key) ? ' off' : '') });

    name.onclick = () => {
      tlHidden.has(key) ? tlHidden.delete(key) : tlHidden.add(key);
      name.classList.toggle('off');
      track.classList.toggle('off');
    };

    tracks[key] = track;
    tl.append(name, track);
  }

  if (cutEditing && cut.file)
    buildClipLanes(tracks);
  else
    buildMarkerLanes(data, tracks, at);

  // Legend: one swatch per marker colour this cutscene uses, named by the event kinds that share it.
  const kinds = new Map([['#e8b84a', new Set(['Camera shot'])]]);

  for (const e of data.events)
  {
    const info = cutEventInfo(e, data);

    if (info)
      (kinds.get(info[1]) ?? kinds.set(info[1], new Set()).get(info[1])).add(TL_KIND[e.type]);
  }

  $('cutLegend').replaceChildren(...[...kinds].map(([color, names]) => {
    const s = elem('span');

    s.append(elem('i', { style: `background:${color}` }), [...names].join(' / '));

    return s;
  }));

  // The playhead carries its time, as the panel's readout does.
  const head = elem('div', { className: 'tlHead' }, elem('span', { className: 'tlHeadTime' }));
  const over = elem('div', { style: 'position:absolute;left:64px;right:0;top:0;bottom:0;pointer-events:none' });

  // A shorter ceremony tier never reaches the rest of the file.
  if (cut.endFrame < data.frames)
    over.append(elem('div', {
      textContent: `${$('optMedal').selectedOptions[0].text} ends here`,
      style: `position:absolute;left:${at(cut.endFrame)};right:0;top:0;bottom:0;background:rgba(0,0,0,.55);border-left:2px solid #fff;color:#fff;font-size:10px;padding-left:4px`,
    }));

  over.append(head);
  tl.append(over);
  cut.tlHead = head;
}

// Editing: the file's events as clips (cutClips) in their lanes, stacked into rows where they overlap. Ends that can move get a resize
// handle; locked ends (voice and sound lengths, the cutscene's own edges) have none. Clips come from cut.file, the file as stored.
let cutEditing = false;

const cutAudioLength = (e) => {
  const row = e.type === 0 && audioBank?.byIndex.get(audioBank.voiceMap[e.p[0]]);

  return row ? rowPcm(row).length / row.rate : null;
};

const CUT_EFFECTS = ['Fire explosion', 'Ion burst', 'Shock rings', 'Debris'];

// The lane menu's tooltip for adding each event kind.
const TL_TIP = {
  6: 'The actor shows from this time',
  7: 'The actor hides from this time',
  8: 'The actor fires one shot at this time',
  10: 'The cutscene can start fading out from this time',
  11: 'The actor\'s S-foils open or close from this time',
  15: 'Fireworks or a debris field start at this time',
  17: 'How far the level draws from this time',
  19: 'Turns key smoothing on or off from this time',
  20: 'Removes the NPCs spawned so far',
  21: 'Sets the effect parameter flag from this time',
  22: 'Turns the extra render pass on or off from this time',
  23: 'The picture comes up from black over one second'
};

const CUT_MODE_TIP = {
  Follow: 'This shot chases the actor from where the camera is now',
  Aim: 'This shot stays put and turns to watch the actor',
  Ride: 'This shot looks out from the actor\'s cockpit'
};

// A right-click on a lane offers what belongs there at that time (the playhead jumps there first), on a clip what can be done to it plus Add here
// for the lane's menu (clips can cover a lane). On the Action lane an actor's row offers that actor's actions, empty space asks for the actor first.
function cutLaneMenu(e, lane, track, actionRows, onClip = true)
{
  const f = cut.file;
  const r = track.getBoundingClientRect();
  const frame = Math.round(THREE.MathUtils.clamp((e.clientX - r.left) / r.width, 0, 1) * f.frames);
  const clip = onClip ? cut.clips[e.target.closest('.tlClip')?.dataset.clip] : null;
  const ev = clip?.event;
  const actors = f.actors.map((a, i) => i).filter((i) => f.actors[i].model);

  // Camera modes and shots work from root actors only (one riding on a parent moves with it).
  const roots = actors.filter((i) => f.actors[i].parent < 0);
  const open = (rows) => toggleAddMenu(elem('span'), rows, [e.clientX, e.clientY]);
  const pickActor = (list, then) => () => open(list.map((i) => [cutActorTitle(f.actors, i), '', () => then(i)]));
  const add = (type, set) => () => cutAddEventAt(type, frame, set);
  const kind = (t, set) => [TL_KIND[t], '', add(t, set), TL_TIP[t]];
  const addHere = ['Add here…', '', () => cutLaneMenu(e, lane, track, actionRows, false), 'Add something else at this time'];

  e.preventDefault();

  if (cut.seq && lane !== 'camera')
    return;

  $('cutTime').value = frame / f.frames;
  $('cutTime').dispatchEvent(new Event('input'));

  if (clip?.auth)
    return open([['Delete', clip.label, () => cutDeleteAuth(clip.auth), 'Remove this clip'], addHere]);

  if (ev && !cut.seq)
  {
    const i = f.events.indexOf(ev);

    if (clip.baked)
      return open([['Set by a Shoot at or camera mode clip', 'Change that clip', () => {}, 'This event follows that clip and cannot be edited here'], addHere]);

    return open([
      ['Edit…', TL_KIND[ev.type] ?? '', () => selectCutEvent(i), 'Show this event\'s values'],
      [
        'Delete',
        '',
        () => {
          selectCutEvent(i);
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        },
        'Remove this event (Delete key)'
      ],
      addHere
    ]);
  }

  if (lane === 'audio')
    return cutAudioMenu(e.clientX, e.clientY, frame);

  if (lane === 'scene')
    return open([10, 17, 19, 21, 22].map((t) => kind(t)));

  if (lane === 'camera')
  {
    const rows = [['New shot here', 'From the free view', cutNewShot, 'Cut to a new camera at this time']];
    const k = clip?.startEvent?.p[0] ?? f.cameras.findIndex(Boolean);

    const mode = (m, a) => {
      setCutTrack({ cam: k });
      setCutMode(m, a);
    };

    if (!cut.seq && clip && roots.length)
      rows.push(...['Follow', 'Aim', 'Ride'].map((m) => [m + '…', 'This shot', pickActor(roots, (a) => mode(m.toLowerCase(), a)), CUT_MODE_TIP[m]]),
        ['Camera mode off', 'This shot', () => mode(''), 'This shot goes back to its own camera keys']);

    return open(rows);
  }

  const targets = (a) => roots.filter((i) => i !== a);

  const actorRows = (a) => [
    ...(targets(a).length ? [[
      'Shoot at…',
      '',
      pickActor(targets(a), (target) => cutAuthEdit('Shoot at', (doc) => {
        const at = cutAuthTrack(doc, { actor: a });

        at.shots = [...(at.shots ?? []), { target, t: frame / f.frames }];
      })),
      'The actor fires at another actor at this time'
    ]] : []),
    [
      'Effect…',
      '',
      () => open(CUT_EFFECTS.map((name, effect) => [
        name,
        '',
        add(5, (p) => {
          p[0] = a;
          p[2] = effect;
        }),
        `${name} at the actor at this time`
      ])),
      'An explosion or debris at the actor at this time'
    ],
    ...[6, 7, 8].map((t) => kind(t, (p) => (p[0] = a))),
    kind(11, (p) => (p[0] = ((p[0] & ~0xffff) | a) >>> 0)),
    ...(f.actors[a].parent < 0 ? [[
      'Draw route from here',
      '',
      () => {
        setCutTrack({ actor: a });
        $('cutRoute').click();
      },
      'Draw the path this actor flies'
    ]] : [])
  ];

  const a = actionRows[Math.floor((e.clientY - r.top - 1) / cutRowH)];

  if (a != null)
    return open(actorRows(a));

  open([
    ...actors.map((i) => [cutActorTitle(f.actors, i), 'Its actions', () => open(actorRows(i)), 'Actions this actor can take at this time']),
    ...[15, 20, 23].map((t) => kind(t))
  ]);
}

function buildClipLanes(tracks)
{
  const data = cut.file;
  const F = data.frames;
  const at = (f) => `${(f / F) * 100}%`;
  const clips = cutClips(data, cutAudioLength);
  const rows = {};

  cut.clips = clips;

  // Shoot at actions and camera modes live in the authoring sidecar: clips of their own after the file's, moved and deleted there.
  for (const [key, tr] of cut.seq ? [] : Object.entries(cutAuth.tracks))
  {
    const n = +key.split(':')[1];
    const title = (i) => cutActorTitle(data.actors, i);

    if (key.startsWith('act:') && data.actors[n])
      (tr.shots ?? []).forEach((s, j) => clips.push({
        kind: 'shoot',
        lane: 'action',
        actor: n,
        start: Math.round(s.t * F),
        end: Math.round(s.t * F),
        auth: { key, list: 'shots', j },
        label: `Shoot at ${title(s.target)}`
      }));

    if (key.startsWith('cam:') && data.cameras[n])
      (tr.modes ?? []).forEach((m, j) => clips.push({
        kind: 'mode',
        lane: 'camera',
        start: Math.round(m.t0 * F),
        end: Math.round(m.t1 * F),
        auth: { key, list: 'modes', j },
        label: `${m.mode[0].toUpperCase() + m.mode.slice(1)} ${title(m.actor)}`
      }));
  }

  // Events a camera mode or shot added move with it, never by hand (a hand-moved one would be added again by the next bake).
  const baked = cut.seq ? [] : cutBakedEvents(data, cutAuth);

  for (const c of clips)
    if ([c.event, c.startEvent, c.endEvent].some((e) => e && baked.includes(e)))
    {
      c.baked = true;
      c.lockStart ||= baked.includes(c.startEvent);
      c.lockEnd ||= baked.includes(c.endEvent);
    }

  // A sequence's shots trim at their end (hold time); its other clips come from scripts and paths and stay put.
  if (cut.seq)
    for (const c of clips)
      Object.assign(c, c.kind === 'shot' ? { lockStart: true, lockEnd: false } : { lockStart: true, lockEnd: true });

  // Rows that do not move as clips are dragged: one group per actor (action lane) or per kind, groups in a fixed order, and overlaps
  // within a group stacked in event order. The picked track's clips are highlighted.
  const ref = (c) => c.actor ?? (c.event && CUT_ACTOR_EVENTS.has(c.event.type) ? (c.event.type === 11 ? c.event.p[0] & 0xffff : c.event.p[0]) : null);
  const keyOf = (c) => (c.lane === 'camera' ? 'cam' : (ref(c) != null ? 'a' + String(ref(c)).padStart(3, '0') : 'k' + c.kind + (c.event?.type ?? '')));
  const evIndex = (c) => (c.event ? data.events.indexOf(c.event) : c.start);
  const rowOf = new Map();
  const rowKeys = {};

  for (const lane of new Set(clips.map((c) => c.lane)))
  {
    let base = 0;

    rowKeys[lane] = [];

    const inLane = clips.map((c, i) => i).filter((i) => clips[i].lane === lane);

    for (const key of [...new Set(inLane.map((i) => keyOf(clips[i])))].sort())
    {
      const sub = [];

      for (const i of inLane.filter((j) => keyOf(clips[j]) === key).sort((a, b) => evIndex(clips[a]) - evIndex(clips[b])))
      {
        const c = clips[i];
        const stop = c.end > c.start ? c.end : c.start + F * 0.008;
        let r = sub.findIndex((sp) => sp.every(([s, e]) => e <= c.start || s >= stop));

        if (r < 0)
          r = sub.push([]) - 1;

        sub[r].push([c.start, stop]);
        rowOf.set(i, base + r);
      }

      base += sub.length;
      rowKeys[lane].push(...sub.map(() => key));
    }

    rows[lane] = base;
  }

  cut.actionRows = (rowKeys.action ?? []).map((k) => (k.startsWith('a') ? +k.slice(1) : null));

  const picked = (c) => (cutTrack?.actor != null ? ref(c) === cutTrack.actor : cutTrack?.cam != null && c.kind === 'shot' && (c.startEvent?.p[0] ?? data.cameras.findIndex(Boolean)) === cutTrack.cam);

  for (const i of clips.keys())
  {
    const c = clips[i];
    const info = c.event && cutEventInfo(c.event, data);
    const el = elem('div', { className: 'tlClip' + (c.end === c.start ? ' inst' : '') });

    el.dataset.clip = i;

    const name = c.label ?? (c.kind === 'shot' ? `Cam ${c.startEvent?.p[0] ?? data.cameras.findIndex(Boolean)}` : (c.kind === 'actor' && data.actors[c.actor] ? cutActorTitle(data.actors, c.actor) : ''));
    const span = c.kind === 'shot' || c.kind === 'mode';

    // Tall rows (the panel dragged taller) have room for each clip's description.
    el.textContent = c.end > c.start ? (cutRowH >= 20 && !span && info ? info[2] : name) : '';
    el.title = span ? `${name}: ${data.realAt(c.start).toFixed(2)} s to ${data.realAt(c.end).toFixed(2)} s` : `${data.realAt(c.start).toFixed(2)} s: ${c.label ?? info?.[2] ?? c.kind}`;
    el.style.background = c.kind === 'shot' ? (i % 2 ? '#c99a36' : '#e8b84a') : ({ shoot: '#e05a4a', mode: '#6a9fd8' }[c.kind] ?? info?.[1] ?? '#9aa3b5');

    if (!c.lockStart && (c.startEvent || c.auth) && c.end > c.start)
      el.append(elem('span', { className: 'h s' }));

    if (!c.lockEnd && c.end > c.start)
      el.append(elem('span', { className: 'h e' }));

    if (picked(c))
      el.classList.add('hl');

    if (cut.seq)
      el.style.cursor = 'pointer';

    Object.assign(el.style, {
      left: at(c.start),
      top: `${1 + rowOf.get(i) * cutRowH}px`,
      height: `${cutRowH - 2}px`,
      lineHeight: `${cutRowH - 2}px`,
      fontSize: `${Math.min(12, 7 + cutRowH / 4)}px`
    });

    if (c.end > c.start)
      el.style.width = `calc(${at(c.end - c.start)} - 1px)`;

    tracks[c.lane].append(el);
  }

  // The Action lane keeps a free row below its actors: a right-click there reaches actors that have no clips yet.
  for (const [lane, n] of Object.entries(rows))
    tracks[lane].style.height = `${Math.max(cutRowH, (n + (lane === 'action' && !cut.seq)) * cutRowH)}px`;

  for (const lane of Object.keys(tracks))
    tracks[lane].oncontextmenu = (e) => cutLaneMenu(e, lane, tracks[lane], cut.actionRows);

  // An Audio list row dragged here adds its event at the drop point.
  if (!cut.seq)
    listDropTarget(tracks.audio, () => listDrag?.audio && cutEditing, (e) => {
      const r = tracks.audio.getBoundingClientRect();
      const ev = cutAudioEventFor(listDrag.audio);

      if (!ev)
        return void ($('cutStatus').textContent = `${listDrag.label}: cutscenes have no slot for this sound`);

      cutAddAudioEvent(ev[0], ev[1], Math.round(THREE.MathUtils.clamp((e.clientX - r.left) / r.width, 0, 1) * F));
    });

  // A clip too narrow to show a readable piece of its label shows none (the hover title still has it).
  for (const el of $('cutTimeline').querySelectorAll('.tlClip'))
    if (el.firstChild?.nodeType === 3 && el.offsetWidth < 40)
      el.firstChild.remove();

  if ($('cutAddKind').options.length < 2)
    for (const [t, name] of Object.entries(TL_KIND))
      $('cutAddKind').append(new Option(name, t));

  buildKeyRow($('cutTimeline'));
  fillCutTrackList();
  cutRouteShow();

  // Re-find the selected event by what it is (an undo or an actor removal shifts indices): same type and parameters, nearest frame.
  const sig = cutSelSig;
  const same = sig ? data.events.map((e, k) => [e, k]).filter(([e]) => e.type === sig.type && e.p.join() === sig.p) : [];

  selectCutEvent(same.length ? same.sort((a, b) => Math.abs(a[0].frame - sig.frame) - Math.abs(b[0].frame - sig.frame))[0][1] : null);
}

function buildMarkerLanes(data, tracks, at)
{
  // Camera shots: from each cut (type 4) to the next, after the first used camera's shot up to the first cut (all of it without cuts),
  // as the edit timeline's clips and playback (cutCameraAt) have them.
  const cuts = data.events.filter((e) => e.type === 4).sort((a, b) => a.frame - b.frame);
  const lead = !cuts.length || cuts[0].frame > 0 ? [[0, cuts[0]?.frame ?? data.frames, data.cameras.findIndex(Boolean)]] : [];
  const shots = [...lead, ...cuts.map((e, i) => [e.frame, cuts[i + 1]?.frame ?? data.frames, e.p[0]])];

  shots.forEach(([a, b, cam], i) => tracks.camera.append(elem('div', {
    className: 'tlBand',
    textContent: `Cam ${cam}`,
    title: `Camera ${cam}: ${data.realAt(a).toFixed(1)} s to ${data.realAt(b).toFixed(1)} s`,
    style: `left:${at(a)};width:calc(${at(b - a)} - 1px);background:${i % 2 ? '#c99a36' : '#e8b84a'}`,
  })));

  // Markers closer than about 0.8% of the length stack into sub-rows of their lane, so simultaneous events stay visible.
  const rows = {};
  const gap = data.frames * 0.008;

  for (const e of [...data.events].sort((a, b) => a.frame - b.frame))
  {
    const info = cutEventInfo(e, data);

    if (!info)
      continue;

    const [lane, color, label] = info;
    const m = elem('i', { className: 'tlm', style: `left:${at(e.frame)};background:${color}` });

    m.dataset.frame = e.frame;

    const after = e.frame >= data.frames;

    // Events timed at or past the last frame fire as the mission starts (a briefing line queued into gameplay), so they sit hollow at the end.
    if (after) {
      m.classList.add('after');
      m.style.borderColor = color;
    }

    m.dataset.label = `${data.realAt(e.frame).toFixed(2)} s (frame ${e.frame}): ${label}${after ? ' (after the cutscene: plays once gameplay starts)' : ''}`;
    m.setAttribute('aria-label', m.dataset.label);

    // First row whose last marker is far enough to the left, else a new row.
    const x = Math.min(e.frame, data.frames);
    const last = (rows[lane] ??= []);
    let r = last.findIndex((f) => x - f >= gap);

    if (r < 0)
      r = last.length;

    last[r] = x;
    m.dataset.row = r;
    tracks[lane].append(m);
  }

  // Lanes with stacked markers grow: 8 px per row, markers 6 px tall.
  for (const [lane, last] of Object.entries(rows))
  {
    if (last.length < 2)
      continue;

    tracks[lane].style.height = `${last.length * 8 + 4}px`;

    for (const m of tracks[lane].querySelectorAll('.tlm'))
      Object.assign(m.style, { top: `${2 + m.dataset.row * 8}px`, height: '6px' });
  }
}

// Clip drags: the clip and the playhead follow the pointer; on release the file is edited (cutDragClip) as one history step and the
// cutscene is rebuilt, since shots, effects and audio are precomputed at load.
let clipDrag = null;
$('cutTimeline').addEventListener('pointerdown', (e) => {
  const el = e.target.closest?.('.tlClip');

  if (!el || !cut?.clips || e.button !== 0)
    return;

  e.stopPropagation();

  const clip = cut.clips[+el.dataset.clip];
  const part = e.target.classList.contains('s') ? 'start' : (e.target.classList.contains('e') ? 'end' : 'move');

  $('cutTimeline').querySelectorAll('.tlClip.sel').forEach((x) => x.classList.remove('sel'));
  el.classList.add('sel');
  selectCutEvent(clip.event ? cut.file.events.indexOf(clip.event) : null);
  cutSelAuth = clip.auth ?? null;

  // In a sequence only a shot's end drags (its hold time); everything else just selects.
  if (cut.seq && (clip.kind !== 'shot' || part !== 'end'))
    return;

  if (clip.baked && part === 'move')
    return void ($('cutStatus').textContent = 'Set by a Shoot at or camera mode clip: change that clip');

  clipDrag = { el, clip, part, x0: e.clientX, d: 0, perFrame: el.parentElement.getBoundingClientRect().width / cut.file.frames };
  el.setPointerCapture(e.pointerId);
}, true);
$('cutTimeline').addEventListener('pointermove', (e) => {
  if (!clipDrag)
    return;

  // A rebuild mid-drag (undo, another cutscene) ends it.
  if (!cut?.file || !clipDrag.el.isConnected)
    return void (clipDrag = null);

  const g = clipDrag;
  const F = cut.file.frames;
  const c = g.clip;
  const pct = (f) => `${(f / F) * 100}%`;

  g.d = Math.round((e.clientX - g.x0) / g.perFrame);

  let s = c.start;
  let en = c.end;

  if (g.part === 'move') {
    const d = Math.max(-c.start, Math.min(F - c.end, g.d));

    [s, en] = [c.start + d, c.end + d];
  } else if (g.part === 'start')
    s = Math.max(0, Math.min(c.end - 1, c.start + g.d));
  else
    en = Math.max(c.start + 1, Math.min(F, c.end + g.d));

  [g.s, g.en] = [s, en];
  g.el.style.left = pct(s);

  if (en > s)
    g.el.style.width = `calc(${pct(en - s)} - 1px)`;

  $('cutTime').value = (g.part === 'end' ? en : s) / F;
  $('cutTime').dispatchEvent(new Event('input'));
}, true);
$('cutTimeline').addEventListener('pointerup', async (e) => {
  if (!clipDrag)
    return;

  const g = clipDrag;

  clipDrag = null;
  e.stopPropagation();

  // A click (no drag) on an actor span or a shot also picks that actor or camera for posing.
  if (!g.d)
  {
    const tr = g.clip.kind === 'actor' && cut.file.actors[g.clip.actor]?.model ? { actor: g.clip.actor } : (g.clip.kind === 'shot' ? { cam: g.clip.startEvent?.p[0] ?? cut.file.cameras.findIndex(Boolean) } : null);

    if (tr && JSON.stringify(tr) !== JSON.stringify(cutTrack))
      setCutTrack(tr);

    return;
  }

  // A sequence shot's end sets its camera's hold time.
  if (cut.seq)
  {
    const k = cut.clips.filter((c) => c.kind === 'shot').indexOf(g.clip);

    return setSeqHold(k, seqShot(k).hold + g.d / cut.file.fps);
  }

  const label = 'Timeline: ' + (g.part === 'move' ? 'move' : 'trim') + ' ' + g.clip.kind;

  if (g.clip.auth)
    return cutAuthEdit(label, (doc) => {
      const it = doc.tracks[g.clip.auth.key][g.clip.auth.list][g.clip.auth.j];

      if (g.clip.kind === 'shoot')
        it.t = g.s / cut.file.frames;
      else
        [it.t0, it.t1] = [g.s / cut.file.frames, g.en / cut.file.frames];
    });

  const drag = (f) => cutDragClip(f, cutClips(f, cutAudioLength)[+g.el.dataset.clip], g.part, g.d);

  // Moving a cut moves the camera modes of the shots on either side, so they re-bake.
  if (g.clip.kind === 'shot' && Object.keys(cutAuth.tracks).length)
    await cutAuthEdit(label, (doc, f) => cutSyncModeSpans(doc, f), drag, true);
  else
    await editCutFile(label, drag);
}, true);

// Click or drag anywhere on the ruler or lanes to scrub; a marker click lands on its frame. It drives the hidden range input the rest uses.
function tlSeek(e)
{
  const r = $('cutTimeline').getBoundingClientRect();
  const x0 = r.left + 64;
  const w = r.width - 64;
  const f = e.target.dataset?.frame;
  const t = f != null && cut ? +f / cut.data.frames : THREE.MathUtils.clamp((e.clientX - x0) / w, 0, 1);

  $('cutTime').value = t;
  $('cutTime').dispatchEvent(new Event('input'));
}

$('cutTimeline').addEventListener('pointerdown', (e) => {
  if (!cut || e.target.classList.contains('tlName'))
    return;

  $('cutTimeline').setPointerCapture(e.pointerId);
  tlSeek(e);
});

$('cutTimeline').addEventListener('pointermove', (e) => {
  if (cut && e.buttons & 1 && $('cutTimeline').hasPointerCapture(e.pointerId))
    tlSeek({ clientX: e.clientX, target: {} });
});

// Hovering a lane lists every event marker within a few pixels of the cursor (they often bunch up) in the tip panel, at once.
$('cutTimeline').addEventListener('pointermove', (e) => {
  const tip = $('tip');
  const track = e.target.closest?.('.tlTrack');

  const near = track && !track.classList.contains('off') ? [...track.querySelectorAll('.tlm')].filter((m) => {
    const r = m.getBoundingClientRect();

    return Math.abs(r.left + r.width / 2 - e.clientX) <= 4;
  }) : [];

  if (!near.length || e.buttons) {
    tip.hidden = true;

    return;
  }

  tip.innerHTML = near.slice(0, 12).map((m) => `<div><span class="swatch" style="display:inline-block;background:${m.style.background}"></span> ${esc(m.dataset.label)}</div>`).join('') + (near.length > 12 ? `<div>… ${near.length - 12} more</div>` : '');

  const r = canvas.getBoundingClientRect();

  tip.style.left = Math.min(e.clientX - r.left + 14, r.width - 420) + 'px';
  tip.style.top = e.clientY - r.top + 16 + 'px';
  tip.hidden = false;
});

$('cutTimeline').addEventListener('pointerleave', () => ($('tip').hidden = true));

// Sound only ever runs while playing: Play starts it from the current time (from the top at the end), pause suspends it, and scrubbing
// while paused just stops it, so nothing is heard while the viewer shows paused.
$('cutPlay').onclick = async () => {
  if (!cut)
    return;

  cut.playing = !cut.playing;
  syncCutPlay();

  if (cut.playing && cut.t >= cut.end)
    cut.t = 0;

  if (cut.playing)
    startCutAudio(cut.data.realAt(cut.t * cut.data.frames));

  if (!audioCtx)
    return;

  if (cut.playing)
    await audioCtx.resume();
  else
    await audioCtx.suspend();
};

$('cutTime').oninput = () => {
  if (!cut)
    return;

  cut.t = +$('cutTime').value;

  if (cut.playing)
    startCutAudio(cut.data.realAt(cut.t * cut.data.frames));
  else
    stopCutAudio();
};

$('cutVoice').onchange = $('cutMusic').onchange = $('cutSfx').onchange = syncCutGains;

$('cutFog').onchange = () => {
  $('optFog').checked = $('cutFog').checked;
  syncFogControls();
  applyFog();
};
