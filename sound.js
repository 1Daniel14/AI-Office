'use strict';
/* ==========================================================================
   AI OFFICE v2.7 — звуковий рушій (Web Audio API)
   Усі звуки синтезуються процедурно (м'який 8-bit / cozy), без аудіофайлів:
     key     — тихе клацання клавіш (ембієнт, поки ШІ працює за столом)
     rain    — м'який шум дощу (ембієнт, коли «Дощ» або злива)
     chime   — дзвіночок завершення завдання
     coffee  — кавомашина (буркотіння й пара)
     notify  — сповіщення про подію в офісі
     ui      — легкий клік інтерфейсу
     meow    — піксельне «няв» кота (з v2.3)
     thunder — далекий м'який грім
     v2.6: pop — «чпок» меблів (поставити / підняти), fanfare — новий рівень офісу,
     horn — сигнал бусика ТЦК, steps — швидкі кроки втечі, slap — мультяшний ляпас,
     crackle — потріскування каміна (ембієнт, поки камін стоїть в офісі)
     v2.7: meow — теплий природний «мя-а-у» (sawtooth + triangle, вібрато, дві форманти, що зміщуються вниз);
     музика вінілового програвача — 3 процедурні 8-bit lo-fi мелодії (musicNext / musicStop), планувальник у tick()
   Налаштування (увімк/без звуку, гучність, ембієнт) — у localStorage «ai-office-sound».
   AudioContext створюється лише після жесту користувача (клік/клавіша) — правила автозапуску браузерів.
   ========================================================================== */
