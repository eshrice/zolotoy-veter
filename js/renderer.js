/* WebGL2-рендерер: HDR-сцена, тени, инстансная пшеница с LOD, следы, дождь, bloom и финальный тонмаппинг. */
(function (global) {
  'use strict';
  const W = global.Wheat = global.Wheat || {};
  const M = W.M, mat4 = M.mat4;

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ---------- Геометрия объёмного куста пшеницы (LOD0): 4 стебля с крупными светлыми колосьями ----------
  // Колос — простая плоская лента-«гребёнка»: узкая у основания, шире к середине, острым кончиком кверху.
  // Объём даёт градиент в шейдере (тёмно-золотое основание → светло-кремовый кончик), а не геометрия.
  function buildSolidClump() {
    const verts = [], idx = [];
    const rnd = mulberry32(2027);
    const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
    const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    function ribbon(A, wA, tA, B, wB, tB, part, stem, flutter) {
      const i = verts.length / 9;
      const put = (p, w, t, side) => verts.push(p[0], p[1], p[2], w, side, t, part, stem, flutter);
      put(A, wA, tA, -1); put(A, wA, tA, 1); put(B, wB, tB, -1); put(B, wB, tB, 1);
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
    for (let s = 0; s < 4; s++) {
      const ang = s * 1.571 + (rnd() - 0.5) * 0.9, rad = 0.05 + rnd() * 0.24;
      const bx = Math.cos(ang) * rad, bz = Math.sin(ang) * rad;
      const H = 1.28 + rnd() * 0.14; // длинный стебель (было 0.96–1.08)
      const cx = (rnd() - 0.5) * 0.24, cz = (rnd() - 0.5) * 0.24;
      const P = (t) => [bx + cx * t * t, H * (t - 0.035 * t * t * t), bz + cz * t * t];
      // t вершины = параметр высоты P(t): по нему шейдер гнёт стебель, поэтому верх стебля (t=1)
      // обязан совпадать с основанием колоса (тоже t=1) — иначе колос «отрывается» и плывёт отдельно.
      const ts = [0, 0.52, 1.0], ws = [0.0068, 0.0056, 0.0036];
      for (let k = 0; k < 2; k++) ribbon(P(ts[k]), ws[k], ts[k], P(ts[k + 1]), ws[k + 1], ts[k + 1], 0, s, 0.12);

      // Два листа: нижний и флаговый у колоса — широкие, светло-соломенные.
      for (let l = 0; l < 2; l++) {
        const t = l === 0 ? 0.26 + rnd() * 0.14 : 0.70 + rnd() * 0.08;
        const p = P(t), la = rnd() * 6.283;
        const L = l === 0 ? 0.34 + rnd() * 0.14 : 0.26 + rnd() * 0.12;
        const tip = add(add(p, [Math.cos(la) * L, 0, Math.sin(la) * L]), [0, 0.06 + rnd() * 0.12 - l * 0.04, 0]);
        ribbon(p, 0.019, t, tip, 0.0025, t + 0.16, 1, s, 0.85);
      }

      // Колос — оригинальная «лепестковая» формула из самой первой версии:
      // узкое основание 0.014 → широкая середина 0.032 на половине длины → узкий кончик 0.008.
      const p0 = P(1.0);
      const hx = cx * 0.8 + (rnd() - 0.5) * 0.08, hz = cz * 0.8 + (rnd() - 0.5) * 0.08;
      const dl = Math.hypot(hx, 1.0, hz), dir = [hx / dl, 1.0 / dl, hz / dl];
      const EL = 0.135 + rnd() * 0.04;
      const p1 = add(p0, mul(dir, EL * 0.5));
      const p2 = add(add(p0, mul(dir, EL)), [0, -0.012, 0]);
      ribbon(p0, 0.014, 1.0, p1, 0.032, 1.07, 2, s, 0.22);
      ribbon(p1, 0.032, 1.07, p2, 0.008, 1.15, 2, s, 0.3);

      // Длинные тонкие ости из верхней половины колоса.
      // Точка крепления лежит на оси колоса (p0→p1→p2) и берёт тот же aT, что и ось колоса:
      // иначе при изгибе/трепетании основание ости уезжало от гребня и висело отдельно.
      const earAt = (f) => add(add(p0, mul(dir, EL * f)), [0, -0.012 * Math.max(0, 2 * f - 1), 0]);
      const earT = (f) => f <= 0.5 ? 1.0 + 0.14 * f : 1.07 + 0.16 * (f - 0.5);
      const latA = rnd() * 6.283;
      for (let a = 0; a < 4; a++) {
        const f = 0.45 + 0.15 * a;
        const side = (a % 2 === 0) ? 1 : -1;
        const la = latA + a * 1.7 + 0.4;
        const lat = [Math.cos(la) * side, 0, Math.sin(la) * side];
        // Смещение 0.0045 меньше минимальной полуширины колоса (0.008..0.032),
        // поэтому основание ости в экране всегда внутри гребня, а не сбоку от него.
        const A = add(earAt(f), mul(lat, 0.0045));
        const ad = norm(add(mul(dir, 0.9), mul(lat, 0.32 + rnd() * 0.14)));
        const B = add(A, mul(ad, 0.11 + rnd() * 0.08));
        const at = earT(f);
        ribbon(A, 0.0028, at, B, 0.0010, at + 0.1, 3, s, 0.6);
      }
    }
    return { verts: new Float32Array(verts), idx: new Uint32Array(idx), tris: idx.length / 3, indexCount: idx.length };
  }

  function buildCards(lod) {
    const planes = lod === 1 ? [0, Math.PI / 3, 2 * Math.PI / 3] : lod === 2 ? [0, Math.PI / 2] : [0];
    const w = lod === 1 ? 1.02 : 1.0;
    const h = 1.70; // высота карточки: длинный стебель + колос целиком, без обрезки сверху
    const verts = [], idx = [];
    for (const a of planes) {
      const tx = Math.cos(a), tz = Math.sin(a), base = verts.length / 5;
      for (const [x, y, u, v] of [[-0.5, 0, 0, 0], [0.5, 0, 1, 0], [-0.5, 1, 0, 1], [0.5, 1, 1, 1]]) {
        verts.push(tx * x * w, y * h, tz * x * w, u, v);
      }
      idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
    return { verts: new Float32Array(verts), idx: new Uint32Array(idx), tris: idx.length / 3, indexCount: idx.length };
  }

  // Сетка земли — «кольцами» вокруг камеры: до ~8.4 м шаг 0.30 м (снег под ногами и отпечатки стоят на месте,
  // а не подёргиваются вместе с грубой сеткой), дальше шаг растёт геометрически до края 6500 м.
  // Координаты вершин — в шкале TERRAIN_VS (off = sign(u)·|u|^2.2·extent), поэтому шейдер не меняется.
  const TERRAIN_RINGS = 80, TERRAIN_EXTENT = 6500;
  function buildTerrainGrid(n) {
    const K = n / 2, E = TERRAIN_EXTENT, ring = new Float64Array(K + 1);
    let step = 0.30;
    for (let k = 0; k < K; k++) { ring[k + 1] = ring[k] + step; if (k >= 28) step *= 1.172; }
    const fin = ring[K] / E, g = new Float64Array(K + 1);
    for (let k = 0; k <= K; k++) g[k] = Math.pow(ring[k] / E, 1 / 2.2);
    const verts = new Float32Array((n + 1) * (n + 1) * 2), idx = new Uint32Array(n * n * 6);
    let p = 0;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      verts[p++] = i < K ? -g[K - i] : g[i - K];
      verts[p++] = j < K ? -g[K - j] : g[j - K];
    }
    let q = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    return { verts, idx, indexCount: idx.length, fin };
  }

  // ---------- Процедурная текстура куста пшеницы для карточек LOD1..4 ----------
  // Крупные светло-кремовые колосья (как на референсе) на тонких оливково-золотых стеблях.
  function drawWheatCard(size, far, h) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d'), S = size, rnd = mulberry32(far ? 913 : 427);
    x.clearRect(0, 0, S, S); x.lineCap = 'round'; x.lineJoin = 'round';
    // Карточка стала выше (длиннее стебель): колос и листья рисуем в прежнем масштабе.
    // K переводит старые доли текстуры (высота 1.28 м) в новую высоту h.
    const K = 1.28 / h;
    const stems = far ? 7 : 8;
    const stemW = (far ? S * 0.030 : S * 0.0115) * K;
    for (let s = 0; s < stems; s++) {
      const baseX = S * (0.14 + 0.72 * rnd()), baseY = S * (0.994 + 0.005 * rnd());
      const topX = S * (0.12 + 0.76 * rnd());
      // Основание колоса на 0.30 м выше прежнего — удлиняется именно стебель.
      const topY = S * (1 - (1.28 * (0.74 - 0.10 * rnd()) + 0.30) / h);
      const ctrlX = (baseX + topX) * 0.5 + (rnd() - 0.5) * S * 0.16, ctrlY = S * (0.52 + 0.12 * rnd());
      const P = (t) => { const u = 1 - t; return [u * u * baseX + 2 * u * t * ctrlX + t * t * topX, u * u * baseY + 2 * u * t * ctrlY + t * t * topY]; };
      const D = (t) => [2 * (1 - t) * (ctrlX - baseX) + 2 * t * (topX - ctrlX), 2 * (1 - t) * (ctrlY - baseY) + 2 * t * (topY - ctrlY)];

      const g = x.createLinearGradient(0, baseY, 0, topY);
      g.addColorStop(0, '#3e3212'); g.addColorStop(0.5, '#7d6526'); g.addColorStop(1, '#b0933e');
      x.strokeStyle = g; x.lineWidth = stemW * (0.85 + 0.3 * rnd());
      x.beginPath(); x.moveTo(baseX, baseY); x.quadraticCurveTo(ctrlX, ctrlY, topX, topY); x.stroke();

      // Широкие светло-соломенные листья.
      const leaves = far ? 2 : 3;
      for (let l = 0; l < leaves; l++) {
        const t = (!far && l === leaves - 1) ? 0.72 + 0.08 * rnd() : 0.24 + 0.42 * rnd();
        const p = P(t), side = (l % 2 === 0 ? 1 : -1) * (rnd() > 0.18 ? 1 : -1);
        const len = S * (0.15 + 0.13 * rnd()) * K, rise = S * (0.04 + 0.11 * rnd()) * K;
        const tipX = p[0] + side * len, tipY = p[1] - rise - S * 0.03 * K;
        const cx = p[0] + side * len * 0.55, cy = p[1] - S * (0.11 + rnd() * 0.05) * K;
        const lg = x.createLinearGradient(p[0], p[1], tipX, tipY);
        lg.addColorStop(0, '#9a7c22'); lg.addColorStop(0.5, '#d2b24a'); lg.addColorStop(1, '#ecd272');
        x.strokeStyle = lg; x.lineWidth = (far ? S * 0.030 : S * 0.018) * K * (0.8 + 0.4 * rnd());
        x.beginPath(); x.moveTo(p[0], p[1]); x.quadraticCurveTo(cx, cy, tipX, tipY); x.stroke();
      }

      // Колос: крупная светло-кремовая «пухлая» лопасть с прожилками-зёрнами и остями.
      const d = D(1), dl = Math.hypot(d[0], d[1]) || 1;
      let dx = d[0] / dl * 0.42, dy = d[1] / dl * 0.42 - 0.66; const dn = Math.hypot(dx, dy) || 1; dx /= dn; dy /= dn;
      const px = -dy, py = dx;
      const earLen = S * (far ? 0.24 : 0.225) * (0.92 + 0.22 * rnd()) * K;
      const halfW = S * (far ? 0.037 : 0.034) * (0.9 + 0.25 * rnd()) * K;
      const tipX = topX + dx * earLen, tipY = topY + dy * earLen;
      // Угловатый «шестиугольный» колос (как на референсе): узкое основание, широкие плечи к 36%, острый кончик.
      // Цвет — градиент от тёмно-золотого основания к кремовому кончику.
      const prof = [[0.0, 0.16], [0.36, 1.0], [1.0, 0.04]];
      const L = [], R = [];
      for (const [f, w] of prof) {
        const cx = topX + dx * earLen * f, cy = topY + dy * earLen * f;
        L.push([cx + px * halfW * w, cy + py * halfW * w]);
        R.push([cx - px * halfW * w, cy - py * halfW * w]);
      }
      const eg = x.createLinearGradient(topX, topY, tipX, tipY);
      eg.addColorStop(0, '#b98f2e'); eg.addColorStop(0.45, '#e3c052'); eg.addColorStop(0.85, '#f2dc84'); eg.addColorStop(1, '#f8e8a4');
      x.fillStyle = eg;
      x.beginPath(); x.moveTo(L[0][0], L[0][1]);
      for (let k = 1; k < L.length; k++) x.lineTo(L[k][0], L[k][1]);
      for (let k = R.length - 2; k >= 0; k--) x.lineTo(R[k][0], R[k][1]);
      x.closePath(); x.fill();
      // Ости: тонкие светлые линии из верхней половины колоса.
      x.strokeStyle = 'rgba(244, 216, 128, 0.9)'; x.lineWidth = far ? Math.max(1.4, S * 0.008 * K) : Math.max(1, S * 0.0036 * K);
      const awns = far ? 7 : 10;
      for (let a = 0; a < awns; a++) {
        const f = 0.45 + 0.5 * rnd(), bx = topX + dx * earLen * f, by = topY + dy * earLen * f;
        const spread = (rnd() - 0.5) * S * 0.10 * K, alen = S * (0.08 + 0.09 * rnd()) * K;
        x.beginPath(); x.moveTo(bx, by); x.lineTo(bx + dx * alen + px * spread, by + dy * alen + py * spread); x.stroke();
      }
    }
    return c;
  }

  // ---------- Серая каменная кладка башни (бесшовная по обеим осям) ----------
  // Один тайл = 2.75 × 2.4 м: 4 кирпича в ряд, 5 рядов со смещением через ряд.
  function drawStoneTexture(size) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d'), S = size, rnd = mulberry32(5551);
    x.fillStyle = '#252528'; x.fillRect(0, 0, S, S); // раствор
    const cols = 4, rows = 5, bw = S / cols, bh = S / rows, gap = Math.max(2, S * 0.009);
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * bw * 0.5;
      for (let k = -1; k <= cols; k++) {
        const bx = k * bw + off, by = r * bh;
        const tone = 0.33 + rnd() * 0.2, warm = (rnd() - 0.5) * 0.03;
        const cr = Math.round(255 * Math.min(1, tone + warm)), cg = Math.round(255 * tone), cb = Math.round(255 * Math.min(1, tone - warm * 0.5 + 0.012));
        const dots = [];
        for (let d = 0; d < 30; d++) dots.push([rnd(), rnd(), 0.004 + rnd() * 0.012, 0.35 + rnd() * 0.7, rnd() < 0.5, rnd() * 0.12]);
        const ix = bx + gap, iy = by + gap, iw = bw - gap * 2, ih = bh - gap * 2;
        for (const ox of [0, -S, S]) {
          const px = ix + ox;
          if (px > S || px + iw < 0) continue;
          x.save(); x.beginPath(); x.rect(px, iy, iw, ih); x.clip();
          x.fillStyle = `rgb(${cr},${cg},${cb})`; x.fillRect(px, iy, iw, ih);
          x.fillStyle = 'rgba(255,255,255,0.07)'; x.fillRect(px, iy, iw, Math.max(1, S * 0.006));
          x.fillStyle = 'rgba(0,0,0,0.18)'; x.fillRect(px, iy + ih - Math.max(1, S * 0.009), iw, Math.max(1, S * 0.009));
          for (const [u, v, rr, ry, dark, al] of dots) {
            x.fillStyle = dark ? `rgba(0,0,0,${al})` : `rgba(255,255,255,${al * 0.5})`;
            x.beginPath(); x.ellipse(px + u * iw, iy + v * ih, rr * S, rr * S * ry, 0, 0, 6.283); x.fill();
          }
          x.restore();
        }
      }
    }
    // Пятна выветривания поверх кладки (заворачиваются через край).
    for (let i = 0; i < 70; i++) {
      const px = rnd() * S, py = rnd() * S, pr = S * (0.02 + rnd() * 0.07), ry = 0.4 + rnd() * 0.8;
      x.fillStyle = rnd() < 0.55 ? `rgba(0,0,0,${0.03 + rnd() * 0.05})` : `rgba(190,190,185,${0.02 + rnd() * 0.04})`;
      for (const ox of [0, -S, S]) for (const oy of [0, -S, S]) {
        if (px + ox + pr < 0 || px + ox - pr > S || py + oy + pr * ry < 0 || py + oy - pr * ry > S) continue;
        x.beginPath(); x.ellipse(px + ox, py + oy, pr, pr * ry, 0, 0, 6.283); x.fill();
      }
    }
    return c;
  }

  function Renderer() {
    this.gl = null; this.canvas = null; this.hdr = false; this.aniso = null;
    this.prog = {}; this.vao = {}; this.tex = {}; this.targets = {}; this.shadow = null; this.trample = null; this.trails = null;
    this.width = 0; this.height = 0; this.quality = null;
  }

  Renderer.computeCamera = function (eye, yaw, pitch, fov, aspect) {
    const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    const forward = [-sy * cp, sp, -cy * cp], right = [cy, 0, -sy];
    const up = M.norm3(M.cross3(right, forward));
    const target = [eye[0] + forward[0], eye[1] + forward[1], eye[2] + forward[2]];
    const view = mat4.lookAt(new Float32Array(16), eye, target, [0, 1, 0]);
    const proj = mat4.perspective(new Float32Array(16), fov, aspect, 0.1, 11000);
    const vp = mat4.mul(new Float32Array(16), proj, view);
    return { forward, right, up, view, proj, vp, tanHalf: Math.tan(fov / 2), aspect };
  };

  Renderer.prototype.init = function (canvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('Нужен браузер с WebGL2 (Chrome, Edge, Firefox, Safari 15+).');
    this.gl = gl; this.canvas = canvas;
    // Какая видеокарта реально рисует (для F3 и диагностики «программного» рендера).
    const dbgGpu = gl.getExtension('WEBGL_debug_renderer_info');
    const rawGpu = String(dbgGpu ? gl.getParameter(dbgGpu.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const mGpu = /ANGLE \([^,]+,\s*([^(]+?)\s*\(/.exec(rawGpu);
    this.gpu = mGpu ? mGpu[1].trim() : rawGpu;
    this.gpuSoft = /swiftshader|basic render|llvmpipe|software/i.test(rawGpu);
    this.hdr = !!gl.getExtension('EXT_color_buffer_float');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    const S = W.Shaders;
    const mk = (vs, fs, name) => {
      const p = this._program(vs, fs, name);
      p.set = this._setters(p);
      return p;
    };
    this.prog = {
      sky: mk(S.FULLSCREEN_VS, S.SKY_FS, 'sky'),
      terrain: mk(S.TERRAIN_VS, S.TERRAIN_FS, 'terrain'),
      solid: mk(S.SOLID_VS, S.SOLID_FS, 'solid'),
      card: mk(S.CARD_VS, S.CARD_FS, 'card'),
      shadowCard: mk(S.CARD_VS, S.SHADOW_CARD_FS, 'shadowCard'),
      trample: mk(S.FULLSCREEN_VS, S.TRAMPLE_FS, 'trample'),
      rain: mk(S.RAIN_VS, S.RAIN_FS, 'rain'),
      splash: mk(S.SPLASH_VS, S.SPLASH_FS, 'splash'),
      snow: mk(S.SNOW_VS, S.SNOW_FS, 'snow'),
      foot: mk(S.FOOT_VS, S.FOOT_FS, 'foot'),
      crumb: mk(S.CRUMB_VS, S.CRUMB_FS, 'crumb'),
      snowFoot: mk(S.FULLSCREEN_VS, S.SNOWFOOT_FS, 'snowFoot'),
      figure: mk(S.FIGURE_VS, S.FIGURE_FS, 'figure'),
      tower: mk(S.TOWER_VS, S.TOWER_FS, 'tower'),
      towerGlow: mk(S.TOWERGLOW_VS, S.TOWERGLOW_FS, 'towerGlow'),
      ruin: mk(S.RUIN_VS, S.RUIN_FS, 'ruin'),
      bright: mk(S.FULLSCREEN_VS, S.BRIGHT_FS, 'bright'),
      blur: mk(S.FULLSCREEN_VS, S.BLUR_FS, 'blur'),
      final: mk(S.FULLSCREEN_VS, S.FINAL_FS, 'final')
    };
    this._initGeometry();
    this._initFootprints();
    this._initTextures();
    this._initTrample();
    this._initTrails();
    this._initSnowFoot();
    this.ensureShadow(1024);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
  };

  Renderer.prototype._compile = function (type, src, name) {
    const gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error('Ошибка шейдера ' + name + ': ' + log);
    }
    return s;
  };

  Renderer.prototype._program = function (vsSrc, fsSrc, name) {
    const gl = this.gl, p = gl.createProgram();
    const vs = this._compile(gl.VERTEX_SHADER, vsSrc, name + '.vs'), fs = this._compile(gl.FRAGMENT_SHADER, fsSrc, name + '.fs');
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Ошибка линковки ' + name + ': ' + gl.getProgramInfoLog(p));
    gl.deleteShader(vs); gl.deleteShader(fs);
    const out = { p, u: {} };
    const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < nu; i++) {
      const info = gl.getActiveUniform(p, i);
      out.u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
    }
    return out;
  };

  Renderer.prototype._setters = function (p) {
    const gl = this.gl, u = p.u;
    return {
      f(n, v) { if (u[n]) gl.uniform1f(u[n], v); },
      i(n, v) { if (u[n]) gl.uniform1i(u[n], v); },
      v2(n, a, b) { if (u[n]) gl.uniform2f(u[n], a, b); },
      v3(n, a) { if (u[n]) gl.uniform3f(u[n], a[0], a[1], a[2]); },
      v4(n, a) { if (u[n]) gl.uniform4f(u[n], a[0], a[1], a[2], a[3]); },
      m4(n, m) { if (u[n]) gl.uniformMatrix4fv(u[n], false, m); },
      tex(n, unit) { if (u[n]) gl.uniform1i(u[n], unit); }
    };
  };

  Renderer.prototype._vao = function (attribs, verts, idx, divisor) {
    const gl = this.gl, vao = gl.createVertexArray(), vbo = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    for (const a of attribs) {
      gl.enableVertexAttribArray(a.loc);
      gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, a.stride, a.offset);
    }
    let ibo = null;
    if (idx) { ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); }
    gl.bindVertexArray(null);
    return { vao, vbo, ibo };
  };

  Renderer.prototype._initGeometry = function () {
    const gl = this.gl;
    const fsVerts = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    this.vao.full = this._vao([{ loc: 0, size: 2, stride: 8, offset: 0 }], fsVerts, null);
    this.vao.rain = this._vao([{ loc: 0, size: 2, stride: 8, offset: 0 }], new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), null);

    const tg = buildTerrainGrid(TERRAIN_RINGS * 2);
    this.vao.terrain = this._vao([{ loc: 0, size: 2, stride: 8, offset: 0 }], tg.verts, tg.idx);
    this.terrainIndexCount = tg.indexCount;

    const solid = buildSolidClump();
    this.vao.solid = this._vao([
      { loc: 0, size: 3, stride: 36, offset: 0 }, { loc: 1, size: 1, stride: 36, offset: 12 },
      { loc: 2, size: 1, stride: 36, offset: 16 }, { loc: 3, size: 1, stride: 36, offset: 20 },
      { loc: 4, size: 1, stride: 36, offset: 24 }, { loc: 5, size: 1, stride: 36, offset: 28 },
      { loc: 6, size: 1, stride: 36, offset: 32 }
    ], solid.verts, solid.idx);
    this.solidIndexCount = solid.indexCount;
    this.solidTris = solid.tris;

    this.vao.cards = {};
    for (const lod of [1, 2, 3, 4]) {
      const c = buildCards(lod);
      this.vao.cards[lod] = { ...this._vao([{ loc: 0, size: 3, stride: 20, offset: 0 }, { loc: 1, size: 2, stride: 20, offset: 12 }], c.verts, c.idx), indexCount: c.indexCount, tris: c.tris };
    }

    // Башня (js/tower-data.js) и развалины избы (js/ruin-data.js): pos3 + nrm3 + uv2 + mat1 в одном буфере, вершины подряд (drawArrays).
    for (const key of ['tower', 'ruin']) {
      const src = key === 'tower' ? global.WHEAT_TOWER : global.WHEAT_RUIN;
      if (!src) continue;
      const n = src.pos.length / 3, arr = new Float32Array(n * 9);
      for (let i = 0; i < n; i++) {
        const o = i * 9, p3 = i * 3, p2 = i * 2;
        arr[o] = src.pos[p3]; arr[o + 1] = src.pos[p3 + 1]; arr[o + 2] = src.pos[p3 + 2];
        arr[o + 3] = src.nrm[p3]; arr[o + 4] = src.nrm[p3 + 1]; arr[o + 5] = src.nrm[p3 + 2];
        arr[o + 6] = src.uv[p2]; arr[o + 7] = src.uv[p2 + 1]; arr[o + 8] = src.mat[i];
      }
      this.vao[key] = this._vao([
        { loc: 0, size: 3, stride: 36, offset: 0 }, { loc: 1, size: 3, stride: 36, offset: 12 },
        { loc: 2, size: 2, stride: 36, offset: 24 }, { loc: 3, size: 1, stride: 36, offset: 32 }
      ], arr, null);
      this[key + 'Verts'] = n;
    }
  };

  // Следы на снегу: сетка патча 27×27 (инстансится на каждый отпечаток) + динамический буфер инстансов.
  // ~1.9×1.3 см на ячейку — геометрическая воронка ямки и комья по краю читаются объёмно, а не гранёно.
  Renderer.prototype._initFootprints = function () {
    const gl = this.gl, n = 28, verts = [], idx = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) verts.push(-1 + 2 * i / n, -1 + 2 * j / n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    const ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    const max = 384;
    const inst = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, inst); gl.bufferData(gl.ARRAY_BUFFER, max * 32, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16); gl.vertexAttribDivisor(2, 1);
    // Комья снега: 18 октаэдров-комков на отпечаток (3 вершины на грань, плоские нормали).
    const oct = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const faces = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];
    const CRUMBS = 22, ca = [];
    for (let k = 0; k < CRUMBS; k++) for (const fc of faces) {
      const A = oct[fc[0]], B = oct[fc[1]], C = oct[fc[2]];
      let nx = (B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]);
      let ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      let nz = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      for (const v of [A, B, C]) ca.push(v[0], v[1], v[2], nx, ny, nz, k);
    }
    const cvao = gl.createVertexArray(); gl.bindVertexArray(cvao);
    const cb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ca), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    gl.bindBuffer(gl.ARRAY_BUFFER, inst);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 32, 16); gl.vertexAttribDivisor(4, 1);
    gl.bindVertexArray(null);
    this.crumb = { vao: cvao, verts: CRUMBS * faces.length * 3, tris: CRUMBS * faces.length };
    this.foot = { vao, ib: inst, max, indexCount: idx.length };
  };

  // Маска ямок под следами: 1024² RGBA8, два буфера (пинг-понг). Тайл 20×20 м следует за игроком.
  Renderer.prototype._initSnowFoot = function () {
    const gl = this.gl, size = 1024, tex = [], fbo = [];
    for (let i = 0; i < 2; i++) {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.viewport(0, 0, size, size); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      tex.push(t); fbo.push(f);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.snowFoot = { size, tex, fbo, idx: 0, center: [0, 0], has: false, dirty: false, stale: false, decayT: 0 };
  };

  const SNOW_FOOT_TILE = 28.0, SNOW_FOOT_TEXEL = SNOW_FOOT_TILE / 1024, SNOW_FOOT_DECAY_STEP = 0.45;
  // Обновление маски ямок: сдвиг вслед за игроком ЦЕЛЫМИ текселями (texelFetch в шейдере — без размытия),
  // затухание (полураспад 70 с — синхронно с засыпанием следа; 8-битная текстура копит его шагами ~0.45 с)
  // и до 4 новых штампов. При телепорте/смене сезона маска очищается, чтобы не осталось дырок без патчей.
  // Примечание: снег сдвигается на 0.5 текселя на круглый шаг (игрок не видит), зато копия маски точная.
  Renderer.prototype._updateSnowFoot = function (eye, stamps) {
    const gl = this.gl, SF = this.snowFoot, tile = SNOW_FOOT_TILE;
    if (!SF) return 0;
    const prev = SF.idx, dst = 1 - prev;
    let sx = Math.round((eye[0] - SF.center[0]) / SNOW_FOOT_TEXEL), sz = Math.round((eye[1] - SF.center[1]) / SNOW_FOOT_TEXEL);
    const jump = !SF.has || SF.stale || Math.abs(sx) > SF.size * 0.2 || Math.abs(sz) > SF.size * 0.2;
    if (jump) {
      for (let i = 0; i < 2; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, SF.fbo[i]);
        gl.viewport(0, 0, SF.size, SF.size); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      }
      sx = 0; sz = 0; SF.stale = false; SF.decayT = 0; SF.center[0] = eye[0]; SF.center[1] = eye[1];
    } else { SF.center[0] += sx * SNOW_FOOT_TEXEL; SF.center[1] += sz * SNOW_FOOT_TEXEL; }
    const src = jump ? 0 : prev, out = jump ? 0 : dst;
    gl.bindFramebuffer(gl.FRAMEBUFFER, SF.fbo[out]);
    gl.viewport(0, 0, SF.size, SF.size);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    const p = this.prog.snowFoot, u = p.set; gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, SF.tex[src]);
    const decay = SF.decayT >= SNOW_FOOT_DECAY_STEP ? Math.pow(0.5, SF.decayT / 70) : 1;
    u.tex('uPrev', 0); u.f('uDecay', decay); u.f('uTile', tile); u.v2('uCenter', SF.center[0], SF.center[1]);
    if (p.u.uShiftTex) gl.uniform2i(p.u.uShiftTex, sx, sz);
    const n = Math.min(4, stamps ? stamps.length : 0);
    u.i('uCount', n);
    if (p.u.uStA) {
      const A = new Float32Array(16), B = new Float32Array(16);
      for (let i = 0; i < n; i++) {
        const s = stamps[i];
        A[i * 4] = s.x; A[i * 4 + 1] = s.z; A[i * 4 + 2] = s.dx; A[i * 4 + 3] = s.dz;
        B[i * 4] = s.yaw; B[i * 4 + 1] = 1; B[i * 4 + 2] = s.seed; B[i * 4 + 3] = 0;
      }
      gl.uniform4fv(p.u.uStA, A); if (p.u.uStB) gl.uniform4fv(p.u.uStB, B);
    }
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    SF.idx = out; SF.has = true; SF.decayT = jump ? 0 : (decay < 1 ? 0 : SF.decayT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return SF.tex[out];
  };

  Renderer.prototype._texture2D = function (source, opts) {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (opts && opts.premultiply) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (opts && opts.premultiply) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }
    const wrap = opts && opts.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (this.aniso) {
      const max = gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
      gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }
    return tex;
  };

  Renderer.prototype._initTextures = function () {
    const gl = this.gl;
    this.tex.cardNear = this._texture2D(drawWheatCard(512, false, 1.70), { premultiply: true });
    this.tex.cardFar = this._texture2D(drawWheatCard(128, true, 1.70), { premultiply: true });
    this.tex.stone = this._texture2D(drawStoneTexture(512), { repeat: true });
    // Шесть силуэтов «прохожего» из js/silhouettes.js: чёрные фигуры с альфа-каналом.
    // Пока картинка грузится, на текстуре прозрачный 1×1 пиксель.
    this.tex.figures = []; this.figAspect = [];
    const figs = Array.isArray(global.WHEAT_SILHOUETTES) ? global.WHEAT_SILHOUETTES : [];
    for (const src of figs) {
      const tex = gl.createTexture();
      this._bindTex(0, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const idx = this.tex.figures.length;
      this.tex.figures.push(tex); this.figAspect.push(0.3);
      const img = new Image();
      img.onload = () => {
        this._bindTex(0, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.generateMipmap(gl.TEXTURE_2D);
        this.figAspect[idx] = img.naturalWidth / Math.max(1, img.naturalHeight);
      };
      img.src = src;
    }
  };

  Renderer.prototype._initTrample = function () {
    const gl = this.gl, size = 512, tex = [], fbo = []; // 0.125 м на тексель: следы-отпечатки на снегу читаются
    for (let i = 0; i < 2; i++) {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.viewport(0, 0, size, size); gl.clearColor(0, 0, 0.5, 0.5); gl.clear(gl.COLOR_BUFFER_BIT);
      tex.push(t); fbo.push(f);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.trample = { size, tex, fbo, idx: 0 };
  };

  // Старые «чужие» тропинки вдоль маршрута от спавна к башне: 8 коротких (9–22 м) узких рваных следов
  // в полосе ±20 м от прямой. Текстура-коридор 2048×256 (вдоль маршрута × поперёк, ~0.3 м на тексель):
  // R — примятость, G — распластанность, BA — направление, как в trample. Seed фиксированный.
  Renderer.prototype._initTrails = function () {
    const gl = this.gl, W = 2048, H = 256, halfW = 45;
    const tw = global.WHEAT_TOWER;
    const L = tw ? Math.hypot(tw.x, tw.z) : 1, ux = tw ? tw.x / L : 0, uz = tw ? tw.z / L : 0;
    const px = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) { px[i * 4] = 0; px[i * 4 + 1] = 0; px[i * 4 + 2] = 128; px[i * 4 + 3] = 128; }
    const list = [];
    if (tw) {
      const rnd = mulberry32(0x5EED77), N = 8;
      const h1 = (x, y) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };
      const vn = (x, y) => { const i = Math.floor(x), f = x - i, k = f * f * (3 - 2 * f); return h1(i, y) * (1 - k) + h1(i + 1, y) * k; };
      for (let i = 0; i < N; i++) {
        const alongT = 0.07 + 0.86 * (i + 0.15 + rnd() * 0.7) / N;
        const lat = (rnd() * 2 - 1) * 20;
        const cx = ux * L * alongT - uz * lat, cz = uz * L * alongT + ux * lat;
        const ang = Math.atan2(uz, ux) + (rnd() * 2 - 1) * 0.8;
        const len = 9 + rnd() * 13, tx = Math.cos(ang), tz = Math.sin(ang);
        const w = 0.55 + rnd() * 0.22, strength = 0.78 + rnd() * 0.20, bend = (rnd() * 2 - 1) * len * 0.14, seed = rnd() * 10;
        const ax = cx - tx * len * 0.5, az = cz - tz * len * 0.5, bx = cx + tx * len * 0.5, bz = cz + tz * len * 0.5;
        list.push({ x: +cx.toFixed(1), z: +cz.toFixed(1), ax, az, bx, bz, tx, tz, len, w, strength, bend, seed });
      }
      for (const tr of list) {
        const R = Math.abs(tr.bend) + tr.w * 1.35 + 0.6;
        const minX = Math.min(tr.ax, tr.bx) - R, maxX = Math.max(tr.ax, tr.bx) + R;
        const minZ = Math.min(tr.az, tr.bz) - R, maxZ = Math.max(tr.az, tr.bz) + R;
        const us = [minX * ux + minZ * uz, maxX * ux + minZ * uz, minX * ux + maxZ * uz, maxX * ux + maxZ * uz];
        const vs = [minX * -uz + minZ * ux, maxX * -uz + minZ * ux, minX * -uz + maxZ * ux, maxX * -uz + maxZ * ux];
        const ix0 = Math.max(0, Math.floor(Math.min(...us) / L * W) - 1), ix1 = Math.min(W - 1, Math.ceil(Math.max(...us) / L * W) + 1);
        const iy0 = Math.max(0, Math.floor((Math.min(...vs) / halfW * 0.5 + 0.5) * H) - 1), iy1 = Math.min(H - 1, Math.ceil((Math.max(...vs) / halfW * 0.5 + 0.5) * H) + 1);
        for (let iy = iy0; iy <= iy1; iy++) {
          const wv = ((iy + 0.5) / H * 2 - 1) * halfW;
          for (let ix = ix0; ix <= ix1; ix++) {
            const wu = (ix + 0.5) / W * L;
            const wx = wu * ux - wv * uz, wz = wu * uz + wv * ux;
            const t = M.clamp(((wx - tr.ax) * tr.tx + (wz - tr.az) * tr.tz) / tr.len, 0, 1);
            const u = t * 2 - 1;
            const cx = tr.ax + tr.tx * tr.len * t - tr.tz * tr.bend * (1 - u * u);
            const cz = tr.az + tr.tz * tr.len * t + tr.tx * tr.bend * (1 - u * u);
            const dx = wx - cx, dz = wz - cz, dl = Math.hypot(dx, dz), along = t * tr.len;
            const edge = tr.w * (0.72 + 0.42 * vn(along * 0.31 + tr.seed * 23, tr.seed * 11));
            if (dl > edge) continue;
            const k = 1 - M.sstep(edge * 0.22, edge, dl);
            const m = tr.strength * M.sstep(0.20, 0.38, vn(along * 0.16 + tr.seed * 5, tr.seed * 7 + 2)) * M.sstep(0, 0.12, t) * (1 - M.sstep(0.88, 1, t));
            if (m < 0.004) continue;
            const o = (iy * W + ix) * 4;
            const press = k * m * 0.95, flat = (1 - M.sstep(0, edge * 0.68, dl)) * m;
            if (press > px[o] / 255) px[o] = Math.round(press * 255);
            if (flat > px[o + 1] / 255) px[o + 1] = Math.round(flat * 255);
            const inv = dl > 1e-4 ? k * m / dl : 0;
            const nx = M.clamp((px[o + 2] / 255 * 2 - 1) + dx * inv, -1, 1);
            const nz = M.clamp((px[o + 3] / 255 * 2 - 1) + dz * inv, -1, 1);
            px[o + 2] = Math.round((nx * 0.5 + 0.5) * 255);
            px[o + 3] = Math.round((nz * 0.5 + 0.5) * 255);
          }
        }
      }
    }
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.trails = { tex, map: [ux, uz, L, halfW], list: list.map((t) => ({ x: t.x, z: t.z, ax: +t.ax.toFixed(1), az: +t.az.toFixed(1), bx: +t.bx.toFixed(1), bz: +t.bz.toFixed(1), len: +t.len.toFixed(1), w: +t.w.toFixed(2), bend: +t.bend.toFixed(1) })) };
  };

  Renderer.prototype.ensureShadow = function (size) {
    if (this.shadow && this.shadow.size === size) return this.shadow;
    const gl = this.gl;
    if (this.shadow) { gl.deleteTexture(this.shadow.tex); gl.deleteFramebuffer(this.shadow.fbo); }
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Shadow framebuffer incomplete: 0x' + status.toString(16));
    this.shadow = { tex, fbo, size };
    return this.shadow;
  };

  Renderer.prototype._colorTarget = function (w, h, depth, hdr) {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, hdr ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    let rb = null;
    if (depth) {
      rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer incomplete: 0x' + status.toString(16));
    return { tex, fbo, rb, w, h };
  };

  Renderer.prototype._freeTarget = function (t) {
    if (!t) return; const gl = this.gl;
    gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); if (t.rb) gl.deleteRenderbuffer(t.rb);
  };

  Renderer.prototype.resize = function (cssW, cssH, dpr, q) {
    const gl = this.gl;
    const scale = q.renderScale, cap = q.dprCap;
    const w = Math.max(64, Math.round(cssW * Math.min(dpr || 1, cap) * scale));
    const h = Math.max(64, Math.round(cssH * Math.min(dpr || 1, cap) * scale));
    this.quality = q;
    if (this.width === w && this.height === h && this.targets.scene) { this.ensureShadow(q.shadowSize); return; }
    this.width = w; this.height = h; this.canvas.width = w; this.canvas.height = h;
    const old = this.targets;
    this.targets = {};
    this.targets.scene = this._colorTarget(w, h, true, this.hdr);
    const bw = Math.max(4, Math.floor(w / 4)), bh = Math.max(4, Math.floor(h / 4));
    this.targets.bloomA = this._colorTarget(bw, bh, false, this.hdr);
    this.targets.bloomB = this._colorTarget(bw, bh, false, this.hdr);
    const sw = Math.max(8, Math.floor(w / 2)), sh = Math.max(8, Math.floor(h / 2));
    this.targets.softA = this._colorTarget(sw, sh, false, this.hdr);
    this.targets.softB = this._colorTarget(sw, sh, false, this.hdr);
    for (const k of ['scene', 'bloomA', 'bloomB', 'softA', 'softB']) this._freeTarget(old[k]);
    this.ensureShadow(q.shadowSize);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  // winter (0..1): на снегу следы живут дольше — затухание медленнее (полураспад ~38 с вместо ~10 с).
  Renderer.prototype.updateTrample = function (dt, tileSize, stamps, count, winter, footX, footZ, rect) {
    const gl = this.gl, T = this.trample;
    if (!T) return;
    const prev = T.idx, dst = 1 - prev;
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fbo[dst]);
    gl.viewport(0, 0, T.size, T.size);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    const p = this.prog.trample; gl.useProgram(p.p); const u = p.set;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.tex[prev]);
    const rate = 0.9988 + 0.0009 * M.clamp(winter || 0, 0, 1);
    u.tex('uPrev', 0); u.f('uDecay', Math.pow(rate, Math.min(dt, 0.1) * 60)); u.f('uTileSize', tileSize); u.i('uStampCount', Math.min(8, count));
    const arr = new Float32Array(32);
    for (let i = 0; i < Math.min(8, count); i++) { const s = stamps[i]; arr[i * 4] = s[0]; arr[i * 4 + 1] = s[1]; arr[i * 4 + 2] = s[2]; arr[i * 4 + 3] = s[3]; }
    if (p.u.uStamps) gl.uniform4fv(p.u.uStamps, arr);
    if (p.u.uFootDir) gl.uniform2f(p.u.uFootDir, footX || 0, footZ == null ? -1 : footZ);
    if (p.u.uRect) gl.uniform1f(p.u.uRect, rect || 0);
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    T.idx = dst;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  Renderer.prototype._bindTex = function (unit, tex) {
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex);
  };

  // Проекция мировой точки в UV экрана (0..1) по матрице view-projection; null, если точка позади камеры.
  function projUV(m, p) {
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    if (w <= 1e-4) return null;
    return [x / w * 0.5 + 0.5, y / w * 0.5 + 0.5];
  }

  Renderer.prototype.render = function (F) {
    const gl = this.gl, q = F.quality, cam = F.cam, L = F.light, Wx = F.weather;
    const scene = this.targets.scene, bloomA = this.targets.bloomA, bloomB = this.targets.bloomB;
    if (!scene) return null;
    const w = this.width, h = this.height, stats = { drawCalls: 0, triangles: 0, instances: 0, shadowCasters: 0, footprints: 0 };
    const wind = [L.windDir[0], L.windDir[1], L.windStrength, L.gust];
    const time = F.time;
    const cloudCover = M.clamp(1 - (Wx.cloud - 0.25) / 0.35, 0, 1);
    const cloudShadow = 0.5;
    const winter = (L.winter || 0) > 0.5;
    const beacon = L.beacon || 0;      // огонь башни-маяка в метель (пробивает мглу и днём)
    const blizz = L.blizzard || 0;
    const gauss = M.clamp(F.gauss || 0, 0, 1);

    // Свет бойницы башни: мировая точка огня и его сила (днём почти 0, ночью ~1, в метель — маяк).
    let glowPos = [0, 0, 0], glowK = 0;
    if (global.WHEAT_TOWER) {
      const tw = global.WHEAT_TOWER, ty = W.World.height(tw.x, tw.z) - 0.45, wr = tw.winR * 1.07;
      glowPos = [tw.x + Math.cos(tw.winA) * wr, ty + tw.winZ, tw.z - Math.sin(tw.winA) * wr];
      const gf = 0.86 + 0.10 * Math.sin(time * 6.7 + 1.1) * Math.sin(time * 2.9 + 0.4) + 0.05 * Math.sin(time * 11.3 + 0.3) + 0.03 * Math.sin(time * 19.0 + 2.2);
      glowK = (0.04 + 1.0 * L.nightK + 1.4 * beacon) * gf;
    }

    // Моушен-блюр: поворот — перепроекцией лучей в сглаженный «предыдущий» взгляд (считается в FINAL_FS),
    // перенос/шаг — параллаксом камеры (боковое/вертикальное смещение + радиальный смаз от хода вперёд).
    let mbx = 0, mby = 0, mbz = 0;
    let flareX = 0.5, flareY = 0.5, flareK = 0; // блик объектива от огонька башни (для финального прохода)
    const fdt = Math.min(0.1, Math.max(0.001, F.dt || 0.016));
    if (!this.smF) this.smF = cam.forward.slice();
    // Взгляд-«призрак» плавно догоняет камеру (~80 мс): смаз мягко нарастает и так же плавно тает.
    const kSm = 1 - Math.exp(-fdt * 12);
    this.smF = M.norm3([this.smF[0] + (cam.forward[0] - this.smF[0]) * kSm,
                        this.smF[1] + (cam.forward[1] - this.smF[1]) * kSm,
                        this.smF[2] + (cam.forward[2] - this.smF[2]) * kSm]);
    const smR = M.norm3(M.cross3(this.smF, [0, 1, 0]));
    const smU = M.norm3(M.cross3(smR, this.smF));
    const rotDeg = Math.acos(Math.max(-1, Math.min(1, this.smF[0] * cam.forward[0] + this.smF[1] * cam.forward[1] + this.smF[2] * cam.forward[2]))) * 57.2958;
    if (this.prevEye) {
      const dx = F.eye[0] - this.prevEye[0], dy = F.eye[1] - this.prevEye[1], dz = F.eye[2] - this.prevEye[2];
      // Вертикальную качку (ход по сугробам + шаг) в перенос-смаз не подаём: иначе весь кадр целиком
      // ездит вверх-вниз и снег «колышется как вода». Вертикаль оставляем только в лёгкой степени.
      const vy = dy * 0.10;
      const rd = dx * cam.right[0] + vy * cam.right[1] + dz * cam.right[2];
      const ud = dx * cam.up[0] + vy * cam.up[1] + dz * cam.up[2];
      const fd = dx * cam.forward[0] + vy * cam.forward[1] + dz * cam.forward[2];
      mbx = -0.5 * rd / (9.0 * cam.tanHalf * cam.aspect);
      mby = -0.5 * ud / (9.0 * cam.tanHalf);
      mbz = M.clamp(0.55 * fd / 9.0, -0.03, 0.05);
    }
    if (!this.mbS) this.mbS = [0, 0, 0];
    for (let i = 0, tgt = 0; i < 3; i++) {
      tgt = i === 0 ? mbx : i === 1 ? mby : mbz;
      const k = Math.abs(tgt) > Math.abs(this.mbS[i]) ? 0.22 : 0.11;
      this.mbS[i] += (tgt - this.mbS[i]) * k;
      if (Math.abs(this.mbS[i]) < 0.00012) this.mbS[i] = 0;
    }
    mbx = this.mbS[0]; mby = this.mbS[1]; mbz = this.mbS[2];
    stats.blur = [+(mbx * 1000).toFixed(2), +(mby * 1000).toFixed(2), +rotDeg.toFixed(2)];
    this.prevEye = F.eye.slice();

    // ---------- 0. Тени ----------
    let shadowOn = 0, shadowVP = null;
    // Зимой пшеницы нет (её не рисуем вовсе), а башня теней не отбрасывает — карта теней не нужна.
    const useShadow = !!(q.shadows && !winter && L.shadowStrength > 0.03 && L.lightDir[1] > 0.045);
    const sh = useShadow ? this.ensureShadow(q.shadowSize) : this.shadow;
    if (useShadow) {
      const ld = L.lightDir, fx = cam.forward[0], fz = cam.forward[2], fl = Math.hypot(fx, fz) || 1;
      const cx = F.eye[0] + fx / fl * 8.0, cz = F.eye[2] + fz / fl * 8.0, cyy = W.World.height(cx, cz) + 0.3;
      const le = [cx + ld[0] * 75, cyy + ld[1] * 75, cz + ld[2] * 75];
      const sv = mat4.lookAt(new Float32Array(16), le, [cx, cyy, cz], [0, 1, 0]);
      const sp = mat4.ortho(new Float32Array(16), -30, 30, -30, 30, 1, 160);
      shadowVP = mat4.mul(new Float32Array(16), sp, sv);
      const sf = M.frustumFromVP(shadowVP);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sh.fbo); gl.viewport(0, 0, sh.size, sh.size);
      gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND);
      gl.clearDepth(1.0); gl.clear(gl.DEPTH_BUFFER_BIT);
      this._bindTex(5, this.trample.tex[this.trample.idx]);
      this._bindTex(0, this.tex.cardNear);
      const nodes = F.nodes;
      // Тени от пшеницы: LOD0 и ближние LOD1 отбрасываются лёгкими 3-плоскостными карточками (6 треугольников
      // на куст вместо 160) — карта теней 2048² всё равно не различает отдельные зёрна, а экономия огромная.
      let p = this.prog.shadowCard, u = p.set; gl.useProgram(p.p);
      u.m4('uVP', shadowVP); u.v3('uCam', F.eye); u.v4('uWind', wind); u.f('uTime', time);
      u.f('uTrampleSize', F.trampleTile); u.tex('uTrample', 5); u.tex('uCardTex', 0); u.f('uAlphaCut', 0.30); u.i('uLod', 1); u.f('uWinter', L.winter || 0);
      u.tex('uTrailTex', 6); u.v4('uTrailMap', this.trails.map); this._bindTex(6, this.trails.tex);
      gl.bindVertexArray(this.vao.cards[1].vao);
      for (const n of nodes) {
        if (n.lod > 1) continue;
        const maxD = n.lod === 0 ? 26 : 24;
        if (n.dist > maxD || !M.aabbInFrustum(sf, n.minX, -14, n.minZ, n.maxX, 14, n.maxZ)) continue;
        u.v2('uNodeOrigin', n.x0, n.z0); u.f('uNodeSize', n.size); u.i('uM', n.m); u.f('uSeed', 11.0 + n.lod * 3.17);
        gl.drawElementsInstanced(gl.TRIANGLES, this.vao.cards[1].indexCount, gl.UNSIGNED_INT, 0, n.count);
        stats.drawCalls++; stats.shadowCasters += n.count; stats.triangles += n.count * 6;
      }
      gl.bindVertexArray(null);
      shadowOn = 1;
    }

    // Маска ямок под следами (зима) — обновляем до отрисовки террейна, он вырезает ямки по этой маске.
    const footStamps = F.footStamps || [];
    const SF = this.snowFoot;
    let snowFootTex = SF ? SF.tex[SF.idx] : null;
    if (winter && SF) {
      SF.decayT += Math.min(0.1, Math.max(0, F.dt || 0.016));
      if (footStamps.length || (!SF.has && F.footCount > 0)) SF.dirty = true;
      if (SF.has) {
        const sx = Math.round((F.eye[0] - SF.center[0]) / SNOW_FOOT_TEXEL), sz = Math.round((F.eye[2] - SF.center[1]) / SNOW_FOOT_TEXEL);
        if (sx || sz || SF.decayT >= SNOW_FOOT_DECAY_STEP) SF.dirty = true;
      }
      if (SF.dirty) { snowFootTex = this._updateSnowFoot([F.eye[0], F.eye[2]], footStamps); SF.dirty = false; }
    } else if (SF && SF.has) { SF.has = false; SF.stale = true; SF.decayT = 0; snowFootTex = SF.tex[SF.idx]; }

    // ---------- 1. Сцена ----------
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo); gl.viewport(0, 0, w, h);
    gl.depthMask(true); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);

    // Небо
    let p = this.prog.sky, u = p.set; gl.useProgram(p.p);
    u.v3('uCamRight', cam.right); u.v3('uCamUp', cam.up); u.v3('uCamFwd', cam.forward); u.f('uTanHalf', cam.tanHalf); u.f('uAspect', cam.aspect);
    u.v3('uSunDir', L.sunDir); u.v3('uMoonDir', L.moonDir); u.v3('uLightDir', L.lightDir); u.v3('uSunCol', L.sunCol); u.v3('uMoonCol', L.moonCol);
    u.v3('uZenith', L.zenith); u.v3('uHorizon', L.horizon); u.v3('uFogColor', L.fogColor);
    u.v3('uCloudLit', L.cloudLit); u.v3('uCloudShade', L.cloudShade); u.v3('uCloudRim', L.cloudRim);
    u.f('uTime', time); u.f('uStars', L.stars); u.f('uCloudThreshold', L.cloudThreshold); u.f('uCloudSpeed', L.cloudSpeed);
    u.f('uStorm', Wx.storm); u.f('uFlash', L.flash); u.f('uDayK', L.dayK); u.f('uNightK', L.nightK); u.f('uGoldK', L.goldK); u.f('uOvercast', L.overcast);
    u.v2('uWindDir', L.windDir[0], L.windDir[1]);
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); stats.drawCalls += 1;
    gl.bindVertexArray(null);

    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
    const shadowTex = sh ? sh.tex : null;
    if (shadowTex) this._bindTex(4, shadowTex);
    this._bindTex(5, this.trample.tex[this.trample.idx]);
    this._bindTex(6, this.trails.tex);

    // Земля
    p = this.prog.terrain; u = p.set; gl.useProgram(p.p);
    u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uExtent', 6500.0);
    u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
    u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uTime', time); u.f('uWetness', L.wetness); u.f('uFlash', L.flash);
    u.v4('uWind', wind); u.m4('uShadowVP', shadowVP || mat4.identity(new Float32Array(16)));
    u.f('uShadowOn', shadowOn); u.f('uShadowTexel', 1 / (sh ? sh.size : 1024)); u.f('uShadowStrength', L.shadowStrength);
    u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
    u.f('uWinter', L.winter || 0); u.tex('uTrample', 5); u.f('uTrampleSize', F.trampleTile);
    u.tex('uTrailTex', 6); u.v4('uTrailMap', this.trails.map);
    u.tex('uShadowMap', 4);
    const glowCol = [glowK, glowK * 0.53, glowK * 0.21];
    const sfC = this.snowFoot ? this.snowFoot.center : [F.eye[0], F.eye[2]];
    u.tex('uSnowFoot', 7); u.f('uSnowFootTile', SNOW_FOOT_TILE); u.v2('uSnowFootCenter', sfC[0], sfC[1]);
    u.f('uSnowFootOn', winter && this.snowFoot ? 1 : 0); if (snowFootTex) this._bindTex(7, snowFootTex);
    u.v3('uTowerGlowPos', glowPos); u.v3('uTowerGlowCol', glowCol);
    gl.bindVertexArray(this.vao.terrain.vao); gl.drawElements(gl.TRIANGLES, this.terrainIndexCount, gl.UNSIGNED_INT, 0);
    stats.drawCalls += 1; stats.triangles += this.terrainIndexCount / 3;
    gl.bindVertexArray(null);

    // Следы на снегу: патчи-деформации поверх сугроба (только при снежном покрове).
    if (winter && F.footCount > 0 && F.footData) {
      const fc = Math.min(F.footCount, this.foot.max);
      p = this.prog.foot; u = p.set; gl.useProgram(p.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.foot.ib);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, F.footData, 0, fc * 8);
      u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uWinter', L.winter || 0); u.f('uTime', time);
      u.v4('uWind', wind); u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
      u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
      u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity);
      u.v3('uTowerGlowPos', glowPos); u.v3('uTowerGlowCol', glowCol);
      u.tex('uSnowFoot', 7); u.v2('uSnowFootCenter', sfC[0], sfC[1]); u.f('uSnowFootTile', SNOW_FOOT_TILE); u.f('uSnowFootOn', 1);
      if (snowFootTex) this._bindTex(7, snowFootTex);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-2, -6);
      gl.bindVertexArray(this.foot.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.foot.indexCount, gl.UNSIGNED_SHORT, 0, fc);
      gl.bindVertexArray(null);
      gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthMask(true); gl.disable(gl.BLEND);
      stats.drawCalls += 1; stats.triangles += fc * (this.foot.indexCount / 3); stats.footprints = fc;

      // Комья снега, выброшенные шагом: объёмные кусочки вокруг каждого следа (веером, дальше впереди носка).
      p = this.prog.crumb; u = p.set; gl.useProgram(p.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.foot.ib);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, F.footData, 0, fc * 8);
      u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uWinter', L.winter || 0); u.f('uTime', time);
      u.v4('uWind', wind); u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
      u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
      u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity);
      gl.bindVertexArray(this.crumb.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.crumb.verts, fc);
      gl.bindVertexArray(null);
      stats.drawCalls += 1; stats.triangles += fc * this.crumb.tris;
    }

    // Пшеница: объёмный LOD0 и карточки LOD1..4. Зимой поле убрано — проходы пропускаем целиком.
    if (!winter) {
    p = this.prog.solid; u = p.set; gl.useProgram(p.p);
    u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uTime', time); u.v4('uWind', wind);
    u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
    u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uWetness', L.wetness); u.f('uFlash', L.flash); u.f('uWinter', L.winter || 0);
    u.v4('uGlow', glowPos[0], glowPos[1], glowPos[2], glowK);
    u.m4('uShadowVP', shadowVP || mat4.identity(new Float32Array(16))); u.f('uShadowOn', shadowOn); u.f('uShadowTexel', 1 / (sh ? sh.size : 1024));
    u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
    u.tex('uShadowMap', 4); u.tex('uTrample', 5); u.f('uTrampleSize', F.trampleTile);
    u.tex('uTrailTex', 6); u.v4('uTrailMap', this.trails.map);
    gl.bindVertexArray(this.vao.solid.vao);
    for (const n of F.nodes) {
      if (n.lod !== 0) continue;
      u.v2('uNodeOrigin', n.x0, n.z0); u.f('uNodeSize', n.size); u.i('uM', n.m); u.f('uSeed', 11.0 + n.lod * 3.17);
      gl.drawElementsInstanced(gl.TRIANGLES, this.solidIndexCount, gl.UNSIGNED_INT, 0, n.count);
      stats.drawCalls++; stats.instances += n.count; stats.triangles += n.count * this.solidTris;
    }
    gl.bindVertexArray(null);

    // Пшеница: карточки LOD1..4
    p = this.prog.card; u = p.set; gl.useProgram(p.p);
    u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uTime', time); u.v4('uWind', wind);
    u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
    u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uFlash', L.flash); u.f('uWinter', L.winter || 0);
    u.v4('uGlow', glowPos[0], glowPos[1], glowPos[2], glowK);
    u.m4('uShadowVP', shadowVP || mat4.identity(new Float32Array(16))); u.f('uShadowOn', shadowOn); u.f('uShadowTexel', 1 / (sh ? sh.size : 1024));
    u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
    u.tex('uShadowMap', 4); u.tex('uTrample', 5); u.f('uTrampleSize', F.trampleTile); u.tex('uCardTex', 0);
    u.tex('uTrailTex', 6); u.v4('uTrailMap', this.trails.map);
    let boundCardTex = 0;
    for (const n of F.nodes) {
      if (n.lod < 1) continue;
      const near = n.lod <= 2;
      if ((near ? 1 : 2) !== boundCardTex) { this._bindTex(0, near ? this.tex.cardNear : this.tex.cardFar); boundCardTex = near ? 1 : 2; }
      const c = this.vao.cards[n.lod];
      u.i('uLod', n.lod); u.f('uAlphaCut', near ? 0.30 : (n.lod === 3 ? 0.22 : 0.16)); u.f('uCardBright', near ? 0.92 : 0.94);
      u.v2('uNodeOrigin', n.x0, n.z0); u.f('uNodeSize', n.size); u.i('uM', n.m); u.f('uSeed', 11.0 + n.lod * 3.17);
      gl.bindVertexArray(c.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, c.indexCount, gl.UNSIGNED_INT, 0, n.count);
      stats.drawCalls++; stats.instances += n.count; stats.triangles += n.count * c.tris;
    }
    gl.bindVertexArray(null);
    }

    // Развалины избы у середины пути к башне: одна отрисовка (~4,5 тыс. треугольников), отсечение по пирамиде видимости.
    if (this.vao.ruin && global.WHEAT_RUIN) {
      const ru = global.WHEAT_RUIN, ry = W.World.height(ru.x, ru.z) + 0.26; // цоколь заглублён, пол выше рельефа
      const rf = M.frustumFromVP(cam.vp);
      if (M.aabbInFrustum(rf, ru.x - 7.4, ry - 0.1, ru.z - 5.5, ru.x + 5.5, ry + 5.1, ru.z + 6.2)) {
        p = this.prog.ruin; u = p.set; gl.useProgram(p.p);
        u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.v3('uRuinPos', [ru.x, ry, ru.z]);
        u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
        u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uTime', time); u.v4('uWind', wind);
        u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow); u.f('uFlash', L.flash);
        u.f('uWinter', L.winter || 0); u.f('uWetness', L.wetness);
        gl.bindVertexArray(this.vao.ruin.vao);
        gl.drawArrays(gl.TRIANGLES, 0, this.ruinVerts);
        gl.bindVertexArray(null);
        stats.drawCalls += 1; stats.triangles += this.ruinVerts / 3;
      }
    }

    // Каменная башня-ориентир вдали: одна отрисовка (~2 тыс. треугольников), отсечение по пирамиде видимости.
    if (this.vao.tower && global.WHEAT_TOWER) {
      const tw = global.WHEAT_TOWER, ty = W.World.height(tw.x, tw.z) - 0.45;
      const tf = M.frustumFromVP(cam.vp);
      if (M.aabbInFrustum(tf, tw.x - 4.6, ty, tw.z - 4.6, tw.x + 4.6, ty + 23.6, tw.z + 4.6)) {
        // Точка света в бойнице (чуть перед стеной, на радиусе окна).
        const gx = glowPos[0], gy = glowPos[1], gz = glowPos[2];
        p = this.prog.tower; u = p.set; gl.useProgram(p.p);
        u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.v3('uTowerPos', [tw.x, ty, tw.z]); u.v3('uGlowPos', [gx, gy, gz]);
        u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
        u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uTime', time); u.v4('uWind', wind);
        u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow); u.f('uFlash', L.flash); u.f('uNightK', L.nightK); u.f('uWinter', L.winter || 0);
        u.f('uBeacon', beacon);
        u.f('uWinA', tw.winA); u.f('uWinZ', tw.winZ); u.f('uWinR', tw.winR);
        u.tex('uStoneTex', 0); this._bindTex(0, this.tex.stone);
        gl.bindVertexArray(this.vao.tower.vao);
        gl.drawArrays(gl.TRIANGLES, 0, this.towerVerts);
        gl.bindVertexArray(null);
        stats.drawCalls += 1; stats.triangles += this.towerVerts / 3;

        // Ореол бойницы: вблизи — вытянутый по вертикали (под форму прорези), вдали (от ~60 до 190 м)
        // плавно превращается в круглый источник света: размеры по осям уравниваются,
        // форма становится изометричной, чтобы издалека огонь не выглядел прямоугольным столбиком.
        const gd = Math.hypot(F.eye[0] - gx, F.eye[1] - gy, F.eye[2] - gz);
        // В метель огонь башни-маяка пробивает мглу почти без ослабления — тёплый огонёк виден даже за сотни метров днём.
        const gfog = Math.exp(-Math.pow(gd * L.fogDensity * (1 - 0.92 * beacon), 1.3));
        // Пламя вблизи заметно колышется, но с расстояния (за 100+ м) его неровности сглаживаются:
        // вдали яркость огонька почти ровная, иначе он выглядит как мигающая лампочка.
        const nearK = Math.min(1, Math.max(0, (gd - 14) / 90)); // 0 вплотную, 1 вдали
        const farKraw = Math.min(1, Math.max(0, (gd - 110) / 150)); // 0 вблизи, 1 дальше ~260 м
        const farK = farKraw * farKraw * (3 - 2 * farKraw);
        const flickBase = 0.90 + 0.08 * Math.sin(time * 5.3 + 1.1) * Math.sin(time * 2.3 + 0.4) + 0.03 * Math.sin(time * 9.7 + 0.3) + 0.02 * Math.sin(time * 15.0 + 2.2);
        // Вблизи пламя живое (±~15%), вдали — лишь едва заметное «дыхание» (±~5–6%), без стробоскопа.
        const flickAmt = 0.42 + 0.58 * (1 - nearK);
        const gflick = 1 + (flickBase - 1) * flickAmt;
        // Ракурс: огонь виден в полную силу, когда бойница обращена к камере, и постепенно гаснет,
        // когда окно уходит на боковую/тыльную сторону башни (стена перекрывает свет).
        const wnx = Math.cos(tw.winA), wnz = -Math.sin(tw.winA);
        const hdx = F.eye[0] - gx, hdz = F.eye[2] - gz;
        const cosFace = (hdx * wnx + hdz * wnz) / (Math.hypot(hdx, hdz) || 1);
        const ft = Math.min(1, Math.max(0, (cosFace + 0.12) / 0.75));
        const faceK = ft * ft * (3 - 2 * ft);
        // Положение огонька в кадре и поворот камеры — для «оптической» реакции ореола на взгляд.
        const ivx = gx - F.eye[0], ivy = gy - F.eye[1], ivz = gz - F.eye[2], ivl = Math.hypot(ivx, ivy, ivz) || 1;
        const dxn = ivx / ivl, dyn = ivy / ivl, dzn = ivz / ivl;
        const offX = (dxn * cam.right[0] + dyn * cam.right[1] + dzn * cam.right[2]) / (cam.tanHalf * cam.aspect);
        const offY = (dxn * cam.up[0] + dyn * cam.up[1] + dzn * cam.up[2]) / cam.tanHalf;
        const camTurn = Math.atan2(cam.forward[0], cam.forward[2]) + 0.7 * Math.asin(Math.max(-1, Math.min(1, cam.forward[1])));
        const glowA = Math.min(2.4, (0.03 + 1.05 * L.nightK + 1.55 * beacon) * gflick * gfog * (0.28 + 0.72 * nearK)) * (0.04 + 0.96 * faceK);
        // Блик-«призрак» в объективе: виден, когда огонёк в кадре и смещён от центра взгляда (в метель — и днём).
        const inFront = dxn * cam.forward[0] + dyn * cam.forward[1] + dzn * cam.forward[2] > 0.05;
        if (inFront && glowA > 0.01) {
          const offLen = Math.hypot(offX, offY);
          flareX = Math.min(1, Math.max(0, 0.5 + offX * 0.5));
          flareY = Math.min(1, Math.max(0, 0.5 + offY * 0.5));
          flareK = Math.min(1, offLen * 0.9) * faceK * Math.max(L.nightK, beacon) * gfog * (0.55 + 0.45 * nearK);
        }
        if (glowA > 0.01) {
          const gr = (1.5 + gd * 0.028) * (1 + 0.45 * beacon); // половина стороны квада ореола вдали (в метель шире)
          const gw = ((0.40 + gd * 0.0075) * (1 - farK) + gr * farK) * (0.80 + 0.20 * faceK);
          const gh = ((1.30 + gd * 0.0125) * (1 - farK) + gr * farK) * (0.92 + 0.08 * faceK);
          const pg = this.prog.towerGlow, ug = pg.set; gl.useProgram(pg.p);
          ug.m4('uVP', cam.vp); ug.v3('uCam', F.eye); ug.v3('uGlowPos', [gx, gy, gz]); ug.v2('uGlowSize', gw, gh);
          ug.f('uGlowAlpha', glowA); ug.f('uRound', farK); ug.f('uTime', time);
          ug.v2('uLightOff', offX, offY); ug.f('uCamTurn', camTurn);
          ug.f('uGlowBias', 0.35 + gd * 0.004);
          gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
          gl.bindVertexArray(this.vao.rain.vao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gl.bindVertexArray(null);
          stats.drawCalls += 1; stats.triangles += 2;
          gl.depthMask(true); gl.disable(gl.BLEND);
        }
      }
    }

    // Тёмный силуэт человека вдали (редкий «прохожий»): за пшеницей по глубине, но перед дождём.
    if (F.figure && this.tex.figures.length) {
      const nf = this.tex.figures.length;
      const vi = ((F.figure.variant | 0) % nf + nf) % nf;
      p = this.prog.figure; u = p.set; gl.useProgram(p.p);
      u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.v3('uFigPos', F.figure.pos);
      u.f('uFigDive', F.figure.dive); u.f('uFigAlpha', F.figure.alpha); u.f('uFigAspect', this.figAspect[vi]);
      u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.tex('uFigTex', 0);
      this._bindTex(0, this.tex.figures[vi]);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.bindVertexArray(this.vao.rain.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
      stats.drawCalls += 1; stats.triangles += 2;
      gl.depthMask(true); gl.disable(gl.BLEND);
    }

    // Дождь
    if (F.rain > 0.01) {
      p = this.prog.rain; u = p.set; gl.useProgram(p.p);
      const rc = [0.42 + 0.30 * L.dayK + 0.5 * L.flash, 0.50 + 0.30 * L.dayK + 0.55 * L.flash, 0.62 + 0.32 * L.dayK + 0.65 * L.flash];
      u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uTime', time); u.v4('uWind', wind); u.f('uRain', F.rain); u.v3('uRainCol', rc);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.bindVertexArray(this.vao.rain.vao);
      const rc2 = Math.max(1, Math.round(q.rainCount));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rc2);
      // Брызги на верхушках колосьев.
      p = this.prog.splash; u = p.set; gl.useProgram(p.p);
      u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uTime', time); u.f('uRain', F.rain);
      u.v3('uRainCol', [rc[0] * 1.1, rc[1] * 1.1, rc[2] * 1.1]);
      const sc = Math.max(1, Math.round(q.rainCount * 0.22));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sc);
      gl.bindVertexArray(null);
      stats.drawCalls += 2; stats.triangles += rc2 * 2 + sc * 2;
      gl.depthMask(true); gl.disable(gl.BLEND);
    }

    // Снегопад: хлопья-билборды; в метель ветер почти горизонтальный, и хлопья вытягиваются вдоль полёта.
    if (F.snow > 0.01) {
      const sn = Math.min(1, F.snow);
      p = this.prog.snow; u = p.set; gl.useProgram(p.p);
      const bl = 0.58 + 0.40 * L.dayK, dkS = 1 - 0.20 * (L.dark || 0); // в метели хлопья чуть приглушённее, но светлее мглы
      u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uTime', time); u.v4('uWind', wind); u.f('uSnow', sn); u.f('uBlizz', blizz);
      u.v3('uSnowCol', [0.82 * bl * dkS + 0.15, 0.88 * bl * dkS + 0.15, 0.99 * bl * dkS + 0.17]);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.bindVertexArray(this.vao.rain.vao);
      // В метель частиц почти вдвое больше (густой снег стеной + низовая позёмка); в снегопад — тоже заметно гуще.
      const snCount = Math.max(1, Math.round(q.rainCount * (0.68 + 0.58 * sn) * (1 + 0.9 * blizz)));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, snCount);
      gl.bindVertexArray(null);
      stats.drawCalls += 1; stats.triangles += snCount * 2;
      gl.depthMask(true); gl.disable(gl.BLEND);
    }

    // ---------- 2. Bloom ----------
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao.full.vao);
    if (q.bloom) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo); gl.viewport(0, 0, bloomA.w, bloomA.h);
      p = this.prog.bright; u = p.set; gl.useProgram(p.p);
      this._bindTex(0, scene.tex); u.tex('uScene', 0); u.f('uThreshold', 0.92);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      p = this.prog.blur; u = p.set; gl.useProgram(p.p); u.tex('uTex', 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo); this._bindTex(0, bloomA.tex); u.v2('uDir', 1.0 / bloomA.w, 0.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo); this._bindTex(0, bloomB.tex); u.v2('uDir', 0.0, 1.0 / bloomA.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo); this._bindTex(0, bloomA.tex); u.v2('uDir', 1.8 / bloomA.w, 0.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo); this._bindTex(0, bloomB.tex); u.v2('uDir', 0.0, 1.8 / bloomA.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      stats.drawCalls += 5;
    }
    // 2b. Смена сезона: гауссово размытие сцены в полуразрешённый буфер (4 разделимых прохода).
    const softA = this.targets.softA, softB = this.targets.softB;
    if (gauss > 0.001 && softA && softB) {
      p = this.prog.blur; u = p.set; gl.useProgram(p.p); u.tex('uTex', 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, softA.fbo); gl.viewport(0, 0, softA.w, softA.h); this._bindTex(0, scene.tex); u.v2('uDir', 1.6 / softA.w, 0.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, softB.fbo); this._bindTex(0, softA.tex); u.v2('uDir', 0.0, 1.6 / softB.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, softA.fbo); this._bindTex(0, softB.tex); u.v2('uDir', 3.2 / softA.w, 0.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, softB.fbo); this._bindTex(0, softA.tex); u.v2('uDir', 0.0, 3.2 / softB.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      stats.drawCalls += 4;
    }
    gl.bindVertexArray(null);

    // ---------- 3. Финал ----------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);
    p = this.prog.final; u = p.set; gl.useProgram(p.p);
    this._bindTex(0, scene.tex); this._bindTex(1, bloomA.tex); this._bindTex(2, (gauss > 0.001 && softB) ? softB.tex : scene.tex);
    u.tex('uScene', 0); u.tex('uBloom', 1); u.tex('uSoft', 2); u.f('uGauss', gauss);
    u.v2('uTexel', 1 / w, 1 / h); u.f('uTime', time); u.f('uBloomStr', q.bloom ? 0.85 : 0.0); u.f('uExposure', 0.96);
    u.v2('uBlur', mbx, mby); u.f('uBlurZoom', mbz);
    u.v3('uCamFwd', cam.forward); u.v3('uCamRight', cam.right); u.v3('uCamUp', cam.up);
    u.v3('uPrevFwd', this.smF); u.v3('uPrevRight', smR); u.v3('uPrevUp', smU);
    u.v2('uTan', cam.tanHalf * cam.aspect, cam.tanHalf);
    u.v2('uPrevTan', cam.tanHalf * cam.aspect, cam.tanHalf);
    u.v2('uFlarePos', flareX, flareY); u.f('uFlareK', flareK);
    u.f('uFxaa', q.fxaa ? 1 : 0); u.f('uContrast', 1.11); u.f('uSat', 1.16 - 0.10 * (L.winter || 0)); u.f('uVig', 0.30); u.f('uGrain', 0.012);
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    stats.drawCalls += 2;
    stats.shadowOn = shadowOn; stats.hdr = this.hdr; stats.width = w; stats.height = h;
    stats.gauss = +gauss.toFixed(3); stats.beacon = +beacon.toFixed(2); stats.winterSkip = winter;
    return stats;
  };

  W.Renderer = Renderer;
})(window);
