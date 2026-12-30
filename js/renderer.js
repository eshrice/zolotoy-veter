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
      const H = 0.96 + rnd() * 0.12;
      const cx = (rnd() - 0.5) * 0.24, cz = (rnd() - 0.5) * 0.24;
      const P = (t) => [bx + cx * t * t, H * (t - 0.035 * t * t * t), bz + cz * t * t];
      const ts = [0, 0.52, 1.0], ws = [0.0068, 0.0056, 0.0036];
      for (let k = 0; k < 2; k++) ribbon(P(ts[k]), ws[k], ts[k] * 0.92, P(ts[k + 1]), ws[k + 1], ts[k + 1] * 0.92, 0, s, 0.12);

      // Два листа: нижний и флаговый у колоса — широкие, светло-соломенные.
      for (let l = 0; l < 2; l++) {
        const t = l === 0 ? 0.26 + rnd() * 0.14 : 0.70 + rnd() * 0.08;
        const p = P(t), la = rnd() * 6.283;
        const L = l === 0 ? 0.34 + rnd() * 0.14 : 0.26 + rnd() * 0.12;
        const tip = add(add(p, [Math.cos(la) * L, 0, Math.sin(la) * L]), [0, 0.06 + rnd() * 0.12 - l * 0.04, 0]);
        ribbon(p, 0.019, t, tip, 0.0025, t + 0.16, 1, s, 0.85);
      }

      // Колос: вытянутая «гребёнка» (как на референсе) — узкая, с лёгкими уступами-зёрнами,
      // от тёмно-золотого основания к светло-кремовому кончику.
      const p0 = P(1.0);
      const dir = norm([(rnd() - 0.5) * 0.14, 1.0, (rnd() - 0.5) * 0.14]);
      const EL = 0.26 + rnd() * 0.06;
      // Угловатый силуэт «шестиугольника»: узкое основание → широкие плечи к 36% → прямой сход к острию.
      const fs = [0.0, 0.36, 1.0];
      const wd = [0.007, 0.035, 0.002];
      for (let k = 0; k < fs.length - 1; k++) {
        ribbon(add(p0, mul(dir, EL * fs[k])), wd[k], 1.0 + fs[k] * 0.2,
          add(p0, mul(dir, EL * fs[k + 1])), wd[k + 1], 1.0 + fs[k + 1] * 0.2, 2, s, 0.22);
      }

      // Длинные тонкие ости из верхней половины колоса.
      const latA = rnd() * 6.283;
      for (let a = 0; a < 4; a++) {
        const f = 0.52 + 0.14 * a;
        const side = (a % 2 === 0) ? 1 : -1;
        const la = latA + a * 1.7 + 0.4;
        const lat = [Math.cos(la) * side, 0, Math.sin(la) * side];
        const A = add(add(p0, mul(dir, EL * f)), mul(lat, 0.022));
        const ad = norm(add(mul(dir, 0.9), mul(lat, 0.32 + rnd() * 0.14)));
        const B = add(A, mul(ad, 0.11 + rnd() * 0.08));
        ribbon(A, 0.0028, 1.1 + f * 0.2, B, 0.0010, 1.22 + f * 0.2, 3, s, 0.6);
      }
    }
    return { verts: new Float32Array(verts), idx: new Uint32Array(idx), tris: idx.length / 3, indexCount: idx.length };
  }

  function buildCards(lod) {
    const planes = lod === 1 ? [0, Math.PI / 3, 2 * Math.PI / 3] : lod === 2 ? [0, Math.PI / 2] : [0];
    const w = lod === 1 ? 1.02 : 1.0;
    const h = lod === 4 ? 1.34 : 1.28;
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

  function buildTerrainGrid(n) {
    const verts = new Float32Array((n + 1) * (n + 1) * 2), idx = new Uint32Array(n * n * 6);
    let p = 0;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { verts[p++] = -1 + 2 * i / n; verts[p++] = -1 + 2 * j / n; }
    let q = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    return { verts, idx, indexCount: idx.length };
  }

  // ---------- Процедурная текстура куста пшеницы для карточек LOD1..4 ----------
  // Крупные светло-кремовые колосья (как на референсе) на тонких оливково-золотых стеблях.
  function drawWheatCard(size, far) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d'), S = size, rnd = mulberry32(far ? 913 : 427);
    x.clearRect(0, 0, S, S); x.lineCap = 'round'; x.lineJoin = 'round';
    const stems = far ? 7 : 8;
    const stemW = far ? S * 0.030 : S * 0.0115;
    for (let s = 0; s < stems; s++) {
      const baseX = S * (0.14 + 0.72 * rnd()), baseY = S * (0.994 + 0.005 * rnd());
      const topX = S * (0.12 + 0.76 * rnd()), topY = S * (0.26 + 0.10 * rnd());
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
        const len = S * (0.15 + 0.13 * rnd()), rise = S * (0.04 + 0.11 * rnd());
        const tipX = p[0] + side * len, tipY = p[1] - rise - S * 0.03;
        const cx = p[0] + side * len * 0.55, cy = p[1] - S * 0.11 - rnd() * S * 0.05;
        const lg = x.createLinearGradient(p[0], p[1], tipX, tipY);
        lg.addColorStop(0, '#9a7c22'); lg.addColorStop(0.5, '#d2b24a'); lg.addColorStop(1, '#ecd272');
        x.strokeStyle = lg; x.lineWidth = (far ? S * 0.030 : S * 0.018) * (0.8 + 0.4 * rnd());
        x.beginPath(); x.moveTo(p[0], p[1]); x.quadraticCurveTo(cx, cy, tipX, tipY); x.stroke();
      }

      // Колос: крупная светло-кремовая «пухлая» лопасть с прожилками-зёрнами и остями.
      const d = D(1), dl = Math.hypot(d[0], d[1]) || 1;
      let dx = d[0] / dl * 0.42, dy = d[1] / dl * 0.42 - 0.66; const dn = Math.hypot(dx, dy) || 1; dx /= dn; dy /= dn;
      const px = -dy, py = dx;
      const earLen = S * (far ? 0.24 : 0.225) * (0.92 + 0.22 * rnd());
      const halfW = S * (far ? 0.037 : 0.034) * (0.9 + 0.25 * rnd());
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
      x.strokeStyle = 'rgba(244, 216, 128, 0.9)'; x.lineWidth = far ? Math.max(1.4, S * 0.008) : Math.max(1, S * 0.0036);
      const awns = far ? 7 : 10;
      for (let a = 0; a < awns; a++) {
        const f = 0.45 + 0.5 * rnd(), bx = topX + dx * earLen * f, by = topY + dy * earLen * f;
        const spread = (rnd() - 0.5) * S * 0.10, alen = S * (0.08 + 0.09 * rnd());
        x.beginPath(); x.moveTo(bx, by); x.lineTo(bx + dx * alen + px * spread, by + dy * alen + py * spread); x.stroke();
      }
    }
    return c;
  }

  function Renderer() {
    this.gl = null; this.canvas = null; this.hdr = false; this.aniso = null;
    this.prog = {}; this.vao = {}; this.tex = {}; this.targets = {}; this.shadow = null; this.trample = null;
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
      figure: mk(S.FIGURE_VS, S.FIGURE_FS, 'figure'),
      bright: mk(S.FULLSCREEN_VS, S.BRIGHT_FS, 'bright'),
      blur: mk(S.FULLSCREEN_VS, S.BLUR_FS, 'blur'),
      final: mk(S.FULLSCREEN_VS, S.FINAL_FS, 'final')
    };
    this._initGeometry();
    this._initTextures();
    this._initTrample();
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

    const tg = buildTerrainGrid(128);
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
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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
    this.tex.cardNear = this._texture2D(drawWheatCard(512, false), { premultiply: true });
    this.tex.cardFar = this._texture2D(drawWheatCard(128, true), { premultiply: true });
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
    const gl = this.gl, size = 256, tex = [], fbo = [];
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
    for (const k of ['scene', 'bloomA', 'bloomB']) this._freeTarget(old[k]);
    this.ensureShadow(q.shadowSize);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  Renderer.prototype.updateTrample = function (dt, tileSize, stamps, count) {
    const gl = this.gl, T = this.trample;
    if (!T) return;
    const prev = T.idx, dst = 1 - prev;
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fbo[dst]);
    gl.viewport(0, 0, T.size, T.size);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    const p = this.prog.trample; gl.useProgram(p.p); const u = p.set;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.tex[prev]);
    u.tex('uPrev', 0); u.f('uDecay', Math.pow(0.9988, Math.min(dt, 0.1) * 60)); u.f('uTileSize', tileSize); u.i('uStampCount', Math.min(8, count));
    const arr = new Float32Array(32);
    for (let i = 0; i < Math.min(8, count); i++) { const s = stamps[i]; arr[i * 4] = s[0]; arr[i * 4 + 1] = s[1]; arr[i * 4 + 2] = s[2]; arr[i * 4 + 3] = s[3]; }
    if (p.u.uStamps) gl.uniform4fv(p.u.uStamps, arr);
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    T.idx = dst;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  Renderer.prototype._bindTex = function (unit, tex) {
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex);
  };

  Renderer.prototype.render = function (F) {
    const gl = this.gl, q = F.quality, cam = F.cam, L = F.light, Wx = F.weather;
    const scene = this.targets.scene, bloomA = this.targets.bloomA, bloomB = this.targets.bloomB;
    if (!scene) return null;
    const w = this.width, h = this.height, stats = { drawCalls: 0, triangles: 0, instances: 0, shadowCasters: 0 };
    const wind = [L.windDir[0], L.windDir[1], L.windStrength, L.gust];
    const time = F.time;
    const cloudCover = M.clamp(1 - (Wx.cloud - 0.25) / 0.35, 0, 1);
    const cloudShadow = 0.5;

    // ---------- 0. Тени ----------
    let shadowOn = 0, shadowVP = null;
    const useShadow = !!(q.shadows && L.shadowStrength > 0.03 && L.lightDir[1] > 0.045);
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
      u.f('uTrampleSize', F.trampleTile); u.tex('uTrample', 5); u.tex('uCardTex', 0); u.f('uAlphaCut', 0.30); u.i('uLod', 1);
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

    // Земля
    p = this.prog.terrain; u = p.set; gl.useProgram(p.p);
    u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uExtent', 6500.0);
    u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
    u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uTime', time); u.f('uWetness', L.wetness); u.f('uFlash', L.flash);
    u.v4('uWind', wind); u.m4('uShadowVP', shadowVP || mat4.identity(new Float32Array(16)));
    u.f('uShadowOn', shadowOn); u.f('uShadowTexel', 1 / (sh ? sh.size : 1024)); u.f('uShadowStrength', L.shadowStrength);
    u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
    u.tex('uShadowMap', 4);
    gl.bindVertexArray(this.vao.terrain.vao); gl.drawElements(gl.TRIANGLES, this.terrainIndexCount, gl.UNSIGNED_INT, 0);
    stats.drawCalls += 1; stats.triangles += this.terrainIndexCount / 3;
    gl.bindVertexArray(null);

    // Пшеница: объёмный LOD0
    p = this.prog.solid; u = p.set; gl.useProgram(p.p);
    u.m4('uVP', cam.vp); u.v3('uCam', F.eye); u.f('uTime', time); u.v4('uWind', wind);
    u.v3('uLightDir', L.lightDir); u.v3('uLightCol', L.lightCol); u.v3('uAmbTop', L.ambTop); u.v3('uAmbBot', L.ambBot);
    u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uWetness', L.wetness); u.f('uFlash', L.flash);
    u.m4('uShadowVP', shadowVP || mat4.identity(new Float32Array(16))); u.f('uShadowOn', shadowOn); u.f('uShadowTexel', 1 / (sh ? sh.size : 1024));
    u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
    u.tex('uShadowMap', 4); u.tex('uTrample', 5); u.f('uTrampleSize', F.trampleTile);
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
    u.v3('uFogColor', L.fogColor); u.f('uFogDensity', L.fogDensity); u.f('uFlash', L.flash);
    u.m4('uShadowVP', shadowVP || mat4.identity(new Float32Array(16))); u.f('uShadowOn', shadowOn); u.f('uShadowTexel', 1 / (sh ? sh.size : 1024));
    u.f('uCloudCover', cloudCover); u.f('uCloudShadow', cloudShadow);
    u.tex('uShadowMap', 4); u.tex('uTrample', 5); u.f('uTrampleSize', F.trampleTile); u.tex('uCardTex', 0);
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

    // ---------- 2. Bloom ----------
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo); gl.viewport(0, 0, bloomA.w, bloomA.h);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    p = this.prog.bright; u = p.set; gl.useProgram(p.p);
    this._bindTex(0, scene.tex); u.tex('uScene', 0); u.f('uThreshold', 0.92);
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    p = this.prog.blur; u = p.set; gl.useProgram(p.p); u.tex('uTex', 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo); this._bindTex(0, bloomA.tex); u.v2('uDir', 1.0 / bloomA.w, 0.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo); this._bindTex(0, bloomB.tex); u.v2('uDir', 0.0, 1.0 / bloomA.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo); this._bindTex(0, bloomA.tex); u.v2('uDir', 1.8 / bloomA.w, 0.0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo); this._bindTex(0, bloomB.tex); u.v2('uDir', 0.0, 1.8 / bloomA.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);

    // ---------- 3. Финал ----------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);
    p = this.prog.final; u = p.set; gl.useProgram(p.p);
    this._bindTex(0, scene.tex); this._bindTex(1, bloomA.tex); u.tex('uScene', 0); u.tex('uBloom', 1);
    u.v2('uTexel', 1 / w, 1 / h); u.f('uTime', time); u.f('uBloomStr', q.bloom ? 0.85 : 0.0); u.f('uExposure', 0.96);
    u.f('uFxaa', q.fxaa ? 1 : 0); u.f('uContrast', 1.11); u.f('uSat', 1.16); u.f('uVig', 0.30); u.f('uGrain', 0.012);
    gl.bindVertexArray(this.vao.full.vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    stats.drawCalls += 7;
    stats.shadowOn = shadowOn; stats.hdr = this.hdr; stats.width = w; stats.height = h;
    return stats;
  };

  W.Renderer = Renderer;
})(window);
