/* Процедурный звук: шаги по пшенице, ветер, дождь, гром, сверчки и оригинальная генеративная эмбиент-музыка.
   Плюс поддержка собственного плейлиста (файлы пользователя / список в js/music-config.js). */
(function (global) {
  'use strict';
  const W = global.Wheat = global.Wheat || {};

  const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const rnd = (a, b) => a + Math.random() * (b - a);

  // Оригинальная спокойная тема (не является копией чьих-либо композиций).
  const CHORDS = [
    { bass: 38, pad: [50, 57, 61, 64, 66], mel: [69, null, 78, 76, 74, null, 69, 66] },
    { bass: 35, pad: [47, 54, 57, 61, 62], mel: [71, null, 74, 78, 76, null, 73, 69] },
    { bass: 43, pad: [43, 50, 54, 57, 59], mel: [71, 74, null, 78, 79, null, 74, 71] },
    { bass: 33, pad: [45, 52, 54, 59, 61], mel: [76, null, 73, 71, 64, null, 69, null] },
    { bass: 40, pad: [52, 59, 62, 66, 67], mel: [67, 71, 74, null, 78, 76, null, 71] },
    { bass: 33, pad: [45, 52, 55, 59, 62], mel: [69, null, 76, 74, 73, 71, 64, null] }
  ];
  const MEL_TIMES = [0.4, 1.5, 2.45, 3.35, 4.25, 5.3, 6.2, 7.05];
  const CHORD_LEN = 8.0;
  // Настроения встроенной темы: переключаются клавишей M, если внешний плейлист не загружен.
  const MOODS = [
    { name: 'Золотой ветер', tr: 0, bright: 0 },
    { name: 'Тихий вечер', tr: -3, bright: -140 },
    { name: 'Высокое небо', tr: 2, bright: 180 }
  ];

  function AudioEngine() {
    this.ctx = null; this.started = false; this.mode = 'menu';
    this.vol = { master: 0.9, sfx: 0.9, ambience: 0.8, music: 0.62 };
    this.wx = { wind: 0.3, rain: 0, storm: 0, night: 0, gust: 0.3 };
    this.nodes = {};
    this.noiseBuf = null;
    this.genTimer = null; this.genNext = 0; this.chordIdx = 0; this.mood = 0;
    // Плейлист: при includeGen встроенная генеративная тема первой (слот 0), следом файлы (externalTracks).
    this.externalTracks = []; this.externalIdx = 0; this.externalOn = false;
    this.includeGen = false; this.externalStarted = false;
    this.audioEl = null; this.mediaSrc = null;
    this.onTrack = null;
    this.stepSnow = 0; this.stepWheat = 0; // счётчики шагов (для проверки звука в отладке)
    this.snowBufs = []; this.snowLast = -1; this.snowAsked = false; // записи шагов по снегу
  }

  AudioEngine.prototype.start = function () {
    if (this.started) return true;
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return false;
    try { this.ctx = new AC(); } catch (e) { return false; }
    const ctx = this.ctx;
    this.started = true;

    this.master = ctx.createGain(); this.master.gain.value = this._masterTarget(); this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain(); this.sfxBus.gain.value = this.vol.sfx; this.sfxBus.connect(this.master);
    this.ambBus = ctx.createGain(); this.ambBus.gain.value = this.vol.ambience; this.ambBus.connect(this.master);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = this.vol.music * 0.9; this.musicBus.connect(this.master);

    // Буфер шума (стерео, 2 секунды).
    const len = Math.floor(ctx.sampleRate * 2);
    this.noiseBuf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = this.noiseBuf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    this._makeCrunchBufs();
    this._loadSnowSteps();
    this._initWhistle();

    this._initAmbience();
    this._initMusic();
    this._applyWeather(true);
    this._applyMode(true);
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return true;
  };

  AudioEngine.prototype.unlock = function () {
    if (!this.started) this.start();
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  };

  AudioEngine.prototype._masterTarget = function () {
    if (/[?&]mute\b/.test(global.location.search)) return 0; // беззвучный прогон для отладки: index.html?mute=1
    return this.vol.master * (this.mode === 'play' ? 1.0 : 0.16);
  };

  AudioEngine.prototype.setMode = function (mode) {
    this.mode = mode;
    if (this.ctx) this._applyMode(false);
  };

  AudioEngine.prototype._applyMode = function (instant) {
    const ctx = this.ctx, t = ctx.currentTime, g = this.master.gain, target = this._masterTarget();
    if (instant) { g.cancelScheduledValues(t); g.setValueAtTime(target, t); }
    else { g.cancelScheduledValues(t); g.setTargetAtTime(target, t, modeTime(this.mode)); }
  };

  function modeTime(mode) { return mode === 'play' ? 0.75 : 0.45; }

  AudioEngine.prototype.setVolumes = function (v) {
    Object.assign(this.vol, v);
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this._masterTarget(), t, 0.15);
    this.sfxBus.gain.setTargetAtTime(this.vol.sfx, t, 0.1);
    this.ambBus.gain.setTargetAtTime(this.vol.ambience, t, 0.15);
    this.musicBus.gain.setTargetAtTime(this.vol.music * 0.9, t, 0.15);
  };

  // ---------- Фоновая атмосфера ----------
  AudioEngine.prototype._loopNoise = function (filterType, freq, q, gain) {
    const ctx = this.ctx, src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = filterType; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f); f.connect(g); g.connect(this.ambBus);
    src.start(0, Math.random() * 1.5);
    return { src, f, g };
  };

  AudioEngine.prototype._initAmbience = function () {
    const ctx = this.ctx, N = this.nodes;
    N.wind = this._loopNoise('bandpass', 380, 0.65, 0.08);
    N.windHi = this._loopNoise('highpass', 1600, 0.4, 0.0);
    N.rain = this._loopNoise('bandpass', 2600, 0.35, 0.0);
    N.rainLow = this._loopNoise('lowpass', 520, 0.5, 0.0);
    N.rumble = this._loopNoise('lowpass', 85, 0.6, 0.0);
    N.night = this._loopNoise('bandpass', 4300, 7.5, 0.0);
    // Метель: низкий гул шквала и свистящий вой в проводах/ушах (узкий резонансный bandpass).
    N.gale = this._loopNoise('lowpass', 230, 0.7, 0.0);
    N.howl = this._loopNoise('bandpass', 540, 2.4, 0.0);

    // Пульсация «сверчков»: медленная синусоида модулирует громкость ночного слоя.
    const lfo = ctx.createOscillator(); lfo.frequency.value = 13.0;
    const lg = ctx.createGain(); lg.gain.value = 0.008;
    lfo.connect(lg); lg.connect(N.night.g.gain); lfo.start();
    N.cricketLfo = lfo; N.cricketDepth = lg;

    // Ветер: два медленных LFO для порывов.
    N.windLfo = ctx.createOscillator(); N.windLfo.frequency.value = 0.13;
    N.windLfoG = ctx.createGain(); N.windLfoG.gain.value = 0.018;
    N.windLfo.connect(N.windLfoG); N.windLfoG.connect(N.wind.g.gain); N.windLfo.start();
    N.windLfo2 = ctx.createOscillator(); N.windLfo2.frequency.value = 0.31;
    N.windLfo2G = ctx.createGain(); N.windLfo2G.gain.value = 160;
    N.windLfo2.connect(N.windLfo2G); N.windLfo2G.connect(N.wind.f.frequency); N.windLfo2.start();

    // Вой метели: частота резонанса «гуляет» (завывания), а громкость порывисто дышит.
    N.howlLfo = ctx.createOscillator(); N.howlLfo.frequency.value = 0.23;
    N.howlLfoG = ctx.createGain(); N.howlLfoG.gain.value = 150;
    N.howlLfo.connect(N.howlLfoG); N.howlLfoG.connect(N.howl.f.frequency); N.howlLfo.start();
    N.galeLfo = ctx.createOscillator(); N.galeLfo.frequency.value = 0.37;
    N.galeLfoG = ctx.createGain(); N.galeLfoG.gain.value = 0.045;
    N.galeLfo.connect(N.galeLfoG); N.galeLfoG.connect(N.howl.g.gain); N.galeLfo.start();
  };

  AudioEngine.prototype.setWeather = function (w) {
    Object.assign(this.wx, w);
    if (!this.ctx) return;
    this._applyWeather(false);
  };

  AudioEngine.prototype._applyWeather = function (instant) {
    const ctx = this.ctx, N = this.nodes, t = ctx.currentTime, w = this.wx, k = instant ? 0.001 : 0.5;
    const set = (param, v) => { param.cancelScheduledValues(t); param.setTargetAtTime(v, t, k); };
    const wind = clamp(w.wind || 0, 0, 1.7);
    const bz = clamp(w.blizzard || 0, 0, 1); // 0..1 — сила метели (гул, вой, свист)
    set(N.wind.g.gain, 0.025 + wind * 0.12 + bz * 0.06);
    set(N.wind.f.frequency, 240 + wind * 340 + bz * 140);
    set(N.wind.f.Q, 0.55 + wind * 0.5);
    set(N.windHi.g.gain, wind * (0.012 + (w.gust || 0) * 0.03) + bz * 0.075);
    set(N.gale.g.gain, bz * 0.34);
    set(N.gale.f.frequency, 190 + bz * 90);
    set(N.howl.g.gain, bz * 0.19);
    set(N.howl.f.frequency, 470 + bz * 300);
    set(N.howl.f.Q, 1.8 + bz * 4.2);
    set(N.rain.g.gain, (w.rain || 0) * 0.26);
    set(N.rainLow.g.gain, (w.rain || 0) * 0.10);
    set(N.rumble.g.gain, (w.storm || 0) * 0.18);
    set(N.night.g.gain, (w.night || 0) * 0.024 * (1 - clamp((w.rain || 0) * 1.1, 0, 0.92)));
  };

  // ---------- Шаги ----------
  AudioEngine.prototype._burst = function (o) {
    const ctx = this.ctx, t = (o.when || ctx.currentTime) + (o.delay || 0);
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = false;
    const f = ctx.createBiquadFilter(); f.type = o.type; f.frequency.value = o.freq; f.Q.value = o.q == null ? 0.8 : o.q;
    if (o.freqEnd) { f.frequency.setValueAtTime(o.freq, t); f.frequency.exponentialRampToValueAtTime(o.freqEnd, t + o.dur); }
    const g = ctx.createGain();
    const peak = Math.max(0.0002, o.gain);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + (o.attack || 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    let last = f;
    if (o.highpass) { const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = o.highpass; f.connect(hp); last = hp; }
    last.connect(g);
    let out = g;
    if (ctx.createStereoPanner) { const pan = ctx.createStereoPanner(); pan.pan.value = o.pan || 0; g.connect(pan); out = pan; }
    out.connect(o.dest || this.sfxBus);
    src.connect(f);
    src.start(t, Math.random() * 1.6, o.dur + 0.05);
    src.stop(t + o.dur + 0.08);
  };

  // Сухой хруст стерни (как в референсной записи шагов): плотная россыпь коротких шумовых «крупинок»,
  // густеющих в начале шага и затухающих за ~0.25 с. Три варианта, чтобы шаги не повторялись.
  AudioEngine.prototype._makeCrunchBufs = function () {
    const ctx = this.ctx, rate = ctx.sampleRate, len = Math.floor(rate * 0.30);
    this.crunchBufs = [];
    for (let v = 0; v < 3; v++) {
      const buf = ctx.createBuffer(1, len, rate), d = buf.getChannelData(0);
      const grains = 110 + Math.floor(Math.random() * 50);
      for (let g = 0; g < grains; g++) {
        const t0 = Math.pow(Math.random(), 1.5) * 0.24;
        const dur = 0.0015 + Math.random() * 0.006;
        const amp = (0.35 + Math.random() * 0.65) * Math.exp(-t0 * 7.5);
        const s0 = Math.floor(t0 * rate), n = Math.max(2, Math.floor(dur * rate));
        for (let i = 0; i < n && s0 + i < len; i++) d[s0 + i] += (Math.random() * 2 - 1) * amp * Math.sin(Math.PI * i / n);
      }
      let pk = 0;
      for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(d[i]));
      if (pk > 0) for (let i = 0; i < len; i++) d[i] /= pk;
      this.crunchBufs.push(buf);
    }
  };

  AudioEngine.prototype._crunch = function (o) {
    const ctx = this.ctx, t = (o.when || ctx.currentTime) + (o.delay || 0);
    const src = ctx.createBufferSource();
    src.buffer = this.crunchBufs[Math.floor(Math.random() * this.crunchBufs.length)];
    src.playbackRate.value = o.rate || 1;
    const f = ctx.createBiquadFilter(); f.type = o.type || 'bandpass'; f.frequency.value = o.freq; f.Q.value = o.q == null ? 0.8 : o.q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0002, o.gain), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (o.dur || 0.28));
    let last = f;
    if (o.highpass) { const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = o.highpass; f.connect(hp); last = hp; }
    last.connect(g);
    let out = g;
    if (ctx.createStereoPanner) { const pan = ctx.createStereoPanner(); pan.pan.value = o.pan || 0; g.connect(pan); out = pan; }
    out.connect(o.dest || this.sfxBus);
    src.connect(f);
    src.start(t, 0);
    src.stop(t + (o.dur || 0.28) + 0.05);
  };

  // Записи шагов по снегу (assets/snow/step-01..12.wav): 12 живых шагов из референса, по одному на шаг.
  AudioEngine.prototype._loadSnowSteps = function () {
    if (this.snowAsked || !global.fetch) return;
    this.snowAsked = true;
    const ctx = this.ctx, total = 12;
    for (let i = 1; i <= total; i++) {
      const name = 'assets/snow/step-' + String(i).padStart(2, '0') + '.wav';
      global.fetch(name).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('http ' + r.status))))
        .then((ab) => new Promise((res, rej) => ctx.decodeAudioData(ab, res, rej)))
        .then((buf) => { this.snowBufs.push(buf); })
        .catch(() => {}); // не загрузилось — останется синтез-заглушка
    }
  };

  // Шаг по снегу: записи референса (случайный из 12, чуть разная высота и громкость);
  // пока они не загрузились — синтез: удар подошвы, хруст и короткий высокий скрип.
  AudioEngine.prototype._snowStep = function (vol, pan, speed) {
    const ctx = this.ctx, bufs = this.snowBufs;
    if (bufs.length) {
      let k = Math.floor(Math.random() * bufs.length);
      if (k === this.snowLast) k = (k + 1) % bufs.length;
      this.snowLast = k;
      const src = ctx.createBufferSource(); src.buffer = bufs[k];
      src.playbackRate.value = (0.94 + Math.random() * 0.12) * (0.93 + speed * 0.12);
      const g = ctx.createGain(); g.gain.value = 0.36 * vol * (0.86 + Math.random() * 0.20); // потише: хруст снега под ногами, а не над ухом
      src.connect(g);
      if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(this.sfxBus); }
      else g.connect(this.sfxBus);
      src.start();
      return;
    }
    this._burst({ type: 'lowpass', freq: 90 + speed * 35, q: 0.6, gain: 0.13 * vol, dur: 0.09, attack: 0.004, pan: pan * 0.5 });
    this._crunch({ freq: rnd(900, 1450), q: 0.6, gain: 0.36 * vol, dur: rnd(0.14, 0.20), rate: rnd(1.05, 1.25), pan });
    this._crunch({ freq: rnd(1500, 2300), q: 0.9, gain: 0.25 * vol, dur: rnd(0.10, 0.16), rate: rnd(1.1, 1.35), delay: rnd(0.02, 0.05), pan: -pan });
    this._burst({ type: 'bandpass', freq: rnd(2500, 3300), freqEnd: rnd(1700, 2300), q: 2.4, gain: 0.17 * vol, dur: rnd(0.09, 0.15), attack: 0.012, delay: rnd(0.01, 0.04), pan: pan * 0.8 });
    this._burst({ type: 'highpass', freq: 2800, q: 0.5, gain: 0.055 * vol, dur: 0.13, attack: 0.012, delay: 0.05, pan: -pan * 0.5 });
  };

  AudioEngine.prototype.footstep = function (opts) {
    const o = opts || {}, snow = clamp(o.snow || 0, 0, 1);
    if (snow > 0.5) this.stepSnow++; else this.stepWheat++;
    if (!this.ctx || this.ctx.state !== 'running') return;
    const speed = clamp(o.speed == null ? 0.5 : o.speed, 0, 1), wet = clamp(o.wet || 0, 0, 1);
    const vol = (o.vol == null ? 1 : o.vol) * (0.82 + speed * 0.25), side = o.side || 0;
    const pan = side * 0.16;
    if (snow > 0.5) { this._snowStep(vol, pan, speed); return; }
    // Мягкий низкий удар подошвы — в референсе он тихий, главное — хруст.
    this._burst({ type: 'lowpass', freq: 110 + speed * 30, q: 0.6, gain: 0.14 * vol, dur: 0.11, attack: 0.005, pan: pan * 0.5 });
    // Основной сухой хруст: середина ~500–1000 Гц.
    this._crunch({ freq: rnd(520, 900) - wet * 120, q: 0.75, gain: 0.50 * vol * (1 - wet * 0.25), dur: rnd(0.20, 0.28), rate: rnd(0.9, 1.12), pan });
    // Вторая «порция» хруста чуть позже и с другой стороны — как от двух половин подошвы.
    this._crunch({ freq: rnd(700, 1250) - wet * 200, q: 0.9, gain: 0.30 * vol * (1 - wet * 0.3), dur: rnd(0.16, 0.24), rate: rnd(1.0, 1.25), delay: rnd(0.035, 0.075), pan: -pan });
    // Сухие высокие щелчки ломающихся стеблей.
    this._crunch({ freq: rnd(3200, 4800), q: 0.6, gain: 0.22 * vol * (1 - wet * 0.45), dur: rnd(0.12, 0.19), rate: rnd(1.0, 1.35), delay: rnd(0.01, 0.04), pan: pan * 0.7 });
    if (wet > 0.05) this._burst({ type: 'lowpass', freq: 520, q: 0.7, gain: 0.14 * vol * wet, dur: 0.16, attack: 0.01, delay: 0.015, pan });
  };

  // Чужие шаги в пшенице — кто-то бегом несётся прямо к игроку со спины: частые тяжёлые шаги
  // (~4–5 шагов в секунду, серия 4–5.5 с), звук всё громче и ближе, к концу — прямо за спиной, по центру.
  // side — слегка с какой стороны заходит (-1 слева .. +1 справа), behind — 0 сбоку .. 1 позади (глуше вдали).
  AudioEngine.prototype.phantomWalk = function (side, behind) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const b = clamp(behind == null ? 1 : behind, 0, 1);
    const dir = side < 0 ? -1 : 1;
    const n = 16 + Math.floor(Math.random() * 5);
    const t0 = this.ctx.currentTime + 0.15;
    const baseVol = (1.22 - 0.12 * b) * rnd(0.95, 1.08); // очень громко: бегун настигает вплотную
    const ss = (a, c, x) => { const k = clamp((x - a) / (c - a), 0, 1); return k * k * (3 - 2 * k); };
    let t = t0;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1); // 0 — далеко позади, 1 — настиг вплотную за спиной
      // Приближение без обгона: громкость и яркость растут всю серию и достигают максимума на последнем шаге.
      const env = Math.pow(ss(0.02, 0.9, u), 1.15) * (1 - 0.3 * ss(0.93, 1, u));
      const close = ss(0, 0.9, u);
      const w = baseVol * env * rnd(0.93, 1.06);
      const lp = (1 - 0.4 * b) + 0.42 * close; // 0.6 вдали .. 1.02 вплотную
      // Сначала чуть сбоку, затем панорама сходится ровно за спину (в центр), с перебором ног.
      const p = clamp(dir * 0.24 * (1 - ss(0, 0.85, u)) + (i % 2 ? -0.07 : 0.07), -1, 1);
      this._burst({ type: 'lowpass', freq: rnd(92, 122) * (0.8 + 0.2 * close), q: 0.6, gain: 0.24 * w, dur: 0.10, attack: 0.005, pan: p * 0.5, when: t });
      this._crunch({ freq: rnd(480, 820) * lp, q: 0.8, gain: 0.46 * w, dur: rnd(0.17, 0.23), rate: rnd(1.0, 1.2), pan: p, when: t });
      this._crunch({ freq: rnd(650, 1050) * lp, q: 1.0, gain: 0.26 * w, dur: rnd(0.14, 0.20), rate: rnd(1.08, 1.3), delay: rnd(0.03, 0.06), pan: p * 0.8, when: t });
      this._crunch({ freq: rnd(2900, 4400) * lp, q: 0.6, gain: 0.19 * w, dur: rnd(0.10, 0.15), rate: rnd(1.1, 1.35), delay: rnd(0.008, 0.03), pan: p, when: t });
      // Далёкое эхо шага: тише, глуше и с задержкой — звук «не в голове», а где-то в поле.
      this._crunch({ freq: rnd(380, 600) * lp, q: 0.7, gain: 0.11 * w, dur: rnd(0.22, 0.30), rate: rnd(0.74, 0.88), delay: rnd(0.09, 0.13), pan: -p * 0.3, when: t });
      // Догоняет — всё чаще частит.
      t += rnd(0.245, 0.285) * (1.06 - 0.2 * close) * rnd(0.95, 1.05);
    }
  };

  AudioEngine.prototype.thunder = function (power, delay) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const p = clamp(power == null ? 0.8 : power, 0.2, 1.2), d = Math.max(0, delay || 0);
    const pan = rnd(-0.55, 0.55);
    this._burst({ type: 'lowpass', freq: rnd(130, 190), freqEnd: 42, q: 0.5, gain: 0.62 * p, dur: rnd(2.8, 4.2), attack: 0.07, delay: d, pan, dest: this.ambBus });
    this._burst({ type: 'lowpass', freq: 380, freqEnd: 70, q: 0.7, gain: 0.24 * p, dur: 0.8, attack: 0.03, delay: d + 0.02, pan: -pan * 0.6, dest: this.ambBus });
    this._burst({ type: 'lowpass', freq: 95, freqEnd: 38, q: 0.5, gain: 0.45 * p, dur: rnd(2.2, 3.4), attack: 0.15, delay: d + rnd(0.28, 0.55), pan, dest: this.ambBus });
  };

  // ---------- Свист (assets/whistle.mp3, «Женский свист» с directory.audio, Creative Commons) ----------
  AudioEngine.prototype._initWhistle = function () {
    try {
      const ctx = this.ctx, a = new Audio('assets/whistle.mp3'); a.preload = 'auto';
      const src = ctx.createMediaElementSource(a);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200; lp.Q.value = 0.4;
      const g = ctx.createGain(); g.gain.value = 0.09;
      src.connect(lp); lp.connect(g);
      if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); g.connect(p); p.connect(this.sfxBus); this.whistlePan = p; }
      else g.connect(this.sfxBus);
      this.whistleEl = a; this.whistleGain = g;
    } catch (e) { this.whistleEl = null; }
  };

  AudioEngine.prototype.whistle = function (pan) {
    const a = this.whistleEl;
    if (!a || !this.ctx) return;
    // Панорама: резко в сторону силуэта, но не в самый край (иначе в наушниках «дёргает»).
    if (this.whistlePan) this.whistlePan.pan.value = clamp((pan || 0) * 0.85, -0.9, 0.9);
    // Тихий, словно из глубины поля; в дождь, снег и грозу тонет в шуме.
    this.whistleGain.gain.value = 0.09 * (1 - clamp((this.wx.rain || 0) * 0.5 + (this.wx.snow || 0) * 0.3, 0, 0.55));
    try { a.currentTime = 0; const p = a.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* noop */ }
  };

  // ---------- Музыка ----------
  AudioEngine.prototype._makeImpulse = function (seconds, decay) {
    const ctx = this.ctx, rate = ctx.sampleRate, len = Math.floor(rate * seconds), buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch); let last = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len, env = Math.pow(1 - t, decay) * (i < rate * 0.012 ? i / (rate * 0.012) : 1);
        const w = Math.random() * 2 - 1; last = last * 0.35 + w * 0.65;
        d[i] = last * env;
      }
    }
    return buf;
  };

  AudioEngine.prototype._initMusic = function () {
    const ctx = this.ctx, N = this.nodes;
    N.genOut = ctx.createGain(); N.genOut.gain.value = 1.0; N.genOut.connect(this.musicBus);
    const conv = ctx.createConvolver(); conv.buffer = this._makeImpulse(3.6, 2.6);
    N.reverbSend = ctx.createGain(); N.reverbSend.gain.value = 1.0;
    N.reverbReturn = ctx.createGain(); N.reverbReturn.gain.value = 0.62;
    N.reverbSend.connect(conv); conv.connect(N.reverbReturn); N.reverbReturn.connect(N.genOut);
    N.conv = conv;
    this.genNext = ctx.currentTime + 0.2; this.chordIdx = 0;
    this._scheduleGen();
    this.genTimer = setInterval(() => this._scheduleGen(), 140);
  };

  AudioEngine.prototype._scheduleGen = function () {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (this.genNext < now - 0.4) this.genNext = now + 0.15;
    while (this.genNext < now + 1.0) {
      const c = CHORDS[this.chordIdx % CHORDS.length];
      this._playChord(c, this.genNext, this.chordIdx, MOODS[this.mood]);
      this.chordIdx++;
      this.genNext += CHORD_LEN;
    }
  };

  AudioEngine.prototype._route = function (node, dry, wet) {
    const N = this.nodes;
    if (dry > 0) { const g = this.ctx.createGain(); g.gain.value = dry; node.connect(g); g.connect(N.genOut); }
    if (wet > 0) { const g = this.ctx.createGain(); g.gain.value = wet; node.connect(g); g.connect(N.reverbSend); }
  };

  AudioEngine.prototype._playChord = function (chord, t0, idx, mood) {
    const ctx = this.ctx, N = this.nodes;
    const tr = mood ? mood.tr : 0, bright = mood ? mood.bright : 0;
    // Тёплый пэд.
    const padF = ctx.createBiquadFilter(); padF.type = 'lowpass'; padF.frequency.value = Math.max(320, 780 + (idx % 3) * 90 + bright); padF.Q.value = 0.4;
    const padG = ctx.createGain();
    const padLevel = 0.032;
    padG.gain.setValueAtTime(0.0001, t0);
    padG.gain.linearRampToValueAtTime(padLevel, t0 + 2.8);
    padG.gain.setValueAtTime(padLevel, t0 + 6.8);
    padG.gain.exponentialRampToValueAtTime(0.0001, t0 + 10.6);
    padF.connect(padG); this._route(padG, 0.85, 0.65);
    chord.pad.forEach((m, i) => {
      const f = midi(m + tr);
      for (let d = 0; d < 2; d++) {
        const o = ctx.createOscillator();
        o.type = d === 0 ? 'triangle' : 'sawtooth';
        o.frequency.value = f * (1 + (d === 0 ? -0.0022 : 0.0028));
        const g = ctx.createGain(); g.gain.value = d === 0 ? 0.5 : 0.16;
        o.connect(g); g.connect(padF);
        const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        if (pan) { pan.pan.value = (i / (chord.pad.length - 1) - 0.5) * 0.9; g.disconnect(); g.connect(pan); pan.connect(padF); }
        o.start(t0); o.stop(t0 + 10.9);
      }
    });
    // Мягкий бас.
    const bo = ctx.createOscillator(); bo.type = 'sine'; bo.frequency.value = midi(chord.bass + tr);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t0); bg.gain.linearRampToValueAtTime(0.085, t0 + 0.7);
    bg.gain.setValueAtTime(0.085, t0 + 4.5); bg.gain.exponentialRampToValueAtTime(0.0001, t0 + 7.6);
    bo.connect(bg); bg.connect(N.genOut); bo.start(t0); bo.stop(t0 + 7.8);

    // Фортепианная мелодия.
    chord.mel.forEach((m, i) => {
      if (m == null) return;
      const when = t0 + MEL_TIMES[i] + rnd(-0.025, 0.025);
      const vel = (i === 0 || i === 4 ? 0.20 : 0.15) * rnd(0.9, 1.12);
      this._piano(m + tr, when, vel, rnd(-0.25, 0.25), 3.4 + (i === 0 ? 1.1 : 0));
      if (i === 2 && (idx % 2 === 0)) this._piano(m + tr + 12, when + 0.22, vel * 0.35, rnd(-0.4, 0.4), 3.0);
      if (i === 6 && (idx % 3 === 1)) this._piano(m + tr + 12, when + 0.35, vel * 0.3, rnd(-0.4, 0.4), 3.0);
    });
  };

  AudioEngine.prototype._piano = function (m, t, vel, pan, dur) {
    const ctx = this.ctx, N = this.nodes, f = midi(m);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(vel, t + 0.012);
    env.gain.exponentialRampToValueAtTime(vel * 0.38, t + 0.42);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1700 + Math.min(1800, f * 1.6); lp.Q.value = 0.3;
    lp.connect(env);
    let out = env;
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; env.connect(p); out = p; }
    this._route(out, 0.8, 0.62);
    const partials = [[1.0, 'sine', 1.0], [1.0, 'triangle', 0.28], [2.0, 'sine', 0.10], [3.0, 'sine', 0.025]];
    partials.forEach(([mul, type, amp], i) => {
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.value = f * mul * (1 + (i === 1 ? 0.0012 : 0));
      const g = ctx.createGain(); g.gain.value = amp;
      o.connect(g); g.connect(lp); o.start(t); o.stop(t + dur + 0.05);
    });
    // Короткий «молоточек» для атаки.
    this._burst({ type: 'bandpass', freq: Math.min(5200, 1400 + f * 2.2), q: 1.2, gain: vel * 0.16, dur: 0.045, attack: 0.002, when: t, pan, dest: N.reverbSend });
  };

  // ---------- Плейлист: встроенная тема первой, следом файлы из music-config.js ----------
  // По умолчанию звучит своя сгенерированная тема (слот 0), файлы — следующие слоты (M / стрелки в настройках).
  AudioEngine.prototype._genFirst = function () {
    return !!(this.includeGen && this.externalTracks.length);
  };
  AudioEngine.prototype._slotCount = function () {
    return this.externalTracks.length + (this._genFirst() ? 1 : 0);
  };

  // Свои файлы пользователя заменяют весь плейлист (встроенная тема в него не подмешивается).
  AudioEngine.prototype.setExternalTracks = function (tracks, play) {
    this.externalTracks = tracks || [];
    this.includeGen = false; this.externalIdx = 0; this.externalStarted = false;
    if (!this.ctx) return;
    if (!this.externalTracks.length) { this.stopExternal(); return; }
    if (play !== false) this.playExternal(0);
  };

  AudioEngine.prototype._ensureAudioEl = function () {
    if (this.audioEl) return;
    const a = new Audio(); a.preload = 'auto'; a.volume = 1.0;
    a.addEventListener('ended', () => {
      if (!this.externalOn) return;
      this.playExternal(this.externalIdx + 1); // после файла — следующий слот (включая встроенную тему)
    });
    a.addEventListener('error', () => {
      if (this.onTrack) this.onTrack({ title: 'Не удалось загрузить файл', error: true });
    });
    this.audioEl = a;
    try { this.mediaSrc = this.ctx.createMediaElementSource(a); this.mediaSrc.connect(this.musicBus); } catch (e) { this.mediaSrc = null; }
  };

  AudioEngine.prototype.playExternal = function (index) {
    if (!this.externalTracks.length || !this.ctx) return;
    const n = this._slotCount();
    this.externalIdx = ((index % n) + n) % n;
    this.externalStarted = true;
    const off = this._genFirst() ? 1 : 0;
    if (this.externalIdx < off) { this.stopExternal(); return; } // слот 0 — встроенная тема
    this._ensureAudioEl();
    const tr = this.externalTracks[this.externalIdx - off];
    this.externalOn = true;
    const t = this.ctx.currentTime;
    this.nodes.genOut.gain.cancelScheduledValues(t); this.nodes.genOut.gain.setTargetAtTime(0.0001, t, 0.25);
    this.audioEl.src = tr.src;
    this.audioEl.load();
    const p = this.audioEl.play();
    if (p && p.catch) p.catch(() => { if (this.onTrack) this.onTrack({ title: 'Нажмите ещё раз для воспроизведения', error: true }); });
    if (this.onTrack) this.onTrack({ title: tr.title || 'Без названия', index: this.externalIdx, total: n, external: true });
  };

  AudioEngine.prototype.stopExternal = function () {
    this.externalOn = false;
    if (this.audioEl) { try { this.audioEl.pause(); } catch (e) { /* noop */ } }
    if (this.ctx) {
      const t = this.ctx.currentTime;
      this.nodes.genOut.gain.cancelScheduledValues(t); this.nodes.genOut.gain.setTargetAtTime(1.0, t, 0.35);
      // Встроенная тема начинает цикл заново с самого начала.
      this.chordIdx = 0; this.mood = 0; this.genNext = t + 0.08;
    }
    const total = this._slotCount();
    if (this.onTrack) this.onTrack({ title: 'Золотой ветер — встроенная тема', external: false, index: this.externalIdx, total });
  };

  // Клавиша M / кнопки в настройках: следующий слот плейлиста (файл ↔ встроенная тема),
  // а без плейлиста — смена настроения встроенной темы.
  AudioEngine.prototype.nextTrack = function (dir) {
    const d = dir || 1;
    if (this.externalTracks.length) { this.playExternal(this.externalIdx + d); return; }
    this.mood = ((this.mood + d) % MOODS.length + MOODS.length) % MOODS.length;
    this.chordIdx = 0;
    if (this.ctx) this.genNext = this.ctx.currentTime + 0.05;
    if (this.onTrack) this.onTrack({ title: 'Золотой ветер — ' + MOODS[this.mood].name, external: false });
  };

  // Перемотка файлового трека (встроенная тема — бесконечный поток, её не перемотать).
  AudioEngine.prototype.getSeek = function () {
    const a = this.audioEl;
    if (!this.externalOn || !a || !isFinite(a.duration) || a.duration <= 0) return { seekable: false, t: 0, dur: 0 };
    return { seekable: true, t: a.currentTime || 0, dur: a.duration };
  };

  AudioEngine.prototype.seek = function (sec) {
    const a = this.audioEl;
    if (!this.externalOn || !a || !isFinite(a.duration) || a.duration <= 0) return;
    a.currentTime = Math.max(0, Math.min(a.duration - 0.2, sec));
  };

  W.AudioEngine = AudioEngine;
})(window);
