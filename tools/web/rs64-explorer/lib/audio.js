// Audio: voice tables, MORT speech, MusyX samples, songs and sound effects, and their renderers.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).audio = function (L)
{
  const {
    viewOf, bytesOf
  } = L;

  // ---- Voice lines: voice id -> text id (u16 table at 0x8009FFE0 in boot code) -> XOR-chained English string in data/voice_TXT ----

  function parseVoiceTable(romBytes, txt)
  {
    const strings = [];
    const n = txt.getUint16(2);
    const lang = txt.getUint32(4);

    for (let i = 0; i < n; i++) {
      let o = lang + txt.getUint16(lang + i * 2);
      let prev = 0xF5;
      let s = '';

      for (let k = 0; k < 1024 && o + k < txt.byteLength; k++) {
        const c = txt.getUint8(o + k) ^ prev;

        prev ^= c;

        if (!c)
          break;

        s += String.fromCharCode(c);
      }

      strings.push(s);
    }

    const map = 0x8009FFE0 - 0x80000400 + 0x1000;
    const voiceMap = new Uint16Array(0x2F4);

    for (let v = 0; v < 0x2F4; v++)
      voiceMap[v] = (romBytes[map + v * 2] << 8) | romBytes[map + v * 2 + 1];

    return { strings, voiceMap };
  }

  // front_TXT / game_TXT: unlike voice_TXT, the XOR chain runs across the whole string block. front_TXT 0-18 = mission names by level.
  function parseFrontText(txt)
  {
    const n = txt.getUint16(2);
    const lang = txt.getUint32(4);
    const offs = Array.from({ length: n }, (_, i) => lang + txt.getUint16(lang + i * 2));
    const start = Math.min(...offs);
    const plain = new Uint8Array(txt.byteLength - start);
    let prev = 0xF5;

    for (let i = 0; i < plain.length; i++) {
      const c = txt.getUint8(start + i) ^ prev;

      prev ^= c;
      plain[i] = c;
    }

    return offs.map((o) => {
      let s = '';

      for (let k = o - start; k < plain.length && plain[k]; k++)
        s += String.fromCharCode(plain[k]);

      return s;
    });
  }

  function parseVoiceLines(romBytes, txt)
  {
    const { strings, voiceMap } = parseVoiceTable(romBytes, txt);

    return (voiceId) => (voiceId < 0x2F4 ? strings[voiceMap[voiceId]] : undefined);
  }

  // Voice-id lists the menus and pause screen play (US v1.0; both overlays load at VRAM 0x800A5130: menu ROM 0x10C2D0, mission ROM 0xA5D30).
  function parseMenuVoice(rom) {
    const be16 = (o) => (rom[o] << 8) | rom[o + 1];
    const be32 = (o) => be16(o) * 0x10000 + be16(o + 2);
    const menu = (v) => v - 0x800A5130 + 0x10C2D0;
    const mission = (v) => v - 0x800A5130 + 0xA5D30;

    const list = (o) => {
      const ids = [];

      for (let v; ids.length < 8 && (v = be16(o + ids.length * 2)) !== 0xFFFF;)
        ids.push(v);

      return ids;
    };

    return {
      // craftSelectionVoiceLineHelper: D_menu_overlay_800CC4F8[bay - 1] -> 0xFFFF-terminated list, parts played with a 0.7 s gap.
      crafts: Array.from({ length: 7 }, (_, i) => list(menu(be32(menu(0x800CC4F8) + i * 4)))),
      // menuControllerInput: 0x24-byte pilot records at D_menu_overlay_800CC89C, list at +0x18.
      roster: Array.from({ length: 6 }, (_, i) => list(menu(0x800CC89C) + i * 0x24 + 0x18)),
      // startSlotLoopAnimWithVoiceSync: mission-select briefing = level + 0x279.
      briefings: Array.from({ length: 19 }, (_, l) => l + 0x279),
      // Pause screen (mission 0C0390): D_mission_overlay_80109D80[level * 4 + i] + 0x2C0, 0xFF = none.
      objectives: Array.from({ length: 16 }, (_, l) => [...rom.subarray(mission(0x80109D80) + l * 4, mission(0x80109D80) + l * 4 + 4)].filter((b) => b !== 0xFF).map((b) => b + 0x2C0)),
    };
  }

  // data/cuts/idN_{intro,extro,special}: length in seconds f32 +0x50, time units per second f32 +0x54 (20), u16 event count +0x4E,
  // 0x18-byte events at +0x58 {type, time, a, ...}; type 0 plays voice id a (spawnCutsceneEffectsAndCues).
  function parseCutsceneVoice(dv)
  {
    const rate = dv.getFloat32(0x54) || 20;
    const events = [];

    for (let i = 0, n = dv.getUint16(0x4E); i < n && 0x58 + i * 0x18 + 0xC <= dv.byteLength; i++)
    {
      const o = 0x58 + i * 0x18;

      if (dv.getInt32(o) === 0)
        events.push({ voiceId: dv.getInt32(o + 8), at: dv.getUint32(o + 4) / rate });
    }

    return { length: dv.getFloat32(0x50), events };
  }

  // Voice ids a DAT trigger leads to: a LINE_n name is a voice id; the counters and flags it sets lead to the stock rules' lines for them (voices: stockRefs(doc).voices).
  function triggerVoiceIds(it, voices)
  {
    const ids = it.voiceId != null ? [it.voiceId] : [];
    const p = it.pathEvent;
    const acts = [it.onEnter, it.onExit, p && { counter: p.addCounter, flag: p.setFlag, value: p.value }];

    for (const a of acts.filter(Boolean))
    {
      if (a.counter)
        ids.push(...(voices?.get('c' + a.counter) ?? []));

      if (a.flag && a.value)
        ids.push(...(voices?.get('b' + a.flag) ?? []));
    }

    return [...new Set(ids)];
  }

  // data/speech: u32 count, then count x u32 (low 24 bits = offset of a MORT stream: "MORT", flag byte, u8, u16 freq, u32 word count).
  function parseSpeech(dv) {
    const out = [];
    const n = dv.getUint32(0);

    for (let i = 0; i < n; i++)
    {
      const o = dv.getUint32(4 + i * 4) & 0xFFFFFF;

      if (o + 12 > dv.byteLength || dv.getUint32(o) !== 0x4D4F5254)
        continue;

      out.push({ index: i, offset: o, flag: dv.getUint8(o + 4), freq: dv.getUint16(o + 6), size: dv.getUint32(o + 8) * 4 });
    }

    return out;
  }

  // ---- MORT voice codec: port of tools/re/mort_decode.py (method names kept for side-by-side diffing) ----
  // Its intermediate/output buffers are write-only for PCM extraction and are left out.
  function decodeMort(speech, offset, size)
  {
    const s16 = (x) => (x << 16) >> 16;
    const s32 = (x) => x | 0;
    const u32 = (x) => x >>> 0;
    const V1T = [-4, -3, -2, -2, -1, -1, -1, -1];
    const V2T = [7, 7, 3, 7, 1, 3, 5, 7];
    const T738 = [0x0CCD, 0x2CCD, 0x5333, 0x7FFF, 0x852A, 0x0000];
    const RAW = 0x1000;
    const PRED = 0xA0;
    const S5 = 0x8A0;
    const S6 = 0xA00;
    const raw = new Uint8Array(RAW);
    const rd32 = (o) => ((raw[o] << 24) | (raw[o + 1] << 16) | (raw[o + 2] << 8) | raw[o + 3]) >>> 0;

    const st = {
      predictor: new Array(PRED).fill(0),
      skipReset: 0,
      resetPred: 0,
      lastBase: 0,
      lastSample: 0,
      sampleBuffer: new Array(8).fill(0),
      curSmoother: 0,
      spA: new Array(8).fill(0),
      spB: new Array(8).fill(0),
      amountSoundLeft: 0,
      unk3E80: 0,
      compWordsLeft: 0,
      bitPos: 0,
      chunkUsed: 0,
      chunkLeft: 0,
      curF08: 0,
      curF0C: 0,
      status1: 0,
      status2: 4,
      status3: 2,
      romAddr: offset,
      romMortAddr: offset,
      volume: 0x7F,
      play1: 0xFFFFFFFF,
      play2: 0xFFFFFFFF,
      inc2: 0x1F8,
      mortStatus2: 0,
      eee8: 0xB8,
      eeec: 0x194,
      ced0: 0,
      cf04: 0,
      cf20: 1,
      started: false,
    };

    const pcm = [];

    const fn800455DC = (src, dst, n) => {
      for (let i = 0; i < n; i++)
        raw[(dst + i) % RAW] = src + i < speech.length ? speech[src + i] : 0;
    };

    const fn800456D0 = () => {
      st.predictor.fill(0);
      st.skipReset = 0;
      st.resetPred = 0;
      st.lastBase = 0x28;
      st.lastSample = 0;
      st.sampleBuffer.fill(0);
      st.curSmoother = 0;
      st.spA.fill(0);
      st.spB.fill(0);
      st.romAddr = st.romMortAddr;
      st.status2 = 1;
      st.status1 = 0;
      st.amountSoundLeft = 0;
      st.unk3E80 = 0;
      st.bitPos = 0;
      st.chunkLeft = 0;
      st.chunkUsed = 0;
      st.curF0C = 0;
      st.curF08 = 0;
      st.status3 = 2;
    };

    // state = [currentInputData (u32), bitsleft, currentOverallBitPosition (u32)]
    const readBits = (n, s) => {
      let [cur, left, pos] = s;

      if (s32(left) >= n + 1) {
        const r = cur & ((1 << n) - 1);

        s[0] = cur >>> n;
        s[1] = left - n;
        s[2] = pos;

        return r & 0xFFFF;
      }

      const t9 = (1 << left) - 1;

      pos = u32(pos + 0x20);

      const t7 = t9 & cur;
      let r = t7 & 0xFFFF;

      cur = rd32(((pos >>> 5) & 0x3FF) << 2 & 0xFFFF);

      if (left !== n)
        r = (t7 | ((cur & ((1 << (n - left)) - 1)) << left)) & 0xFFFF;

      s[0] = cur >>> (n - left);
      s[1] = u32(left + 0x20 - n);
      s[2] = pos;

      return r;
    };

    const fn80048590 = (spc8, off, sb2, row) => {
      spc8 = s16(spc8);
      off = s16(off);

      let T0;
      let T1;
      if (spc8 < 8 && spc8 >= 0) { T0 = V1T[spc8]; T1 = V2T[spc8]; } else { T0 = (spc8 - 8) >> 3; T1 = spc8 & 7; }
      T0 = 6 - T0;

      const T4 = T1 * 0x800 + 0x47FF;

      sb2.fill(0);

      for (let x = 0; x < 0xD; x++)
      {
        const v = s16(row[x]);
        let t5 = s32((v * 0x2000 - 0x7000) * T4 + 0x4000) >> 0xF;

        // MIPS masks shift amounts to 5 bits: T0 == 0 makes the bias 1 << 31.
        const bias = 1 << ((T0 - 1) & 0x1F);

        t5 = s32(t5 + bias) >> (T0 & 0x1F);
        row[x] = t5 & 0xFFFF;
        sb2[off + x * 3] = s16(t5);
      }
    };

    const fn80048684 = (spe0, spd0, sb2) => {
      spe0 = s16(spe0);

      if (spe0 >= 0x28 && spe0 <= 0x78)
        st.lastBase = spe0 & 0xFFFF;

      const p = st.predictor;

      for (let x = 0; x < 0x78; x++)
        p[x] = p[x + 0x28];

      const coef = T738[spd0 & 0xFFFF];

      for (let x = 0; x < 0x28; x++) {
        const idx = 0x78 - st.lastBase + x;
        let T1 = idx >= 0 && idx < PRED ? s16(p[idx]) : 0;

        T1 = s32(T1 * coef + 0x4000) >> 0xF;
        p[0x78 + x] = (T1 + s16(sb2[x])) & 0xFFFF;
      }
    };

    const fn80048B3C = (T2) => {
      T2 = s32(T2);

      const neg = T2 < 0;

      if (neg)
        T2 = -T2;

      if (T2 < 0x2B33)
        T2 *= 2;
      else if (T2 < 0x4E66)
        T2 += 0x2B33;
      else
        T2 = (T2 >> 2) + 0x6600;

      if (T2 > 0x7FFF)
        T2 = 0x7FFF;

      if (neg)
        T2 = -T2;

      return T2 & 0xFFFF;
    };

    const BLEND = [
      (a, b) => fn80048B3C((a >> 2) + (b >> 1) + (b >> 2)),
      (a, b) => fn80048B3C((a >> 1) + (b >> 1)),
      (a, b) => fn80048B3C((a >> 1) + (b >> 2) + (a >> 2)),
      (a) => fn80048B3C(a),
    ];

    const fn80048A58 = (alg) => {
      const [sp1, sp2] = st.curSmoother ? [st.spB, st.spA] : [st.spA, st.spB];

      return sp1.map((v, x) => BLEND[alg](s16(v), s16(sp2[x])));
    };

    const fn80048740 = (pOff, count, adjusters, S, A3) => {
      const adj = adjusters.map(s16);

      for (let x = 0; x < count; x++)
      {
        const pidx = pOff + x;
        let T2 = pidx >= 0 && pidx < PRED ? s16(st.predictor[pidx]) : 0;

        T2 = s32(T2 - (s32(s32(S[7]) * adj[7] + 0x4000) >> 0xF));

        // Each stage updates S[i + 1] with the current tap's adjuster (one stage later than it subtracts).
        for (let i = 6; i >= 0; i--)
        {
          T2 = s32(T2 - (s32(s32(S[i]) * adj[i] + 0x4000) >> 0xF));
          S[i + 1] = s32((s32(adj[i] * T2 + 0x4000) >> 0xF) + s32(S[i]));
        }

        S[0] = T2;
        T2 = s32(T2 + (s32(0x6E14 * A3[0] + 0x4000) >> 0xF));
        A3[0] = s16(T2);

        const sh = s32(T2 << 1);
        const AT = ((sh >> 0xF) + 1) >> 1;
        const out = (AT !== 0 ? (AT < 0 ? -0x8000 : 0x7FFF) : sh) & 0xFFF8 & 0xFFFF;

        pcm.push(out);
      }
    };

    const fn80048904 = () => {
      const S = st.sampleBuffer.slice();
      const A3 = [s16(st.lastSample)];

      fn80048740(0, 0xD, fn80048A58(0), S, A3);
      fn80048740(0xD, 0xE, fn80048A58(1), S, A3);
      fn80048740(0x1B, 0xD, fn80048A58(2), S, A3);
      fn80048740(0x28, 0x78, fn80048A58(3), S, A3);
      st.sampleBuffer = S;
      st.lastSample = s16(A3[0]);
    };

    const fn80045A80 = (spe8) => {
      const sp = st.curSmoother ? st.spB : st.spA;
      const calc = (i, k, coef, bias) => ((s32((s16(spe8[i]) - k) * 0x400 * coef + bias) >> 0xF) << 1) & 0xFFFF;

      sp[0] = calc(0, 0x20, 0x3333, 0x4000);
      sp[1] = calc(1, 0x20, 0x3333, 0x4000);
      sp[2] = calc(2, 0x10, 0x3333, -0x332F000);
      sp[3] = calc(3, 0x10, 0x3333, 0x04003C00);
      sp[4] = calc(4, 8, 0x4B17, s32(0xFFC91B1C));
      sp[5] = calc(5, 8, 0x4444, 0x03BBF800);
      sp[6] = calc(6, 4, 0x7ADE, 0x0147936C);
      sp[7] = calc(7, 4, 0x740C, 0x040D6B40);
      fn80048904();
      st.curSmoother = st.curSmoother ? 0 : 1;
    };

    const fn80045FF0 = () => {
      const pos0 = st.bitPos;
      const word = rd32((((s32(pos0) >> 5) & 0x3FF) << 2) & 0xFFFF);
      const used = pos0 & 0x1F;
      const s = [word >>> used, u32(0x20 - used), pos0];

      if (st.skipReset === 0 && st.resetPred === 0) {
        if (readBits(1, s))
          st.resetPred = readBits(4, s) + 1;
        else
          st.skipReset = readBits(7, s) + 1;
      }

      if (st.resetPred !== 0)
      {
        st.resetPred--;

        // A silence frame takes real time in the game's wall-clock mixer; offline it must emit its 158 samples.
        for (let i = 0; i < 0x9E; i++)
          pcm.push(0);
      }
      else
      {
        const spe8 = [6, 6, 5, 5, 4, 4, 3, 3].map((n) => readBits(n, s));
        const spe0 = [];
        const spd0 = [];
        const sbOff = [];
        const spc8 = [];
        const sp60 = [];

        for (let x = 0; x < 4; x++) {
          spe0.push(readBits(7, s));
          spd0.push(readBits(2, s));
          sbOff.push(readBits(2, s));
          spc8.push(readBits(6, s));

          const row = [];

          for (let y = 0; y < 0xD; y++)
            row.push(readBits(3, s));

          sp60.push(row);
        }

        st.skipReset--;

        const sb2 = new Array(0x28).fill(0);

        for (let x = 0; x < 4; x++) {
          fn80048590(spc8[x], sbOff[x], sb2, sp60[x]);
          fn80048684(spe0[x], spd0[x], sb2);
        }

        fn80045A80(spe8);
      }

      st.bitPos = u32(u32(s[2] & 0xFFFFFFE0) - s[1] + 0x20);
    };

    const tail = (V1) => {
      if (st.status2 === 1 && s32(V1) >= 0x8C0) { st.status2 = 2; st.started = true; }
    };

    const fn80045780 = () => {
      if (st.status1 !== 0) {
        let V1 = st.chunkLeft;

        if (V1 === 0) {
          const T9 = rd32(4);
          const T0 = rd32(8);

          st.bitPos = 0x60;
          st.amountSoundLeft = (T9 >>> 16) & 0xFFFF;
          st.compWordsLeft = T0 & 0xFFFFFF;
          st.unk3E80 = T9 & 0xFFFF;
          V1 = st.chunkLeft;
        }

        const V0 = st.compWordsLeft;

        st.chunkLeft = u32(V1 + 0x400);
        st.compWordsLeft = V0 < 0x100 ? 0 : u32(V0 - 0x100);
        st.status1 = 0;
      }

      let S2 = st.status3;

      if (st.status1 === 0) {
        if (st.status2 >= 1 && st.status2 <= 3) {
          const V1 = st.chunkLeft;

          if (s32(u32(V1 - st.chunkUsed)) < 0xC01)
          {
            const A2 = V1 !== 0 ? (st.compWordsLeft < 0x101 ? st.compWordsLeft << 2 : 0x400) : 0x400;

            if (s32(A2) > 0)
            {
              st.status1 = 1;
              fn800455DC(u32(st.romAddr + V1), ((V1 & 0xFFF) >> 3) << 3, A2);
            }
          }
        }

        let S1 = st.curF0C;
        let V1 = u32(S1 - st.curF08);

        if (s32(V1) < 0x960) {
          let T5;

          if (st.status2 === 1)
            T5 = st.chunkLeft;
          else {
            if (s16(st.amountSoundLeft) <= 0)
              return tail(V1);

            T5 = st.chunkLeft;
          }

          if (s32(u32(T5 - st.chunkUsed)) <= 0 || s32(S2) <= 0)
            return tail(V1);

          for (;;) {
            fn80045FF0();
            S1 = u32(st.curF0C + 0xA0);
            V1 = u32(S1 - st.curF08);

            const T7 = Math.max(0, st.amountSoundLeft - 1);

            st.chunkUsed = (st.bitPos >>> 3) & 0xFFFFFFFC;
            st.curF0C = S1;
            st.amountSoundLeft = T7 & 0xFFFF;
            S2 = u32(S2 - 1);

            if (s32(V1) >= 0x960)
              break;

            if (st.status2 !== 1 && s16(T7 & 0xFFFF) <= 0)
              break;

            if (s32(u32(st.chunkLeft - st.chunkUsed)) <= 0)
              break;

            if (s32(S2) <= 0)
              break;
          }

          return tail(V1);
        }
      }

      tail(0);
    };

    const fn800459E0 = (A1) => {
      if (st.status2 !== 3)
        return 0;

      const V0 = u32(st.curF0C - st.curF08);
      let A2;

      if (A1 < V0)
        A2 = A1;
      else {
        A2 = V0;

        if (s16(st.amountSoundLeft) <= 0)
          st.status2 = 4;
      }

      st.curF08 = u32(st.curF08 + A2);

      return A2;
    };

    let ended = -1;
    let loops = 0;

    for (;;)
    {
      if (st.play1 === 0xFFFFFFFF) { st.play1 = 0xB8; st.play2 = 0xB8; } else
      {
        for (let i = 0; i < 3; i++)
        {
          if (st.play1 >= 0x8A0) { st.play1 = 0xB8; st.play2 = 0xB8; } else { st.play1 = u32(st.play1 + 0xB8); st.play2 = u32(st.play2 + 0xB8); }
        }
      }

      if (st.mortStatus2 !== 2)
      {
        const A0 = st.inc2;
        const V1 = st.play2;
        const S7 = V1 < A0 ? (A0 - V1 < st.eeec ? st.eeec : st.eee8) : (S5 - st.eeec < V1 - A0 ? st.eeec : st.eee8);

        fn80045780();
        if (st.status2 === 2) { st.status2 = 3; st.ced0 = 1; st.cf20 = 0; }
        fn800459E0(S7);
        if (st.mortStatus2 === 0) { fn800456D0(); st.mortStatus2 = 4; st.ced0 = 0; st.cf04 = st.volume; }
      }

      loops++;

      if (!st.started) {
        if (pcm.length)
          st.started = true;
      } else if (st.status2 === 4 || loops >= 2000) {
        if (ended === -1)
          ended = loops + 1000;
        else if (loops > ended)
          break;
      }

      if (loops > 50000)
        break;
    }

    return Int16Array.from(pcm);
  }

  // 8 kHz mono PCM -> one MORT stream: a GSM 06.10 full-rate coder (port of libgsm's fixed-point encoder, the decoder above is its inverse).
  // Header "MORT", u16 frames, u16 rate, u32 words with the header; from bit 96, runs of 1-128 coded frames (bit 0, 7 bits count - 1) of 260 bits each, packed LSB-first into big-endian words.
  function encodeMort(pcm)
  {
    const sat = (x) => (x < -32768 ? -32768 : (x > 32767 ? 32767 : x));
    const lsat = (x) => (x < -2147483648 ? -2147483648 : (x > 2147483647 ? 2147483647 : x));
    const add = (a, b) => sat(a + b);
    const sub = (a, b) => sat(a - b);
    const multR = (a, b) => (a === -32768 && b === -32768 ? 32767 : Math.floor((a * b + 16384) / 32768));
    const mult = (a, b) => (a === -32768 && b === -32768 ? 32767 : Math.floor((a * b) / 32768));
    const asr = (a, n) => Math.floor(a / 2 ** n);
    const abs = (a) => (a === -32768 ? 32767 : Math.abs(a));
    const norm = (a) => Math.clz32(a < 0 ? (a <= -1073741824 ? 0 : ~a) : a) - 1;

    const div = (num, den) => {
      let r = 0;
      let L_num = num;

      for (let k = 15; k--;) {
        r <<= 1;
        L_num <<= 1;

        if (L_num >= den) {
          L_num -= den;
          r++;
        }
      }

      return r;
    };

    const STEPS = [
      [20480, 0, 31, -32],
      [20480, 0, 31, -32],
      [20480, 2048, 15, -16],
      [20480, -2560, 15, -16],
      [13964, 94, 7, -8],
      [15360, -1792, 7, -8],
      [8534, -341, 3, -4],
      [9036, -1144, 3, -4]
    ];

    const INVA = [13107, 13107, 13107, 13107, 19223, 17476, 31454, 29708];
    const H = [-134, -374, 0, 2054, 5741, 8192, 5741, 2054, 0, -374, -134];
    const DLB = [6554, 16384, 26214, 32767];
    const QLB = [3277, 11469, 21299, 32767];
    const NRFAC = [29128, 26215, 23832, 21846, 20165, 18725, 17476, 16384];
    const FAC = [18431, 20479, 22527, 24575, 26623, 28671, 30719, 32767];
    const st = { z1: 0, L_z2: 0, mp: 0, u: new Array(8).fill(0), LARpp: [new Array(8).fill(0), new Array(8).fill(0)], j: 0, dp0: new Array(280).fill(0) };

    const frame = (s) => {
      // Preprocessing: downscale to 13 bits, offset compensation, pre-emphasis.
      const so = new Array(160);

      for (let k = 0; k < 160; k++) {
        const SO = asr(s[k], 3) * 4;
        const s1 = SO - st.z1;

        st.z1 = SO;

        let L_s2 = s1 * 32768;
        const msp = asr(st.L_z2, 15);
        const lsp = st.L_z2 - msp * 32768;

        L_s2 += multR(lsp, 32735);
        st.L_z2 = lsat(msp * 32735 + L_s2);

        const L_temp = lsat(st.L_z2 + 16384);
        const m = multR(st.mp, -28180);

        st.mp = asr(L_temp, 15);
        so[k] = add(st.mp, m);
      }

      // LPC analysis: autocorrelation, Schur reflection coefficients, log-area ratios, quantization.
      let smax = 0;

      for (const v of so)
        smax = Math.max(smax, abs(v));

      const scal = smax === 0 ? 0 : 4 - norm(smax << 16);
      const ss = scal > 0 ? so.map((v) => multR(v, 16384 >> (scal - 1))) : so.slice();
      const L_ACF = new Array(9).fill(0);

      for (let k = 0; k < 9; k++) {
        let acc = 0;

        for (let i = k; i < 160; i++)
          acc += ss[i] * ss[i - k];

        L_ACF[k] = acc * 2;
      }

      const r = new Array(8).fill(0);

      if (L_ACF[0] !== 0) {
        const t = norm(L_ACF[0]);
        const ACF = L_ACF.map((v) => asr(v * 2 ** t, 16));
        const P = ACF.slice();
        const K = ACF.slice();

        for (let n = 1; n <= 8; n++) {
          const temp = abs(P[1]);

          if (P[0] < temp)
            break;

          let rn = div(temp, P[0]);

          if (P[1] > 0)
            rn = -rn;

          r[n - 1] = rn;

          if (n === 8)
            break;

          P[0] = add(P[0], multR(P[1], rn));

          for (let m = 1; m <= 8 - n; m++) {
            P[m] = add(P[m + 1], multR(K[m], rn));
            K[m] = add(K[m], multR(P[m + 1], rn));
          }
        }
      }

      const LARc = r.map((v, i) => {
        let t = abs(v);

        t = t < 22118 ? t >> 1 : (t < 31130 ? t - 11059 : (t - 26112) << 2);

        const lar = v < 0 ? -t : t;
        const [A, B, MAC, MIC] = STEPS[i];
        const q = asr(add(add(mult(A, lar), B), 256), 9);

        return q > MAC ? MAC - MIC : (q < MIC ? 0 : q - MIC);
      });

      // Short-term analysis filter with the decoded, interpolated LARs (as the decoder will see them).
      const cur = st.LARpp[st.j];
      const prev = st.LARpp[st.j ^ 1];

      st.j ^= 1;

      LARc.forEach((c, i) => {
        const [, B, , MIC] = STEPS[i];
        const t = multR(INVA[i], sub(add(c, MIC) * 1024, B * 2));

        cur[i] = add(t, t);
      });

      const toRp = (v) => {
        let t = abs(v);

        t = t < 11059 ? t << 1 : (t < 20070 ? t + 11059 : (t >> 2) + 26112);

        return v < 0 ? -t : t;
      };

      const filt = (lar, from, n) => {
        const rp = lar.map(toRp);

        for (let k = from; k < from + n; k++) {
          let di = so[k];
          let sav = di;

          for (let i = 0; i < 8; i++) {
            const ui = st.u[i];

            st.u[i] = sav;
            sav = add(ui, multR(rp[i], di));
            di = add(di, multR(rp[i], ui));
          }

          so[k] = di;
        }
      };

      filt(cur.map((c, i) => (prev[i] >> 2) + (c >> 2) + (prev[i] >> 1)), 0, 13);
      filt(cur.map((c, i) => (prev[i] >> 1) + (c >> 1)), 13, 14);
      filt(cur.map((c, i) => (prev[i] >> 2) + (c >> 2) + (c >> 1)), 27, 13);
      filt(cur, 40, 120);

      // Four subframes: long-term predictor, then RPE.
      const out = [LARc];
      const dp = st.dp0;

      for (let sf = 0; sf < 4; sf++)
      {
        const base = 120 + sf * 40;
        const d = so.slice(sf * 40, sf * 40 + 40);
        let dmax = 0;

        for (const v of d)
          dmax = Math.max(dmax, abs(v));

        const tn = dmax === 0 ? 0 : norm(dmax << 16);
        const sc = tn > 6 ? 0 : 6 - tn;
        const wt = d.map((v) => asr(v, sc));
        let Nc = 40;
        let L_max = 0;

        for (let lambda = 40; lambda <= 120; lambda++) {
          let acc = 0;

          for (let k = 0; k < 40; k++)
            acc += wt[k] * dp[base + k - lambda];

          if (acc > L_max) {
            Nc = lambda;
            L_max = acc;
          }
        }

        L_max = asr(L_max * 2, 6 - sc);

        let L_power = 0;

        for (let k = 0; k < 40; k++)
          L_power += asr(dp[base + k - Nc], 3) ** 2;

        L_power *= 2;

        let bc = 0;

        if (L_max <= 0)
          bc = 0;
        else if (L_max >= L_power)
          bc = 3;
        else {
          const t = norm(L_power);
          const R = asr(L_max * 2 ** t, 16);
          const S = asr(L_power * 2 ** t, 16);

          for (bc = 0; bc <= 2; bc++)
            if (R <= mult(S, DLB[bc]))
              break;
        }

        const dpp = new Array(40);
        const e = new Array(50).fill(0);

        for (let k = 0; k < 40; k++) {
          dpp[k] = multR(QLB[bc], dp[base + k - Nc]);
          e[k + 5] = sub(d[k], dpp[k]);
        }

        const x = new Array(40);

        for (let k = 0; k < 40; k++) {
          let acc = 4096;

          for (let i = 0; i < 11; i++)
            acc += e[k + i] * H[i];

          x[k] = sat(asr(acc, 13));
        }

        let Mc = 0;
        let EM = -1;

        for (let m = 0; m < 4; m++) {
          let acc = 0;

          for (let i = 0; i < 13; i++)
            acc += asr(x[m + 3 * i], 2) ** 2;

          if (acc * 2 > EM) {
            Mc = m;
            EM = acc * 2;
          }
        }

        const xM = Array.from({ length: 13 }, (_, i) => x[Mc + 3 * i]);
        let xmax = 0;

        for (const v of xM)
          xmax = Math.max(xmax, abs(v));

        let exp = 0;
        let temp = asr(xmax, 9);
        let itest = 0;

        for (let i = 0; i <= 5; i++) {
          itest |= temp <= 0;
          temp = asr(temp, 1);

          if (!itest)
            exp++;
        }

        const xmaxc = add(asr(xmax, exp + 5), exp << 3);
        let mexp = 0;
        let mant;

        if (xmaxc > 15)
          mexp = (xmaxc >> 3) - 1;

        mant = xmaxc - (mexp << 3);

        if (mant === 0) {
          mexp = -4;
          mant = 7;
        } else {
          while (mant <= 7) {
            mant = (mant << 1) | 1;
            mexp--;
          }

          mant -= 8;
        }

        const xMc = xM.map((v) => asr(mult(v * 2 ** (6 - mexp), NRFAC[mant]), 12) + 4);

        // Reconstruct exactly as the decoder does, so the predictor history matches.
        const t2 = 6 - mexp;
        const t3 = t2 - 1 >= 0 ? 1 << (t2 - 1) : 0;
        const ep = new Array(40).fill(0);

        xMc.forEach((c, i) => {
          const t = add(multR(FAC[mant], ((c << 1) - 7) << 12), t3);

          ep[Mc + 3 * i] = t2 >= 0 ? asr(t, t2) : t << -t2;
        });

        for (let k = 0; k < 40; k++)
          dp[base + k] = add(ep[k], dpp[k]);

        out.push([Nc, bc, Mc, xmaxc, ...xMc]);
      }

      for (let k = 0; k < 120; k++)
        dp[k] = dp[k + 160];

      return out;
    };

    const frames = Math.ceil(pcm.length / 160);
    const words = [0, 0, 0];
    let bit = 96;

    const put = (v, n) => {
      for (let i = 0; i < n; i++, bit++) {
        if ((bit >> 5) >= words.length)
          words.push(0);

        if ((v >> i) & 1)
          words[bit >> 5] |= 1 << (bit & 31);
      }
    };

    const LAR_BITS = [6, 6, 5, 5, 4, 4, 3, 3];
    const block = (f) => Array.from({ length: 160 }, (_, k) => pcm[f * 160 + k] ?? 0);

    // Frames below about -54 dBFS RMS are stored as silence runs (1-16 frames in 5 bits) instead of 260 coded bits.
    const silent = Array.from({ length: frames }, (_, f) => block(f).reduce((a, v) => a + v * v, 0) < 64 * 64 * 160);

    for (let f = 0; f < frames;)
    {
      let n = 1;
      const max = silent[f] ? 16 : 128;

      while (n < max && f + n < frames && silent[f + n] === silent[f])
        n++;

      put(silent[f] ? 1 : 0, 1);
      put(n - 1, silent[f] ? 4 : 7);

      if (silent[f]) {
        f += n;
        continue;
      }

      for (const end = f + n; f < end; f++)
        coded(block(f));
    }

    function coded(s) {
      const [LARc, ...subs] = frame(s);

      LARc.forEach((c, i) => put(c, LAR_BITS[i]));

      for (const [Nc, bc, Mc, xmaxc, ...xMc] of subs) {
        put(Nc, 7);
        put(bc, 2);
        put(Mc, 2);
        put(xmaxc, 6);

        for (const c of xMc)
          put(c, 3);
      }
    }

    // The player prebuffers ~15 frames before it checks the frame count: an uncounted silence run makes reads past a short line silent.
    put(1, 1);
    put(15, 4);

    const out = new Uint8Array(words.length * 4);
    const dv = new DataView(out.buffer);

    words.forEach((w, i) => dv.setUint32(i * 4, w >>> 0));
    dv.setUint32(0, 0x4D4F5254);
    dv.setUint16(4, frames);
    dv.setUint16(6, 8000);
    dv.setUint32(8, words.length);

    return out;
  }

  // ---- Audio: MusyX samples (sdir_SND + samp_SND): N64 MusyX ADPCM ----

  function parseSdir(dv)
  {
    const out = [];

    for (let o = 0; o + 0x18 <= dv.byteLength && dv.getUint16(o) !== 0xFFFF; o += 0x18)
    {
      out.push({
        index: out.length,
        id: dv.getUint16(o),
        off: dv.getUint32(o + 4),
        root: dv.getUint8(o + 8),
        rate: dv.getUint16(o + 0xA),
        num: dv.getUint32(o + 0xC) & 0xFFFFFF,
        loopStart: dv.getUint32(o + 0x10),
        loopLen: dv.getUint32(o + 0x14)
      });
    }

    return out;
  }

  // Each sample: 8x2x8 s16 coefficient book (256 bytes), then 0x28-byte frames of two self-contained 32-sample halves.
  function decodeMusyxAdpcm(samp, off, num)
  {
    const s16 = (v) => (v << 16) >> 16;
    const clamp = (v) => (v < -32768 ? -32768 : (v > 32767 ? 32767 : v));
    const dv = viewOf(samp);
    const out = new Int16Array(num);

    if (!num)
      return out;

    const book = [];

    for (let k = 0; k < 16; k++)
      book.push(Array.from({ length: 8 }, (_, j) => dv.getInt16(off + k * 16 + j * 2)));

    let n = 0;

    for (let fp = off + 256; n < num && fp + 0x28 <= samp.length; fp += 0x28)
    {
      for (const [rawo, nibo] of [[0, 8], [4, 0x18]])
      {
        const c2 = samp[fp + nibo] % 0x80;
        const bi = (c2 & 0xF0) >> 4;
        const rshift = c2 & 0xF;
        const b1 = book[bi * 2];
        const b2 = book[bi * 2 + 1];
        const f = new Array(32);

        f[0] = s16((samp[fp + rawo] << 8) | samp[fp + rawo + 1]);
        f[1] = s16((samp[fp + rawo + 2] << 8) | samp[fp + rawo + 3]);

        for (let i = 1; i < 16; i++) {
          const b = samp[fp + nibo + i];

          f[2 * i] = s16((b & 0xF0) << 8) >> rshift;
          f[2 * i + 1] = s16((b & 0x0F) << 12) >> rshift;
        }

        const base = n;

        for (let k = 0; k < 2 && n < num; k++)
          out[n++] = f[k];

        for (const [o, hoff, size] of [[2, 0, 6], [8, 6, 8], [16, 14, 8], [24, 22, 8]])
        {
          const l1 = out[base + hoff];
          const l2 = out[base + hoff + 1];

          for (let i = 0; i < size && n < num; i++) {
            let acc = f[o + i] * 2048 + b1[i] * l1 + b2[i] * l2;

            for (let k = 0; k < i; k++)
              acc += b2[k] * f[o + i - 1 - k];

            out[n++] = clamp(Math.floor(acc / 2048));
          }
        }
      }
    }

    return n < num ? out.slice(0, n) : out;
  }

  // pool_SND: 4 sections (offsets in the first 4 words) of [u32 size, u16 id, pad, data]; 0 macros, 1 ADSR, 2 keymaps, 3 layers.
  function parsePool(dv) {
    const bytes = bytesOf(dv);

    return [0, 1, 2, 3].map((s) => {
      const m = new Map();

      for (let o = dv.getUint32(s * 4); o + 8 <= dv.byteLength;) {
        const size = dv.getUint32(o);

        if (size === 0xFFFFFFFF || !size)
          break;

        m.set(dv.getUint16(o + 4), bytes.subarray(o + 8, o + size));
        o += size;
      }

      return m;
    });
  }

  // proj_SND type-1 section (the SFX group), sub-segment 5: u16 count, pad, 0xC-byte {id, macro (|0x8000 = layer), 2 bytes voices/priority, vel, pan, key}.
  function parseSfxTable(dv) {
    let off = 0;

    while (off + 8 <= dv.byteLength && dv.getUint16(off + 6) !== 1)
      off += dv.getUint32(off);

    const p = off + 8 + dv.getUint32(off + 8 + 20);
    const out = [];

    for (let i = 0, n = dv.getUint16(p); i < n; i++)
    {
      const e = p + 4 + i * 12;

      out.push({ id: dv.getUint16(e), macro: dv.getUint16(e + 2), vel: dv.getUint8(e + 6), pan: dv.getUint8(e + 7), key: dv.getUint8(e + 8) });
    }

    return out;
  }

  // ---- Music: song table, song -> group binding, _SNG sequences (format: startSongSequence / advanceSongRegion) ----

  // D_main_8009FCD4: {u32 songId, char *name} until id == -1; names are sound/<name>_SNG.
  function parseSongTable(rom)
  {
    const be32 = (o) => ((rom[o] << 24) | (rom[o + 1] << 16) | (rom[o + 2] << 8) | rom[o + 3]) >>> 0;
    const R = (v) => v - 0x80000400 + 0x1000;
    const out = [];

    for (let o = R(0x8009FCD4); be32(o) !== 0xFFFFFFFF; o += 8) {
      let p = R(be32(o + 4));
      let name = '';

      while (rom[p])
        name += String.fromCharCode(rom[p++]);

      out.push({ id: be32(o), name });
    }

    return out;
  }

  // proj_SND type-0 sections: playSongById(group, songId) searches the MIDISetup list (+8 + [+0x24]: 0x84-byte records {u16 songId, u16, 16 x {program, CC7, CC10, CC91, CC93, ...}});
  // program tables at +8 + [+0x1C] (normal) / [+0x20] (drums, channel 9): 8-byte {u16 target, x2, x3, defaultChannel, programNumber, pad} until programNumber 0xFF.
  function parseSongGroups(dv) {
    const out = new Map();

    for (let off = 0; off + 8 <= dv.byteLength;) {
      const size = dv.getUint32(off);

      if (!size || size === 0xFFFFFFFF)
        break;

      if (dv.getUint16(off + 6) === 0)
      {
        const group = dv.getUint16(off + 4);
        const sub = (k) => off + 8 + dv.getUint32(off + k);

        const progTable = (p) => {
          const m = new Map();

          for (; p + 8 <= dv.byteLength && dv.getUint8(p + 5) !== 0xFF; p += 8)
          {
            m.set(dv.getUint8(p + 5), { target: dv.getUint16(p), x2: dv.getUint8(p + 2), x3: dv.getUint8(p + 3), defaultChannel: dv.getUint8(p + 4) });
          }

          return m;
        };

        const progs = progTable(sub(0x1C));
        const drums = progTable(sub(0x20));

        for (let p = sub(0x24); dv.getUint16(p) !== 0xFFFF; p += 0x84)
        {
          const setup = Array.from({ length: 16 }, (_, c) => {
            const e = p + 4 + c * 8;

            return { program: dv.getUint8(e), vol: dv.getUint8(e + 1), pan: dv.getUint8(e + 2), reverb: dv.getUint8(e + 3), chorus: dv.getUint8(e + 4) };
          });

          out.set(dv.getUint16(p), { group, setup, progs, drums });
        }
      }

      off += size;
    }

    return out;
  }

  // _SNG: header {trackTbl, regionTbl, chanMap u8[64], tempoTbl, bpm, loopTick}; TrackRegion 12 B {start, program, CC7, -, regionIdx (0xFFFF end, 0xFFFE loop -> u16 loopTo at +0xA), transpose, velAdd};
  // region {+4 bend lane, +8 mod lane, events from +0xC: {u32 tick, u16 dur, a, b} until a == b == 0xFF}; lanes are (dt, dv) varints ending at 0x80 0x00.
  function parseSong(dv)
  {
    const L = dv.byteLength;
    const trackTbl = dv.getUint32(0);
    const regionTbl = dv.getUint32(4);
    const chanMap = dv.getUint32(8);
    const tempoTbl = dv.getUint32(0xC);
    const tempo = [];

    for (let o = tempoTbl; tempoTbl && o + 8 <= L && dv.getUint32(o) !== 0xFFFFFFFF; o += 8)
      tempo.push({ tick: dv.getUint32(o), bpm: dv.getUint32(o + 4) });

    const lane = (o) => {
      const out = [];

      if (!o)
        return out;

      for (let n = 0; o + 2 <= L && n < 100000; n++)
      {
        const b0 = dv.getUint8(o);

        if (b0 === 0x80 && dv.getUint8(o + 1) === 0)
          break;

        const dt = b0 & 0x80 ? ((b0 & 0x7F) << 8) | dv.getUint8(o + 1) : b0;

        o += b0 & 0x80 ? 2 : 1;

        const v0 = dv.getUint8(o);
        const dvv = v0 & 0x80 ? ((((v0 & 0x7F) << 8) | dv.getUint8(o + 1)) << 17) >> 17 : (v0 << 25) >> 25;

        o += v0 & 0x80 ? 2 : 1;
        out.push({ dt, dv: dvv });
      }

      return out;
    };

    const regions = new Map();
    const tracks = [];

    for (let t = 0; t < 64; t++)
    {
      const to = dv.getUint32(trackTbl + t * 4);

      if (!to)
        continue;

      const track = { index: t, channel: dv.getUint8(chanMap + t), regions: [] };

      for (let r = to; r + 12 <= L; r += 12) {
        const idx = dv.getUint16(r + 8);

        if (idx === 0xFFFF)
          break;

        if (idx === 0xFFFE)
        {
          track.regions.push({ start: dv.getUint32(r), loopTo: dv.getUint16(r + 0xA) });
          break;
        }

        track.regions.push({
          start: dv.getUint32(r),
          program: dv.getUint8(r + 4),
          vol: dv.getUint8(r + 5),
          region: idx,
          transpose: dv.getInt8(r + 0xA),
          velAdd: dv.getInt8(r + 0xB)
        });

        if (!regions.has(idx))
        {
          const ro = dv.getUint32(regionTbl + idx * 4);
          const events = [];

          for (let e = ro + 0xC; e + 8 <= L; e += 8)
          {
            const a = dv.getUint8(e + 6);
            const b = dv.getUint8(e + 7);

            if (a === 0xFF && b === 0xFF)
              break;

            events.push({ tick: dv.getUint32(e), dur: dv.getUint16(e + 4), a, b });
          }

          regions.set(idx, { events, bend: lane(dv.getUint32(ro + 4)), mod: lane(dv.getUint32(ro + 8)) });
        }
      }

      tracks.push(track);
    }

    return { bpm: dv.getUint32(0x10), loopTick: dv.getUint32(0x14), tempo, tracks, regions };
  }

  // Program target -> voices (dispatchSequencerNoteEvent): top bits 0 = macro, 0x4000 keymap, 0x8000 layer, 0xC000 none.
  // Keymap (pool 2): 128 x 8 B by note {u16 target (0xFFFF silent), s8 transpose, pan, s8 prio}; no volume field.
  // Layer (pool 3, applyNoteEventToGroup): u32 count, 12 B {u16 macro, keyLo, keyHi, s8 transpose, vol, s8 prio, -, pan};
  // every entry covering the key plays, entries with 0xC000 bits are skipped, vel' = vel * vol / 127.
  function resolveNote(pool, target, note, vel, pan, prio)
  {
    const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
    const panOf = (p) => (p & 0x80 ? 0x80 : clamp(pan + p - 0x40, 127));

    const layer = (id, note, vel, pan, prio) => {
      const L = pool[3].get(id);
      const out = [];
      const n = L ? ((L[0] << 24) | (L[1] << 16) | (L[2] << 8) | L[3]) >>> 0 : 0;

      for (let i = 0; i < n && 4 + i * 12 + 12 <= L.length; i++) {
        const e = 4 + i * 12;
        const m = (L[e] << 8) | L[e + 1];

        if (m & 0xC000 || note < L[e + 2] || note > L[e + 3])
          continue;

        out.push({
          macro: m,
          note: clamp(note + ((L[e + 4] << 24) >> 24), 127),
          vel: Math.floor((vel * L[e + 5]) / 127),
          pan: L[e + 8] & 0x80 ? 0x80 : clamp(pan + L[e + 8] - 0x40, 127),
          prio: clamp(prio + ((L[e + 6] << 24) >> 24), 255)
        });
      }

      return out;
    };

    const kind = target & 0xC000;

    if (kind === 0)
      return [{ macro: target, note, vel, pan, prio }];

    if (kind === 0x8000)
      return layer(target, note, vel, pan, prio);

    if (kind !== 0x4000)
      return [];

    const K = pool[2].get(target);

    if (!K)
      return [];

    const e = (note & 0x7F) * 8;
    const t = (K[e] << 8) | K[e + 1];

    if (t === 0xFFFF)
      return [];

    const n2 = clamp(note + ((K[e + 2] << 24) >> 24), 127);
    const p2 = panOf(K[e + 3]);
    const pr2 = clamp(prio + ((K[e + 4] << 24) >> 24), 255);

    if ((t & 0xC000) === 0)
      return [{ macro: t, note: n2, vel, pan: p2, prio: pr2 }];

    return (t & 0xC000) === 0x8000 ? layer(t, n2, vel, p2, pr2) : [];
  }

  // ---- MusyX voice engine (docs/reference/musyx-voice-mixing.md): one macro voice simulated per audio tick, shared by SFX and songs ----

  // Mixer tables read from the ROM (main code): volume curve, mix constants, pan law, semitone and 1/64-semitone rate ratios
  // (12.20), quarter-wave sine.
  function parseMixTables(rom)
  {
    const dv = viewOf(rom);
    const R = (v) => v - 0x80000400 + 0x1000;
    const f32 = (v, n) => Float32Array.from({ length: n }, (_, i) => dv.getFloat32(R(v) + i * 4));
    const u32 = (v, n) => Float64Array.from({ length: n }, (_, i) => dv.getUint32(R(v) + i * 4) / 0x100000);

    return {
      vol: f32(0x800A4BD8, 128),
      k: f32(0x800A4DD8, 4),
      pan: f32(0x800A4DE8, 3),
      semiUp: u32(0x800A2FD0, 128),
      semiDown: u32(0x800A31D0, 128),
      fineUp: u32(0x800A33D0, 769),
      fineDown: u32(0x800A3FD4, 769),
      sine: Int16Array.from({ length: 1024 }, (_, i) => dv.getInt16(R(0x800A0F58) + i * 2))
    };
  }

  const MIX_RATE = 22050;
  const TICK_SAMPLES = 384;
  const TICK_DT = 4456;
  const BIPOLAR_SRC = new Set([1, 0xA, 0x80, 0x83, 0x84, 0xA0, 0xA1]);

  // computeVoiceVolumePanCoefficients (94A80.c hand asm): vol/pan/span/aux in 16.16 (0..0x7F0000) -> s16 L, R, aux gains.
  function voiceGains(T, vol, pan, aux)
  {
    const curve = (x) => {
      x = Math.min(x, 0x7F0000);

      const i = x >>> 16;
      const a = T.vol[i];
      const b = T.vol[Math.min(i + 1, 127)];

      return a + (b - a) * (x & 0xFFFF) * T.k[0];
    };

    const panT = (x) => {
      const i = x >>> 22;

      return T.pan[i] + (T.pan[Math.min(i + 1, 2)] - T.pan[i]) * (x & 0x3FFFFF) * T.k[3];
    };

    const V = curve(vol);
    let L;
    let Rg;

    if (pan === 0x800000)
      [Rg, L] = [V * T.k[1] * T.k[2], -V * T.k[1] * T.k[2]];
    else
      [Rg, L] = [V * panT(pan) * T.k[2], V * panT(0x7FFFFF - pan) * T.k[2]];

    return { L, R: Rg, aux: curve(aux) * T.k[1] * T.k[2] };
  }

  // Renders one macro voice into out.L / out.R / out.aux (Float32Array, MIX_RATE) starting at sample `at`.
  // o = { macro, note, vel, pan (0..127, 0x80 = anti-phase), keyOff (s, Infinity = never), tickRate R (ticks/s), song (sequencer
  // channel: CC stages and reverb send active), ctl (t -> {cc: Uint8Array(0x86), bend: 14-bit}), maxT (s) }.
  // Returns { pitch: [[t, note]], end (s), unresolved: Set }.
  function renderVoice(ctx, o, out, at = 0)
  {
    ctx.pcm ??= ((cache) => (sd) => cache.get(sd) ?? cache.set(sd, decodeMusyxAdpcm(ctx.samp, sd.off, sd.num)).get(sd))(new Map());

    const T = ctx.tables;
    const pool = ctx.pool;
    const unresolved = new Set();
    const pitchLog = [];
    const s8 = (v) => (v << 24) >> 24;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    // Channel state (offsets in docs/reference/musyx-voice-mixing.md).
    let vol = o.vel << 16;
    let vol2 = vol;
    let pan = (o.pan & 0x80 ? 0x80 : o.pan) << 16;
    let note = o.note;
    let detune = 0;
    let keyedOff = false;
    let ramp = null;
    let panSweep = null;
    let vib = null;
    let bendRange = [2, 2];
    const lfo = [{ period: 0, phase: 0 }, { period: 0, phase: 0 }];
    const recs = { vol: [{ src: 7, op: 0, scale: 0x100 }], bend: [{ src: 0x80, op: 0, scale: 0x100 }] };
    const pushed = new Set();
    let smp = null;
    let adsr = null;
    let envStage = 'sustain';
    let env = 1;
    let envFrom = 1;
    let envT = 0;
    let stopReq = false;
    let pc = [o.macro, 0];
    let stack = [];
    let waiting = null;
    let stopped = false;
    let steps = 0;
    let seed = o.seed;

    // Seeded so a re-render of the same note (one track at a time) draws the same random waits.
    const rand = seed == null ? Math.random : () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 0x100000000);

    // Tick-unit wait: N * 32000 / R << 3 (computeChannelWaitDuration), in ms*256 units.
    const ticksToUnits = (n) => Math.floor((n * 32000) / o.tickRate) * 8;

    const startWait = (w0, w1) => {
      const b0 = w0 >>> 24;
      const b1 = (w0 >>> 16) & 0xFF;
      const b2 = (w0 >>> 8) & 0xFF;

      if (b2 & 1 && keyedOff)
        return;

      if (b0 & 1 && !(smp && smp.playing))
        return;

      let n = w1 >>> 16;

      if (b1 & 1)
        n = (rand() * 0x10000 >>> 0) % Math.max(1, n);

      waiting = { units: n === 0xFFFF ? Infinity : ((w1 >>> 8) & 1 ? n * 256 : ticksToUnits(n)), keyOff: !!(b2 & 1), sampleEnd: !!(b0 & 1) };

      if (waiting.units === 0)
        waiting = null;
    };

    const tableRate = (n) => {
      if (!smp)
        return 0;

      const d = n - smp.sd.root;

      return (smp.sd.rate * (d >= 0 ? T.semiUp[Math.min(127, d)] : T.semiDown[Math.min(127, -d)]));
    };

    const fineRatio = (steps64) => {
      const up = steps64 >= 0;
      const s = Math.abs(steps64);
      const oct = Math.floor(s / 768);
      const i = Math.floor(s % 768);
      const f = s - Math.floor(s);
      const tb = up ? T.fineUp : T.fineDown;
      const r = tb[i] + (tb[i + 1] - tb[i]) * f;

      return up ? r * 2 ** oct : r / 2 ** oct;
    };

    const ctlVal = (c, cc, bend) => {
      if (c === 0x80)
        return bend;

      if (c === 0xA0 || c === 0xA1)
        return 0x2000 + 2 * lfoOut[c - 0xA0];

      if (c < 0x40)
        return (cc[c & 0x1F] << 7) | cc[(c & 0x1F) + 0x20];

      if (c >= 0x40 && c <= 0x45)
        return cc[c] >= 0x40 ? 0x3FFF : 0;

      return cc[c] << 7;
    };

    const evalRec = (rec, cc, bend) => {
      let acc = 0;
      const bip = BIPOLAR_SRC.has(rec[0].src);

      for (const e of rec)
      {
        const v = ctlVal(e.src, cc, bend);
        const m = BIPOLAR_SRC.has(e.src) ? clamp(((v - 0x2000) * e.scale) >> 8, -0x2000, 0x2000) : clamp((v * e.scale) >> 8, 0, 0x3FFF);

        if (e.op === 0)
          acc = m;
        else if (e.op === 1)
          acc = bip ? clamp(acc + m, -0x2000, 0x2000) : clamp(acc + m, 0, 0x3FFF);
        else
          acc = bip ? (acc * m) >> 13 : (acc * m) >> 14;
      }

      return bip ? acc + 0x2000 : acc;
    };

    const sine = (ang) => {
      const q = ang >> 10;
      const i = ang & 1023;
      const t = T.sine;

      return q === 0 ? t[i] : (q === 1 ? t[1023 - i] : (q === 2 ? -t[i] : -t[1023 - i]));
    };

    const lfoOut = [0, 0];

    const exec = () => {
      while (!waiting && !stopped && steps++ < 20000)
      {
        const code = pool[0].get(pc[0]);
        if (!code) { stopped = true; break; }
        const p = pc[1] * 8;
        if (p + 8 > code.length) { stopped = true; break; }
        const w0 = ((code[p] << 24) | (code[p + 1] << 16) | (code[p + 2] << 8) | code[p + 3]) >>> 0;
        const w1 = ((code[p + 4] << 24) | (code[p + 5] << 16) | (code[p + 6] << 8) | code[p + 7]) >>> 0;
        const op = w0 & 0x7F;
        const b0 = w0 >>> 24;
        const b1 = (w0 >>> 16) & 0xFF;
        const b2 = (w0 >>> 8) & 0xFF;

        pc = [pc[0], pc[1] + 1];

        switch (op)
        {
          case 0x00: if (stack.length) { pc = stack.pop(); break; } stopped = true; break;
          case 0x01: if (b2 && stack.length) { pc = stack.pop(); break; } stopped = true; break;
          case 0x03: if (b2 <= vol >>> 16)
            pc = [w0 >>> 16, w1 & 0xFFFF]; break;
          case 0x04: case 0x07: startWait(w0, op === 0x07 ? (w1 | 0x100) >>> 0 : w1); break;
          case 0x06: if (pool[0].has(w0 >>> 16) && stack.length < 16) { stack.push(pc); pc = [w0 >>> 16, w1 & 0xFFFF]; } break;
          case 0x0C: {
            const d = pool[1].get((w0 >>> 8) & 0xFFFF);

            if (d)
              adsr = [0, 2, 4, 6].map((i) => d[i] | (d[i + 1] << 8));

            break;
          }
          case 0x0D: vol = clamp(((((w1 >>> 8) & 0xFF ? vol2 : vol) * b2) >>> 7) + (b1 << 16), 0, 0x7F0000); break;
          case 0x0E: {
            const t = ((w0 >>> 16) & 0xFFFF) * 256;
            const a = b2 << 16;
            const d = s8(w1 & 0xFF) << 16;

            pan = a;
            panSweep = t ? { from: a, to: a + d, total: t, left: t } : null;

            if (!t)
              pan = clamp(a + d, 0, 0x7F0000);

            break;
          }
          case 0x0F: {
            const t = (w1 >>> 8) & 1 ? (w1 >>> 16) * 256 : ticksToUnits(w1 >>> 16);
            const target = clamp(((vol * b2) >>> 7) + (b1 << 16), 0, 0x7F0000);

            ramp = { from: vol, to: target, total: Math.max(256, t), left: Math.max(256, t) };
            break;
          }
          case 0x10: {
            const sd = ctx.sdir.get((w0 >>> 8) & 0xFFFF);

            if (sd)
            {
              let off = w1 < sd.num ? w1 : 0;

              if (b0)
                off = Math.min(sd.num - 1, Math.floor(((127 - (vol >>> 16)) * w1) / 127));

              smp = { sd, pcm: ctx.pcm(sd), pos: off, playing: true };
              envStage = adsr ? 'attack' : 'sustain';
              env = adsr ? 0 : 1;
              envT = 0;
              pitchLog.push([at / MIX_RATE + tNow, note + detune / 100]);
            }

            break;
          }
          case 0x11: if (smp) { envStage = 'release'; envFrom = env; envT = 0; } break;
          // Sets ch+0x24 bit 0x80; tickAllAudioChannels then cuts the voice (musyxStopVoice, no release) unless the sustain pedal holds it.
          case 0x12: stopReq = true; break;
          case 0x18: case 0x19: case 0x1A: {
            const base = op === 0x19 ? 0 : (op === 0x18 && !b0 ? note : o.note);

            note = clamp((base + b2) & 0xFF, 0, 127);
            detune = s8(b1);
            pitchLog.push([at / MIX_RATE + tNow, note + detune / 100]);
            startWait(0, w1);
            break;
          }
          case 0x17: {
            // soundMacroPlayRandomKeyNote 0x8008B0A8: random key in [b0, b2] (or [note - b2, note + b0] when w1 byte 2 is set), detune b1 (or random -100..100
            // when w1 byte 3 is set), then the command rewrites itself in the macro as op 0x19 with that key, so the first pick sticks.
            const picks = (ctx.randomKeys ??= new Map());
            const k = pc[0] + ':' + p;

            if (!picks.has(k))
            {
              const [lo, hi] = (w1 >>> 8) & 0xFF ? [clamp(note - b2, 0, 127), clamp(note + b0, 0, 127)] : (b0 < b2 ? [b0, b2] : [b2, b0]);

              // shortcut: the game's RNG state at the first play is unknowable, so the pick is seeded per command (same in every render).
              let sd = (pc[0] << 12) + p + 1;
              const r16 = () => (sd = (Math.imul(sd, 1103515245) + 12345) >>> 0) >>> 16;
              const det = w1 & 0xFF ? (r16() % 201) - 100 : s8(b1);

              picks.set(k, { note: lo + (r16() % (hi - lo + 1)), detune: det });
            }

            ({ note, detune } = picks.get(k));
            pitchLog.push([at / MIX_RATE + tNow, note + detune / 100]);
            break;
          }
          case 0x1C: {
            const t = (w1 >>> 8) & 1 ? (w1 >>> 16) * 256 : ticksToUnits(w1 >>> 16);

            if (t)
              vib = { period: t, depth: s8(b2) < 0 ? -s8(b2) : b2, fine: b1, phase: s8(b2) < 0 ? t >> 1 : 0, wheel: !!(b0 & 3) };
            else
              vib = null;

            break;
          }
          case 0x33: bendRange = [b2, b1]; break;
          case 0x40: case 0x42: {
            const key = op === 0x40 ? 'vol' : 'bend';
            const remap = { 0x81: 0x82, 0x82: 0xA0, 0x83: 0xA1, 0x84: 0x83, 0x85: 0x84 };
            const e = { src: remap[b2] ?? b2, op: w1 >>> 24, scale: Math.trunc(((((w0 >>> 16) << 16) >> 16) * 256) / 100) };
            if (!pushed.has(key) || e.op === 0) { recs[key] = []; pushed.add(key); }

            if (recs[key].length < 4)
              recs[key].push(e);

            break;
          }
          case 0x50: {
            const n = b2 & 1;

            if (lfo[n].period)
              lfo[n].phase = 0;

            lfo[n].period = (w0 >>> 16) * 256;
            break;
          }
          case 0x30: case 0x31: case 0x38: case 0x36: case 0x37: break;
          default: unresolved.add('macro op 0x' + op.toString(16));
        }
      }
    };

    let tNow = 0;
    const maxT = o.maxT ?? 60;
    const total = Math.min(out.L.length - at, Math.ceil(maxT * MIX_RATE));
    let prev = null;

    for (let s = 0; s < total; s += TICK_SAMPLES)
    {
      tNow = s / MIX_RATE;

      if (!keyedOff && tNow >= o.keyOff) {
        keyedOff = true;

        if (waiting?.keyOff)
          waiting = null;
      }

      if (waiting)
      {
        if ((waiting.sampleEnd && !(smp && smp.playing)))
          waiting = null;
        else if (waiting.units !== Infinity && (waiting.units -= TICK_DT) <= 0)
          waiting = null;
      }

      if (!stopped)
        exec();

      // A voice ends when its macro stops (soundMacroOpStopVoice frees it), except to finish a release; or when it waits forever on silence.
      if (stopped && !(envStage === 'release' && smp?.playing))
        break;

      if (waiting?.units === Infinity && !(smp && smp.playing) && !(waiting.keyOff && o.keyOff !== Infinity))
        break;

      // Modulators (tickAllAudioChannels).
      if (ramp)
      {
        ramp.left -= TICK_DT;
        vol = ramp.left <= 0 ? ramp.to : Math.round(ramp.to - ((ramp.to - ramp.from) * ramp.left) / ramp.total);

        if (ramp.left <= 0)
          ramp = null;
      }

      if (panSweep)
      {
        panSweep.left -= TICK_DT;
        pan = clamp(panSweep.left <= 0 ? panSweep.to : Math.round(panSweep.to - ((panSweep.to - panSweep.from) * panSweep.left) / panSweep.total), 0, 0x7F0000);

        if (panSweep.left <= 0)
          panSweep = null;
      }

      for (let n = 0; n < 2; n++)
      {
        if (!lfo[n].period)
          continue;

        lfo[n].phase += TICK_DT;
        lfoOut[n] = sine(Math.floor(((lfo[n].phase % lfo[n].period) * 16) / (lfo[n].period >> 8)) & 4095);
      }

      const c = o.ctl ? o.ctl(tNow + at / MIX_RATE) : null;
      const cc = c?.cc ?? DEFAULT_CC;
      const bendCtl = c?.bend ?? 0x2000;

      if (stopReq && !(o.song && cc[0x40] >= 0x40)) {
        stopReq = false;

        if (smp)
          smp.playing = false;
      }

      // Pitch: note rate x detune, vibrato, pitch bend record.
      let rate = tableRate(note);

      if (detune > 0)
        rate += (rate * (0x10D390 / 0x100000) - rate) * detune / 100;
      else if (detune < 0)
        rate += (rate - rate * (0xF1A1C / 0x100000)) * detune / 100;

      if (vib)
      {
        vib.phase += TICK_DT;

        const sv = sine(Math.floor(((vib.phase % vib.period) * 16) / (vib.period >> 8)) & 4095);
        let p = rate * (sv >= 0 ? T.semiUp[vib.depth] : T.semiDown[vib.depth]);

        if (vib.fine)
          p += (p * (sv >= 0 ? 0x10D390 : 0xF1A1C) / 0x100000 - p) * vib.fine / 100;

        const a0 = vib.wheel && o.song ? ctlVal(1, cc, bendCtl) >> 7 : 0x40;

        rate += ((sv * (p - rate)) / 4096) * (a0 / 64);
      }

      const b = evalRec(recs.bend, cc, bendCtl) - 0x2000;

      if (b)
        rate *= fineRatio(((b < 0 ? -1 : 1) * Math.abs(b) * bendRange[b < 0 ? 0 : 1]) / 128);

      // Volume chain: faders (0x7F, runtime defaults) and CC7 when on a sequencer channel; pan with CC10; aux = CC91 x volume.
      let V = vol;

      for (let k = 0; k < 4; k++)
        V = (V >>> 7) * 0x7F;

      if (o.song)
        V = (V >>> 7) * (evalRec(recs.vol, cc, bendCtl) >>> 7);

      let P = pan;

      if (o.song && P !== 0x800000)
        P = clamp(P + (((ctlVal(0xA, cc, bendCtl) >> 7) - 0x40) << 16), 0, 0x7F0000);

      const aux = o.song ? Math.min(0x7F0000, (((cc[0x5B] << 7) >> 7) * V) >>> 7) : 0;
      const g = voiceGains(T, V, P, aux);

      // ADSR (advanceVolumeFadeEnvelope): linear stages in ms.
      const ms = (TICK_SAMPLES / MIX_RATE) * 1000;

      if (adsr && envStage !== 'sustain') {
        envT += ms;

        const [A, D, S, Rl] = adsr;
        const sus = S / 4096;

        if (envStage === 'attack') {
          env = A ? Math.min(1, envT / A) : 1;

          if (env >= 1)
            [envStage, envT] = ['decay', 0];
        } else if (envStage === 'decay') {
          env = D ? 1 + (sus - 1) * Math.min(1, envT / D) : sus;

          if (envT >= D)
            [envStage, env] = ['hold', sus];
        } else if (envStage === 'release') {
          const r = Rl || 20;

          env = Math.max(0, envFrom * (1 - envT / r));

          if (env <= 0 && smp)
            smp.playing = false;
        }
      } else if (!adsr && envStage === 'release') {
        envT += ms;
        env = Math.max(0, envFrom * (1 - envT / 20));

        if (env <= 0 && smp)
          smp.playing = false;
      }

      // Render this tick's samples (gains ramp across the first 192-sample block, as the RSP does).
      if (smp && smp.playing)
      {
        const step = rate / MIX_RATE;
        const sd = smp.sd;
        const pcm = smp.pcm;
        const loopLen = sd.loopLen;
        const loopStart = sd.loopStart;
        const tgt = { L: g.L * env, R: g.R * env, aux: g.aux * env };
        const from = prev ?? tgt;
        const loopEnd = loopLen ? Math.min(pcm.length, loopStart + loopLen) : pcm.length;
        const endAt = loopEnd - (loopLen ? 0 : 1);
        const fL = from.L;
        const dL = tgt.L - fL;
        const fR = from.R;
        const dR = tgt.R - fR;
        const fA = from.aux;
        const dA = tgt.aux - fA;
        const oL = out.L;
        const oR = out.R;
        const oA = out.aux;
        const base = at + s;
        const n = Math.min(TICK_SAMPLES, total - s);
        let pos = smp.pos;

        // Most voice ticks are fully silent (volume 0 after key-off): only advance the sample position, the same steps as below.
        const silent = !fL && !dL && !fR && !dR && !fA && !dA;

        if (silent) {
          for (let i = 0; i < n; i++) {
            if (pos >= endAt) {
              if (!loopLen) { smp.playing = false; break; }
              pos = loopStart + ((pos - loopStart) % loopLen);
            }

            pos += step;
          }
        } else
          for (let i = 0; i < n; i++)
          {
            if (pos >= endAt) {
              if (!loopLen) { smp.playing = false; break; }
              pos = loopStart + ((pos - loopStart) % loopLen);
            }

            const k = Math.floor(pos);
            const a = pcm[k];
            const next = k + 1 < loopEnd ? pcm[k + 1] : (loopLen ? pcm[loopStart] : a);
            const x = (a + (next - a) * (pos - k)) / 32768;
            const f = i < 192 ? i / 192 : 1;

            oL[base + i] += x * (fL + dL * f);
            oR[base + i] += x * (fR + dR * f);

            if (oA)
              oA[base + i] += x * (fA + dA * f);

            pos += step;
          }

        smp.pos = pos;
        prev = tgt;
      }
      else if (stopped)
        break;
    }

    return { pitch: pitchLog, end: tNow, unresolved };
  }

  // Menu reverb presets (syncMusyXIfActive callers: cueMenuScreenAudioA/B/C, runModelViewerSoundDemo), by song id. Reverb is off elsewhere.
  const SONG_REVERB = (() => {
    const ab = { name: 'menu A/B', lenMs: 160, delayMs: 155, tapGain: 0x7800, firGain: 0x4100, fir: [0x051E, 0x0F5C, 0x1999, 0x0800] };
    const c = { ...ab, name: 'menu C / model viewer', delayMs: 160, firGain: 0x3200 };

    return new Map([[1, ab], [0x3B, ab], [0x5E, c], [2, c]]);
  })();

  // MusyX v1 effect stage per 192-sample block (sfx_stage; block built by buildSongTempoSchedule): taps from the circular buffer -> L/R,
  // 4-tap FIR of the tap mix + the voices' aux bus written back into the buffer.
  function applyMusyxReverb(L, R, aux, p)
  {
    const B = 192;
    const sz = Math.floor((MIX_RATE * p.lenMs) / 1000 / B) * B + B;
    const delay = ((Math.floor((MIX_RATE * p.delayMs) / 1000) + 3) & ~3);
    const buf = new Int16Array(sz);
    const h = p.fir.map((c) => (c * p.firGain) >> 15);
    const c16 = (v) => Math.max(-32768, Math.min(32767, v));
    let pos = 0;
    let last4 = [0, 0, 0, 0];

    for (let s = 0; s + B <= L.length; s += B, pos = (pos + B) % sz)
    {
      const sub = new Int32Array(B);
      let d = pos - delay;

      if (d <= 0)
        d += sz;

      for (let j = 0; j < B; j++)
        sub[j] = c16(sub[j] + ((buf[(d + j) % sz] * p.tapGain + 0x4000) >> 15));

      const x = [...last4, ...sub];

      last4 = [...sub.slice(B - 4)];

      for (let j = 0; j < B; j++)
      {
        L[s + j] += sub[j];
        R[s + j] += sub[j];

        const e = c16(Math.round(aux[s + j]) + ((h[0] * x[j + 1] + h[1] * x[j + 2] + h[2] * x[j + 3] + h[3] * x[j + 4]) >> 15));

        buf[(pos + j) % sz] = e;
      }
    }
  }

  // One pass of a song (until its first track loop), stereo, with per-note timeline data.
  // ctx = { pool, sdir, samp, tables, groups: parseSongGroups() }; opts = { skipTracks: Set(track index), maxSeconds, dry: keep the reverb send (aux) and skip the reverb }.
  function* renderSongSteps(ctx, song, songId, opts = {})
  {
    const g = ctx.groups.get(songId);
    const unresolved = new Set();
    const notes = [];
    const ctl = [];

    if (!g)
      unresolved.add('song not in the song table: no instrument group');

    // Tempo: R = bpm * 0x600 / 240 ticks per second (setTrackVoiceTickBudget).
    // updateSongTempoTickRate applies every tempo entry with tick <= the song position, so a tick-0 entry overrides the header BPM (73 songs have one).
    const segs = [{ tick: 0, bpm: song.bpm }];

    for (const x of [...song.tempo].sort((a, b) => a.tick - b.tick))
    {
      if (x.tick === segs[segs.length - 1].tick)
        segs[segs.length - 1] = { tick: x.tick, bpm: x.bpm };
      else
        segs.push({ tick: x.tick, bpm: x.bpm });
    }

    let acc = 0;

    for (let i = 0; i < segs.length; i++) {
      segs[i].R = Math.floor((segs[i].bpm * 0x600) / 240);
      segs[i].sec = acc;

      if (i + 1 < segs.length)
        acc += (segs[i + 1].tick - segs[i].tick) / segs[i].R;
    }

    const seg = (tick) => {
      let i = segs.length - 1;

      while (i > 0 && segs[i].tick > tick)
        i--;

      return segs[i];
    };

    const sec = (tick) => { const s = seg(tick); return s.sec + (tick - s.tick) / s.R; };

    // Channel events from every track, in tick order: program, controllers, pitch bend / modulation lanes.
    const chEv = Array.from({ length: 16 }, () => []);
    const noteEv = [];
    let loopTick = Infinity;
    let endTick = 0;

    for (const t of song.tracks) {
      for (const r of t.regions)
      {
        if (r.region == null) { loopTick = Math.min(loopTick, r.start); break; }
        const ev = chEv[t.channel];
        const reg = song.regions.get(r.region);

        if (r.program !== 0xFF)
          ev.push({ tick: r.start, kind: 'prog', v: r.program });

        if (r.vol !== 0xFF)
          ev.push({ tick: r.start, kind: 'cc', n: 7, v: r.vol });

        ev.push({ tick: r.start, kind: 'bend', v: 0x2000 }, { tick: r.start, kind: 'cc', n: 1, v: 0 });

        let lt = 0;
        let v = 0x2000;
        for (const x of reg.bend) { lt += x.dt; v += x.dv; ev.push({ tick: r.start + lt, kind: 'bend', v }); }
        lt = 0;
        v = 0;
        for (const x of reg.mod) { lt += x.dt; v += x.dv; ev.push({ tick: r.start + lt, kind: 'cc', n: 1, v: Math.max(0, Math.min(127, v >> 7)) }); }

        for (const e of reg.events)
        {
          const tick = r.start + e.tick;

          if (e.a < 0x80) {
            noteEv.push({
              track: t.index,
              ch: t.channel,
              tick,
              end: tick + e.dur,
              note: Math.max(0, Math.min(127, e.a + r.transpose)),
              vel: Math.max(0, Math.min(127, e.b + r.velAdd))
            });

            endTick = Math.max(endTick, tick + e.dur);
          } else if (e.b === 0)
            ev.push({ tick, kind: 'prog', v: e.a & 0x7F });
          else if (e.b >= 0x80)
            ev.push({ tick, kind: 'cc', n: e.b & 0x7F, v: e.a & 0x7F });
          else if (e.b === 1)
            ev.push({ tick, kind: 'cc', n: 0x82, v: e.a & 0x7F });
        }
      }
    }

    const lastTick = Math.min(loopTick, endTick);
    const length = Math.min(opts.maxSeconds ?? 600, sec(lastTick) + 3);

    // Channel state snapshots: setup (MIDISetup) then the sorted events; ctl(ch)(t) returns the state in force at time t.
    const snaps = chEv.map((ev, ch) => {
      const s = g?.setup[ch];
      const cc = DEFAULT_CC.slice();

      if (s)
        [cc[7], cc[0xA], cc[0x5B], cc[0x5D]] = [s.vol, s.pan, s.reverb, s.chorus];

      const out = [{ t: 0, cc: cc.slice(), bend: 0x2000, program: s?.program ?? 0 }];

      for (const e of ev.sort((a, b) => a.tick - b.tick))
      {
        const p = out[out.length - 1];
        const n = { t: sec(e.tick), cc: p.cc.slice(), bend: p.bend, program: p.program };

        if (e.kind === 'prog')
          n.program = e.v;
        else if (e.kind === 'bend')
          n.bend = e.v;
        else { n.cc[e.n] = e.v; ctl.push({ channel: ch, t: n.t, cc: e.n, value: e.v }); }

        out.push(n);
      }

      return out;
    });

    const stateAt = (ch, t) => {
      const a = snaps[ch];
      let lo = 0;
      let hi = a.length - 1;

      while (lo < hi) {
        const m = (lo + hi + 1) >> 1;

        if (a[m].t <= t)
          lo = m;
        else
          hi = m - 1;
      }

      return a[lo];
    };

    const n = Math.ceil(length * MIX_RATE);
    const out = { L: new Float32Array(n), R: new Float32Array(n), aux: new Float32Array(n) };
    const ordered = noteEv.sort((a, b) => a.tick - b.tick);

    for (let ni = 0; ni < ordered.length; ni++)
    {
      const e = ordered[ni];

      if (ni % 4 === 0)
        yield ni / ordered.length;

      const t = sec(e.tick);

      if (t >= length)
        continue;

      const st = stateAt(e.ch, t);
      const entry = g && (e.ch === 9 ? g.drums : g.progs).get(st.program);
      const voices = entry ? resolveNote(ctx.pool, entry.target, e.note, e.vel, 0x40, entry.x2) : [];

      const rec = {
        track: e.track,
        channel: e.ch,
        t,
        dur: sec(e.end) - t,
        note: e.note,
        vel: e.vel,
        program: st.program,
        target: entry?.target ?? null,
        voices: voices.map((v) => ({ macro: v.macro, note: v.note, sample: firstSample(ctx.pool, v.macro) })),
        silent: !voices.length
      };

      notes.push(rec);

      if (opts.skipTracks?.has(e.track))
        continue;

      for (const [vi, v] of voices.entries()) {
        const r = renderVoice(ctx, {
          seed: ni * 8 + vi + 1,
          macro: v.macro,
          note: v.note,
          vel: v.vel,
          pan: v.pan,
          keyOff: rec.dur,
          tickRate: seg(e.tick).R,
          song: true,
          ctl: (tt) => stateAt(e.ch, tt),
          maxT: Math.min(length - t, rec.dur + 10)
        }, out, Math.floor(t * MIX_RATE));

        for (const u of r.unresolved)
          unresolved.add(u);
      }
    }

    const reverb = SONG_REVERB.get(songId) ?? null;

    if (reverb && !opts.dry)
      applyMusyxReverb(out.L, out.R, out.aux, reverb);

    return {
      rate: MIX_RATE,
      L: out.L,
      R: out.R,
      aux: opts.dry ? out.aux : null,
      length,
      loopAt: loopTick === Infinity ? null : sec(loopTick),
      loopFrom: sec(song.loopTick),
      notes,
      ctl,
      reverb,
      bpm: segs.map((s) => s.bpm),
      group: g?.group ?? null,
      unresolved
    };
  }

  function renderSong(ctx, song, songId, opts) {
    const it = renderSongSteps(ctx, song, songId, opts);

    for (;;) {
      const r = it.next();

      if (r.done)
        return r.value;
    }
  }

  // First sample a macro starts (op 0x10), for colouring timeline notes.
  function firstSample(pool, macro) {
    const c = pool[0].get(macro);

    for (let o = 0; c && o + 8 <= c.length; o += 8) {
      const op = c[o + 3] & 0x7F;

      if (op === 0x10)
        return (c[o + 1] << 8) | c[o + 2];

      if (op === 0)
        break;
    }

    return null;
  }

  const DEFAULT_CC = (() => {
    const cc = new Uint8Array(0x86);

    cc[7] = 0x7F;
    cc[0xA] = 0x40;
    cc[0x80] = 0x40;
    cc[0x84] = 0x40;

    return cc;
  })();

  // Offline render of one SFX id through its SoundMacro on the shared voice engine, mono ((L + R) / 2).
  // shortcut: a wait that only key-off would end (the game stops such SFX from code) is held for 2 s. ctx = { pool, sdir: Map(id -> sdir entry), samp, tables: parseMixTables(rom) }.
  function renderSfx(ctx, sfx)
  {
    const len = MIX_RATE * 10;
    const out = { L: new Float32Array(len), R: new Float32Array(len) };
    const voices = [];
    const run = (macro, note) => voices.push(renderVoice(ctx, { macro, note, vel: sfx.vel, pan: sfx.pan, keyOff: 2, tickRate: 768, maxT: 10 }, out));

    if (sfx.macro & 0x8000)
      for (const v of resolveNote(ctx.pool, sfx.macro, sfx.key, sfx.vel, sfx.pan, 0))
        run(v.macro, v.note);
    else
      run(sfx.macro, sfx.key);

    const end = Math.min(len, Math.ceil(Math.max(0, ...voices.map((v) => v.end)) * MIX_RATE) + 2048);
    const pcm = new Int16Array(end);

    for (let i = 0; i < end; i++)
      pcm[i] = Math.max(-32768, Math.min(32767, Math.round((out.L[i] + out.R[i]) / 2)));

    return { pcm, rate: MIX_RATE, voices: voices.length, pitch: voices.map((v) => v.pitch), unresolved: new Set(voices.flatMap((v) => [...v.unresolved])) };
  }

  // 16-bit WAV; stereo takes interleaved L/R samples.
  function wavBytes(pcm, rate, channels = 1)
  {
    const w = new Uint8Array(44 + pcm.length * 2);
    const dv = new DataView(w.buffer);
    const str = (o, s) => [...s].forEach((c, i) => (w[o + i] = c.charCodeAt(0)));

    str(0, 'RIFF');
    dv.setUint32(4, 36 + pcm.length * 2, true);
    str(8, 'WAVEfmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, channels, true);
    dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2 * channels, true);
    dv.setUint16(32, 2 * channels, true);
    dv.setUint16(34, 16, true);
    str(36, 'data');
    dv.setUint32(40, pcm.length * 2, true);

    for (let i = 0; i < pcm.length; i++)
      dv.setInt16(44 + i * 2, pcm[i], true);

    return w;
  }

  Object.assign(L, {
    parseVoiceTable, parseFrontText, parseVoiceLines, parseMenuVoice, parseCutsceneVoice, triggerVoiceIds, parseSpeech, decodeMort, encodeMort,
    parseSdir, decodeMusyxAdpcm, parsePool, parseSfxTable, parseSongTable, parseSongGroups, parseSong, resolveNote, parseMixTables, renderVoice,
    applyMusyxReverb, renderSong, renderSfx, wavBytes
  });
};
