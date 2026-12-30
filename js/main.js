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
  const S = {
    mode: 'menu',
    qualityId: World.QUALITY[saved.quality] ? saved.quality : 'high',
    cycleTime: 240, // 16:00 — до заката ~30 секунд при обычной скорости
    timeSpeed: [1, 10, 60].includes(saved.timeSpeed) ? saved.timeSpeed : 1,
    autoWeather: !!saved.autoWeather,
    weatherId: 'clear',
    weatherTarget: World.WEATHER.clear,
    weather: World.newWeatherState('clear'),
    autoWeatherIdx: 0, autoWeatherTimer: 46,
    yaw: 0.98, pitch: 0.015,
    x: 0, z: 0, vx: 0, vz: 0,
    stepAccum: 0, stepSide: 1,
    time: 0, hintTimer: 0,
    flash: 0, nextLightning: 3.5, pulseT: 0, pulseV: 0,
    fig: { state: 'hidden', timer: 60, t: 0, x: 0, z: 0, variant: 0, approach: 0 },
    whistleCd: 0, // свист со стороны силуэта — не чаще раза в 2 минуты
    ghostTimer: 100, // чужие шаги где-то рядом — случайно раз в ~2 минуты
    sensitivity: clamp((saved.sensitivity == null ? 100 : saved.sensitivity) / 100, 0.4, 2.4),
    fps: 60, frameMs: 16, resScale: 1, loadScale: 1, adaptTimer: 3,
    nodes: null, nodeStats: null, renderStats: null, light: null,
    settingsOpen: false, debugOn: false, locked: false, lockPending: false,
    save() {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({
          quality: S.qualityId, timeSpeed: S.timeSpeed, autoWeather: S.autoWeather, sensitivity: Math.round(S.sensitivity * 100)
        }));
      } catch (e) { /* приватный режим — просто не сохраняем */ }
    }
  };
  // Адаптивное качество: resScale снижает разрешение рендера, loadScale — дальность LOD-колец (меньше геометрии).
  // При штатных 1.0/1.0 отдаём исходный пресет без копирования.
  const quality = () => {
    const q = World.QUALITY[S.qualityId];
    if (S.resScale >= 0.999 && S.loadScale >= 0.999) return q;
    return Object.assign({}, q, {
      renderScale: q.renderScale * S.resScale,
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
    else if (info.external) trackStatusEl.textContent = 'ваш трек ' + ((info.index || 0) + 1) + ' из ' + (info.total || 1);
    else trackStatusEl.textContent = 'оригинальная генеративная эмбиент-тема';
  };

  const manifest = (Array.isArray(global.WHEAT_MUSIC_TRACKS) ? global.WHEAT_MUSIC_TRACKS : [])
    .filter((t) => t && typeof t.src === 'string' && t.src)
    .map((t) => ({ title: t.title || String(t.src).split('/').pop().replace(/\.[^.]+$/, ''), src: t.src }));
  if (manifest.length) audio.externalTracks = manifest.slice();

  // Первый жест на странице тихо запускает звук (в меню музыка приглушена).
  const unlockOnce = () => { audio.unlock(); };
  global.addEventListener('pointerdown', unlockOnce, { passive: true });
  global.addEventListener('keydown', unlockOnce, { passive: true });

  // ---------- HUD (только подсказка и отладочная статистика) ----------
  const hintEl = $('hint');

  function updateDebug() {
    if (!S.debugOn || !S.renderStats || !S.nodeStats) return;
    const r = S.renderStats, n = S.nodeStats, dayT = World.dayTFromCycle(S.cycleTime);
    debugEl.textContent = [
      'FPS ' + S.fps.toFixed(0) + '  кадр ' + S.frameMs.toFixed(1) + ' мс  ' + quality().name + '  ' + r.width + '×' + r.height + (r.hdr ? ' HDR' : ' LDR'),
      'время ' + World.clockString(dayT) + ' (dayT ' + dayT.toFixed(3) + ')  ' + S.weatherTarget.id + '  погода: ветер ' + S.weather.wind.toFixed(2) + ' дождь ' + S.weather.rain.toFixed(2) + ' гроза ' + S.weather.storm.toFixed(2),
      'чанки ' + n.chunks + ' (LOD0..4: ' + n.byLod.join(' / ') + ')  проверено ' + n.tested + '  дальность ' + n.maxDist + ' м',
      'кустов ' + n.instances + '  треугольников ' + Math.round(r.triangles).toLocaleString('ru-RU') + '  вызовов ' + r.drawCalls + '  теней-кастеров ' + r.shadowCasters,
      'тени ' + (r.shadowOn ? 'вкл' : 'выкл') + '  позиция ' + S.x.toFixed(1) + ', ' + S.z.toFixed(1) + '  высота ' + (S.light ? (S.light.sunY).toFixed(2) : '') + ' (солнце)'
    ].join('\n');
  }

  // ---------- Погода / время ----------
  const weatherRow = $('weatherRow'), timeSpeedRow = $('timeSpeedRow'), qualityRow = $('qualityRow');
  function syncSeg(row, attr, val) {
    for (const b of row.querySelectorAll('button')) b.classList.toggle('on', b.dataset[attr] === String(val));
  }
  function setWeather(id, fast) {
    if (!World.WEATHER[id]) return;
    S.weatherId = id; S.weatherTarget = World.WEATHER[id];
    S.autoWeatherTimer = 46;
    S.nextLightning = Math.min(S.nextLightning, 2.0);
    syncSeg(weatherRow, 'weather', id);
    if (fast) World.stepWeather(S.weather, S.weatherTarget, 1, 6);
  }
  function nextWeather() {
    const i = World.WEATHER_ORDER.indexOf(S.weatherId);
    setWeather(World.WEATHER_ORDER[(i + 1) % World.WEATHER_ORDER.length]);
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
  function setTimeByHours(h) {
    S.cycleTime = (((h / 24) % 1 + 1) % 1) * World.CYCLE_SECONDS;
    $('timeSlider').value = String(h);
    $('timeOut').textContent = World.clockString(h / 24);
  }

  weatherRow.addEventListener('click', (e) => { const b = e.target.closest('button[data-weather]'); if (b) setWeather(b.dataset.weather); });
  timeSpeedRow.addEventListener('click', (e) => { const b = e.target.closest('button[data-speed]'); if (b) setTimeSpeed(Number(b.dataset.speed)); });
  qualityRow.addEventListener('click', (e) => { const b = e.target.closest('button[data-quality]'); if (b) setQuality(b.dataset.quality); });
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
    syncSeg(weatherRow, 'weather', S.weatherId);
    syncSeg(timeSpeedRow, 'speed', S.timeSpeed);
    syncSeg(qualityRow, 'quality', S.qualityId);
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
  function switchMusic(dir) {
    audio.unlock();
    if (audio.externalTracks.length) audio.nextTrack(dir);
    else if (manifest.length) audio.setExternalTracks(manifest, true);
    else audio.nextTrack(dir);
  }
  $('prevTrack').addEventListener('click', () => switchMusic(-1));
  $('nextTrack').addEventListener('click', () => switchMusic(1));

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
    if (audio.externalTracks.length && !audio.externalOn) audio.playExternal(0);
    audio.setMode('play');
    S.mode = 'playing';
    S.hintTimer = 0;
    S.fig.state = 'hidden'; S.fig.timer = 60; S.fig.t = 0; S.fig.approach = 0; S.whistleCd = 0;
    S.ghostTimer = 70 + Math.random() * 50;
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
    if (c === 'Digit1') setWeather('clear');
    else if (c === 'Digit2') setWeather('windy');
    else if (c === 'Digit3') setWeather('rain');
    else if (c === 'Digit4') setWeather('storm');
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
  const FOV = 68 * Math.PI / 180;
  const stamps = [];
  let lastNow = performance.now();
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

  // Раз в минуту позади игрока вдали появляется тёмный силуэт человека (случайный из шести).
  // Стоит и смотрит; как только игрок делает пару шагов в его сторону — сразу ныряет вниз в пшеницу.
  function spawnFigure(distArg) {
    const f = S.fig, a = S.yaw + Math.PI + (Math.random() - 0.5) * 1.0; // строго позади, с разбросом в стороны
    const dist = distArg || (62 + Math.random() * 34); // далеко в пшенице, не рядом с игроком
    const nf = (global.WHEAT_SILHOUETTES || []).length || 1;
    f.x = S.x - Math.sin(a) * dist; f.z = S.z - Math.cos(a) * dist;
    f.variant = Math.floor(Math.random() * nf);
    f.state = 'standing'; f.approach = 0; f.t = 0;
    // Раз в 2 минуты вместе с силуэтом с его стороны раздаётся женский свист (панорама по направлению).
    if (S.whistleCd <= 0) {
      S.whistleCd = 120;
      const dx = f.x - S.x, dz = f.z - S.z, dl = Math.hypot(dx, dz) || 1;
      audio.whistle(((dx * Math.cos(S.yaw) - dz * Math.sin(S.yaw)) / dl) * 0.9);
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
      const dx = f.x - S.x, dz = f.z - S.z, dl = Math.hypot(dx, dz) || 1;
      const mvx = S.vx * dt, mvz = S.vz * dt, ml = Math.hypot(mvx, mvz);
      if (ml > 1e-5) {
        const toward = (dx * mvx + dz * mvz) / (dl * ml);
        if (toward > 0.4) f.approach += ml; else f.approach = Math.max(0, f.approach - ml * 0.5);
      }
      // Игрок повернулся в его сторону (взгляд в конусе ~28°) — силуэт тут же уходит вниз в пшеницу.
      const facing = ((f.x - S.x) * -Math.sin(S.yaw) + (f.z - S.z) * -Math.cos(S.yaw)) / dl;
      // Прошёл в его сторону ~2 метра (или подошёл вплотную) — тоже ныряет вниз.
      if (facing > 0.88 || f.approach >= 2.0 || dl < 4.5) { f.state = 'diving'; f.t = 0; }
    } else if (f.state === 'diving') {
      f.t += dt;
      if (f.t >= 0.5) { f.state = 'hidden'; f.t = 0; }
    }
  }

  // Чужие шаги: раз в ~2 минуты случайно кто-то проходит по пшенице позади или с одного из боков.
  function ghostWalk() {
    const side = Math.random() < 0.5 ? -1 : 1;
    if (Math.random() < 0.42) audio.phantomWalk((Math.random() - 0.5) * 0.5, 1); // позади
    else audio.phantomWalk(side * (0.55 + Math.random() * 0.3), 0.25 + Math.random() * 0.35); // сбоку
  }
  function updateGhostWalk(dt, active) {
    if (!active) return;
    S.ghostTimer -= dt;
    if (S.ghostTimer <= 0) { S.ghostTimer = 95 + Math.random() * 65; ghostWalk(); }
  }

  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - lastNow) / 1000; lastNow = now;
    if (!(dt > 0)) dt = 0.016;
    if (dt > 0.1) dt = 0.1;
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

    // Игрок.
    stamps.length = 0;
    let speedK = 0, bob = 0;
    if (playing && !S.settingsOpen) {
      const fwd = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
      const strafe = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
      const sprint = !!(keys.ShiftLeft || keys.ShiftRight);
      const sy = Math.sin(S.yaw), cy = Math.cos(S.yaw);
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
      const moved = Math.hypot(dx, dz);
      speedK = clamp(Math.hypot(S.vx, S.vz) / 2.15, 0, 1.9);
      const stride = sprint ? 2.25 : 1.72;
      if (moved > 1e-5) {
        S.stepAccum += moved;
        if (S.stepAccum >= stride) {
          S.stepAccum -= stride;
          S.stepSide = -S.stepSide;
          audio.footstep({ speed: clamp(speedK * 0.6, 0.25, 1), wet: S.light ? S.light.wetness : 0, side: S.stepSide });
          const rx = cy, rz = -sy;
          stamps.push([S.x + rx * S.stepSide * 0.17, S.z + rz * S.stepSide * 0.17, 0.33, 0.95]);
        }
        bob = Math.sin((S.stepAccum / stride) * Math.PI) * 0.028 * clamp(speedK, 0, 1.4);
      }
      // Постоянное приминание вокруг идущего: широкий плотный след без разрывов между шагами.
      stamps.push([S.x, S.z, 0.56, 0.86 + 0.1 * clamp(speedK, 0, 1.2)]);
    }
    updateFigure(dt, playing && !S.settingsOpen);
    updateGhostWalk(dt, playing && !S.settingsOpen);

    const dayT = World.dayTFromCycle(S.cycleTime);
    const L = World.lightState(dayT, S.weather, S.flash, S.time);
    S.light = L;

    const q = quality();
    const cssW = global.innerWidth, cssH = global.innerHeight;
    const aspect = cssW / Math.max(1, cssH);
    const eye = [S.x, World.height(S.x, S.z) + 1.72 + bob, S.z];
    const cam = W.Renderer.computeCamera(eye, S.yaw, S.pitch, FOV, aspect);
    const built = World.buildWheatNodes(S.x, S.z, cam.vp, q, { maxDist: q.maxDist });
    S.nodes = built.nodes; S.nodeStats = built.stats;

    // Ливень дышит: интенсивность слегка гуляет волнами, как настоящие шквалы.
    const rainNow = clamp(S.weather.rain * (0.86 + 0.16 * Math.sin(S.time * 0.7) + 0.1 * Math.sin(S.time * 2.3 + 1.1)), 0, 1);
    renderer.updateTrample(dt, TRAMPLE_TILE, stamps, stamps.length);
    let figRender = null;
    if (S.fig.state !== 'hidden') {
      const dive = S.fig.state === 'diving' ? clamp(S.fig.t / 0.5, 0, 1) : 0;
      figRender = {
        pos: [S.fig.x, World.height(S.fig.x, S.fig.z) - 0.03, S.fig.z],
        dive: dive * dive * (3 - 2 * dive),
        alpha: 1 - sstep(0.55, 1.0, dive),
        variant: S.fig.variant
      };
    }
    S.renderStats = renderer.render({
      quality: q, cam, eye, light: L, weather: S.weather, time: S.time,
      nodes: S.nodes, rain: rainNow, trampleTile: TRAMPLE_TILE, figure: figRender
    });

    // Звук погоды (не каждый кадр).
    audioTimer -= dt;
    if (audioTimer <= 0) {
      audioTimer = 0.2;
      audio.setWeather({ wind: S.weather.wind, rain: rainNow, storm: S.weather.storm, gust: S.weather.gust, night: L.nightK });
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
    setWeather(id) { setWeather(id, true); },
    teleport(x, z) { S.x = x; S.z = z; S.vx = S.vz = 0; },
    setYaw(yaw, pitch) { S.yaw = yaw; if (pitch != null) S.pitch = pitch; },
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
        quality: S.qualityId, qualitySettings: quality(),
        nodes: S.nodeStats, render: S.renderStats, fps: S.fps, frameMs: S.frameMs,
        player: { x: S.x, y: L ? World.height(S.x, S.z) + 1.72 : null, z: S.z, yaw: S.yaw, pitch: S.pitch }, resScale: S.resScale, loadScale: S.loadScale,
        figure: { state: S.fig.state, timer: S.fig.timer, x: S.fig.x, z: S.fig.z, variant: S.fig.variant, approach: S.fig.approach },
        audio: { started: audio.started, mode: audio.mode, external: audio.externalOn, tracks: audio.externalTracks.length, track: audio.audioEl ? String(audio.audioEl.currentSrc || audio.audioEl.src || '').split('/').pop() : '', playing: !!(audio.audioEl && !audio.audioEl.paused), t: audio.audioEl ? +(audio.audioEl.currentTime || 0).toFixed(1) : 0, whistle: !!(audio.whistleEl && !audio.whistleEl.paused), whistleCd: S.whistleCd, ghostTimer: S.ghostTimer }
      };
    }
  };

  // Стартовая синхронизация интерфейса.
  $('autoWeather').checked = S.autoWeather;
  $('volMusic').value = String(Math.round(audio.vol.music * 100)); $('volMusicOut').textContent = String(Math.round(audio.vol.music * 100));
  $('volAmbience').value = String(Math.round(audio.vol.ambience * 100)); $('volAmbienceOut').textContent = String(Math.round(audio.vol.ambience * 100));
  $('volSfx').value = String(Math.round(audio.vol.sfx * 100)); $('volSfxOut').textContent = String(Math.round(audio.vol.sfx * 100));
  $('sensitivity').value = String(Math.round(S.sensitivity * 100)); $('sensitivityOut').textContent = S.sensitivity.toFixed(1);
  syncSeg(weatherRow, 'weather', S.weatherId);
  syncSeg(timeSpeedRow, 'speed', S.timeSpeed);
  syncSeg(qualityRow, 'quality', S.qualityId);

  requestAnimationFrame(frame);
})(window);