(function (root) {
  const KEY = 'ai-office-sound';
  const DEFAULTS = Object.freeze({ enabled: true, volume: 0.6, ambient: true });

  /** Чиста функція: будь-що -> коректні налаштування звуку. */
  function normalizeSettings(o) {
    const s = Object.assign({}, DEFAULTS);
    if (o && typeof o === 'object') {
      if (typeof o.enabled === 'boolean') s.enabled = o.enabled;
      if (typeof o.ambient === 'boolean') s.ambient = o.ambient;
      const v = Number(o.volume);
      if (o.volume !== null && o.volume !== '' && isFinite(v)) s.volume = Math.min(1, Math.max(0, v));
    }
    return s;
  }
  function loadSettings(storage) {
    try { return normalizeSettings(JSON.parse(storage.getItem(KEY) || 'null')); }
    catch { return normalizeSettings(null); }
  }

  function createSound(opts = {}) {
    const storage = opts.storage || root.localStorage;
    const getAC = opts.getAC || (() => root.AudioContext || root.webkitAudioContext);
    const st = loadSettings(storage);
    let ctx = null, master = null, noiseBuf = null, rain = null, keyAcc = 0, fireAcc = 0, crackles = 0;
    // v2.7: музика вінілу — індекс треку (-1 — тиша), час наступного кроку, крок, власна шина з lo-fi фільтром
    const music = { track: -1, next: 0, step: 0, bus: null, notes: 0 };

    const save = () => { try { storage.setItem(KEY, JSON.stringify(st)); } catch { /* ignore */ } };
    const level = () => (st.enabled ? st.volume : 0);
    const rnd = (a, b) => a + Math.random() * (b - a);

    /** create=true — можна створити/розбудити AudioContext (лише з обробника жесту користувача). */
    function ensure(create) {
      const AC = getAC();
      if (!AC) return null;
      if (!ctx) {
        if (!create) return null;
        try {
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = level();
          master.connect(ctx.destination);
        } catch { ctx = null; master = null; return null; }
      }
      if (create && ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch { /* ignore */ } }
      return ctx;
    }
    function applyVolume() {
      if (!master) return;
      try { master.gain.setTargetAtTime(level(), ctx.currentTime, 0.04); } catch { master.gain.value = level(); }
    }
    function noise() {
      if (noiseBuf) return noiseBuf;
      const len = Math.floor(ctx.sampleRate * 2);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { last = (last + 0.04 * (Math.random() * 2 - 1)) / 1.04; d[i] = last * 3.2; } // м'який «коричневий» шум
      return noiseBuf;
    }
    /** Огинаюча: тиша -> peak за a с -> згасання до end. */
    function envGain(c, t, a, peak, end) {
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, end);
      g.connect(master);
      return g;
    }
    function tone(c, type, freq, t, dur, peak, a = 0.01, dest = null) {
      const o = c.createOscillator(), g = dest || envGain(c, t, a, peak, t + dur);
      o.type = type; o.frequency.setValueAtTime(freq, t);
      o.connect(g); o.start(t); o.stop(t + dur + 0.05);
      return o;
    }
    function noiseHit(c, t, dur, peak, ftype, freq, q = 1) {
      const src = c.createBufferSource(), f = c.createBiquadFilter();
      src.buffer = noise(); f.type = ftype; f.frequency.value = freq; f.Q.value = q;
      src.connect(f); f.connect(envGain(c, t, 0.004, peak, t + dur));
      src.start(t, rnd(0, 1.5)); src.stop(t + dur + 0.05);
    }

    // ------------------------------------------------------------- звуки --
    const SFX = {
      // v2.7: теплий природний «мя-а-у». Джерело — sawtooth (дзвінкість голосу) + triangle (тепле тіло) з легким
      // вібрато; два формантні резонансні фільтри (~800 Гц і ~1800 Гц) плавно зміщуються вниз на переході «а → у»;
      // інтонація: ~420 Гц → підйом до ~620 Гц → спад до ~320 Гц; м'яка огинаюча з «носовим» початком «м».
      meow(c) {
        const t = c.currentTime + 0.01, dur = rnd(0.62, 0.78), end = t + dur, p = rnd(0.94, 1.08);
        const pk = t + dur * 0.32, ah = t + dur * 0.55;
        const mix = c.createGain(), out = c.createGain(), dry = c.createGain();
        mix.gain.value = 1; dry.gain.value = 0.12;
        out.gain.setValueAtTime(0.0001, t);
        out.gain.exponentialRampToValueAtTime(0.07, t + 0.04);                // «м» — тихий носовий початок
        out.gain.exponentialRampToValueAtTime(0.26, t + 0.12);                // «я-а» — розкриття
        out.gain.setValueAtTime(0.26, ah);
        out.gain.exponentialRampToValueAtTime(0.11, end - 0.12);              // «у» — темніше й тихіше
        out.gain.exponentialRampToValueAtTime(0.0001, end);
        out.connect(master);
        // форманти: F1 ~800 → 420 Гц, F2 ~1800 → 900 Гц («а» → «у»)
        for (const [f0, f1, q, g0] of [[800, 420, 5, 1], [1800, 900, 7, 0.55]]) {
          const bp = c.createBiquadFilter(), bg = c.createGain();
          bp.type = 'bandpass'; bp.Q.value = q; bg.gain.value = g0;
          bp.frequency.setValueAtTime(f0 * 0.85, t); bp.frequency.linearRampToValueAtTime(f0, t + 0.12);
          bp.frequency.setValueAtTime(f0, ah); bp.frequency.exponentialRampToValueAtTime(f1, end);
          mix.connect(bp); bp.connect(bg); bg.connect(out);
        }
        mix.connect(dry); dry.connect(out);
        // вібрато: ~5.5 Гц, глибина ~1.5 % висоти
        const lfo = c.createOscillator(), lg = c.createGain();
        lfo.type = 'sine'; lfo.frequency.value = rnd(5, 6.2); lg.gain.value = 7 * p;
        lfo.connect(lg); lfo.start(t); lfo.stop(end + 0.05);
        for (const [type, vol, det] of [['sawtooth', 0.32, 0], ['triangle', 0.9, -4]]) {
          const o = c.createOscillator(), og = c.createGain();
          o.type = type; o.detune.value = det; og.gain.value = vol;
          o.frequency.setValueAtTime(420 * p, t);
          o.frequency.linearRampToValueAtTime(620 * p, pk);                   // підйом інтонації
          o.frequency.setValueAtTime(620 * p, pk + 0.03);
          o.frequency.exponentialRampToValueAtTime(320 * p, end);             // спад на «у»
          lg.connect(o.frequency);
          o.connect(og); og.connect(mix); o.start(t); o.stop(end + 0.05);
        }
      },
      // Дзвіночок: два м'які дзвоники (мі-сі) з обертоном
      chime(c) {
        const t = c.currentTime + 0.01;
        [[1318.5, 0], [1975.5, 0.12]].forEach(([f, d]) => {
          tone(c, 'sine', f, t + d, 1.1, 0.12, 0.005);
          tone(c, 'triangle', f * 2, t + d, 0.35, 0.025, 0.005);
        });
      },
      // Кавомашина: буркотіння (фільтрований шум із «бульками») + шипіння пари
      coffee(c) {
        const t = c.currentTime + 0.01;
        for (let i = 0; i < 9; i++) noiseHit(c, t + i * 0.13 + rnd(0, 0.05), 0.12, 0.09, 'bandpass', rnd(260, 520), 6);
        for (let i = 0; i < 6; i++) tone(c, 'sine', rnd(180, 340), t + 0.1 + i * 0.18, 0.08, 0.035, 0.01);
        noiseHit(c, t + 1.25, 0.9, 0.05, 'highpass', 2600, 0.7);
      },
      // Сповіщення: коротке висхідне арпеджіо м'яким квадратом (8-bit)
      notify(c) {
        const t = c.currentTime + 0.01;
        [523.3, 659.3, 784].forEach((f, i) => {
          const o = tone(c, 'square', f, t + i * 0.09, 0.22, 0.035, 0.008);
          o.detune.value = -4;
          tone(c, 'triangle', f, t + i * 0.09, 0.3, 0.06, 0.008);
        });
      },
      // Клік інтерфейсу: крихітний дерев'яний «тук»
      ui(c) {
        const t = c.currentTime + 0.005;
        tone(c, 'triangle', 880, t, 0.05, 0.05, 0.002);
        noiseHit(c, t, 0.03, 0.03, 'highpass', 3000);
      },
      // Клавіша: короткий клац (шум у смузі + ледь чутний тон)
      key(c) {
        const t = c.currentTime + rnd(0, 0.03);
        noiseHit(c, t, 0.035, rnd(0.025, 0.05), 'bandpass', rnd(2200, 3600), 2.5);
        if (Math.random() < 0.3) tone(c, 'square', rnd(140, 190), t, 0.02, 0.006, 0.002);
      },
      // Далекий м'який грім: низький шум, що наростає й довго згасає
      thunder(c) {
        const t = c.currentTime + rnd(0.3, 1.2);
        const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
        src.buffer = noise(); f.type = 'lowpass'; f.frequency.value = 140;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.32, t + 0.35);
        g.gain.exponentialRampToValueAtTime(0.12, t + 1.2); g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
        src.connect(f); f.connect(g); g.connect(master); src.loop = true;
        src.start(t); src.stop(t + 3.3);
      },
      // v2.6: «чпок» — короткий дерев'яний тон, що падає вниз, + клацання
      pop(c) {
        const t = c.currentTime + 0.005, o = c.createOscillator(), g = envGain(c, t, 0.004, 0.16, t + 0.16);
        o.type = 'sine'; o.frequency.setValueAtTime(rnd(620, 700), t); o.frequency.exponentialRampToValueAtTime(190, t + 0.12);
        o.connect(g); o.start(t); o.stop(t + 0.2);
        noiseHit(c, t, 0.025, 0.05, 'highpass', 2400);
      },
      // Фанфара нового рівня: висхідне арпеджіо (до-мі-соль-до) і теплий акорд
      fanfare(c) {
        const t = c.currentTime + 0.02;
        [523.3, 659.3, 784, 1046.5].forEach((f, i) => {
          tone(c, 'square', f, t + i * 0.11, 0.16, 0.03, 0.006);
          tone(c, 'triangle', f, t + i * 0.11, 0.22, 0.07, 0.006);
        });
        for (const f of [523.3, 659.3, 784, 1046.5]) tone(c, 'triangle', f, t + 0.48, 0.9, 0.045, 0.02);
        tone(c, 'sine', 1568, t + 0.5, 0.7, 0.03, 0.01);
      },
      // Сигнал бусика: «біп-біп» двома квадратними тонами через фільтр
      horn(c) {
        const t = c.currentTime + 0.01, lp = c.createBiquadFilter();
        lp.type = 'lowpass'; lp.frequency.value = 1400; lp.connect(master);
        for (const d of [0, 0.26]) {
          const g = c.createGain();
          g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.09, t + d + 0.02);
          g.gain.setValueAtTime(0.09, t + d + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.2);
          g.connect(lp);
          for (const f of [392, 494]) { const o = c.createOscillator(); o.type = 'square'; o.frequency.value = f; o.connect(g); o.start(t + d); o.stop(t + d + 0.22); }
        }
      },
      // Швидкі кроки втечі: чотири м'які глухі «туп»
      steps(c) {
        const t = c.currentTime + 0.005;
        for (let i = 0; i < 4; i++) noiseHit(c, t + i * 0.09 + rnd(0, 0.015), 0.05, 0.07, 'lowpass', rnd(300, 420), 1.4);
      },
      // Мультяшний ляпас: різкий шумовий «ляп» + низький «бум» і пружний «бойнь»
      slap(c) {
        const t = c.currentTime + 0.005;
        noiseHit(c, t, 0.09, 0.22, 'bandpass', rnd(2200, 2900), 0.9);
        const o = c.createOscillator(), g = envGain(c, t, 0.003, 0.12, t + 0.14);
        o.type = 'sine'; o.frequency.setValueAtTime(180, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.12);
        o.connect(g); o.start(t); o.stop(t + 0.16);
        const b = c.createOscillator(), bg = envGain(c, t + 0.08, 0.01, 0.035, t + 0.4);
        b.type = 'triangle'; b.frequency.setValueAtTime(420, t + 0.08); b.frequency.linearRampToValueAtTime(260, t + 0.4);
        b.connect(bg); b.start(t + 0.08); b.stop(t + 0.42);
      },
      // Потріскування каміна: крихітний сухий «трісь»
      crackle(c) {
        const t = c.currentTime + rnd(0, 0.04);
        noiseHit(c, t, rnd(0.012, 0.03), rnd(0.03, 0.07), 'highpass', rnd(1400, 3200), 0.8);
        if (Math.random() < 0.25) noiseHit(c, t + 0.02, 0.06, 0.02, 'lowpass', 500, 0.7);
      },
    };

    // ------------------------------------------- v2.7: музика вінілу (lo-fi) --
    // Кожен трек: темп, акорди (MIDI) по тактах, мелодія по восьмих (null — пауза). Синтез: м'який пад (triangle),
    // бас (sine), мелодія (square + triangle), шумові хет / малий барабан, «бочка», тихий тріск платівки; усе через
    // lowpass ~1.9 кГц (тепле lo-fi звучання). Планувальник із запасом 0.3 с — у tick(), без setInterval.
    const midi = n => 440 * Math.pow(2, (n - 69) / 12);
    const TRACKS = [
      { name: 'Ранкова кава', bpm: 78, chords: [[57, 60, 64, 67], [53, 57, 60, 64], [48, 52, 55, 59], [55, 59, 62, 65]],
        mel: [76, null, 74, 72, null, 69, 72, null, 74, null, 72, 69, 67, null, 69, null, 72, null, 76, 74, null, 72, 74, null, 76, null, 79, 76, 74, null, 72, null] },
      { name: 'Нічний дощ', bpm: 66, chords: [[50, 53, 57, 60], [46, 50, 53, 57], [43, 46, 50, 53], [45, 49, 52, 55]],
        mel: [69, null, null, 72, 70, null, 69, null, 65, null, 67, null, 69, null, null, null, 72, null, 74, 72, null, 70, 69, null, 67, null, 65, null, 62, null, null, null] },
      { name: 'Пікселі в парку', bpm: 92, chords: [[48, 52, 55, 60], [45, 48, 52, 57], [41, 45, 48, 53], [43, 47, 50, 55]],
        mel: [72, 74, 76, null, 79, null, 76, 74, 72, null, 74, 76, 74, null, 72, null, 69, 72, 74, null, 76, null, 74, 72, 74, null, 72, 69, 67, null, null, null] },
    ];
    function musicBus(c) {
      if (music.bus) return music.bus;
      const lp = c.createBiquadFilter(), g = c.createGain();
      lp.type = 'lowpass'; lp.frequency.value = 1900; lp.Q.value = 0.6; g.gain.value = 0.9;
      g.connect(lp); lp.connect(master);
      music.bus = g;
      return g;
    }
    function mnote(c, type, f, t, dur, peak, a = 0.01) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(musicBus(c)); o.start(t); o.stop(t + dur + 0.05);
      music.notes++;
    }
    function mnoise(c, t, dur, peak, ftype, freq) {
      const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      src.buffer = noise(); f.type = ftype; f.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(musicBus(c)); src.start(t, rnd(0, 1.5)); src.stop(t + dur + 0.05);
    }
    /** Запланувати ноти на ~0.3 с уперед (кожен кадр). Повертає кількість запланованих кроків. */
    function musicSchedule() {
      if (music.track < 0 || !ctx || ctx.state !== 'running' || !st.enabled) return 0;
      const c = ctx, tr = TRACKS[music.track], e8 = 60 / tr.bpm / 2;
      if (music.next < c.currentTime) music.next = c.currentTime + 0.05;
      let n = 0;
      while (music.next < c.currentTime + 0.3 && n < 16) {
        const s = music.step, ch = tr.chords[Math.floor(s / 8) % tr.chords.length];
        const t = music.next + (s % 2 ? e8 * 0.14 : 0);                          // свінг
        if (s % 8 === 0) for (const k of ch) mnote(c, 'triangle', midi(k), t, e8 * 7.6, 0.022, 0.09);
        if (s % 4 === 0) mnote(c, 'sine', midi(ch[0] - 12), t, e8 * 3.2, 0.09, 0.02);
        const m = tr.mel[s % tr.mel.length];
        if (m != null) { mnote(c, 'square', midi(m), t, e8 * 0.95, 0.014, 0.006); mnote(c, 'triangle', midi(m), t, e8 * 1.3, 0.03, 0.006); }
        if (s % 8 === 0 || s % 8 === 5) {                                         // «бочка»
          const o = c.createOscillator(), g = c.createGain();
          o.type = 'sine'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.12);
          g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
          o.connect(g); g.connect(musicBus(c)); o.start(t); o.stop(t + 0.2);
        }
        if (s % 8 === 4) mnoise(c, t, 0.14, 0.035, 'bandpass', 1700);           // малий
        if (s % 2 === 1) mnoise(c, t, 0.03, 0.012, 'highpass', 6500);           // хет
        if (Math.random() < 0.25) mnoise(c, t + rnd(0, e8), 0.012, 0.01, 'highpass', 3000);   // тріск платівки
        music.next += e8; music.step++; n++;
      }
      return n;
    }
    function musicStop() {
      if (music.bus) { try { music.bus.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08); } catch { /* ignore */ } music.bus = null; }
      music.track = -1;
      return -1;
    }
    /** Вініл: тиша → трек 1 → 2 → 3 → тиша. gesture — з обробника кліку (можна створити AudioContext). */
    function musicNext(o = {}) {
      const cur = music.track;
      musicStop();
      if (cur >= TRACKS.length - 1 || !st.enabled) return -1;
      const c = ensure(!!o.gesture);
      if (!c) return -1;
      music.track = cur + 1; music.step = 0; music.next = c.currentTime + 0.08;
      musicSchedule();
      return music.track;
    }

    /** Відтворити звук. gesture=true — виклик із обробника кліку (можна створити AudioContext). */
    function play(name, o = {}) {
      const fn = SFX[name];
      if (!fn || !st.enabled || st.volume <= 0) return false;
      const c = ensure(!!o.gesture);
      if (!c || c.state === 'suspended') return false;
      try { fn(c); return true; } catch { return false; }
    }

    // ------------------------------------------------------ ембієнт: дощ --
    function setRain(intensity) {
      const want = st.enabled && st.ambient && intensity > 0 ? intensity : 0;
      if (!want) {
        if (rain) {
          try { rain.g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.4); rain.src.stop(ctx.currentTime + 2); } catch { /* ignore */ }
          rain = null;
        }
        return false;
      }
      const c = ensure(false);
      if (!c || c.state === 'suspended') return false;
      const target = 0.05 + 0.05 * Math.min(2, want);
      if (!rain) {
        try {
          const src = c.createBufferSource(), lp = c.createBiquadFilter(), hp = c.createBiquadFilter(), g = c.createGain();
          src.buffer = noise(); src.loop = true;
          lp.type = 'lowpass'; lp.frequency.value = 1600; hp.type = 'highpass'; hp.frequency.value = 180;
          g.gain.setValueAtTime(0.0001, c.currentTime);
          src.connect(hp); hp.connect(lp); lp.connect(g); g.connect(master); src.start();
          rain = { src, g, lp, level: 0 };
        } catch { rain = null; return false; }
      }
      if (Math.abs(rain.level - target) > 0.001) {
        rain.level = target;
        try {
          rain.g.gain.setTargetAtTime(target, c.currentTime, 0.8);
          rain.lp.frequency.setTargetAtTime(want > 1 ? 2400 : 1600, c.currentTime, 0.8);
        } catch { /* ignore */ }
      }
      return true;
    }

    /** Кожен кадр: typing — скільки персонажів друкує за столом, rain — 0 / 1 (дощ) / 2 (злива),
     *  fire — скільки камінів стоїть в офісі (v2.6: тихе потріскування).
     *  Повертає кількість запланованих клацань клавіш (для тестів). */
    function tick(dt, state = {}) {
      setRain(state.rain || 0);
      musicSchedule();   // v2.7: вініл
      const fires = Math.min(2, state.fire || 0);
      if (fires && st.enabled && st.ambient && ctx && ctx.state === 'running') {
        fireAcc += dt * 2.6 * fires * rnd(0.3, 1.7);
        while (fireAcc >= 1) { fireAcc -= 1; if (play('crackle')) crackles++; }
      } else fireAcc = 0;
      const n = Math.min(3, state.typing || 0);
      if (!n || !st.enabled || !st.ambient || !ctx || ctx.state !== 'running') { keyAcc = 0; return 0; }
      keyAcc += dt * (3.5 + 2.5 * n) * rnd(0.4, 1.6);   // нерівномірний ритм друку
      let clicks = 0;
      while (keyAcc >= 1 && clicks < 4) { keyAcc -= 1; if (play('key')) clicks++; }
      return clicks;
    }

    return {
      get settings() { return Object.assign({}, st); },
      play, tick,
      unlock() { return !!ensure(true); },
      get ready() { return !!ctx && ctx.state === 'running'; },
      get rainOn() { return !!rain; },
      get crackles() { return crackles; },
      setEnabled(v) { st.enabled = !!v; applyVolume(); if (!st.enabled) { setRain(0); musicStop(); } save(); return st.enabled; },
      // v2.7: вініловий програвач
      musicNext, musicStop,
      get musicTrack() { return music.track; },
      get musicNotes() { return music.notes; },
      tracks: TRACKS.map(t => t.name),
      setVolume(v) { st.volume = normalizeSettings({ volume: v }).volume; applyVolume(); save(); return st.volume; },
      setAmbient(v) { st.ambient = !!v; if (!st.ambient) setRain(0); save(); return st.ambient; },
    };
  }

  const api = { KEY, DEFAULTS, normalizeSettings, loadSettings, createSound };
  root.AIOfficeSound = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
