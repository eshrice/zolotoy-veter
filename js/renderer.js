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

  // ---------- Геометрия объёмного куста пшеницы (LOD0): 4 высоких стебля с проработанными колосьями ----------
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
      const H = 1.10 + rnd() * 0.14;
      const cx = (rnd() - 0.5) * 0.24, cz = (rnd() - 0.5) * 0.24;
      const P = (t) => [bx + cx * t * t, H * (t - 0.035 * t * t * t), bz + cz * t * t];
      const ts = [0, 0.52, 1.0], ws = [0.0068, 0.0056, 0.0036];
      for (let k = 0; k < 2; k++) ribbon(P(ts[k]), ws[k], ts[k] * 0.92, P(ts[k + 1]), ws[k + 1], ts[k + 1] * 0.92, 0, s, 0.12);

      // Нижний лист и флаговый лист у самого колоса.
      for (let l = 0; l < 2; l++) {
        const t = l === 0 ? 0.28 + rnd() * 0.14 : 0.72 + rnd() * 0.08;
        const p = P(t), la = rnd() * 6.283;
        const L = l === 0 ? 0.34 + rnd() * 0.14 : 0.26 + rnd() * 0.12;
        const tip = add(add(p, [Math.cos(la) * L, 0, Math.sin(la) * L]), [0, 0.06 + rnd() * 0.12 - l * 0.04, 0]);
        ribbon(p, 0.017, t, tip, 0.0025, t + 0.16, 1, s, 0.85);
      }

      // Колос: компактный и симметричный — стержень, два ровных ряда по 6 зёрен и 4 острые ости веером.
      const p0 = P(1.0);
      const dir = norm([(rnd() - 0.5) * 0.10, 1.0, (rnd() - 0.5) * 0.10]);
      const EL = 0.17 + rnd() * 0.04;
      const pTop = add(p0, mul(dir, EL));
      ribbon(p0, 0.0046, 1.0, pTop, 0.0028, 1.24, 2, s, 0.2);
      const latA = rnd() * 6.283;
      const lat = [Math.cos(latA), 0, Math.sin(latA)];
      for (let k = 0; k < 6; k++) {
        const f = 0.07 + k * 0.166;
        const bulge = Math.sin(Math.min(1, f * 1.08) * Math.PI * 0.9 + 0.16);
        const c = add(p0, mul(dir, EL * f));
        for (let side = -1; side <= 1; side += 2) {
          const c2 = add(c, mul(lat, side * 0.006 * bulge));
          const gd = norm(add(mul(dir, 0.86), mul(lat, side * 0.50)));
          const GL = 0.058 + 0.010 * bulge;
          const A = add(c2, mul(gd, -GL * 0.42));
          const B = add(c2, mul(gd, GL * 0.74));
          const tA = 1.03 + f * 0.13;
          // Зерно — одна сужающаяся лента (2 треугольника вместо 4): на глаз не отличить, а полигонов вдвое меньше.
          ribbon(A, 0.0108, tA, B, 0.0048, tA + 0.10, 2, s, 0.30);
        }
      }
      for (let a = 0; a < 4; a++) {
        const f = 0.60 + 0.13 * (a >> 1);
        const side = (a % 2 === 0) ? 1 : -1;
        const A = add(add(p0, mul(dir, EL * f)), mul(lat, side * 0.011));
        const ad = norm(add(mul(dir, 0.95), mul(lat, side * (0.20 + 0.06 * (a >> 1)))));
        const B = add(A, mul(ad, 0.085 + 0.025 * (a >> 1)));
        ribbon(A, 0.0024, 1.2, B, 0.0009, 1.3, 3, s, 0.6);
      }
    }
    return { verts: new Float32Array(verts), idx: new Uint32Array(idx), tris: idx.length / 3, indexCount: idx.length };
  }

  function buildCards(lod) {
    const planes = lod === 1 ? [0, Math.PI / 3, 2 * Math.PI / 3] : lod === 2 ? [0, Math.PI / 2] : [0];
    const w = lod === 1 ? 1.02 : 1.0;
    const h = lod === 4 ? 1.53 : 1.46;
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
  function drawWheatCard(size, far) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d'), S = size, rnd = mulberry32(far ? 913 : 427);
    x.clearRect(0, 0, S, S); x.lineCap = 'round'; x.lineJoin = 'round';
    const stems = far ? 7 : 8;
    const stemW = far ? S * 0.030 : S * 0.0115;
    for (let s = 0; s < stems; s++) {
      const baseX = S * (0.14 + 0.72 * rnd()), baseY = S * (0.994 + 0.005 * rnd());
      const topX = S * (0.12 + 0.76 * rnd()), topY = S * (0.25 + 0.08 * rnd());
      const ctrlX = (baseX + topX) * 0.5 + (rnd() - 0.5) * S * 0.16, ctrlY = S * (0.52 + 0.12 * rnd());
      const P = (t) => { const u = 1 - t; return [u * u * baseX + 2 * u * t * ctrlX + t * t * topX, u * u * baseY + 2 * u * t * ctrlY + t * t * topY]; };
      const D = (t) => [2 * (1 - t) * (ctrlX - baseX) + 2 * t * (topX - ctrlX), 2 * (1 - t) * (ctrlY - baseY) + 2 * t * (topY - ctrlY)];

      let g = x.createLinearGradient(0, baseY, 0, topY);
      g.addColorStop(0, '#3a2a10'); g.addColorStop(0.45, '#7e5a1d'); g.addColorStop(1, '#b58a36');
      x.strokeStyle = g; x.lineWidth = stemW * (0.85 + 0.3 * rnd());
      x.beginPath(); x.moveTo(baseX, baseY); x.quadraticCurveTo(ctrlX, ctrlY, topX, topY); x.stroke();

      const leaves = far ? 2 : 3;
      for (let l = 0; l < leaves; l++) {
        const t = (!far && l === leaves - 1) ? 0.80 + 0.08 * rnd() : 0.26 + 0.44 * rnd();
        const p = P(t), side = (l % 2 === 0 ? 1 : -1) * (rnd() > 0.18 ? 1 : -1);
        const len = S * (0.14 + 0.13 * rnd()), rise = S * (0.04 + 0.11 * rnd());
        const tipX = p[0] + side * len, tipY = p[1] - rise - S * 0.03;
        const cx = p[0] + side * len * 0.55, cy = p[1] - S * 0.11 - rnd() * S * 0.05;
        const lg = x.createLinearGradient(p[0], p[1], tipX, tipY);
        lg.addColorStop(0, '#5e5a20'); lg.addColorStop(0.55, '#9c7c29'); lg.addColorStop(1, '#c49c40');
        x.strokeStyle = lg; x.lineWidth = (far ? S * 0.026 : S * 0.0135) * (0.8 + 0.4 * rnd());
        x.beginPath(); x.moveTo(p[0], p[1]); x.quadraticCurveTo(cx, cy, tipX, tipY); x.stroke();
      }

      // Колос: компактная ось, два ровных симметричных ряда зёрен и короткие ости веером.
      const d = D(1), dl = Math.hypot(d[0], d[1]) || 1;
      let dx = d[0] / dl * 0.34, dy = d[1] / dl * 0.34 - 0.72; const dn = Math.hypot(dx, dy) || 1; dx /= dn; dy /= dn;
      const px = -dy, py = dx;
      const earLen = S * (far ? 0.165 : 0.145) * (0.96 + 0.10 * rnd());
      const tipX = topX + dx * earLen, tipY = topY + dy * earLen;
      const ag = x.createLinearGradient(topX, topY, tipX, tipY);
      ag.addColorStop(0, '#8a5e1e'); ag.addColorStop(1, '#d8ad55');
      x.strokeStyle = ag; x.lineWidth = far ? Math.max(1.5, S * 0.012) : Math.max(1.2, S * 0.005);
      x.beginPath(); x.moveTo(topX, topY); x.lineTo(tipX, tipY); x.stroke();

      const grains = 6;
      for (let row = 0; row < 2; row++) {
        const sgn = row === 0 ? 1 : -1;
        for (let k = 0; k < grains; k++) {
          const f = 0.06 + (k / (grains - 1)) * 0.86;
          const bulge = Math.sin(Math.min(1, f * 1.08) * Math.PI * 0.9 + 0.16);
          const off = sgn * bulge * S * (far ? 0.022 : 0.015);
          const cx = topX + dx * earLen * f + px * off;
          const cy = topY + dy * earLen * f + py * off;
          const gw = S * (far ? 0.032 : 0.019) * (0.95 + 0.10 * rnd());
          const gl = S * (far ? 0.050 : 0.031) * (0.95 + 0.10 * rnd());
          const ang = Math.atan2(dy, dx) + sgn * 0.26 + (rnd() - 0.5) * 0.08;
          x.save(); x.translate(cx, cy); x.rotate(ang);
          const gg = x.createLinearGradient(-gl * 0.5, 0, gl * 0.5, 0);
          gg.addColorStop(0, '#7c4e10'); gg.addColorStop(0.5, '#bb892e'); gg.addColorStop(1, '#e3b658');
          x.fillStyle = gg; x.beginPath(); x.ellipse(0, 0, gl * 0.5, gw * 0.5, 0, 0, Math.PI * 2); x.fill();
          x.strokeStyle = 'rgba(82, 52, 12, 0.5)'; x.lineWidth = Math.max(0.8, S * 0.0022); x.stroke();
          x.restore();
        }
      }
      x.strokeStyle = 'rgba(212, 172, 88, 0.82)'; x.lineWidth = far ? Math.max(1.4, S * 0.008) : Math.max(1, S * 0.0032);
      const awns = far ? 5 : 7;
      for (let a = 0; a < awns; a++) {
        const f = 0.40 + 0.58 * (a / (awns - 1)), bx = topX + dx * earLen * f, by = topY + dy * earLen * f;
        const side = (a % 2 === 0) ? 1 : -1;
        const spread = side * S * (0.008 + 0.05 * (a / (awns - 1)));
        const alen = S * (0.075 + 0.06 * (a / (awns - 1)));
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
    // 1×1 белая/чёрная заглушки не нужны: все нужные текстуры создаются отдельно.
    void gl;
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
    u.tex('uPrev', 0); u.f('uDecay', Math.pow(0.9975, Math.min(dt, 0.1) * 60)); u.f('uTileSize', tileSize); u.i('uStampCount', Math.min(8, count));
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
    const cloudShadow = 0.85;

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
      u.i('uLod', n.lod); u.f('uAlphaCut', near ? 0.30 : (n.lod === 3 ? 0.22 : 0.16)); u.f('uCardBright', near ? 0.96 : 1.0);
      u.v2('uNodeOrigin', n.x0, n.z0); u.f('uNodeSize', n.size); u.i('uM', n.m); u.f('uSeed', 11.0 + n.lod * 3.17);
      gl.bindVertexArray(c.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, c.indexCount, gl.UNSIGNED_INT, 0, n.count);
      stats.drawCalls++; stats.instances += n.count; stats.triangles += n.count * c.tris;
    }
    gl.bindVertexArray(null);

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
