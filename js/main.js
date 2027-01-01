/* Точка входа: игрок, ввод, время/погода, следы, HUD, настройки, музыка, отладочный API. */
(function (global) {
  'use strict';
  const W = global.Wheat;
  const { clamp, sstep } = W.M;
  const World = W.World;

  const $ = (id) => document.getElementById(id);
  const canvas = $('gl');
  const overlay = $('overlay');
  const debugEl = $('debug');
  const errorEl = $('error');
  const STORE_KEY = 'walk.settings.v1';

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.classList.add('show');
    console.error(msg);
  }

  // ---------- Сохранённые настройки ----------
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
  })();
  const RES_OPTIONS = [50, 67, 80, 100]; // разрешение рендера в % от полного (настройка «Графика»)
  const S = {
    mode: 'menu',
    qualityId: World.QUALITY[saved.quality] ? saved.quality : 'high',
    renderRes: RES_OPTIONS.includes(saved.renderRes) ? saved.renderRes : 100,
    cycleTime: 240, // 16:00 — до заката ~30 секунд при обычной скорости
    timeSpeed: [1, 10, 60].includes(saved.timeSpeed) ? saved.timeSpeed : 1,
    autoWeather: !!saved.autoWeather,
    winterEnabled: !!saved.winterEnabled, // зимний режим по умолчанию выключен и включается в настройках
    weatherId: 'clear',
    weatherTarget: World.WEATHER.clear,
    weather: World.newWeatherState('clear'),
    autoWeatherIdx: 0, autoWeatherTimer: 46,
    yaw: 0.98, pitch: 0.015, // цель взгляда (мышь)
    camYaw: 0.98, camPitch: 0.015, // фактический взгляд камеры — плавно догоняет цель
    x: 0, z: 0, vx: 0, vz: 0, eyeDrift: 0,
    stepAccum: 0, stepSide: 1,
    time: 0, hintTimer: 0,
    flash: 0, nextLightning: 3.5, pulseT: 0, pulseV: 0,
    fig: { state: 'hidden', timer: 60, t: 0, x: 0, z: 0, variant: 0, approach: 0, spot: 0 },
    whistleCd: 0, // свист со стороны силуэта — не чаще раза в 2 минуты
    ghostTimer: 120, // кто-то бегом настигает сзади — ровно раз в 2 минуты
    blinkCount: 0, blinkT: 9, // смена сезона: счётчик и время текущего перехода (размытие + створки)
    trans: { active: false, t: 0, target: null, switched: false, toWinter: false, blur: 0, covered: 0, phase: 'idle' },
    prints: [], printNext: 0, printArr: new Float32Array(384 * 8), printCount: 0, printAccum: 0, printSide: 1, printQueue: [], // следы на снегу (инстансы) + новые штампы для маски ямок
    sensitivity: clamp((saved.sensitivity == null ? 100 : saved.sensitivity) / 100, 0.4, 2.4),
    fps: 60, frameMs: 16, cpuMs: 0, resScale: 1, loadScale: 1, adaptTimer: 3,
    nodes: null, nodeStats: null, renderStats: null, light: null,
    settingsOpen: false, debugOn: false, locked: false, lockPending: false,
    save() {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({
          quality: S.qualityId, renderRes: S.renderRes, timeSpeed: S.timeSpeed, autoWeather: S.autoWeather, winterEnabled: S.winterEnabled, sensitivity: Math.round(S.sensitivity * 100)
        }));
      } catch (e) { /* приватный режим — просто не сохраняем */ }
    }
  };
  // Адаптивное качество: resScale снижает разрешение рендера, loadScale — дальность LOD-колец (меньше геометрии).
  // При штатных 1.0/1.0 отдаём исходный пресет без копирования.
  const quality = () => {
    const q = World.QUALITY[S.qualityId];
    if (S.resScale >= 0.999 && S.loadScale >= 0.999 && S.renderRes >= 100) return q;
    return Object.assign({}, q, {
      renderScale: q.renderScale * (S.renderRes / 100) * S.resScale,
      thresholds: q.thresholds.map((t) => t * S.loadScale)
    });
  };
  const keys = Object.create(null);
  let debugTimer = 0;

  // ---------- Рендерер ----------
  let renderer;
  try {
    renderer = new W.Renderer();
    renderer.init(canvas);
    renderer.resize(global.innerWidth, global.innerHeight, global.devicePixelRatio || 1, quality());
  } catch (e) {
    showError(String(e && e.message || e));
    return;
  }

  // ---------- Аудио ----------
  const audio = new W.AudioEngine();
  audio.vol.music = clamp((saved.volMusic == null ? 62 : saved.volMusic) / 100, 0, 1);
  audio.vol.ambience = clamp((saved.volAmbience == null ? 80 : saved.volAmbience) / 100, 0, 1);
  audio.vol.sfx = clamp((saved.volSfx == null ? 90 : saved.volSfx) / 100, 0, 1);

  const trackTitleEl = $('trackTitle'), trackStatusEl = $('trackStatus');
  audio.onTrack = (info) => {
    if (info.title) trackTitleEl.textContent = info.title;
    if (info.error) trackStatusEl.textContent = 'не удалось воспроизвести файл';
    else if (info.external) trackStatusEl.textContent = 'трек ' + ((info.index || 0) + 1) + ' из ' + (info.total || 1);
    else if (info.total > 1) trackStatusEl.textContent = 'встроенная тема · трек ' + ((info.index || 0) + 1) + ' из ' + info.total;
    else trackStatusEl.textContent = 'оригинальная генеративная эмбиент-тема';
    updateSeekUi();
  };

  const manifest = (Array.isArray(global.WHEAT_MUSIC_TRACKS) ? global.WHEAT_MUSIC_TRACKS : [])
    .filter((t) => t && typeof t.src === 'string' && t.src)
    .map((t) => ({ title: t.title || String(t.src).split('/').pop().replace(/\.[^.]+$/, ''), src: t.src }));
  // Треки из music-config идут по списку, а следом (как следующий трек плейлиста) — встроенная тема.
  if (manifest.length) { audio.externalTracks = manifest.slice(); audio.includeGen = true; }

  // Первый жест на странице тихо запускает звук (в меню музыка приглушена).
  const unlockOnce = () => { audio.unlock(); };
  global.addEventListener('pointerdown', unlockOnce, { passive: true });
  global.addEventListener('keydown', unlockOnce, { passive: true });

  // ---------- Смена сезона: две чёрные створки (#blink) + гауссово размытие кадра (renderer, uGauss) ----------
  // Створки двигает сам кадровый цикл (updateTransition) синхронно с размытием, без CSS-анимаций.
  const blinkEl = $('blink');
  const lidTop = blinkEl.querySelector('.lid.top'), lidBot = blinkEl.querySelector('.lid.bot');

  // ---------- HUD (только подсказка и отладочная статистика) ----------
  const hintEl = $('hint');

  function updateDebug() {
    if (!S.debugOn || !S.renderStats || !S.nodeStats) return;
    const r = S.renderStats, n = S.nodeStats, dayT = World.dayTFromCycle(S.cycleTime);
    debugEl.textContent = [
      'FPS ' + S.fps.toFixed(0) + ' (потолок ' + FPS_CAP + ')  кадр ' + S.frameMs.toFixed(1) + ' мс  ' + quality().name + '  ' + r.width + '×' + r.height + (r.hdr ? ' HDR' : ' LDR') + '  разрешение ' + S.renderRes + '%',
      'GPU ' + renderer.gpu + (renderer.gpuSoft ? '  (ПРОГРАММНЫЙ РЕНДЕР — включите аппаратное ускорение!)' : '  (WebGL2, аппаратный)') + '  JS/кадр ' + ((r.cpuMs || 0).toFixed(2)) + ' мс',
      'время ' + World.clockString(dayT) + ' (dayT ' + dayT.toFixed(3) + ')  ' + S.weatherTarget.id + '  погода: ветер ' + S.weather.wind.toFixed(2) + ' дождь ' + S.weather.rain.toFixed(2) + ' гроза ' + S.weather.storm.toFixed(2) + ' снег ' + S.weather.snow.toFixed(2) + ' тьма ' + S.weather.dark.toFixed(2),
      'чанки ' + n.chunks + ' (LOD0..4: ' + n.byLod.join(' / ') + ')  проверено ' + n.tested + '  дальность ' + n.maxDist + ' м',
      'кустов ' + n.instances + '  треугольников ' + Math.round(r.triangles).toLocaleString('ru-RU') + '  вызовов ' + r.drawCalls + '  теней-кастеров ' + r.shadowCasters,
      'тени ' + (r.shadowOn ? 'вкл' : 'выкл') + '  позиция ' + S.x.toFixed(1) + ', ' + S.z.toFixed(1) + '  высота ' + (S.light ? (S.light.sunY).toFixed(2) : '') + ' (солнце)'
    ].join('\n');
  }

  // ---------- Погода / время ----------
  const weatherRow = $('weatherRow'), winterRow = $('winterRow'), winterMode = $('winterMode'), timeSpeedRow = $('timeSpeedRow'), qualityRow = $('qualityRow'), resRow = $('resRow');
  function syncSeg(row, attr, val) {
    if (!row) return;
    for (const b of row.querySelectorAll('button')) b.classList.toggle('on', b.dataset[attr] === String(val));
  }
  function syncWeatherUi() {
    syncSeg(weatherRow, 'weather', S.weatherId);
    syncSeg(winterRow, 'weather', S.weatherId);
    winterMode.checked = S.winterEnabled;
    winterRow.style.display = S.winterEnabled ? '' : 'none';
  }
  function setWeather(id, fast) {
    if (!World.WEATHER[id]) return;
    S.weatherId = id; S.weatherTarget = World.WEATHER[id];
    S.autoWeatherTimer = 46;
    S.nextLightning = Math.min(S.nextLightning, 2.0);
    syncWeatherUi();
    if (fast) World.stepWeather(S.weather, S.weatherTarget, 1, 6);
  }
  function clearPrints() { S.prints.length = 0; S.printNext = 0; S.printCount = 0; S.printAccum = 0; S.printQueue.length = 0; }
  // Мгновенное применение выбора погоды (в том числе в середине перехода, когда экран закрыт створками).
  function applyWeatherChoice(id, fast) {
    const Wt = World.WEATHER[id];
    if (!Wt) return;
    if (Wt.winter) {
      const wasWinter = (S.weatherTarget.winter || 0) > 0.5;
      const dayT = World.dayTFromCycle(S.cycleTime);
      // Из лета 5 всегда показывает зимний день, а 6/7 ночью тоже переводят время на день.
      // Внутри зимы (5–7 между собой) время не прыгает, а параметры погоды плавно перетекают через stepWeather.
      if (!wasWinter && (id === 'winter' || dayT < 0.30 || dayT > 0.70)) S.cycleTime = World.cycleFromDayT(0.40);
      if (S.autoWeather) { S.autoWeather = false; $('autoWeather').checked = false; S.save(); } // автопогода не должна выдёргивать из зимы
      setWeather(id, fast === true);
    } else {
      setWeather(id, fast === true);
      clearPrints();
    }
  }
  function nextWeather() {
    const list = World.WEATHER_ORDER.filter((id) => S.winterEnabled || !World.WEATHER[id].winter);
    chooseWeather(list[(list.indexOf(S.weatherId) + 1) % list.length]);
  }
  // Переход «лето ↔ зима»: 0.55 с створки слетаются и кадр уходит в гауссово размытие; 1.0 с глаза закрыты
  // (экран полностью чёрный, под створками подменяется сезон); 0.62 с створки разлетаются и размытие тает.
  // Внутри одного сезона (1–4 между собой, 5–7 между собой) моргания нет — погода плавно перетекает в stepWeather.
  const TR_IN = 0.55, TR_HOLD = 1.0, TR_OUT = 0.62, TR_TOTAL = TR_IN + TR_HOLD + TR_OUT;
  function chooseWeather(id) {
    const Wt = World.WEATHER[id];
    if (!Wt || S.trans.active) return;
    if (Wt.winter && !S.winterEnabled) return; // зима недоступна, пока не включена в настройках
    const curW = (S.weatherTarget.winter || 0) > 0.5, tgtW = !!Wt.winter;
    if (curW === tgtW) { applyWeatherChoice(id, false); return; } // внутри сезона — только плавный stepWeather, без мгновенных скачков
    S.trans = { active: true, t: 0, target: id, switched: false, toWinter: tgtW, blur: 0, covered: 0, phase: 'in' };
    S.blinkCount++; S.blinkT = 0;
    lidTop.style.transform = 'translate3d(0,-103%,0)'; lidBot.style.transform = 'translate3d(0,103%,0)';
  }
  function updateTransition(dt) {
    const tr = S.trans;
    if (!tr.active) { if (tr.blur) tr.blur = 0; return; }
    tr.t += dt; S.blinkT = tr.t;
    if (!tr.switched && tr.t >= TR_IN) { tr.switched = true; applyWeatherChoice(tr.target, true); }
    let e, blur; // e = 1 — створки за кадром, 0 — сомкнуты в середине экрана
    if (tr.t < TR_IN) {
      const p = clamp(tr.t / TR_IN, 0, 1);
      e = 1 - (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
      blur = sstep(0, TR_IN * 0.92, tr.t);
      tr.phase = 'in'; tr.covered = 0;
    } else if (tr.t < TR_IN + TR_HOLD) {
      e = 0; blur = 1;
      tr.phase = 'hold'; tr.covered = 1;
    } else {
      const p = clamp((tr.t - TR_IN - TR_HOLD) / TR_OUT, 0, 1);
      e = 1 - Math.pow(1 - p, 3);     // из сомкнутого состояния (0) наружу (1): быстро в начале, мягко в конце
      blur = 1 - sstep(0.08, 1, p);
      tr.phase = 'out'; tr.covered = 0;
    }
    tr.blur = clamp(blur, 0, 1);
    const off = (103 * e).toFixed(2) + '%';
    lidTop.style.transform = 'translate3d(0,-' + off + ',0)';
    lidBot.style.transform = 'translate3d(0,' + off + ',0)';
    if (tr.t >= TR_TOTAL) {
      tr.active = false; tr.switched = false; tr.phase = 'idle'; tr.blur = 0; tr.covered = 0;
      lidTop.style.transform = 'translate3d(0,-103%,0)'; lidBot.style.transform = 'translate3d(0,103%,0)';
    }
  }
  // Следы на снегу: кольцевой буфер отпечатков; свежий — глубокий и контрастный, за ~165 с заносится снегом.
  const PRINT_LIFE = 165, PRINT_FILL = 0.42;
  function addPrint(x, z, dx, dz, yaw) {
    let i;
    if (S.prints.length < 384) { S.prints.push({}); i = S.prints.length - 1; }
    else { i = S.printNext; S.printNext = (S.printNext + 1) % 384; }
    const p = S.prints[i];
    p.x = x; p.z = z; p.dx = dx; p.dz = dz; p.yaw = yaw; p.t = 0;
    p.seed = ((i * 0.6180339) % 1) * 100;
    S.printQueue.push(p);
  }
  function updatePrints(dt) {
    const arr = S.printArr, den = PRINT_LIFE * (1 - PRINT_FILL);
    let n = 0;
    for (let i = 0; i < S.prints.length; i++) {
      const p = S.prints[i]; p.t += dt;
      const f = (p.t - PRINT_LIFE * PRINT_FILL) / den;
      const str = 1 - sstep(0, 1, clamp(f, 0, 1));
      if (str <= 0.002) continue;
      const o = n * 8;
      arr[o] = p.x; arr[o + 1] = p.z; arr[o + 2] = p.dx; arr[o + 3] = p.dz;
      arr[o + 4] = str; arr[o + 5] = p.seed; arr[o + 6] = p.yaw; arr[o + 7] = 0;
      n++;
    }
    S.printCount = n;
  }
  function setTimeSpeed(v) { S.timeSpeed = v; syncSeg(timeSpeedRow, 'speed', v); S.save(); }
  function setQuality(id) {
    if (!World.QUALITY[id]) return;
    S.qualityId = id;
    S.resScale = 1; S.loadScale = 1; S.adaptTimer = 3;
    renderer.resize(global.innerWidth, global.innerHeight, global.devicePixelRatio || 1, quality());
    syncSeg(qualityRow, 'quality', id);
    S.save();
  }
  // Разрешение рендера (50/67/80/100 % от полного): выбор пользователя, сохраняется между запусками.
  function setRenderRes(v) {
    if (!RES_OPTIONS.includes(v)) return;
    S.renderRes = v; S.resScale = 1; S.adaptTimer = 3;
    renderer.resize(global.innerWidth, global.innerHeight, global.devicePixelRatio || 1, quality());
    syncSeg(resRow, 'res', v);
    S.save();
  }
  function setTimeByHours(h) {
    S.cycleTime = (((h / 24) % 1 + 1) % 1) * World.CYCLE_SECONDS;
    $('timeSlider').value = String(h);
    $('timeOut').textContent = World.clockString(h / 24);
  }

  for (const row of [weatherRow, winterRow]) row.addEventListener('click', (e) => { const b = e.target.closest('button[data-weather]'); if (b) chooseWeather(b.dataset.weather); });
  winterMode.addEventListener('change', (e) => {
    S.winterEnabled = e.target.checked;
    S.save();
    winterRow.style.display = S.winterEnabled ? '' : 'none';
    if (S.winterEnabled) { if ((S.weatherTarget.winter || 0) < 0.5) chooseWeather('winter'); }
    else if ((S.weatherTarget.winter || 0) > 0.5) chooseWeather('clear');
  });
  timeSpeedRow.addEventListener('click', (e) => { const b = e.target.closest('button[data-speed]'); if (b) setTimeSpeed(Number(b.dataset.speed)); });
  qualityRow.addEventListener('click', (e) => { const b = e.target.closest('button[data-quality]'); if (b) setQuality(b.dataset.quality); });
  if (resRow) resRow.addEventListener('click', (e) => { const b = e.target.closest('button[data-res]'); if (b) setRenderRes(Number(b.dataset.res)); });
  $('autoWeather').addEventListener('change', (e) => { S.autoWeather = e.target.checked; S.autoWeatherTimer = 20; S.save(); });

  // ---------- Слайдеры и настройки ----------
  const sliders = [
    ['volMusic', () => audio.vol.music * 100, (v) => { audio.vol.music = v / 100; audio.setVolumes({ music: v / 100 }); }, 'volMusicOut', (v) => String(Math.round(v))],
    ['volAmbience', () => audio.vol.ambience * 100, (v) => { audio.vol.ambience = v / 100; audio.setVolumes({ ambience: v / 100 }); }, 'volAmbienceOut', (v) => String(Math.round(v))],
    ['volSfx', () => audio.vol.sfx * 100, (v) => { audio.vol.sfx = v / 100; audio.setVolumes({ sfx: v / 100 }); }, 'volSfxOut', (v) => String(Math.round(v))],
    ['sensitivity', () => S.sensitivity * 100, (v) => { S.sensitivity = v / 100; S.save(); }, 'sensitivityOut', (v) => (v / 100).toFixed(1)]
  ];
  for (const [id, get, set, outId, fmt] of sliders) {
    const el = $(id), out = $(outId);
    el.value = String(Math.round(get()));
    out.textContent = fmt(Number(el.value));
    el.addEventListener('input', () => { const v = Number(el.value); set(v); out.textContent = fmt(v); });
  }
  $('timeSlider').addEventListener('input', (e) => {
    const h = Number(e.target.value);
    S.cycleTime = (((h / 24) % 1 + 1) % 1) * World.CYCLE_SECONDS;
    $('timeOut').textContent = World.clockString(h / 24);
  });

  const settingsEl = $('settings');
  function openSettings() {
    if (S.mode === 'menu') return;
    S.settingsOpen = true;
    audio.unlock();
    for (const k in keys) keys[k] = false;
    settingsEl.classList.add('open'); settingsEl.setAttribute('aria-hidden', 'false');
    $('autoWeather').checked = S.autoWeather;
    const h = (((S.cycleTime / World.CYCLE_SECONDS) % 1 + 1) % 1) * 24;
    $('timeSlider').value = String(h);
    $('timeOut').textContent = World.clockString(h / 24);
    syncWeatherUi();
    syncSeg(timeSpeedRow, 'speed', S.timeSpeed);
    syncSeg(qualityRow, 'quality', S.qualityId);
    syncSeg(resRow, 'res', S.renderRes);
    if (S.mode === 'playing' && document.pointerLockElement) document.exitPointerLock();
  }
  function closeSettings() {
    if (!S.settingsOpen) return;
    S.settingsOpen = false;
    settingsEl.classList.remove('open'); settingsEl.setAttribute('aria-hidden', 'true');
    if (S.mode === 'playing') requestLock();
  }
  $('closeSettings').addEventListener('click', closeSettings);

  // ---------- Музыка: свои файлы ----------
  let userUrls = [];
  function setUserFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => /^audio\//.test(f.type) || /\.(mp3|ogg|wav|m4a|flac|opus|aac|webm)$/i.test(f.name));
    if (!files.length) return;
    audio.unlock();
    for (const u of userUrls) { try { URL.revokeObjectURL(u); } catch (e) { /* noop */ } }
    userUrls = [];
    const tracks = files.map((f) => {
      const src = URL.createObjectURL(f); userUrls.push(src);
      return { title: f.name.replace(/\.[^.]+$/, ''), src };
    });
    audio.setExternalTracks(tracks, true);
  }
  $('musicFiles').addEventListener('change', (e) => { setUserFiles(e.target.files); e.target.value = ''; });
  const drop = $('musicDrop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drag'); setUserFiles(e.dataTransfer.files); });
  function switchMusic(dir) { audio.unlock(); audio.nextTrack(dir); }
  $('prevTrack').addEventListener('click', () => switchMusic(-1));
  $('nextTrack').addEventListener('click', () => switchMusic(1));

  // Перемотка текущего файла в плеере (ползунок в настройках).
  const seekEl = $('trackSeek'), trackCurEl = $('trackCur'), trackDurEl = $('trackDur');
  let seekDrag = false;
  const fmtTime = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  seekEl.addEventListener('pointerdown', () => { seekDrag = true; });
  global.addEventListener('pointerup', () => { seekDrag = false; });
  global.addEventListener('pointercancel', () => { seekDrag = false; });
  seekEl.addEventListener('input', () => {
    const sk = audio.getSeek();
    if (sk.seekable) audio.seek((+seekEl.value / 1000) * sk.dur);
  });
  function updateSeekUi() {
    const sk = audio.getSeek();
    seekEl.disabled = !sk.seekable;
    if (sk.seekable) {
      if (!seekDrag) seekEl.value = String(Math.round((sk.t / sk.dur) * 1000));
      trackCurEl.textContent = fmtTime(sk.t); trackDurEl.textContent = fmtTime(sk.dur);
    } else { trackCurEl.textContent = '—:—'; trackDurEl.textContent = 'поток'; }
  }

  // ---------- Переходы меню / пауза ----------
  function requestLock() {
    if (!canvas.requestPointerLock) return;
    S.lockPending = true;
    try {
      const p = canvas.requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(() => { S.lockPending = false; });
    } catch (e) { S.lockPending = false; }
  }

  function enterPlay(lock) {
    if (S.mode !== 'menu') return;
    audio.unlock();
    if (audio.externalTracks.length && !audio.externalStarted) audio.playExternal(0);
    audio.setMode('play');
    S.mode = 'playing';
    S.hintTimer = 0;
    S.fig.state = 'hidden'; S.fig.timer = 60; S.fig.t = 0; S.fig.approach = 0; S.whistleCd = 0;
    S.ghostTimer = 120;
    document.body.classList.add('playing');
    overlay.classList.add('leaving');
    setTimeout(() => {
      overlay.classList.add('hidden');
      overlay.classList.remove('leaving');
    }, 1250);
    if (lock) requestLock();
  }

  $('startBtn').addEventListener('click', () => enterPlay(true));
  canvas.addEventListener('click', () => { if (S.mode === 'playing' && !S.locked && !S.settingsOpen) requestLock(); });

  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    S.lockPending = false;
    S.locked = locked;
  });
  document.addEventListener('pointerlockerror', () => { S.lockPending = false; });

  // ---------- Ввод ----------
  global.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox') return;
    const c = e.code;
    if (c === 'Tab' && S.mode === 'playing') { e.preventDefault(); if (S.settingsOpen) closeSettings(); else openSettings(); return; }
    if (c === 'Escape') {
      if (S.settingsOpen) { closeSettings(); e.preventDefault(); }
      return;
    }
    if (c === 'F3') { e.preventDefault(); S.debugOn = !S.debugOn; debugEl.classList.toggle('hidden', !S.debugOn); updateDebug(); return; }
    if (S.settingsOpen) return;
    if (S.mode === 'menu') {
      if (c === 'Enter' || c === 'Space') { e.preventDefault(); enterPlay(true); }
      return;
    }
    if (S.mode !== 'playing') return;
    keys[c] = true;
    // 1–4 — летняя погода, 5–7 — зима; смена сезона идёт через переход (размытие + створки), внутри сезона — сразу.
    if (c === 'Digit1') chooseWeather('clear');
    else if (c === 'Digit2') chooseWeather('windy');
    else if (c === 'Digit3') chooseWeather('rain');
    else if (c === 'Digit4') chooseWeather('storm');
    else if (S.winterEnabled && c === 'Digit5') chooseWeather('winter');
    else if (S.winterEnabled && c === 'Digit6') chooseWeather('snowfall');
    else if (S.winterEnabled && c === 'Digit7') chooseWeather('blizzard');
    else if (c === 'KeyR') nextWeather();
    else if (c === 'KeyT') setTimeSpeed(S.timeSpeed === 1 ? 10 : S.timeSpeed === 10 ? 60 : 1);
    else if (c === 'KeyM') switchMusic(1);
    else if (c === 'KeyF') document.body.classList.toggle('hud-off');
    else if (c === 'KeyH') document.body.classList.toggle('hint-off');
    if (c === 'Space' || c.startsWith('Arrow')) e.preventDefault();
  });
  global.addEventListener('keyup', (e) => { keys[e.code] = false; });
  global.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

  document.addEventListener('mousemove', (e) => {
    if (S.mode !== 'playing' || document.pointerLockElement !== canvas) return;
    S.yaw -= (e.movementX || 0) * 0.0022 * S.sensitivity;
    S.pitch -= (e.movementY || 0) * 0.0022 * S.sensitivity;
    S.pitch = clamp(S.pitch, -1.15, 1.25);
  });

  global.addEventListener('resize', () => {
    renderer.resize(global.innerWidth, global.innerHeight, global.devicePixelRatio || 1, quality());
  });

  // ---------- Игровой цикл ----------
  const TRAMPLE_TILE = 64;
  const FIG_DIVE = 0.2; // силуэт ныряет в пшеницу очень быстро
  const FOV = 68 * Math.PI / 180;
  const stamps = [];
  let lastNow = performance.now(), capLast = lastNow, capAcc = 0;
  const FPS_CAP = 75, CAP_DT = 1 / FPS_CAP;
  let uiTimer = 0, audioTimer = 0;

  function updateLightning(dt) {
    const st = S.weather.storm;
    if (st > 0.45) {
      S.nextLightning -= dt;
      if (S.nextLightning <= 0) {
        S.flash = 0.78 + Math.random() * 0.42;
        S.pulseT = 0.08 + Math.random() * 0.13;
        S.pulseV = 0.45 + Math.random() * 0.4;
        S.nextLightning = (3.2 + Math.random() * 7.0) / (0.35 + st);
        audio.thunder(0.5 + 0.5 * st, 0.45 + Math.random() * 2.1);
      }
    }
    if (S.pulseT > 0) {
      S.pulseT -= dt;
      if (S.pulseT <= 0) S.flash = Math.max(S.flash, S.pulseV);
    }
    S.flash *= Math.exp(-dt * (6.0 + Math.random() * 2.0));
    if (S.flash < 0.002) S.flash = 0;
  }

  // Раз в минуту вдали появляется тёмный силуэт человека (случайный из шести).
  // Стоит и смотрит; ныряет вниз в пшеницу, только когда игрок наводит на него центр экрана.
  function spawnFigure(distArg) {
    // Не только позади: любое направление вокруг игрока, кроме сектора ±43° прямо перед глазами
    // (чтобы силуэт не появлялся на виду), с равномерным разбросом по остальной дуге.
    const f = S.fig, a = S.camYaw + Math.PI + (Math.random() * 2 - 1) * (Math.PI - 0.75);
    const dist = distArg || (40 + Math.random() * 21.6); // в пшенице невдалеке (40–61.6 м — ещё на 20% ближе прежних 50–77 м)
    const nf = (global.WHEAT_SILHOUETTES || []).length || 1;
    f.x = S.x - Math.sin(a) * dist; f.z = S.z - Math.cos(a) * dist;
    f.variant = Math.floor(Math.random() * nf);
    f.state = 'standing'; f.approach = 0; f.t = 0; f.spot = 0;
    // Раз в 2 минуты вместе с силуэтом с его стороны раздаётся женский свист (панорама по направлению).
    if (S.whistleCd <= 0) {
      S.whistleCd = 120;
      const dx = f.x - S.x, dz = f.z - S.z, dl = Math.hypot(dx, dz) || 1;
      audio.whistle((dx * Math.cos(S.camYaw) - dz * Math.sin(S.camYaw)) / dl);
    }
  }
  function updateFigure(dt, active) {
    const f = S.fig;
    if (!active) return;
    if (S.whistleCd > 0) S.whistleCd -= dt;
    if (f.state === 'hidden') {
      f.timer -= dt;
      if (f.timer <= 0) { f.timer = 60; spawnFigure(); }
    } else if (f.state === 'standing') {
      // Силуэт уходит вниз, как только игрок поворачивается в его сторону (в пределах ~30° по горизонтали
      // от направления взгляда), выждав ~0.3 с, и ныряет очень быстро — за 0.2 с. Смотришь в другую
      // сторону — стоит спокойно, сколько бы ни прошло времени.
      const vx = f.x - S.x, vz = f.z - S.z, hl = Math.hypot(vx, vz) || 1;
      const aimH = (vx * -Math.sin(S.camYaw) + vz * -Math.cos(S.camYaw)) / hl;
      const looking = aimH > 0.866; // ~30° влево/вправо от взгляда
      f.spot = Math.max(0, f.spot + (looking ? dt : -dt * 1.2));
      if (f.spot >= 0.3) { f.state = 'diving'; f.t = 0; }
    } else if (f.state === 'diving') {
      f.t += dt;
      if (f.t >= FIG_DIVE) { f.state = 'hidden'; f.t = 0; }
    }
  }

  // Чужие шаги: каждые 2 минуты кто-то бегом настигает игрока сзади — громче и громче, вплотную за спиной.
  function ghostWalk() {
    audio.phantomWalk(Math.random() < 0.5 ? -1 : 1, 1);
  }
  function updateGhostWalk(dt, active) {
    if (!active) return;
    S.ghostTimer -= dt;
    if (S.ghostTimer <= 0) { S.ghostTimer += 120; ghostWalk(); }
  }

  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - lastNow) / 1000; if (!(dt > 0)) dt = 0.016;
    // Потолок 75 fps: на 75-Гц экране кадры идут ровно по развёртке, на 120/144-Гц лишние
    // пропускаются (в среднем 75), чтобы не жечь GPU впустую; на 60-Гц экране остаётся 60.
    capAcc += Math.max(0, (now - capLast) / 1000); capLast = now;
    if (capAcc < CAP_DT - 0.0008) return;
    lastNow = now;
    capAcc = Math.min(Math.max(capAcc - CAP_DT, 0), CAP_DT);
    if (dt > 0.1) dt = 0.1;
    const cpuT0 = performance.now();
    S.time += dt;
    S.frameMs += (dt * 1000 - S.frameMs) * 0.08;
    S.fps += (1 / dt - S.fps) * 0.08;

    // Адаптивное качество: при просадке ниже ~48 FPS сначала снижаем разрешение (до 0.56), затем укорачиваем
    // LOD-кольца (до 0.64) — меньше треугольников. При запасе FPS возвращаем всё обратно с гистерезисом.
    S.adaptTimer -= dt;
    if (S.adaptTimer <= 0 && S.time > 3) {
      S.adaptTimer = 2.0;
      // Сначала удешевляем поле (короче LOD-кольца, меньше геометрии), и только в крайнем случае
      // трогаем разрешение — и не ниже 0.75, чтобы картинка не превращалась в «мыло».
      if (S.fps < 50) {
        if (S.loadScale > 0.5) {
          S.loadScale = Math.max(0.5, S.loadScale - 0.1);
        } else if (S.resScale > 0.75) {
          S.resScale = Math.max(0.75, S.resScale - 0.08);
          renderer.resize(global.innerWidth, global.innerHeight, global.devicePixelRatio || 1, quality());
        }
      } else if (S.fps > 57) {
        if (S.resScale < 1) {
          S.resScale = Math.min(1, S.resScale + 0.05);
          renderer.resize(global.innerWidth, global.innerHeight, global.devicePixelRatio || 1, quality());
        } else if (S.loadScale < 1) {
          S.loadScale = Math.min(1, S.loadScale + 0.06);
        }
      }
    }

    updateTransition(dt); // смена сезона: размытие + створки; подмена погоды происходит в закрытой середине перехода
    const playing = S.mode === 'playing';
    if (playing) {
      S.cycleTime = (S.cycleTime + dt * S.timeSpeed) % World.CYCLE_SECONDS;
      S.hintTimer += dt;
      if (S.hintTimer > 16) hintEl.classList.add('faded');
    }

    // Погода всегда живёт (в том числе в меню и на паузе).
    World.stepWeather(S.weather, S.weatherTarget, dt, 0.42);
    if (S.autoWeather) {
      S.autoWeatherTimer -= dt;
      if (S.autoWeatherTimer <= 0) {
        const order = World.AUTO_WEATHER;
        S.autoWeatherIdx = (S.autoWeatherIdx + 1) % order.length;
        setWeather(order[S.autoWeatherIdx]);
        S.autoWeatherTimer = 42 + Math.random() * 22;
      }
    }
    updateLightning(dt);
    const winterOn = (S.weather.winter || 0) > 0.55;
    if (!winterOn && S.prints.length) clearPrints();

    // Игрок.
    stamps.length = 0;
    let speedK = 0, bob = 0, footX = 0, footZ = -1;
    if (playing && !S.settingsOpen) {
      const fwd = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
      const strafe = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
      const sprint = !!(keys.ShiftLeft || keys.ShiftRight);
      // Сначала камера плавно догоняет цель взгляда (лёгкая инерция ~75 мс) — поворот без рывков.
      const camK = 1 - Math.exp(-dt * 13);
      const dyaw = Math.atan2(Math.sin(S.yaw - S.camYaw), Math.cos(S.yaw - S.camYaw));
      S.camYaw += dyaw * camK;
      S.camPitch += (S.pitch - S.camPitch) * camK;
      const sy = Math.sin(S.camYaw), cy = Math.cos(S.camYaw);
      let mx = -sy * fwd + cy * strafe, mz = -cy * fwd - sy * strafe;
      const ml = Math.hypot(mx, mz);
      if (ml > 0) { mx /= ml; mz /= ml; }
      const maxSpd = sprint ? 4.1 : 2.15;
      const k = 1 - Math.exp(-dt * 8.5);
      S.vx += (mx * maxSpd - S.vx) * k; S.vz += (mz * maxSpd - S.vz) * k;
      const dx = S.vx * dt, dz = S.vz * dt;
      S.x += dx; S.z += dz;
      // Башня непроходима: не даём войти внутрь цоколя (радиус 4.2 м).
      const tw = global.WHEAT_TOWER;
      if (tw) {
        const tx = S.x - tw.x, tz = S.z - tw.z, td = Math.hypot(tx, tz);
        if (td < 4.5 && td > 1e-4) { S.x = tw.x + tx / td * 4.5; S.z = tw.z + tz / td * 4.5; }
      }
      // Стены избы непроходимы (крыльцо и рухнувшая пристройка остаются открытыми).
      const ru = global.WHEAT_RUIN;
      if (ru) {
        const ca = Math.cos(ru.yaw), sa = Math.sin(ru.yaw), dxr = S.x - ru.x, dzr = S.z - ru.z;
        let lx = dxr * ca - dzr * sa, lz = dxr * sa + dzr * ca;
        const hx = 3.55, hz = 3.7;
        if (Math.abs(lx) < hx && Math.abs(lz) < hz) {
          if (hx - Math.abs(lx) < hz - Math.abs(lz)) lx = (lx < 0 ? -1 : 1) * hx; else lz = (lz < 0 ? -1 : 1) * hz;
          S.x = ru.x + lx * ca + lz * sa; S.z = ru.z - lx * sa + lz * ca;
        }
      }
      const moved = Math.hypot(dx, dz);
      const vlen = Math.hypot(S.vx, S.vz);
      if (vlen > 0.05) { footX = S.vx / vlen; footZ = S.vz / vlen; } // носок следа — по направлению движения
      speedK = clamp(vlen / 2.15, 0, 1.9);
      const stride = sprint ? 2.25 : 1.72;
      if (moved > 1e-5) {
        S.stepAccum += moved;
        if (S.stepAccum >= stride) {
          S.stepAccum -= stride;
          S.stepSide = -S.stepSide;
          const rx = cy, rz = -sy;
          // Лето: звук шага и круглый притопт в пшенице. Зимой звук и отпечаток ставятся вместе ниже.
          if (!winterOn) {
            audio.footstep({ speed: clamp(speedK * 0.6, 0.25, 1), wet: S.light ? S.light.wetness : 0, side: S.stepSide, snow: 0 });
            stamps.push([S.x + rx * S.stepSide * 0.17, S.z + rz * S.stepSide * 0.17, 0.33, 0.95]);
          }
        }
        // Зима: шаг следа ~1.15 м (бег ~1.45 м); отпечаток и хруст снега — в один момент, ~1.9 шага/с.
        if (winterOn) {
          S.printAccum += moved;
          const pStride = sprint ? 1.45 : 1.15;
          if (S.printAccum >= pStride) {
            S.printAccum -= pStride;
            S.printSide = -S.printSide;
            audio.footstep({ speed: clamp(speedK * 0.6, 0.25, 1), wet: 0, side: S.printSide, snow: 1 });
            const fx2 = vlen > 0.05 ? S.vx / vlen : footX, fz2 = vlen > 0.05 ? S.vz / vlen : footZ;
            const rx = cy, rz = -sy;
            addPrint(S.x + rx * S.printSide * 0.105 + fx2 * 0.02, S.z + rz * S.printSide * 0.105 + fz2 * 0.02, fx2, fz2, S.printSide * 0.10);
          }
        }
        bob = Math.sin((S.stepAccum / stride) * Math.PI) * 0.028 * clamp(speedK, 0, 1.4);
      }
      // Постоянное приминание вокруг идущего: широкий плотный след без разрывов между шагами (только в пшенице).
      if (!winterOn) stamps.push([S.x, S.z, 0.56, 0.86 + 0.1 * clamp(speedK, 0, 1.2)]);
    }
    updateFigure(dt, playing && !S.settingsOpen);
    updateGhostWalk(dt, playing && !S.settingsOpen);

    const dayT = World.dayTFromCycle(S.cycleTime);
    const L = World.lightState(dayT, S.weather, S.flash, S.time);
    S.light = L;

    const q = quality();
    const cssW = global.innerWidth, cssH = global.innerHeight;
    const aspect = cssW / Math.max(1, cssH);
    // Камера идёт по тем же сугробам, что рисует GPU (World.snowDrift — точная копия GLSL snowDrift).
    // Высота — симметричное сглаживание сугроба вокруг игрока (крест радиусом 0.42 м), без фазовой задержки:
    // мелкая рябь под ногами не превращается в «качку на волнах», а крупные надувы камера проходит честно.
    let driftTarget = 0;
    if (winterOn) {
      const rr = 0.42;
      driftTarget = (S.weather.winter || 0) * (0.34 * World.snowDrift(S.x, S.z) + 0.165 * (
        World.snowDrift(S.x + rr, S.z) + World.snowDrift(S.x - rr, S.z) + World.snowDrift(S.x, S.z + rr) + World.snowDrift(S.x, S.z - rr)));
    }
    S.eyeDrift = driftTarget;
    const eye = [S.x, World.height(S.x, S.z) + S.eyeDrift + 1.72 + bob, S.z];
    const cam = W.Renderer.computeCamera(eye, S.camYaw, S.camPitch, FOV, aspect);
    // Зимой пшеницы нет: квадродерево не строим и её проходы не рисуем (экономия CPU и GPU).
    if (winterOn) {
      S.nodes = [];
      S.nodeStats = { chunks: 0, byLod: [0, 0, 0, 0, 0], instances: 0, tested: 0, maxDist: q.maxDist };
    } else {
      const built = World.buildWheatNodes(S.x, S.z, cam.vp, q, { maxDist: q.maxDist });
      S.nodes = built.nodes; S.nodeStats = built.stats;
    }

    // Ливень дышит: интенсивность слегка гуляет волнами, как настоящие шквалы.
    const rainNow = clamp(S.weather.rain * (0.86 + 0.16 * Math.sin(S.time * 0.7) + 0.1 * Math.sin(S.time * 2.3 + 1.1)), 0, 1);
    // Зимой trample-текстура пшеницы не обновляется (снег идёт через патчи-отпечатки); летом — как раньше.
    if (!winterOn || stamps.length) renderer.updateTrample(dt, TRAMPLE_TILE, stamps, stamps.length, S.weather.winter, footX, footZ, 0);
    updatePrints(dt);
    let figRender = null;
    if (S.fig.state !== 'hidden') {
      const dive = S.fig.state === 'diving' ? clamp(S.fig.t / FIG_DIVE, 0, 1) : 0;
      figRender = {
        pos: [S.fig.x, World.height(S.fig.x, S.fig.z) - 0.03, S.fig.z],
        dive: dive * dive * (3 - 2 * dive),
        alpha: 1 - sstep(0.55, 1.0, dive),
        variant: S.fig.variant
      };
    }
    S.renderStats = renderer.render({
      quality: q, cam, eye, light: L, weather: S.weather, time: S.time, dt,
      nodes: S.nodes, rain: rainNow, snow: S.weather.snow, trampleTile: TRAMPLE_TILE, figure: figRender,
      gauss: S.trans.active ? S.trans.blur : 0, footCount: winterOn ? S.printCount : 0, footData: S.printArr, footStamps: S.printQueue
    });
    S.printQueue.length = 0;
    // Время JS-части кадра (сборка LOD-чанков, физика, подача команд WebGL). Всё остальное — GPU.
    S.cpuMs += (performance.now() - cpuT0 - S.cpuMs) * 0.08;
    if (S.renderStats) S.renderStats.cpuMs = S.cpuMs;

    // Звук погоды (не каждый кадр).
    audioTimer -= dt;
    if (audioTimer <= 0) {
      audioTimer = 0.2;
      // Метель: отдельные слои гула и завывания (blizzard 0..1) + усиленный ветер; в снегопад — лишь тихий шум. Сверчки зимой молчат.
      const blizz = clamp((S.weather.dark || 0) * (S.weather.winter || 0), 0, 1);
      audio.setWeather({
        wind: S.weather.wind, rain: Math.max(rainNow, S.weather.snow * (1 - blizz) * 0.12), storm: S.weather.storm * (1 - (L.winter || 0)),
        gust: S.weather.gust, night: L.nightK * (1 - (L.winter || 0)), snow: S.weather.snow, blizzard: blizz
      });
    }

    // Синхронизация панели настроек и отладки.
    uiTimer -= dt;
    if (uiTimer <= 0) {
      uiTimer = 0.12;
      updateDebug();
      if (S.settingsOpen) {
        const h = (((S.cycleTime / World.CYCLE_SECONDS) % 1 + 1) % 1) * 24;
        if (document.activeElement !== $('timeSlider')) $('timeSlider').value = String(h);
        $('timeOut').textContent = World.clockString(h / 24);
        updateSeekUi();
      }
    }
    debugTimer += dt;
    void debugTimer;
  }

  // ---------- Отладочный API ----------
  global.__wheat = {
    renderer,
    start() { enterPlay(false); },
    setTime(dayT) { S.cycleTime = World.cycleFromDayT(dayT); },
    // Отладочный API: setWeather — мгновенно и без перехода; setWinter/transition/blink — как у пользователя (с переходом).
    setWeather(id) { setWeather(id, true); if (!(World.WEATHER[id] && World.WEATHER[id].winter)) clearPrints(); },
    setWinter(id, instant) {
      if (!id || id === 'off') { applyWeatherChoice('clear', true); return; }
      if (instant) { if (S.trans.active) { S.trans.active = false; S.trans.blur = 0; } applyWeatherChoice(id, true); return; }
      chooseWeather(id);
    },
    transition(id) { chooseWeather(id); },
    blink() { chooseWeather((S.weatherTarget.winter || 0) > 0.5 ? 'clear' : 'winter'); },
    setRenderRes(v) { setRenderRes(Number(v)); },
    teleport(x, z) { S.x = x; S.z = z; S.vx = S.vz = 0; S.eyeDrift = 0; },
    setYaw(yaw, pitch) { S.yaw = yaw; S.camYaw = yaw; if (pitch != null) { S.pitch = pitch; S.camPitch = pitch; } },
    setPaused(p) { if (p) openSettings(); else closeSettings(); },
    setQuality(id) { setQuality(id); },
    setTimeSpeed(v) { setTimeSpeed(v); },
    spawnFigure(dist) { spawnFigure(dist); },
    ghostWalk() { ghostWalk(); },
    openSettings() { openSettings(); },
    closeSettings() { closeSettings(); },
    getStats() {
      const dayT = World.dayTFromCycle(S.cycleTime), L = S.light;
      return {
        mode: S.mode, dayT, clock: World.clockString(dayT), cycleTime: S.cycleTime, timeSpeed: S.timeSpeed,
        sunY: L ? L.sunY : null, isDay: L ? L.sunY > 0 : null,
        weather: S.weatherId, weatherCur: { wind: S.weather.wind, rain: S.weather.rain, storm: S.weather.storm, cloud: S.weather.cloud, fog: S.weather.fog },
        quality: S.qualityId, qualitySettings: quality(), renderRes: S.renderRes, resOptions: RES_OPTIONS,
        nodes: S.nodeStats, render: S.renderStats, trails: renderer.trails ? renderer.trails.list : [], fps: S.fps, fpsCap: FPS_CAP, frameMs: S.frameMs, gpu: renderer.gpu, gpuSoft: renderer.gpuSoft,
        player: { x: S.x, y: L ? World.height(S.x, S.z) + (S.weather.winter || 0) * World.snowDrift(S.x, S.z) + 1.72 : null, z: S.z, yaw: S.camYaw, pitch: S.camPitch, targetYaw: S.yaw, targetPitch: S.pitch }, resScale: S.resScale, loadScale: S.loadScale,
        figure: { state: S.fig.state, timer: S.fig.timer, x: S.fig.x, z: S.fig.z, variant: S.fig.variant, approach: S.fig.approach, spot: S.fig.spot },
        prints: S.printCount,
        winter: { on: +(S.weather.winter || 0).toFixed(2), enabled: S.winterEnabled, snow: +(S.weather.snow || 0).toFixed(2), dark: +(S.weather.dark || 0).toFixed(2), blinkCount: S.blinkCount, blinkT: +S.blinkT.toFixed(2), blinking: S.trans.active,
          transition: { active: S.trans.active, phase: S.trans.phase, t: +S.trans.t.toFixed(2), target: S.trans.target, toWinter: S.trans.toWinter, blur: +S.trans.blur.toFixed(2), covered: S.trans.covered } },
        audio: { started: audio.started, mode: audio.mode, external: audio.externalOn, tracks: audio.externalTracks.length, playlist: audio._slotCount(), slot: audio.externalIdx, includeGen: audio.includeGen, track: audio.audioEl ? String(audio.audioEl.currentSrc || audio.audioEl.src || '').split('/').pop() : '', playing: !!(audio.audioEl && !audio.audioEl.paused), t: audio.audioEl ? +(audio.audioEl.currentTime || 0).toFixed(1) : 0, dur: audio.audioEl && isFinite(audio.audioEl.duration) ? +audio.audioEl.duration.toFixed(1) : 0, whistle: !!(audio.whistleEl && !audio.whistleEl.paused), whistleCd: S.whistleCd, ghostTimer: S.ghostTimer, stepsSnow: audio.stepSnow, stepsWheat: audio.stepWheat, snowSamples: audio.snowBufs.length }
      };
    }
  };

  // Стартовая синхронизация интерфейса.
  $('autoWeather').checked = S.autoWeather;
  $('volMusic').value = String(Math.round(audio.vol.music * 100)); $('volMusicOut').textContent = String(Math.round(audio.vol.music * 100));
  $('volAmbience').value = String(Math.round(audio.vol.ambience * 100)); $('volAmbienceOut').textContent = String(Math.round(audio.vol.ambience * 100));
  $('volSfx').value = String(Math.round(audio.vol.sfx * 100)); $('volSfxOut').textContent = String(Math.round(audio.vol.sfx * 100));
  $('sensitivity').value = String(Math.round(S.sensitivity * 100)); $('sensitivityOut').textContent = S.sensitivity.toFixed(1);
  syncWeatherUi();
  syncSeg(timeSpeedRow, 'speed', S.timeSpeed);
  syncSeg(qualityRow, 'quality', S.qualityId);
  syncSeg(resRow, 'res', S.renderRes);

  requestAnimationFrame(frame);
})(window);
