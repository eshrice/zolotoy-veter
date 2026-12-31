/* Мир: бесконечное пшеничное поле, время суток (ровно 3 мин день + 3 мин ночь), погода, квадродерево LOD. */
(function (global) {
  'use strict';
  const W = global.Wheat = global.Wheat || {};
  const { clamp, sstep, mix3, add3, scale3, norm3, dot3, frustumFromVP, aabbInFrustum, distPointAABB } = W.M;

  const DAY_SECONDS = 180;
  const NIGHT_SECONDS = 180;
  const CYCLE_SECONDS = DAY_SECONDS + NIGHT_SECONDS; // 360 с: солнце над горизонтом ровно половину цикла

  // Аналитический рельеф. Тот же код продублирован в GLSL (TERRAIN_GLSL в shaders.js).
  function height(x, z) {
    return 6.0 * Math.sin(x * 0.0065 + 0.4) * Math.cos(z * 0.0055 - 0.2)
      + 2.6 * Math.sin((x * 0.72 + z * 0.58) * 0.013 + 1.3)
      + 0.75 * Math.sin(x * 0.052 + z * 0.043 + 0.7) * Math.cos(z * 0.047 - x * 0.031)
      + 0.16 * Math.sin(x * 0.21 + 1.1) * Math.cos(z * 0.19 + 0.5);
  }

  const WEATHER = {
    clear: { id: 'clear', name: 'Ясно', wind: 0.22, rain: 0, storm: 0, cloud: 0.50, fog: 1.0, gust: 0.25, snow: 0, winter: 0, dark: 0 },
    windy: { id: 'windy', name: 'Ветрено', wind: 0.78, rain: 0, storm: 0.08, cloud: 0.42, fog: 0.95, gust: 0.82, snow: 0, winter: 0, dark: 0 },
    rain: { id: 'rain', name: 'Дождь', wind: 0.55, rain: 0.82, storm: 0.42, cloud: 0.20, fog: 1.65, gust: 0.55, snow: 0, winter: 0, dark: 0 },
    storm: { id: 'storm', name: 'Гроза', wind: 1.05, rain: 1.0, storm: 0.92, cloud: 0.16, fog: 2.15, gust: 1.0, snow: 0, winter: 0, dark: 0 },
    // Зима: snow — интенсивность снегопада, winter — снежный покров, dark — «тёмная метель».
    winter: { id: 'winter', name: 'Зима', wind: 0.22, rain: 0, storm: 0, cloud: 0.46, fog: 1.15, gust: 0.25, snow: 0, winter: 1, dark: 0 },
    snowfall: { id: 'snowfall', name: 'Снегопад', wind: 0.52, rain: 0, storm: 0, cloud: 0.16, fog: 2.25, gust: 0.5, snow: 0.82, winter: 1, dark: 0 },
    blizzard: { id: 'blizzard', name: 'Метель', wind: 1.70, rain: 0, storm: 0.45, cloud: 0.05, fog: 6.3, gust: 1.55, snow: 1.0, winter: 1, dark: 0.88 }
  };
  // Точная JS-копия GLSL snowDrift (COMMON в shaders.js): по ней камера идёт по тем же сугробам, что рисует GPU.
  const fract = (x) => x - Math.floor(x);
  function hash12(x, y) {
    let px = fract(x * 0.1031), py = fract(y * 0.1031);
    const d = px * (py + 33.33) + py * (px + 33.33) + px * (px + 33.33);
    px += d; py += d;
    return fract((px + py) * px);
  }
  function vnoise(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    let fx = x - ix, fy = y - iy;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const a = hash12(ix, iy), b = hash12(ix + 1, iy), c = hash12(ix, iy + 1), d = hash12(ix + 1, iy + 1);
    const top = a + (b - a) * fx, bot = c + (d - c) * fx;
    return top + (bot - top) * fy;
  }
  function fbm3(x, y) {
    let v = 0, a = 0.5;
    for (let i = 0; i < 3; i++) {
      v += a * vnoise(x, y);
      const nx = 1.6 * x - 1.2 * y + 1.7, ny = 1.2 * x + 1.6 * y + 9.2;
      x = nx; y = ny; a *= 0.5;
    }
    return v / 0.875;
  }
  function snowDrift(px, pz) {
    const qx = px * 0.82 + pz * 0.57, qy = -px * 0.57 + pz * 0.82;
    const a = fbm3(qx * 0.030 + 1.7, qy * 0.050 + 4.2);
    const b = fbm3(qx * 0.075 + 8.1, qy * 0.110 + 2.3);
    const c = fbm3(qx * 0.17 + 2.4, qy * 0.23 + 6.6);
    const dune = sstep(0.26, 0.80, a), crest = sstep(0.30, 0.78, b);
    const rip = Math.sin(qy * 0.42 + qx * 0.10 + b * 7.0 + a * 3.0) * 0.5 + 0.5;
    const d = dune * (1.15 + 0.85 * b + 0.45 * crest) + 0.42 * dune * crest + 0.36 * (b - 0.35) + 0.16 * (c - 0.5);
    // 1.70 — очень высокие сугробы: в среднем ~1.5 м, гребни до ~5 м (то же умножение в GLSL snowDrift).
    return (Math.max(d, 0) + 0.022 * rip * dune) * 1.70;
  }

  const WEATHER_ORDER = ['clear', 'windy', 'rain', 'storm', 'winter', 'snowfall', 'blizzard'];
  const AUTO_WEATHER = ['clear', 'windy', 'clear', 'rain', 'windy', 'storm', 'rain', 'windy'];

  const QUALITY = {
    low: { id: 'low', name: 'Низкое', renderScale: 0.72, dprCap: 1.0, densityMul: 0.62, maxDist: 400, shadows: false, shadowSize: 1024, bloom: true, fxaa: true, rainCount: 2200, thresholds: [7, 22, 60, 150] },
    medium: { id: 'medium', name: 'Среднее', renderScale: 0.88, dprCap: 1.0, densityMul: 0.82, maxDist: 520, shadows: true, shadowSize: 1024, bloom: true, fxaa: true, rainCount: 3600, thresholds: [8, 27, 72, 175] },
    high: { id: 'high', name: 'Высокое', renderScale: 1.0, dprCap: 1.25, densityMul: 1.0, maxDist: 620, shadows: true, shadowSize: 1536, bloom: true, fxaa: true, rainCount: 5000, thresholds: [8.5, 30, 82, 195] },
    ultra: { id: 'ultra', name: 'Ультра', renderScale: 1.12, dprCap: 1.5, densityMul: 1.2, maxDist: 740, shadows: true, shadowSize: 2048, bloom: true, fxaa: true, rainCount: 6500, thresholds: [9.5, 33, 90, 212] }
  };
  // Плотность кустов на м² для LOD 0..4: вблизи — 4 стебля с колосьями (LOD0), дальше — всё более
  // редкие и простые карточки (они шире, поэтому разрежение не даёт проплешин).
  const LOD_DENSITY = [12.5, 11.5, 2.4, 0.68, 0.085];

  function newWeatherState(id) {
    const p = WEATHER[id] || WEATHER.clear;
    return { id: p.id, name: p.name, wind: p.wind, rain: p.rain, storm: p.storm, cloud: p.cloud, fog: p.fog, gust: p.gust, snow: p.snow, winter: p.winter, dark: p.dark };
  }

  function stepWeather(cur, target, dt, speed) {
    const k = 1 - Math.exp(-dt * (speed || 0.35));
    for (const key of ['wind', 'rain', 'storm', 'cloud', 'fog', 'gust', 'snow', 'winter', 'dark']) cur[key] += (target[key] - cur[key]) * k;
    cur.id = target.id; cur.name = target.name;
    return cur;
  }

  // cycleTime в секундах [0, 360): 0 — полночь, 90 — рассвет, 180 — полдень, 270 — закат.
  function dayTFromCycle(cycleTime) { return ((cycleTime / CYCLE_SECONDS) % 1 + 1) % 1; }
  function cycleFromDayT(dayT) { return ((dayT % 1 + 1) % 1) * CYCLE_SECONDS; }
  function clockString(dayT) {
    const h = ((dayT % 1 + 1) % 1) * 24;
    const hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  // Состояние освещения/неба/погоды. Возвращает всё, что нужно шейдерам и HUD.
  function lightState(dayT, weather, flash, timeSec) {
    const sunAng = (dayT - 0.25) * Math.PI * 2;
    const sx = Math.cos(sunAng) * 0.85, sy = Math.sin(sunAng) * 0.92, sz = -0.42 - 0.15 * Math.sin(sunAng);
    const sunDir = norm3([sx, sy, sz]);
    const moonDir = norm3([-sx, -sy, -sz + 0.26]);
    const sunY = sunDir[1], moonY = moonDir[1];

    const dayK = sstep(-0.06, 0.22, sunY);
    const nightK = 1 - sstep(-0.16, 0.02, sunY);
    const goldK = Math.exp(-Math.pow((sunY - 0.06) / 0.17, 2));
    const st = clamp(weather.storm, 0, 1), rain = clamp(weather.rain, 0, 1), wind = clamp(weather.wind, 0, 1.7);
    // Зима: winter — снежный покров (0..1), snow — снегопад, dark — «тёмная метель».
    const winter = clamp(weather.winter || 0, 0, 1), snow = clamp(weather.snow || 0, 0, 1), dark = clamp(weather.dark || 0, 0, 1);
    const blizzard = clamp(dark * winter, 0, 1);
    const overcast = clamp(st * 0.86 + rain * 0.22 + snow * 0.22 * winter, 0, 1);
    // В метель мир заметно темнеет (~0.45 от дневной яркости), но днём это всё ещё свинцовый день, а не ночь.
    const dk = 1 - 0.58 * dark * winter;

    // Солнце и луна как источники света (зимой — яркое почти белое солнце и приглушённая синяя луна).
    // Видимость светил (sunVis/moonVis) обязательна и в зимней ветке: иначе ночью «солнце» под горизонтом
    // перебивало луну по яркости, и зимние ночи оставались без направленного света вовсе.
    let sunCol = scale3(mix3([1.24, 0.46, 0.16], [1.18, 1.02, 0.82], sstep(0.03, 0.40, sunY)), sstep(-0.075, 0.035, sunY));
    let moonCol = scale3([0.25, 0.34, 0.56], sstep(0.0, 0.2, moonY) * 0.95);
    if (winter > 0.001) {
      const sunVis = sstep(-0.075, 0.035, sunY), moonVis = sstep(0.0, 0.2, moonY);
      sunCol = mix3(sunCol, scale3([1.10, 1.04, 0.96], sunVis * 1.10), winter);
      moonCol = mix3(moonCol, scale3([0.120, 0.135, 0.165], moonVis), winter);
    }
    sunCol = scale3(sunCol, dk); moonCol = scale3(moonCol, dk);
    const sunPow = Math.max(sunCol[0], sunCol[1], sunCol[2]);
    const moonPow = Math.max(moonCol[0], moonCol[1], moonCol[2]);
    const useSun = sunPow >= moonPow;
    const lightDir = useSun ? sunDir : moonDir;
    const lightCol = scale3(useSun ? sunCol : moonCol, (1 - overcast * 0.72) * (1 - 0.5 * blizzard));
    // В снегопад и метель солнце закрыто: карта теней не считается и не рисуется (экономия кадра).
    const shadowStrength = (useSun ? sstep(0.02, 0.12, sunY) : sstep(0.04, 0.2, moonY)) * (1 - overcast * 0.65) * (1 - snow * 0.85 * winter) * (1 - blizzard);

    // Небо: ночь → день → золотой час.
    let zen = mix3([0.006, 0.011, 0.035], [0.065, 0.23, 0.66], dayK);
    let hor = mix3([0.028, 0.044, 0.092], [0.60, 0.77, 0.94], dayK);
    let fog = mix3([0.026, 0.040, 0.078], [0.66, 0.78, 0.90], dayK);
    zen = mix3(zen, [0.14, 0.17, 0.46], goldK * 0.86);
    hor = mix3(hor, [1.12, 0.48, 0.20], goldK * 0.9);
    fog = mix3(fog, [0.92, 0.52, 0.30], goldK * 0.86);

    // Облака: цвета до тонмаппинга.
    let cloudLit = mix3([0.15, 0.20, 0.33], [1.06, 1.05, 1.00], dayK);
    let cloudShade = mix3([0.016, 0.025, 0.048], [0.34, 0.43, 0.60], dayK);
    let cloudRim = mix3([0.28, 0.36, 0.56], [0.94, 0.91, 0.83], dayK);
    cloudLit = mix3(cloudLit, [1.46, 0.84, 0.50], goldK * 0.92);
    cloudShade = mix3(cloudShade, [0.30, 0.24, 0.38], goldK * 0.9);
    cloudRim = mix3(cloudRim, [1.38, 0.76, 0.40], goldK * 0.9);

    // Гроза/дождь: свинцовое небо.
    const lumDay = 0.25 + 0.75 * dayK;
    const stZen = scale3([0.045, 0.055, 0.085], lumDay + 0.1);
    const stHor = scale3([0.21, 0.24, 0.30], lumDay + 0.1);
    const stFog = scale3([0.24, 0.27, 0.32], lumDay + 0.1);
    zen = mix3(zen, stZen, overcast * 0.9);
    hor = mix3(hor, stHor, overcast * 0.88);
    fog = mix3(fog, stFog, overcast * 0.86);
    cloudLit = mix3(cloudLit, scale3([0.24, 0.27, 0.33], lumDay + 0.08), overcast * 0.88);
    cloudShade = mix3(cloudShade, scale3([0.036, 0.042, 0.058], lumDay + 0.08), overcast * 0.88);
    cloudRim = mix3(cloudRim, scale3([0.32, 0.35, 0.42], lumDay + 0.08), overcast * 0.8);

    // Зимняя палитра: холодное небо, светлая дымка, серо-белые облака; в метель всё темнеет и уходит в свинцовую мглу.
    if (winter > 0.001) {
      const wZen = mix3([0.011, 0.017, 0.044], [0.21, 0.32, 0.52], dayK);
      const wHor = mix3([0.045, 0.062, 0.108], [0.70, 0.79, 0.90], dayK);
      const wFog = mix3([0.050, 0.070, 0.118], [0.74, 0.82, 0.92], dayK);
      const wCL = mix3([0.10, 0.13, 0.21], [0.90, 0.94, 1.02], dayK);
      const wCS = mix3([0.032, 0.042, 0.070], [0.40, 0.46, 0.56], dayK);
      const wCR = mix3([0.18, 0.23, 0.34], [0.88, 0.92, 1.00], dayK);
      zen = scale3(mix3(zen, wZen, winter), dk);
      hor = scale3(mix3(hor, wHor, winter), dk);
      fog = scale3(mix3(fog, wFog, winter), dk);
      cloudLit = scale3(mix3(cloudLit, wCL, winter), dk);
      cloudShade = scale3(mix3(cloudShade, wCS, winter), dk);
      cloudRim = scale3(mix3(cloudRim, wCR, winter), dk);
      // Снегопад: ровное молочно-серое небо и горизонт, без солнечных пятен.
      const sf = clamp(snow * (1 - blizzard), 0, 1);
      const sfZen = scale3([0.34, 0.40, 0.50], 0.42 + 0.58 * dayK);
      const sfFog = scale3([0.62, 0.68, 0.78], 0.36 + 0.64 * dayK);
      zen = mix3(zen, scale3(sfZen, dk), sf * 0.72);
      hor = mix3(hor, scale3(sfFog, dk), sf * 0.80);
      fog = mix3(fog, scale3(sfFog, dk), sf * 0.82);
      cloudLit = mix3(cloudLit, scale3([0.56, 0.62, 0.72], 0.42 + 0.58 * dayK), sf * 0.75);
      cloudShade = mix3(cloudShade, scale3([0.24, 0.29, 0.38], 0.42 + 0.58 * dayK), sf * 0.75);
      // Метель: плотная свинцово-серая мгла, сходящаяся с туманом у горизонта (видимость ~35–50 м).
      // Днём мгла светлее снега под ногами (стена снега), ночью — тёмно-синяя, с едва читаемым силуэтом башни.
      if (blizzard > 0.001) {
        const bzZen = mix3([0.024, 0.036, 0.072], [0.23, 0.27, 0.34], dayK);
        const bzFog = mix3([0.078, 0.100, 0.155], [0.43, 0.47, 0.54], dayK);
        const bzCL = mix3([0.085, 0.105, 0.150], [0.46, 0.50, 0.57], dayK);
        const bzCS = mix3([0.024, 0.034, 0.058], [0.23, 0.26, 0.32], dayK);
        zen = mix3(zen, bzZen, blizzard * 0.92);
        hor = mix3(hor, bzFog, blizzard * 0.96);
        fog = mix3(fog, bzFog, blizzard * 0.98);
        cloudLit = mix3(cloudLit, bzCL, blizzard * 0.9);
        cloudShade = mix3(cloudShade, bzCS, blizzard * 0.9);
        cloudRim = mix3(cloudRim, bzCL, blizzard * 0.9);
      }
    }

    if (flash > 0) {
      const f = flash;
      zen = add3(zen, [0.30 * f, 0.34 * f, 0.44 * f]);
      hor = add3(hor, [0.45 * f, 0.50 * f, 0.62 * f]);
      fog = add3(fog, [0.32 * f, 0.36 * f, 0.46 * f]);
      cloudLit = add3(cloudLit, [0.95 * f, 1.02 * f, 1.20 * f]);
      cloudShade = add3(cloudShade, [0.30 * f, 0.34 * f, 0.44 * f]);
      cloudRim = add3(cloudRim, [0.6 * f, 0.68 * f, 0.85 * f]);
    }

    // Рассеянный свет (полусферный ambient, как в референсе, но с тёплым отскоком от поля).
    let ambTop = mix3([0.06, 0.085, 0.17], [0.30, 0.39, 0.58], dayK);
    let ambBot = mix3([0.028, 0.038, 0.07], [0.13, 0.13, 0.14], dayK);
    ambTop = add3(ambTop, [0.12, 0.055, 0.025].map((v) => v * goldK));
    ambBot = add3(ambBot, [0.12, 0.06, 0.022].map((v) => v * goldK));
    const ambMul = 1 - overcast * 0.45;
    ambTop = scale3(ambTop, ambMul);
    ambBot = scale3(ambBot, ambMul);
    // Зимой снег ярко рассеивает свет: холодный светлый ambient и в солнечный день, и в сумерки.
    if (winter > 0.001) {
      const wTop = mix3([0.050, 0.056, 0.068], [0.42, 0.47, 0.58], dayK);
      const wBot = mix3([0.034, 0.038, 0.046], [0.30, 0.33, 0.39], dayK);
      ambTop = scale3(mix3(ambTop, wTop, winter), dk);
      ambBot = scale3(mix3(ambBot, wBot, winter), dk);
      // Снежная мгла днём подсвечивает снег рассеянным светом, чтобы земля не проваливалась в чёрное.
      if (blizzard > 0.001) {
        const bzAmbT = mix3([0.075, 0.095, 0.155], [0.30, 0.33, 0.39], dayK);
        const bzAmbB = mix3([0.052, 0.066, 0.105], [0.22, 0.24, 0.28], dayK);
        ambTop = mix3(ambTop, bzAmbT, blizzard * winter);
        ambBot = mix3(ambBot, bzAmbB, blizzard * winter);
      }
    }

    const snowFog = 0.0011 * snow + 0.0017 * dark;
    const fogDensity = (0.00032 + 0.00007 * nightK + 0.00034 * rain + 0.00052 * st + snowFog) * weather.fog * (1 + 0.25 * wind * weather.gust);
    const wetness = clamp(rain * 1.25, 0, 1);

    // Ветер: направление медленно гуляет, сила = базовая + порывы.
    const wa = 0.72 + Math.sin((timeSec || 0) * 0.013) * 0.35 + Math.sin((timeSec || 0) * 0.0041 + 1.7) * 0.25;
    const windDir = [Math.cos(wa), Math.sin(wa)];
    const windStrength = 0.26 + wind * 1.04;
    const gust = 0.22 + weather.gust * 0.8;

    // Звёзды видны ночью и тем лучше, чем яснее небо.
    const stars = nightK * clamp(1 - overcast * 1.25, 0, 1) * (1 - clamp(snow * 1.3 + dark, 0, 1));
    const cloudSpeed = 0.55 + wind * 0.9;

    return {
      sunDir, moonDir, sunY, moonY, lightDir, lightCol, shadowStrength, dayK, nightK, goldK: goldK * (1 - winter),
      overcast, wetness, winter, snow, dark, blizzard, beacon: clamp(blizzard * 1.15, 0, 1),
      zenith: zen, horizon: hor, fogColor: fog, fogDensity,
      cloudLit, cloudShade, cloudRim, cloudThreshold: weather.cloud, stars, cloudSpeed,
      ambTop, ambBot, sunCol, moonCol, flash: flash || 0,
      windDir, windStrength, gust, windMs: windStrength * 8.2
    };
  }

  // Строит узлы квадродерева вокруг камеры: бесшовные LOD-кольца, каждый узел отсекается пирамидой видимости.
  function buildWheatNodes(camX, camZ, vp, quality, opts) {
    opts = opts || {};
    const frustum = frustumFromVP(vp);
    const maxDist = opts.maxDist || quality.maxDist;
    const densMul = Math.sqrt(quality.densityMul || 1);
    const th = quality.thresholds || [16, 44, 108, 235];
    const nodes = [];
    const ROOT = 2048;
    // Корневые квадраты 2048 м берём по всей области видимости вокруг камеры (обычно 1, у границы ячеек — 2–4),
    // иначе у границы ячейки поле обрывалось бы впереди или при уходе в отрицательные координаты пропадало целиком.
    const ix0 = Math.floor((camX - maxDist) / ROOT), ix1 = Math.floor((camX + maxDist) / ROOT);
    const iz0 = Math.floor((camZ - maxDist) / ROOT), iz1 = Math.floor((camZ + maxDist) / ROOT);
    const density = LOD_DENSITY.map((d) => d * densMul * densMul);
    let tested = 0;

    function visit(cx, cz, size) {
      const half = size * 0.5;
      const minX = cx - half, maxX = cx + half, minZ = cz - half, maxZ = cz + half;
      const dist = distPointAABB(camX, camZ, minX, minZ, maxX, maxZ);
      if (dist > maxDist) return;
      tested++;
      if (!aabbInFrustum(frustum, minX, -14, minZ, maxX, 14, maxZ)) return;
      let lod = -1;
      if (size > 128) lod = -1;
      else if (size === 128) { if (dist > th[3]) lod = 4; }
      else if (size === 64) { if (dist > th[2]) lod = 3; }
      else if (size === 32) { if (dist > th[1]) lod = 2; }
      else if (size === 16) { if (dist > th[0]) lod = 1; }
      else lod = 0;

      if (lod >= 0) {
        const m = Math.max(2, Math.round(Math.sqrt(density[lod]) * size));
        nodes.push({
          x0: cx - half, z0: cz - half, size, lod, m, count: m * m, dist,
          cx, cz, minX, maxX, minZ, maxZ
        });
      } else if (size > 8) {
        const q = size * 0.25, h = size * 0.5;
        visit(cx - q, cz - q, h); visit(cx + q, cz - q, h);
        visit(cx - q, cz + q, h); visit(cx + q, cz + q, h);
      }
    }
    for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) visit(ix * ROOT + ROOT * 0.5, iz * ROOT + ROOT * 0.5, ROOT);
    nodes.sort((a, b) => a.dist - b.dist);
    const byLod = [0, 0, 0, 0, 0];
    let instances = 0;
    for (const n of nodes) { byLod[n.lod]++; instances += n.count; }
    return { nodes, frustum, stats: { chunks: nodes.length, byLod, instances, tested, maxDist } };
  }

  W.World = {
    DAY_SECONDS, NIGHT_SECONDS, CYCLE_SECONDS, WEATHER, WEATHER_ORDER, AUTO_WEATHER, QUALITY, LOD_DENSITY,
    height, snowDrift, newWeatherState, stepWeather, dayTFromCycle, cycleFromDayT, clockString, lightState, buildWheatNodes
  };
})(window);
