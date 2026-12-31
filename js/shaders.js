/* Все GLSL-шейдеры игры (WebGL2 / GLSL ES 3.00). */
(function (global) {
  'use strict';
  const W = global.Wheat = global.Wheat || {};

  const COMMON = `#version 300 es
precision highp float;
const float PI = 3.14159265359;
float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm3(vec2 p){ float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = m * p + vec2(1.7, 9.2); a *= 0.5; } return v / 0.875; }
float fbm4(vec2 p){ float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = m * p + vec2(1.7, 9.2); a *= 0.5; } return v / 0.9375; }
float fbm5(vec2 p){ float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = m * p + vec2(1.7, 9.2); a *= 0.5; } return v / 0.96875; }
float terrainHeight(vec2 p){
  return 6.0 * sin(p.x * 0.0065 + 0.4) * cos(p.y * 0.0055 - 0.2)
    + 2.6 * sin((p.x * 0.72 + p.y * 0.58) * 0.013 + 1.3)
    + 0.75 * sin(p.x * 0.052 + p.y * 0.043 + 0.7) * cos(p.y * 0.047 - p.x * 0.031)
    + 0.16 * sin(p.x * 0.21 + 1.1) * cos(p.y * 0.19 + 0.5);
}
// Сугробы: высокие ветровые надувы с гребнями (в среднем ~0.85 м, гребни до ~3 м). Точная копия snowDrift из world.js:
// по ней же камера поднимается на сугробы, поэтому JS и GPU видят один и тот же рельеф.
float snowDrift(vec2 p){
  vec2 q = vec2(p.x * 0.82 + p.y * 0.57, -p.x * 0.57 + p.y * 0.82);
  float a = fbm3(q * vec2(0.030, 0.050) + vec2(1.7, 4.2));
  float b = fbm3(q * vec2(0.075, 0.110) + vec2(8.1, 2.3));
  float c = fbm3(q * vec2(0.170, 0.230) + vec2(2.4, 6.6));
  float dune = smoothstep(0.26, 0.80, a);
  float crest = smoothstep(0.30, 0.78, b);
  float rip = sin(q.y * 0.42 + q.x * 0.10 + b * 7.0 + a * 3.0) * 0.5 + 0.5;
  float d = dune * (1.15 + 0.85 * b + 0.45 * crest) + 0.42 * dune * crest + 0.36 * (b - 0.35) + 0.16 * (c - 0.5);
  return max(d, 0.0) + 0.022 * rip * dune;
}
float fogAmount(float dist, float density){ return 1.0 - exp(-pow(dist * density, 1.3)); }
`;

  const SHADOW = `
uniform sampler2D uShadowMap;
uniform mat4 uShadowVP;
uniform float uShadowOn;
uniform float uShadowTexel;
// xy — координаты в карте теней, z — глубина с bias, w — попала ли точка в карту.
vec4 shadowCoords(vec3 wp, vec3 N, vec3 L){
  vec4 sp = uShadowVP * vec4(wp + N * 0.045 + L * 0.025, 1.0);
  vec3 c = sp.xyz / sp.w * 0.5 + 0.5;
  float inside = (c.x < 0.004 || c.x > 0.996 || c.y < 0.004 || c.y > 0.996 || c.z > 0.999) ? 0.0 : 1.0;
  float bias = 0.0011 + 0.0018 * (1.0 - abs(dot(N, L)));
  return vec4(c.xy, c.z - bias, inside);
}
// Один тап — для земли и дальних карточек, где важна скорость заливки.
float shadowTap(vec3 wp, vec3 N, vec3 L){
  if (uShadowOn < 0.5) return 1.0;
  vec4 c = shadowCoords(wp, N, L);
  if (c.w < 0.5) return 1.0;
  return c.z <= texture(uShadowMap, c.xy).r ? 1.0 : 0.0;
}
// 4 тапа ромбом — мягкая кромка для объёмной пшеницы вблизи (было 9 тапов).
float shadowSample(vec3 wp, vec3 N, vec3 L){
  if (uShadowOn < 0.5) return 1.0;
  vec4 c = shadowCoords(wp, N, L);
  if (c.w < 0.5) return 1.0;
  vec2 o = vec2(0.7) * uShadowTexel;
  float lit = 0.0;
  lit += (c.z <= texture(uShadowMap, c.xy + vec2(-o.x, -o.y)).r) ? 1.0 : 0.0;
  lit += (c.z <= texture(uShadowMap, c.xy + vec2( o.x, -o.y)).r) ? 1.0 : 0.0;
  lit += (c.z <= texture(uShadowMap, c.xy + vec2(-o.x,  o.y)).r) ? 1.0 : 0.0;
  lit += (c.z <= texture(uShadowMap, c.xy + vec2( o.x,  o.y)).r) ? 1.0 : 0.0;
  return lit * 0.25;
}
`;

  const WIND = `
uniform float uTime;
uniform vec4 uWind; // xy = направление, z = сила, w = порывистость
vec2 windLean(vec2 wp, float phase){
  vec2 wd = uWind.xy;
  vec2 side = vec2(-wd.y, wd.x);
  float t = uTime;
  float spd = 0.72 + uWind.z * 0.88;
  float wave = sin(dot(wp, wd) * 0.21 - t * spd * 1.35 + phase);
  float wave2 = sin(dot(wp, side) * 0.083 + t * spd * 0.62 + phase * 1.9 + 1.3);
  float n = vnoise(wp * 0.028 - wd * t * spd * 0.085 + side * 0.37);
  float gust = smoothstep(0.34, 0.86, n) * (0.55 + 0.45 * sin(t * spd * 1.7 + phase * 0.7 + n * 6.0));
  float base = 0.055 + 0.24 * uWind.z;
  float waveAmt = (0.07 + 0.30 * uWind.z) * (0.55 + 0.45 * wave + 0.2 * wave2);
  float gustAmt = (0.08 + 0.48 * uWind.z) * uWind.w * gust;
  float flutter = sin(t * (1.4 + uWind.z * 2.4) + phase * 3.7 + wp.x * 0.7) * (0.018 + 0.06 * uWind.z);
  vec2 lean = wd * (base + waveAmt + gustAmt) + side * flutter;
  float l = length(lean);
  if (l > 1.05) lean *= 1.05 / l;
  return lean;
}
`;

  // Старые чужие тропинки по пути к башне: узкие, рваные, местами заросшие. Лежат в отдельной
  // текстуре-коридоре вдоль маршрута (не в повторяющейся на каждый 64 м trample-текстуре).
  const TRAILS = `
uniform sampler2D uTrailTex;
uniform vec4 uTrailMap; // xy — ось маршрута к башне, z — длина, w — половина ширины коридора
vec4 trailField(vec2 p) {
  float u = dot(p, uTrailMap.xy) / uTrailMap.z;
  float v = dot(p, vec2(-uTrailMap.y, uTrailMap.x)) / (2.0 * uTrailMap.w) + 0.5;
  vec4 t = texture(uTrailTex, vec2(u, v));
  return vec4(t.r, t.g, t.ba * 2.0 - 1.0);
}
`;

  const FULLSCREEN_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
out vec2 vUV;
out vec2 vNdc;
void main(){ vUV = aPos * 0.5 + 0.5; vNdc = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }
`;

  // Тени от облаков: большие мягкие пятна, бегущие по полю вместе с ветром.
  const CLOUDSHADOW = `
uniform float uCloudCover;
uniform float uCloudShadow;
float cloudShadowAt(vec2 wp){
  vec2 wd = normalize(uWind.xy + vec2(1e-5, 0.0));
  float spd = 0.55 + uWind.z * 0.8;
  vec2 p = wp * 0.0048 - wd * uTime * 0.052 * spd;
  // Два октавных шума вместо семи (fbm3+fbm4): мягкие бегущие пятна тени при заметно меньшей нагрузке на пиксель.
  float n = vnoise(p * 1.15 + vec2(2.3, 6.1) - wd * uTime * 0.014 * spd) * 0.60
          + vnoise(p * 2.65 + vec2(9.0, 3.0)) * 0.40;
  float th = mix(0.62, 0.34, uCloudCover);
  float c = smoothstep(th, th + 0.14, n);
  return 1.0 - c * uCloudShadow;
}
`;

  // ============================== НЕБО ==============================
  const SKY_FS = `${COMMON}
in vec2 vNdc;
out vec4 fragColor;
uniform vec3 uCamRight, uCamUp, uCamFwd;
uniform float uTanHalf, uAspect;
uniform vec3 uSunDir, uMoonDir, uLightDir, uSunCol, uMoonCol;
uniform vec3 uZenith, uHorizon, uFogColor, uCloudLit, uCloudShade, uCloudRim;
uniform float uTime, uStars, uCloudThreshold, uCloudSpeed, uStorm, uFlash, uDayK, uNightK, uGoldK, uOvercast;
uniform vec2 uWindDir;

vec3 cloudColor(vec2 p, vec2 sdir, float th, out float alpha){
  vec2 q = p * 0.62;
  vec2 drift2 = uWindDir * uTime * 0.004 * uCloudSpeed;
  float w = fbm3(q * 0.85 + vec2(3.1, 7.7) - drift2);
  vec2 qq = q + vec2(w - 0.5) * 0.62;
  float base = fbm4(qq + vec2(1.3, 4.2));
  float detail = fbm3(qq * 3.2 + vec2(5.2, 1.1) + w * 1.4);
  float dens = base * 0.80 + detail * 0.20;
  float thL = th + (vnoise(q * 0.33 + vec2(4.0, 1.5)) - 0.5) * 0.075;
  float cl = smoothstep(thL, thL + 0.125, dens);
  float thick = smoothstep(thL, thL + 0.34, dens);
  float baseS = fbm3(qq + sdir * 0.095 + vec2(1.3, 4.2));
  float densS = baseS * 0.80 + detail * 0.20;
  float light = clamp((dens - densS) * 4.2 + 0.62, 0.0, 1.0);
  light *= mix(1.0, 0.66, thick);
  vec3 c = mix(uCloudShade, uCloudLit, light);
  float sd = max(dot(normalize(uCamFwd + uCamRight * vNdc.x * uAspect * uTanHalf + uCamUp * vNdc.y * uTanHalf), uLightDir), 0.0);
  float rim = pow(sd, 5.0) * (1.0 - thick * 0.55);
  c += uCloudRim * rim * (0.25 + 0.55 * (1.0 - thick));
  float powder = pow(clamp(1.0 - thick, 0.0, 1.0), 2.0) * clamp(1.0 - densS, 0.0, 1.0);
  c += uCloudLit * 0.16 * powder;
  c += vec3(0.72, 0.80, 1.0) * uFlash * (0.30 + 0.95 * thick);
  alpha = cl;
  return c;
}

void main(){
  vec3 dir = normalize(uCamFwd + uCamRight * (vNdc.x * uAspect * uTanHalf) + uCamUp * (vNdc.y * uTanHalf));
  float h = dir.y;
  float up = clamp(h, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.36));

  float sunVis = smoothstep(-0.085, 0.02, uSunDir.y);
  float moonVis = smoothstep(-0.05, 0.05, uMoonDir.y);
  vec2 dxz = normalize(dir.xz + vec2(1e-5));
  vec2 sxz = normalize(uSunDir.xz + vec2(1e-5));
  float sunAz = max(dot(dxz, sxz), 0.0);
  float hglow = exp(-max(h, 0.0) * 6.5);
  col += uSunCol * hglow * (pow(sunAz, 3.0) * 0.13 + pow(sunAz, 14.0) * 0.14) * sunVis * (0.45 + 0.55 * uGoldK + 0.1);

  // Звёзды и Млечный Путь.
  if (uStars > 0.001 && h > -0.01) {
    float hh = max(h, 0.0) + 0.42;
    vec2 sp = dir.xz / hh * 58.0;
    vec2 cell = floor(sp), f = fract(sp);
    float rnd = hash12(cell);
    float star = step(0.980, rnd);
    vec2 off = hash22(cell + 7.1) * 0.66 + 0.17;
    float d = length(f - off);
    float tw = 0.62 + 0.38 * sin(uTime * (1.5 + rnd * 9.0) + rnd * 40.0);
    float core = smoothstep(0.17, 0.015, d);
    col += vec3(0.82, 0.90, 1.0) * star * core * tw * (0.35 + 0.85 * fract(rnd * 57.3)) * uStars * smoothstep(0.02, 0.28, h) * 1.25;

    vec2 sp2 = sp * 2.13 + vec2(11.7, 4.3);
    vec2 cell2 = floor(sp2);
    float rnd2 = hash12(cell2 + 3.3);
    float star2 = step(0.989, rnd2);
    vec2 off2 = hash22(cell2 + 1.9) * 0.66 + 0.17;
    float d2 = length(fract(sp2) - off2);
    col += vec3(0.75, 0.84, 1.0) * star2 * smoothstep(0.24, 0.02, d2) * uStars * smoothstep(0.05, 0.32, h) * 0.5;

    vec3 mn = normalize(vec3(0.42, 0.55, 0.72));
    float band = exp(-pow(dot(dir, mn) * 2.9, 2.0));
    float mw = fbm4(dir.xz * 5.0 + dir.y * 3.0 + 2.1);
    col += vec3(0.25, 0.34, 0.62) * band * smoothstep(0.36, 0.76, mw) * uStars * smoothstep(0.02, 0.30, h) * 0.42;
  }

  // Солнце.
  float sd = dot(dir, uSunDir);
  float sunDisc = smoothstep(0.99990, 0.999965, sd);
  vec3 discCol = uSunCol * (9.0 + 4.0 * uGoldK) * mix(vec3(1.0, 0.84, 0.64), vec3(1.0), uDayK);
  col += discCol * sunDisc * sunVis;
  col += uSunCol * (pow(max(sd, 0.0), 190.0) * 0.34 + pow(max(sd, 0.0), 24.0) * 0.10 + pow(max(sd, 0.0), 5.0) * 0.025) * sunVis;

  // Луна с кратерами и мягким ореолом.
  float md = dot(dir, uMoonDir);
  col += uMoonCol * (pow(max(md, 0.0), 520.0) * 1.6 + pow(max(md, 0.0), 34.0) * 0.16) * moonVis;
  if (md > 0.99968 && moonVis > 0.001) {
    vec3 mr = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir) + vec3(1e-4, 0.0, 0.0));
    vec3 mu = cross(uMoonDir, mr);
    vec2 luv = vec2(dot(dir, mr), dot(dir, mu)) / 0.022;
    float r2 = dot(luv, luv);
    if (r2 < 1.0) {
      float z = sqrt(max(0.0, 1.0 - r2));
      float mare = smoothstep(0.48, 0.63, fbm4(luv * 1.7 + vec2(3.7, 1.2)));
      float crat = fbm4(luv * 5.0 + vec2(1.3, 8.2));
      vec3 mc = mix(vec3(0.86, 0.90, 0.98), vec3(0.47, 0.53, 0.68), mare * 0.78);
      mc *= 0.82 + 0.34 * crat;
      mc *= 0.55 + 0.55 * z;
      mc = mix(mc, mc * vec3(1.0, 0.82, 0.65), uGoldK * 0.45);
      col = mix(col, mc * 1.65, smoothstep(1.0, 0.86, r2) * moonVis);
    }
  }

  // Высокие перистые облака.
  float cloudH = smoothstep(-0.012, 0.11, h);
  if (h > -0.03) {
    float inv = 1.0 / (max(h, 0.0) + 0.17);
    vec2 cuv = dir.xz * inv;
    vec2 drift = uWindDir * uTime * 0.019 * uCloudSpeed + vec2(uTime * 0.0035, uTime * 0.0018);
    vec2 p = cuv * 0.82 + drift;

    vec2 pc = vec2(p.x * 0.65 + p.y * 0.35, -p.x * 0.35 + p.y * 0.65) * vec2(0.72, 1.9) + vec2(uTime * 0.004, 1.7);
    float ci = fbm4(pc * 0.9 + 5.0);
    float ci2 = fbm3(pc * 2.3 - uTime * 0.006 + 9.0);
    float cir = smoothstep(0.50, 0.76, ci * 0.74 + ci2 * 0.26) * smoothstep(0.02, 0.3, h) * (0.35 + 0.25 * (1.0 - uOvercast));
    vec3 cirCol = mix(uCloudShade, uCloudLit, 0.72 + 0.2 * uGoldK) * 1.02;
    col = mix(col, cirCol, cir * 0.55);

    vec2 sdir = normalize(uLightDir.xz + vec2(1e-4, 2e-4));
    float ca;
    vec3 cc = cloudColor(p, sdir, uCloudThreshold, ca);
    float a = ca * cloudH;
    col = mix(col, cc, clamp(a, 0.0, 1.0));

    if (uStorm > 0.001) {
      vec2 ps = p * 1.35 + vec2(uTime * 0.045, uTime * 0.02) * uCloudSpeed + vec2(11.0, 3.0);
      float sc = fbm4(ps) * 0.68 + fbm3(ps * 2.7 - vec2(uTime * 0.03, 0.0)) * 0.32;
      float sm = smoothstep(0.43, 0.66, sc) * cloudH;
      vec3 scCol = mix(uCloudShade * 0.58, uCloudLit * 0.64, clamp(sc * 1.35 - 0.16, 0.0, 1.0));
      scCol += vec3(0.65, 0.74, 0.95) * uFlash * (0.4 + 0.9 * sc);
      col = mix(col, scCol, sm * uStorm * 0.8);
    }
  }

  // Дымка у горизонта и линия горизонта.
  col = mix(col, uFogColor, exp(-max(h, 0.0) * 15.0) * 0.52);
  col += vec3(0.28, 0.33, 0.44) * uFlash * exp(-abs(h) * 5.0);
  col = mix(uFogColor, col, smoothstep(-0.035, 0.03, h));
  fragColor = vec4(max(col, 0.0), 1.0);
}`;

  // ============================== ЗЕМЛЯ ==============================
  const TERRAIN_VS = `${COMMON}
layout(location = 0) in vec2 aGrid;
uniform mat4 uVP;
uniform vec3 uCam;
uniform float uExtent;
uniform float uWinter;
out vec3 vWorld;
out vec3 vNormal;
out float vDist;
out float vDrift;
float groundY(vec2 p){ return terrainHeight(p) + uWinter * snowDrift(p); }
void main(){
  vec2 a = abs(aGrid);
  vec2 off = sign(aGrid) * pow(a, vec2(2.2)) * uExtent;
  vec2 wp = uCam.xz + off;
  float y = groundY(wp);
  float e = 0.4 + length(off) * 0.02;
  float hx = groundY(wp + vec2(e, 0.0)) - groundY(wp - vec2(e, 0.0));
  float hz = groundY(wp + vec2(0.0, e)) - groundY(wp - vec2(0.0, e));
  vNormal = normalize(vec3(-hx, 2.0 * e, -hz));
  vWorld = vec3(wp.x, y, wp.y);
  vDist = length(off);
  vDrift = uWinter * snowDrift(wp);
  gl_Position = uVP * vec4(vWorld, 1.0);
}
`;

  const TERRAIN_FS = `${COMMON}
${SHADOW}
${TRAILS}
in vec3 vWorld;
in vec3 vNormal;
in float vDist;
in float vDrift;
out vec4 fragColor;
uniform vec3 uCam, uLightDir, uLightCol, uAmbTop, uAmbBot, uFogColor;
uniform float uFogDensity, uTime, uWetness, uFlash, uShadowStrength, uWinter;
uniform vec4 uWind;
uniform sampler2D uTrample;
uniform float uTrampleSize;
${CLOUDSHADOW}
void main(){
  vec2 p = vWorld.xz;
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uLightDir);
  float n1 = fbm3(p * 0.055);
  float n2 = fbm3(p * 0.55 + vec2(3.1, 7.7));
  float n3 = vnoise(p * 7.0);
  float n4 = vnoise(p * 31.0);

  // Ближняя земля: тёмная почва с соломой.
  vec3 soil = mix(vec3(0.10, 0.072, 0.042), vec3(0.27, 0.19, 0.095), n2 * 0.8 + n3 * 0.2);
  soil += vec3(0.22, 0.16, 0.07) * smoothstep(0.58, 0.82, vnoise(vec2(p.x * 17.0, p.y * 5.0) + n2 * 4.0)) * 0.45;
  soil *= 0.8 + 0.4 * n4;

  // Дальняя пшеничная «скатерть» с бегущими волнами ветра.
  float wave = sin(dot(p, uWind.xy) * 0.15 - uTime * (1.1 + uWind.z * 1.9) + n1 * 5.0);
  float gustN = vnoise(p * 0.022 - uWind.xy * uTime * (0.18 + uWind.z * 0.25) + vec2(4.3, 1.1));
  float waveAmt = 0.35 + 0.65 * uWind.z;
  float canopyLight = 0.5 + 0.22 * wave * waveAmt + 0.18 * (gustN - 0.5) * uWind.w * 2.0;
  vec3 canopy = mix(vec3(0.28, 0.17, 0.015), vec3(0.90, 0.62, 0.08), clamp(canopyLight + (n1 - 0.5) * 0.55, 0.0, 1.0));
  canopy = mix(canopy, vec3(0.62, 0.50, 0.09), smoothstep(0.55, 0.85, n2) * 0.28);
  canopy *= 0.82 + 0.36 * n3;

  float farBlend = smoothstep(26.0, 95.0, vDist);
  vec3 albedo = mix(soil, canopy, farBlend);
  albedo *= mix(1.0, 0.58, uWetness);

  // Зимний покров: снег на земле и на дальнем «полотне» поля. Следы ног рисуются отдельными патчами (FOOT_FS).
  vec3 Nl = N;
  float snowAO = 1.0, snowN7 = 0.0;
  if (uWinter > 0.001) {
    float n5 = fbm3(p * 0.11 + vec2(4.7, 1.3));
    float n6 = vnoise(p * 1.9 + n2 * 1.5);
    float n7 = vnoise(p * 7.5 + vec2(3.1, 8.4));
    snowN7 = n7;
    vec2 wd = normalize(uWind.xy + vec2(1e-5, 0.0));
    vec2 ws = vec2(-wd.y, wd.x);
    // Заструги: ветровые волны поперёк ветра, сносимые вдоль него; на гребнях сугробов — сильнее.
    float drK = smoothstep(0.15, 1.30, vDrift);
    float ph = dot(p, ws) * 2.35 + dot(p, wd) * 0.42 + n5 * 6.5 + n6 * 1.8;
    float ph2 = ph * 2.27 + n7 * 2.6;
    float sW = (cos(ph) * 0.60 + cos(ph2) * 0.28) * (0.35 + 0.65 * drK);
    vec2 sg = ws * sW * 0.095 + (vec2(vnoise(p * 3.7 + vec2(1.3)), vnoise(p * 3.7 + vec2(7.9))) - 0.5) * 0.10;
    Nl = normalize(N + vec3(-sg.x, 0.0, -sg.y) * uWinter);
    float sW01 = sin(ph) * 0.5 + 0.5;
    // Цвет: свежий снег на гребнях, голубоватый в ложбинах; лёгкая рябь и крупа.
    float crest = smoothstep(0.05, 1.50, vDrift);
    vec3 snowTrough = vec3(0.50, 0.61, 0.86);
    vec3 snowCrest = vec3(0.97, 0.985, 1.00);
    float mott = 0.55 * n5 + 0.30 * n6 + 0.15 * n7;
    vec3 snowCol = mix(snowTrough, snowCrest, clamp(crest * 0.68 + mott * 0.42 + sW01 * 0.10, 0.0, 1.0));
    snowCol *= (0.93 + 0.07 * sW01) * (0.93 + 0.13 * n7) * (0.955 + 0.09 * vnoise(p * 19.0 + vec2(5.3, 2.7)));
    albedo = mix(albedo, snowCol, uWinter);
    snowAO = mix(0.62, 1.0, smoothstep(0.0, 1.15, vDrift));
  }

  float ndl = max(dot(Nl, L), 0.0);
  float sh = mix(1.0, shadowTap(vWorld, Nl, L), uShadowStrength);
  float csh = cloudShadowAt(p);
  vec3 direct = uLightCol * ndl * sh * csh;
  vec3 amb = mix(uAmbBot, uAmbTop, 0.5 + 0.5 * Nl.y);
  amb = mix(amb, amb * vec3(0.84, 0.91, 1.08), uWinter); // снег отражает холодный свет неба
  vec3 col = albedo * (direct * 1.05 + amb * 0.95);
  col *= mix(1.0, 0.82 + 0.36 * canopyLight, farBlend * 0.65 * (1.0 - uWinter));
  col *= mix(1.0, snowAO, uWinter); // затенение ложбин между сугробами

  vec3 V = normalize(uCam - vWorld);
  vec3 H = normalize(L + V);
  float ndh = max(dot(Nl, H), 0.0);
  float spec = pow(ndh, 48.0);
  col += uLightCol * spec * uWetness * (0.25 + 0.9 * farBlend) * sh * csh;
  // Снег: широкий холодный блеск + редкие яркие искры-кристаллики на солнце.
  float glint = pow(ndh, 18.0) * 0.16 + pow(ndh, 180.0) * 1.10 * smoothstep(0.86, 0.99, vnoise(p * 46.0 + vec2(snowN7 * 5.0)));
  col += uLightCol * glint * uWinter * sh * csh * (0.35 + 0.65 * smoothstep(0.1, 1.0, vDrift));

  float puddle = smoothstep(0.34, 0.17, n2) * uWetness * (1.0 - farBlend) * (1.0 - uWinter);
  vec3 skyRef = mix(uAmbTop * 1.6, uFogColor, 0.35);
  col = mix(col, skyRef * 0.9 + uLightCol * spec * 1.5, puddle * 0.55);
  col += albedo * uFlash * 0.55;

  float dist = length(uCam - vWorld);
  float fa = max(fogAmount(dist, uFogDensity), smoothstep(4200.0, 6300.0, dist));
  col = mix(col, uFogColor, fa);
  fragColor = vec4(col, 1.0);
}`;

  // ============================== ПШЕНИЦА: ОБЪЁМНЫЙ LOD0 ==============================
  const SOLID_VS = `${COMMON}
${WIND}
${TRAILS}
layout(location = 0) in vec3 aPoint;
layout(location = 1) in float aWidth;
layout(location = 2) in float aSide;
layout(location = 3) in float aT;
layout(location = 4) in float aPart;
layout(location = 5) in float aStem;
layout(location = 6) in float aFlutter;
uniform mat4 uVP;
uniform vec3 uCam;
uniform vec2 uNodeOrigin;
uniform float uNodeSize;
uniform int uM;
uniform float uSeed;
uniform sampler2D uTrample;
uniform float uTrampleSize;
uniform float uWinter;
out vec3 vWorld;
out vec3 vNormal;
out float vPart;
out float vT;
out vec3 vTint;
out float vStemHue;
void main(){
  // Зимой пшеницы нет — вместо неё сугробы (см. snowDrift в TERRAIN_VS).
  if (uWinter > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  int id = gl_InstanceID;
  int m = uM;
  ivec2 cell = ivec2(id % m, id / m);
  float cs = uNodeSize / float(m);
  vec2 cellBase = uNodeOrigin + (vec2(cell) + 0.5) * cs;
  vec2 rnd = hash22(vec2(cell) + vec2(uSeed * 13.7, uSeed * 7.3) + uNodeOrigin * 0.137);
  vec2 wxz = cellBase + (rnd - 0.5) * cs * 0.94;
  float r1 = hash12(vec2(cell) * 1.37 + uSeed * 5.1 + 3.7);
  float r2 = hash12(vec2(cell) * 2.11 + uSeed * 9.3 + 7.1);
  float r3 = hash12(vec2(cell) * 0.73 + uSeed * 3.7 + 1.9);
  float baseY = terrainHeight(wxz);
  float hScale = 0.9 + r1 * 0.3;
  float yaw = r2 * 6.2831853;
  float cy = cos(yaw), sy = sin(yaw);
  mat2 rot = mat2(cy, -sy, sy, cy);
  vec2 lxz = rot * aPoint.xz;

  vec4 tr = texture(uTrample, wxz / uTrampleSize);
  vec4 tf = trailField(wxz);
  float press = max(tr.r, tf.x);
  float flat_ = max(tr.g, tf.y);
  vec2 td = tr.ba * 2.0 - 1.0 + tf.zw;
  float tdl = length(td);
  td = tdl > 1e-4 ? td / tdl : vec2(0.0);

  float stemPhase = aStem * 2.399 + r3 * 6.283 + hash12(vec2(cell) * 0.57 + uSeed) * 0.6;
  vec2 lean = windLean(wxz + rot * vec2(aStem * 0.07, 0.0), stemPhase);
  lean += td * press * 1.25 * (0.55 + 0.45 * flat_);
  lean += vec2(-td.y, td.x) * press * 0.14 * sin(aStem * 2.1 + r1 * 6.0);

  float snowSag = uWinter * (0.10 + 0.14 * smoothstep(0.4, 1.1, aT)); // снег пригибает верхушки
  float hMul = (1.0 - flat_ * 0.62 - press * 0.12) * (1.0 - 0.07 * uWinter);
  float tt = aT * (1.0 - flat_ * 0.45);
  float tt2 = tt * tt;
  float bendK = min(dot(lean, lean), 1.3);
  float yLocal = aPoint.y * hScale * hMul;
  vec3 pos = vec3(wxz.x + lxz.x, baseY + yLocal, wxz.y + lxz.y);
  pos.xz += lean * tt2 * hScale * 1.45;
  pos.y -= yLocal * (0.26 * bendK * tt2 + snowSag * 0.45);
  // Трепет зависит только от aT и фазы стебля: в точках стыка (стебель-лист, стебель-колос, колос-ость)
  // aT совпадает, поэтому детали не расходятся и не «плавают» отдельно. Сильнее всего — на кончиках колоса.
  float flutAmp = (0.020 + 0.060 * uWind.z) * aT * (0.35 + 0.65 * smoothstep(0.55, 1.15, aT));
  pos.xz += vec2(-uWind.y, uWind.x) * sin(uTime * (2.2 + uWind.z * 3.0) + stemPhase * 4.0 + aT * 3.0) * flutAmp;

  vec3 toCam = uCam - pos;
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam) + vec3(1e-5, 0.0, 0.0));
  pos += right * aSide * aWidth * (0.85 + 0.15 * hScale);

  vWorld = pos;
  vNormal = normalize(vec3(-lean.x * 0.7 * aT, 1.0, -lean.y * 0.7 * aT));
  vPart = aPart; vT = aT;
  vTint = vec3(r1, r2, r3);
  vStemHue = r3;
  gl_Position = uVP * vec4(pos, 1.0);
}
`;

  const SOLID_FS = `${COMMON}
${SHADOW}
in vec3 vWorld;
in vec3 vNormal;
in float vPart;
in float vT;
in vec3 vTint;
in float vStemHue;
out vec4 fragColor;
uniform vec3 uCam, uLightDir, uLightCol, uAmbTop, uAmbBot, uFogColor;
uniform float uFogDensity, uTime, uWetness, uFlash, uWinter;
uniform vec4 uWind;
uniform vec4 uGlow; // xyz — огонь в бойнице башни, w — сила (ночью ~1)
${CLOUDSHADOW}
void main(){
  vec3 V = normalize(uCam - vWorld);
  vec3 L = normalize(uLightDir);
  vec3 N = normalize(vNormal);
  float ndl = max(dot(N, L), 0.0);
  float back = pow(max(dot(-V, L), 0.0), 2.0);
  float sh = shadowSample(vWorld, N, L);
  float csh = cloudShadowAt(vWorld.xz);
  float ao = mix(0.34, 1.0, smoothstep(0.0, 0.42, vT));

  vec3 albedo;
  if (vPart < 0.5) {
    // Стебель: тёмный оливково-золотой у земли, светлее к колосу.
    albedo = mix(vec3(0.14, 0.10, 0.025), vec3(0.58, 0.44, 0.12), smoothstep(0.08, 0.75, vT));
    albedo = mix(albedo, albedo * vec3(1.06, 0.97, 0.84), vStemHue);
  } else if (vPart < 1.5) {
    // Лист: широкий, золотисто-соломенный.
    albedo = mix(vec3(0.32, 0.25, 0.06), vec3(0.92, 0.76, 0.26), smoothstep(0.0, 0.7, vT));
    albedo = mix(albedo, vec3(0.82, 0.68, 0.24), vStemHue * 0.5);
  } else if (vPart < 2.5) {
    // Колос: ровный градиент от тёмно-золотого основания к светло-кремовому кончику.
    albedo = mix(vec3(0.62, 0.46, 0.11), vec3(1.12, 0.99, 0.48), smoothstep(1.0, 1.15, vT));
    albedo *= 0.95 + 0.10 * vStemHue;
  } else {
    // Ости: тонкие, светло-соломенные.
    albedo = mix(vec3(0.80, 0.68, 0.26), vec3(1.02, 0.90, 0.42), vStemHue);
  }
  albedo *= 0.90 + 0.20 * vTint.x;
  albedo *= mix(vec3(1.0), vec3(1.05, 0.98, 0.88), vStemHue * 0.8);
  albedo *= 0.92 + 0.16 * vnoise(vWorld.xz * 3.0);

  // Зима: колосья и листья под шапками снега (сильнее к верхушкам, с рваными проплешинами).
  if (uWinter > 0.001) {
    float partK = vPart < 0.5 ? 0.42 : (vPart < 1.5 ? 0.78 : 0.94);
    float hK = clamp(smoothstep(0.18, 0.92, vT) * 0.72 + 0.28, 0.0, 1.0);
    float nS = vnoise(vWorld.xz * 1.3 + vec2(vWorld.y * 1.7)) * 0.5 + vnoise(vWorld.xz * 5.1 + vec2(3.0)) * 0.5;
    float snw = clamp(uWinter * partK * hK * (0.62 + 0.62 * nS), 0.0, 1.0);
    vec3 snowAlb = mix(vec3(0.60, 0.68, 0.82), vec3(0.94, 0.97, 1.02), smoothstep(0.2, 0.9, vT + 0.3 * nS));
    albedo = mix(albedo, snowAlb, snw);
  }

  vec3 direct = uLightCol * (ndl * 0.74 + back * 0.36) * sh * csh;
  // Рассеянный свет для пшеницы чуть теплее небесного: иначе тень и низ кустов уходят в холодный серый.
  // Зимой отскок от поля холодный, снежный — иначе снег желтел бы.
  vec3 ambTint = mix(vec3(1.14, 1.0, 0.62), vec3(1.0, 1.02, 1.08), uWinter);
  vec3 ambient = mix(uAmbBot, uAmbTop, 0.45 + 0.55 * N.y) * ao * ambTint;
  vec3 col = albedo * (direct + ambient * 0.78);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), 36.0) * ((vPart > 1.5 && vPart < 2.5) ? 0.55 : 0.08) * sh * (1.0 - uWetness * 0.3);
  col += uLightCol * spec * csh;
  col += albedo * uFlash * 0.55;

  // Ночью огонь из бойницы башни даёт тёплый отблеск на колосьях в её сторону: мягкое затухание,
  // сильнее на самих колосьях, с узким бликом и тёплым контровым светом сквозь колос.
  if (uGlow.w > 0.002) {
    vec3 Lg = uGlow.xyz - vWorld;
    float gd2 = dot(Lg, Lg), gdl = sqrt(gd2);
    vec3 Ln = Lg / max(gdl, 1e-3);
    float att = 1.0 / (1.0 + gd2 * 0.0009);
    float wrap = max(dot(N, Ln) * 0.75 + 0.25, 0.0);
    float backG = pow(max(dot(-V, Ln), 0.0), 3.0);
    vec3 Hg = normalize(Ln + V);
    float glint = pow(max(dot(N, Hg), 0.0), 6.0);
    float earK = (vPart > 1.5) ? (vPart < 2.5 ? 1.0 : 0.75) : 0.20;
    float tipK = vPart > 1.5 && vPart < 2.5 ? 0.75 + 0.45 * smoothstep(1.0, 1.15, vT) : 1.0;
    col += vec3(1.0, 0.53, 0.21) * uGlow.w * att * earK * tipK * (albedo * (wrap * 0.45 + backG * 0.45) + glint * 1.5);
  }

  float dist = length(uCam - vWorld);
  col = mix(col, uFogColor, fogAmount(dist, uFogDensity));
  fragColor = vec4(col, 1.0);
}
`;

  // ============================== ПШЕНИЦА: КАРТОЧКИ LOD1..4 ==============================
  const CARD_VS = `${COMMON}
${WIND}
${TRAILS}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
uniform mat4 uVP;
uniform vec3 uCam;
uniform vec2 uNodeOrigin;
uniform float uNodeSize;
uniform int uM;
uniform int uLod;
uniform float uSeed;
uniform sampler2D uTrample;
uniform float uTrampleSize;
uniform float uWinter;
out vec3 vWorld;
out vec3 vNormal;
out vec2 vUV;
out vec3 vTint;
void main(){
  // Зимой пшеницы нет — вместо неё сугробы (см. snowDrift в TERRAIN_VS).
  if (uWinter > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  int id = gl_InstanceID;
  int m = uM;
  ivec2 cell = ivec2(id % m, id / m);
  float cs = uNodeSize / float(m);
  vec2 cellBase = uNodeOrigin + (vec2(cell) + 0.5) * cs;
  vec2 rnd = hash22(vec2(cell) + vec2(uSeed * 13.7, uSeed * 7.3) + uNodeOrigin * 0.137 + float(uLod) * 31.1);
  vec2 wxz = cellBase + (rnd - 0.5) * cs * 0.94;
  float r1 = hash12(vec2(cell) * 1.37 + uSeed * 5.1 + 3.7);
  float r2 = hash12(vec2(cell) * 2.11 + uSeed * 9.3 + 7.1);
  float r3 = hash12(vec2(cell) * 0.73 + uSeed * 3.7 + 1.9);
  float baseY = terrainHeight(wxz);
  float hScale = 0.88 + r1 * 0.3;
  float yaw = r2 * 6.2831853;
  float cy = cos(yaw), sy = sin(yaw);
  mat2 rot = mat2(cy, -sy, sy, cy);

  vec2 offXZ;
  if (uLod >= 3) {
    vec3 toCam = uCam - vec3(wxz.x, baseY + 0.6, wxz.y);
    vec2 right = normalize(vec2(toCam.z, -toCam.x) + vec2(1e-5, 0.0));
    float w = (uLod == 3 ? 1.14 : (uLod == 4 ? 1.55 : 1.32)) * (0.9 + r1 * 0.2);
    offXZ = right * (aPos.x * w);
  } else {
    offXZ = rot * aPos.xz;
  }

  vec4 tr = texture(uTrample, wxz / uTrampleSize);
  vec4 tf = trailField(wxz);
  float press = max(tr.r, tf.x);
  float flat_ = max(tr.g, tf.y);
  vec2 td = tr.ba * 2.0 - 1.0 + tf.zw;
  float tdl = length(td);
  td = tdl > 1e-4 ? td / tdl : vec2(0.0);
  float phase = r3 * 6.283 + 1.7;
  vec2 lean = windLean(wxz, phase);
  lean += td * press * 1.15 * (0.55 + 0.45 * flat_);

  float tt = aPos.y * (1.0 - flat_ * 0.45);
  float tt2 = tt * tt;
  float bendK = min(dot(lean, lean), 1.3);
  vec2 xz = wxz + offXZ + lean * tt2 * hScale * 1.45;
  float snowSag = uWinter * (0.10 + 0.14 * smoothstep(0.4, 1.1, aPos.y));
  float yLocal = aPos.y * hScale * (1.0 - flat_ * 0.62 - press * 0.1) * (1.0 - 0.07 * uWinter);
  float y = baseY + yLocal - yLocal * (0.26 * bendK * tt2 + snowSag * 0.45);
  vWorld = vec3(xz.x, y, xz.y);
  vNormal = normalize(vec3(-lean.x * 0.6 * aPos.y, 1.0, -lean.y * 0.6 * aPos.y));
  vUV = aUV;
  vTint = vec3(r1, r2, r3);
  gl_Position = uVP * vec4(vWorld, 1.0);
}
`;

  const CARD_FS = `${COMMON}
${SHADOW}
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUV;
in vec3 vTint;
out vec4 fragColor;
uniform sampler2D uCardTex;
uniform vec3 uCam, uLightDir, uLightCol, uAmbTop, uAmbBot, uFogColor;
uniform float uFogDensity, uTime, uFlash, uAlphaCut, uCardBright, uWinter;
uniform vec4 uWind;
uniform vec4 uGlow;
${CLOUDSHADOW}
void main(){
  vec4 t = texture(uCardTex, vUV);
  if (t.a < uAlphaCut) discard;
  vec3 V = normalize(uCam - vWorld);
  vec3 L = normalize(uLightDir);
  vec3 N = normalize(vNormal);
  float ndl = max(dot(N, L), 0.0);
  float back = pow(max(dot(-V, L), 0.0), 2.0);
  float sh = shadowTap(vWorld, N, L);
  float csh = cloudShadowAt(vWorld.xz);
  vec3 albedo = t.rgb / max(t.a, 1e-4);
  albedo *= uCardBright * (0.86 + 0.24 * vTint.x) * mix(vec3(1.0), vec3(1.06, 0.97, 0.85), vTint.y);
  // Зима: снег на верхушках и колосьях дальних карточек.
  if (uWinter > 0.001) {
    float snw = clamp(uWinter * smoothstep(0.28, 0.95, vUV.y) * (0.62 + 0.42 * vnoise(vWorld.xz * 1.7 + vTint.xy * 5.0)) * 0.95, 0.0, 1.0);
    vec3 snowAlb = mix(vec3(0.84, 0.90, 0.99), vec3(0.95, 0.97, 1.02), vTint.x) * (0.86 + 0.14 * vUV.y);
    albedo = mix(albedo, snowAlb, snw);
  }
  vec3 direct = uLightCol * (ndl * 0.42 + 0.20 + back * 0.42) * mix(0.45, 1.0, sh) * csh;
  // Тёплый рассеянный свет: дальние карточки не должны сереть/синеть в дымке (зимой — холодный снежный).
  vec3 ambient = mix(uAmbBot, uAmbTop, 0.75) * 0.78 * mix(vec3(1.20, 1.0, 0.56), vec3(1.0, 1.02, 1.08), uWinter);
  vec3 col = albedo * (direct + ambient);
  vec3 H = normalize(L + V);
  col += uLightCol * pow(max(dot(N, H), 0.0), 24.0) * 0.16 * sh * albedo;
  col += albedo * uFlash * 0.5;
  // Тёплый ночной отблеск огня из башни на колосьях карточек (верхняя светлая часть текстуры).
  if (uGlow.w > 0.002) {
    vec3 Lg = uGlow.xyz - vWorld;
    float gd2 = dot(Lg, Lg), gdl = sqrt(gd2);
    vec3 Ln = Lg / max(gdl, 1e-3);
    float att = 1.0 / (1.0 + gd2 * 0.0009);
    float luma = dot(albedo, vec3(0.35, 0.5, 0.15));
    float earK = smoothstep(0.48, 0.78, vUV.y) * (0.35 + 0.65 * smoothstep(0.55, 0.95, luma));
    float wrap = max(dot(N, Ln) * 0.75 + 0.25, 0.0);
    vec3 Hg = normalize(Ln + V);
    float glint = pow(max(dot(N, Hg), 0.0), 6.0);
    col += vec3(1.0, 0.53, 0.21) * uGlow.w * att * earK * (albedo * wrap * 0.5 + glint * 1.3);
  }
  float dist = length(uCam - vWorld);
  col = mix(col, uFogColor, fogAmount(dist, uFogDensity));
  fragColor = vec4(col, 1.0);
}
`;

  const SHADOW_SOLID_FS = `#version 300 es
precision highp float;
void main(){}
`;
  const SHADOW_CARD_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uCardTex;
uniform float uAlphaCut;
void main(){ if (texture(uCardTex, vUV).a < uAlphaCut) discard; }
`;

  // ============================== СЛЕДЫ / ПРИТАПТЫВАНИЕ ==============================
  const TRAMPLE_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 fragColor;
uniform sampler2D uPrev;
uniform float uDecay;
uniform float uTileSize;
uniform int uStampCount;
uniform vec4 uStamps[8];
uniform vec2 uFootDir; // куда смотрит носок: направление движения игрока
uniform float uRect;   // 0 — круглый притопт пшеницы, 1 — прямоугольный след подошвы на снегу
void main(){
  vec4 s = texture(uPrev, vUV);
  float press = s.r * uDecay;
  float flat_ = s.g * uDecay;
  vec2 dir = (s.ba * 2.0 - 1.0) * uDecay;
  vec2 world = vUV * uTileSize;
  vec2 ax = normalize(uFootDir + vec2(1e-5, 0.0));
  for (int i = 0; i < 8; i++) {
    if (i >= uStampCount) break;
    vec4 st = uStamps[i];
    vec2 d = world - st.xy;
    d -= floor(d / uTileSize + 0.5) * uTileSize;
    float r = st.z;
    float dist = length(d);
    // Круглый штамп (пшеница).
    float wC = 1.0 - smoothstep(r * 0.22, r, dist);
    // Прямоугольный след подошвы: вдоль носка длиннее, поперёк уже, углы чуть скруглены.
    vec2 d2 = vec2(dot(d, ax), dot(d, vec2(-ax.y, ax.x)));
    vec2 q = abs(d2) - vec2(r * 1.60, r * 0.50);
    float box = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
    float wR = 1.0 - smoothstep(-r * 0.09, r * 0.09, box);
    float w = mix(wC, wR, uRect);
    float strength = st.w;
    press = max(press, w * strength);
    float fw = mix(1.0 - smoothstep(0.0, r * 0.72, dist), 1.0 - smoothstep(-r * 0.25, r * 0.45, box), uRect);
    flat_ = max(flat_, fw * strength);
    vec2 dn = d / max(dist, 1e-3);
    dir += dn * w * strength * 0.95;
  }
  float dl = length(dir);
  if (dl > 1.0) dir /= dl;
  fragColor = vec4(clamp(press, 0.0, 1.0), clamp(flat_, 0.0, 1.0), dir * 0.5 + 0.5);
}
`;

  // ============================== СЛЕДЫ НА СНЕГУ ==============================
  // Техника в духе RDR2: отпечаток — не плоский штамп в маске, а самостоятельная «деформация» снега,
  // отрисованная в мир поверх сугроба. Патч 0.47×0.30 м из сетки 5×5 следует за рельефом и сугробом (COMMON),
  // а фрагментный шейдер строит аналитическое поле высот подошвы (пятка, свод, подушечка, пальцы, протектор,
  // выдавленный по краям снег) и берёт нормаль из его градиента: свет лепит стенки, дно уходит в холодную тень.
  const FOOT_VS = `${COMMON}
layout(location = 0) in vec2 aGrid;
layout(location = 1) in vec4 aInst;   // x, z, dirX, dirZ — куда смотрит носок
layout(location = 2) in vec4 aInst2;  // strength 0..1, seed, поворот стопы (рад), запас
uniform mat4 uVP;
uniform vec3 uCam;
uniform float uWinter;
out vec2 vLocal;
out vec2 vFwd, vRight;
out vec3 vWorld;
out vec3 vN0;
out float vStrength, vSeed, vDist;
void main(){
  vec2 f = normalize(aInst.zw + vec2(1e-5, 0.0));
  float cy = cos(aInst2.z), sy = sin(aInst2.z);
  vec2 fr = vec2(f.x * cy - f.y * sy, f.x * sy + f.y * cy);
  vec2 rt = vec2(fr.y, -fr.x);
  vec2 uv = aGrid * vec2(0.235, 0.150);
  vec2 wp = aInst.xy + fr * uv.x + rt * uv.y;
  float y = terrainHeight(wp) + uWinter * snowDrift(wp) + 0.020;
  float e = 0.14;
  vec2 pe = wp + vec2(e, 0.0), pm = wp - vec2(e, 0.0), qe = wp + vec2(0.0, e), qm = wp - vec2(0.0, e);
  float hx = terrainHeight(pe) + uWinter * snowDrift(pe) - terrainHeight(pm) - uWinter * snowDrift(pm);
  float hz = terrainHeight(qe) + uWinter * snowDrift(qe) - terrainHeight(qm) - uWinter * snowDrift(qm);
  vN0 = normalize(vec3(-hx, 2.0 * e, -hz));
  vWorld = vec3(wp.x, y, wp.y);
  vLocal = uv; vFwd = fr; vRight = rt;
  vStrength = aInst2.x; vSeed = aInst2.y;
  vDist = length(wp - uCam.xz);
  gl_Position = uVP * vec4(vWorld, 1.0);
}
`;
  const FOOT_FS = `${COMMON}
uniform vec4 uWind;
uniform float uTime;
${CLOUDSHADOW}
in vec2 vLocal;
in vec2 vFwd, vRight;
in vec3 vWorld;
in vec3 vN0;
in float vStrength, vSeed, vDist;
out vec4 fragColor;
uniform vec3 uCam, uLightDir, uLightCol, uAmbTop, uAmbBot, uFogColor;
uniform float uFogDensity;

float sdEll(vec2 p, vec2 c, vec2 r){ vec2 q = (p - c) / r; return (length(q) - 1.0) * min(r.x, r.y); }
float smin(float a, float b, float k){ float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }

// Контур подошвы (SDF, метры): пятка, узкий свод, подушечка, большой палец и мизинец; край осыпается шумом.
float footBase(vec2 p) {
  float heel = sdEll(p, vec2(-0.094, 0.0), vec2(0.060, 0.043));
  float arch = sdEll(p, vec2(-0.024, -0.004), vec2(0.070, 0.036));
  float ball = sdEll(p, vec2(0.044, 0.004), vec2(0.084, 0.057));
  float bigToe = sdEll(p, vec2(0.116, 0.024), vec2(0.050, 0.039));
  float smallToe = sdEll(p, vec2(0.108, -0.026), vec2(0.044, 0.032));
  float sd = smin(heel, arch, 0.030);
  sd = smin(sd, ball, 0.035);
  sd = smin(sd, smin(bigToe, smallToe, 0.028), 0.030);
  sd += (fbm3(p * 34.0 + vSeed * 17.3) - 0.5) * 0.020 + (vnoise(p * 96.0 + vSeed * 7.1) - 0.5) * 0.007;
  return sd;
}

// Поле высот отпечатка: 0 — нетронутый снег, <0 — углубление, >0 — выдавленный валик.
float footHeight(vec2 p) {
  float sd = footBase(p);
  float inside = smoothstep(0.012, -0.022, sd);
  // Нагрузка: пятка и подушечка давят сильнее, свод почти не касается снега.
  float archK = smoothstep(-0.100, -0.052, p.x) * (1.0 - smoothstep(-0.004, 0.034, p.x)); // свод почти не давит
  float heelK = sdEll(p, vec2(-0.094, 0.0), vec2(0.062, 0.046));
  float ballK = sdEll(p, vec2(0.058, 0.002), vec2(0.100, 0.062));
  float press = 1.0 - 0.34 * archK + 0.16 * (1.0 - smoothstep(-0.030, 0.012, heelK)) + 0.12 * (1.0 - smoothstep(-0.030, 0.012, ballK));
  // Протектор: в подушечке — ёлочкой, в пятке — поперечными брусками; в канавках снег не сжат.
  float chev = abs(fract((p.x - abs(p.y) * 0.42) * 33.0) - 0.5) * 2.0;
  float bars = abs(fract(p.x * 33.0 + 0.37) - 0.5) * 2.0;
  float lug = mix(smoothstep(0.18, 0.52, chev), smoothstep(0.20, 0.55, bars), smoothstep(0.012, -0.050, p.x + 0.010));
  float depthAmt = 0.062 * vStrength;
  float floorH = -depthAmt * inside * press * (0.52 + 0.48 * lug);
  // Выдавленный по краям снег: неровный валик снаружи контура.
  float rimMask = smoothstep(0.050, 0.008, sd) * (1.0 - smoothstep(0.012, -0.006, sd));
  float rimN = 0.45 + 0.55 * fbm3(p * 42.0 + vSeed * 3.1);
  float rimH = 0.017 * vStrength * rimMask * rimN;
  float crumb = smoothstep(0.66, 0.88, vnoise(p * 82.0 + vSeed * 5.3)) * smoothstep(0.060, 0.012, abs(sd + 0.004)) * 0.010 * vStrength;
  return floorH + rimH + crumb;
}

void main(){
  vec2 p = vLocal;
  float h0 = footHeight(p);
  float e = 0.004;
  float hu = clamp((footHeight(p + vec2(e, 0.0)) - h0) / e, -4.5, 4.5);
  float hv = clamp((footHeight(p + vec2(0.0, e)) - h0) / e, -4.5, 4.5);
  vec3 N = normalize(vN0 - vec3(vFwd.x, 0.0, vFwd.y) * hu - vec3(vRight.x, 0.0, vRight.y) * hv);
  float depthAmt = max(0.062 * vStrength, 1e-4);
  float depthK = clamp(-h0 / depthAmt, 0.0, 1.0);
  float floorK = smoothstep(0.10, 0.62, depthK);
  float rimK = clamp(h0 / max(0.017 * vStrength, 1e-4), 0.0, 1.0);

  // Свежий снег по краям, слежавшийся голубоватый — на дне, чуть светлее — на выдавленном валике.
  // База подобрана под снег TERRAIN_FS, чтобы патч не читался светлым прямоугольником.
  float grain = fbm3(p * 46.0 + vSeed * 9.0) * 0.6 + vnoise(p * 120.0 + vSeed * 2.0) * 0.4;
  vec3 fresh = vec3(0.86, 0.90, 0.985) * (0.92 + 0.10 * grain);
  vec3 packed = vec3(0.61, 0.71, 0.89) * (0.86 + 0.20 * grain);
  vec3 alb = mix(fresh, packed, floorK);
  alb = mix(alb, vec3(0.97, 0.985, 1.0), rimK * (1.0 - floorK) * 0.55);

  vec3 L = normalize(uLightDir);
  vec3 V = normalize(uCam - vWorld);
  float csh = cloudShadowAt(vWorld.xz);
  float ndl = max(dot(N, L), 0.0);
  vec3 direct = uLightCol * ndl * csh;
  vec3 amb = mix(uAmbBot, uAmbTop, 0.5 + 0.5 * N.y) * vec3(0.84, 0.91, 1.08);
  // В углублении солнце почти не достаёт (стенка отпечатка затеняет), рассеянный свет слабее — «ямистость» читается.
  vec3 col = alb * (direct * mix(1.0, 0.46, floorK) + amb * mix(1.0, 0.68, floorK));
  // Мягкий блик на стенках и искра на дне.
  vec3 H = normalize(L + V);
  float ndh = max(dot(N, H), 0.0);
  col += uLightCol * csh * (pow(ndh, 26.0) * 0.10 + pow(ndh, 200.0) * 0.35 * smoothstep(0.80, 0.98, grain)) * (1.0 - 0.6 * floorK);

  col = mix(col, uFogColor, fogAmount(vDist, uFogDensity));
  // Патч прозрачен везде, кроме самого отпечатка и валика выдавленного снега вокруг него.
  float sd = footBase(p);
  float mask = smoothstep(0.062, 0.010, sd);
  float edge = 1.0 - smoothstep(0.86, 1.0, max(abs(p.x) / 0.235, abs(p.y) / 0.150));
  float alpha = mask * edge * smoothstep(0.0, 0.07, vStrength);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
}
`;

  // ============================== ДОЖДЬ ==============================
  // Каждая капля живёт свой цикл: скорость, высота, длина, наклон, толщина и яркость случайны,
  // а на каждом новом витке капля появляется в новом месте — потоки не повторяются и не выстраиваются в сетку.
  const RAIN_VS = `${COMMON}
layout(location = 0) in vec2 aCorner;
uniform mat4 uVP;
uniform vec3 uCam;
uniform float uTime;
uniform vec4 uWind;
uniform float uRain;
out vec2 vUV;
out float vFade;
void main(){
  float fi = float(gl_InstanceID) + 1.0;
  float spd = 16.0 + 14.0 * hash11(fi * 3.11 + 1.7);
  float rangeY = 14.0 + 4.5 * hash11(fi * 5.73 + 2.9);
  float phase = hash11(fi * 7.31 + 0.3) * 43.0;
  float tt = uTime * spd + phase;
  float cycle = floor(tt / rangeY);
  float fall = fract(tt / rangeY);
  float hc = hash11(fi * 13.7 + cycle * 7.13 + 0.9);
  float on = step(hash11(fi * 9.1 + cycle * 3.7 + 0.2), clamp(uRain * 1.12, 0.0, 1.0));
  vec2 rnd = hash22(vec2(fi * 1.31 + cycle * 17.3, cycle * 5.7 + fi * 0.17));
  vec2 rnd2 = hash22(vec2(fi * 0.73 + cycle * 9.1 + 4.2, fi * 2.9 + 1.3));
  float box = 32.0;
  vec2 rel = mod(rnd * box - uCam.xz, box) - box * 0.5;
  float wstr = (0.25 + uWind.z * 0.55) * uWind.w;
  vec2 wdir = uWind.xy * wstr; // ветер дует в +wdir (туда же гнётся пшеница)
  float dropH = 12.5 + rnd2.x * 3.0;
  vec3 topPos = vec3(uCam.x + rel.x, uCam.y + dropH, uCam.z + rel.y);
  // Скорость капли: вниз + по ветру. Траектория и направление полосы берутся из ОДНОГО вектора vel,
  // поэтому полоса всегда параллельна реальному полёту капли (раньше наклон полосы не совпадал с траекторией,
  // а по ветру капли летели в обратную сторону).
  vec3 vel = normalize(vec3(wdir.x, -1.0, wdir.y));
  vec3 pos0 = topPos + vel * (fall * rangeY);
  float len = (0.18 + 0.38 * hc) * (0.8 + 0.4 * rnd2.y) + uWind.z * 0.20;
  vec3 toCam = normalize(uCam - pos0);
  vec3 right = normalize(cross(vel, toCam) + vec3(1e-5, 0.0, 0.0));
  float wid = 0.0055 + 0.0075 * hc;
  // Голова капли в pos0, хвост тянется строго назад по траектории.
  vec3 p = pos0 - vel * (aCorner.y * len) + right * (aCorner.x * wid);
  p = mix(uCam + vec3(0.0, -80.0, 0.0), p, on);
  gl_Position = uVP * vec4(p, 1.0);
  vUV = aCorner;
  float dcam = length(pos0 - uCam);
  float dfade = smoothstep(0.45, 1.7, dcam) * (1.0 - smoothstep(12.0, 18.0, dcam));
  vFade = on * (0.5 + 0.8 * hc) * dfade * smoothstep(0.0, 0.05, fall) * (1.0 - smoothstep(0.84, 1.0, fall));
}
`;
  const RAIN_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vFade;
out vec4 fragColor;
uniform float uRain;
uniform vec3 uRainCol;
void main(){
  float side = 1.0 - abs(vUV.x);
  float along = smoothstep(0.0, 0.16, vUV.y) * (1.0 - smoothstep(0.62, 1.0, vUV.y));
  float a = side * along * vFade * (0.26 + 0.32 * uRain);
  if (a < 0.003) discard;
  fragColor = vec4(uRainCol, a);
}
`;

  // Брызги: каждая капля, падая на верхушку колосьев, рождает расходящееся кольцо.
  // Квад лежит горизонтально на высоте пшеницы, кольцо расширяется и гаснет за ~0.3–0.5 с.
  const SPLASH_VS = `${COMMON}
layout(location = 0) in vec2 aCorner;
uniform mat4 uVP;
uniform vec3 uCam;
uniform float uTime;
uniform float uRain;
out vec2 vUV;
out float vF;
out float vFade;
void main(){
  float fi = float(gl_InstanceID) + 1.0;
  float life = 0.30 + 0.22 * hash11(fi * 2.7 + 0.4);
  float phase = hash11(fi * 5.1 + 1.3) * 31.0;
  float tt = uTime / life + phase;
  float cyc = floor(tt);
  float f = fract(tt);
  float on = step(hash11(fi * 4.3 + cyc * 6.1 + 0.8), clamp(uRain * 1.15, 0.0, 1.0));
  vec2 rnd = hash22(vec2(fi * 1.9 + cyc * 11.7, fi * 0.37 + cyc * 4.9));
  float box = 12.0;
  vec2 rel = mod(rnd * box - uCam.xz, box) - box * 0.5;
  vec2 wp = uCam.xz + rel;
  // Брызги лежат на самой земле: глубина сцены прячет их за пшеницей, видны только на примятой тропе и в просветах.
  float h = terrainHeight(wp) + 0.04;
  float dist = length(vec3(rel.x, uCam.y - h, rel.y));
  float size = 0.07 + 0.08 * hash11(fi * 3.3 + cyc * 1.7);
  vec3 p = vec3(wp.x + aCorner.x * size, h, wp.y + aCorner.y * size);
  float fade = on * (1.0 - smoothstep(4.5, 7.5, dist)) * smoothstep(0.9, 1.8, dist);
  p = mix(uCam + vec3(0.0, -80.0, 0.0), p, step(0.001, fade));
  gl_Position = uVP * vec4(p, 1.0);
  vUV = aCorner;
  vF = f;
  vFade = fade;
}
`;
  const SPLASH_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vF;
in float vFade;
out vec4 fragColor;
uniform vec3 uRainCol;
void main(){
  float d = length(vUV);
  float r = mix(0.16, 0.86, sqrt(vF));
  float w = mix(0.15, 0.05, vF);
  float ring = smoothstep(r - w, r, d) * (1.0 - smoothstep(r, r + w, d));
  float core = (1.0 - smoothstep(0.0, 0.30, d)) * (1.0 - smoothstep(0.0, 0.45, vF));
  float a = (ring * 0.8 + core * 0.9) * (1.0 - vF) * (1.0 - vF) * vFade;
  if (a < 0.004) discard;
  fragColor = vec4(uRainCol, a * 0.55);
}
`;

  // ============================== СНЕГ ==============================
  // Снег: каждая частица живёт свой цикл и летит со скоростью ветра, вытягиваясь вдоль полёта.
  // В метель (uBlizz) часть частиц становится низовой позёмкой — длинными снежными струями у самой земли,
  // летящими почти горизонтально; коробка вокруг камеры расширяется до 44×44×22 м.
  const SNOW_VS = `${COMMON}
layout(location = 0) in vec2 aCorner;
uniform mat4 uVP;
uniform vec3 uCam;
uniform float uTime;
uniform vec4 uWind;
uniform float uSnow, uBlizz;
out vec2 vUV;
out float vFade, vSoft;
void main(){
  float fi = float(gl_InstanceID) + 1.0;
  float ground = step(hash11(fi * 2.17 + 0.6), uBlizz * 0.52); // 0 — падающее хлопье, 1 — позёмка
  float spd = mix(1.7 + 2.1 * hash11(fi * 3.11 + 1.7), 3.4 + 2.8 * hash11(fi * 3.31 + 0.4), ground);
  float rangeY = 22.0;
  float phase = hash11(fi * 7.31 + 0.3) * 61.0;
  float tt = uTime * spd + phase;
  float cycle = floor(tt / rangeY);
  float fall = fract(tt / rangeY);
  float hc = hash11(fi * 13.7 + cycle * 7.13 + 0.9);
  float on = step(hash11(fi * 9.1 + cycle * 3.7 + 0.2), clamp(uSnow * 1.25, 0.0, 1.0));
  vec2 rnd = hash22(vec2(fi * 1.31 + cycle * 17.3, cycle * 5.7 + fi * 0.17));
  float box = mix(34.0, 44.0, uBlizz);
  float windK = 1.0 + 5.6 * uWind.z * (0.45 + 0.55 * uWind.w);
  vec2 wv = uWind.xy * windK * mix(1.0, 1.5, ground);
  vec2 rel = mod(rnd * box - uCam.xz + wv * (fall * rangeY / spd), box) - box * 0.5;
  float y = mix(uCam.y + 12.0 - fall * 22.0, uCam.y - 0.9 + hc * hc * 3.4, ground);
  vec3 pos0 = vec3(uCam.x + rel.x, y, uCam.z + rel.y);
  float vfall = mix(22.0 * spd / rangeY, 0.25, ground);
  vec3 vel = vec3(wv.x, -vfall, wv.y);
  vec3 vdir = normalize(vel);
  float size = mix(0.011 + 0.019 * hc, 0.010 + 0.013 * hc, ground);
  float len = size * min(1.0 + 0.16 * length(vel) * (0.35 + 0.65 * uWind.z), mix(7.0, 23.0, ground));
  vec3 toCam = normalize(uCam - pos0);
  vec3 side = normalize(cross(vdir, toCam) + vec3(1e-5, 0.0, 0.0));
  vec3 p = pos0 - vdir * (aCorner.y * len) + side * (aCorner.x * size);
  p = mix(uCam + vec3(0.0, -80.0, 0.0), p, on);
  gl_Position = uVP * vec4(p, 1.0);
  vUV = aCorner; vSoft = mix(0.35, 0.09, ground);
  float dcam = length(pos0 - uCam);
  float dfade = smoothstep(0.45, 1.35, dcam) * (1.0 - smoothstep(box * 0.40, box * 0.5, dcam));
  vFade = on * mix(0.55 + 0.75 * hc, 0.28 + 0.40 * hc, ground) * dfade * smoothstep(0.0, 0.07, fall) * (1.0 - smoothstep(0.88, 1.0, fall));
}
`;
  const SNOW_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vFade, vSoft;
out vec4 fragColor;
uniform float uSnow, uBlizz;
uniform vec3 uSnowCol;
void main(){
  vec2 q = vec2(vUV.x, (vUV.y - 0.5) * 2.0);
  float d = length(q);
  float a = (1.0 - smoothstep(1.0 - vSoft, 1.0, d)) * vFade * (0.42 + 0.34 * uSnow + 0.16 * uBlizz);
  if (a < 0.004) discard;
  fragColor = vec4(uSnowCol, min(a, 1.0));
}
`;

  // Тёмный силуэт человека вдали: вертикальный билборд, прижатый к земле.
  // При «нырке» сжимается вниз (uFigDive 0..1) и растворяется в тумане/пшенице.
  const FIGURE_VS = `${COMMON}
layout(location = 0) in vec2 aCorner;
uniform mat4 uVP;
uniform vec3 uCam;
uniform vec3 uFigPos;
uniform float uFigDive;
uniform float uFigAspect;
uniform float uFogDensity;
out vec2 vUV;
out float vFog;
void main(){
  vec3 toCam = uCam - uFigPos;
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
  // Нырок — это падение вниз целиком (рост и ширина не меняются): силуэт проваливается в пшеницу,
  // как будто человек резко присел/упал в траву, а не «съёживается» на месте.
  float dive = clamp(uFigDive, 0.0, 1.0);
  float H = 2.75;
  float W = H * uFigAspect;
  float sink = 2.74 * pow(dive, 1.35);
  vec3 wp = uFigPos + right * (aCorner.x * W * 0.5) + vec3(0.0, aCorner.y * H - sink, 0.0);
  gl_Position = uVP * vec4(wp, 1.0);
  vUV = vec2(aCorner.x * 0.5 + 0.5, aCorner.y);
  vFog = fogAmount(distance(uCam, uFigPos), uFogDensity);
}
`;
  const FIGURE_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vFog;
out vec4 fragColor;
uniform sampler2D uFigTex;
uniform vec3 uFogColor;
uniform float uFigAlpha;
void main(){
  float a = texture(uFigTex, vec2(vUV.x, 1.0 - vUV.y)).a * uFigAlpha;
  if (a < 0.02) discard;
  // Туман приглушает силуэт лишь частично, чтобы в дымке и дожде он оставался различимым.
  vec3 col = mix(vec3(0.014, 0.012, 0.018), uFogColor, min(vFog * 0.7, 0.8));
  fragColor = vec4(col, a);
}
`;

  // ============================== КАМЕННАЯ БАШНЯ ==============================
  const TOWER_VS = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aNrm;
  layout(location = 2) in vec2 aUV;
  layout(location = 3) in float aMat;
  uniform mat4 uVP;
  uniform vec3 uTowerPos;
  out vec3 vWorld;
  out vec3 vNrm;
  out vec2 vUV;
  out float vMat;
  void main(){
    vec3 wp = uTowerPos + aPos;
    vWorld = wp; vNrm = aNrm; vUV = aUV; vMat = aMat;
    gl_Position = uVP * vec4(wp, 1.0);
  }
  `;
  const TOWER_FS = `${COMMON}
  in vec3 vWorld;
  in vec3 vNrm;
  in vec2 vUV;
  in float vMat;
  out vec4 fragColor;
  uniform sampler2D uStoneTex;
  uniform vec3 uCam, uLightDir, uLightCol, uAmbTop, uAmbBot, uFogColor;
  uniform float uFogDensity, uTime, uFlash, uNightK, uWinter, uBeacon;
  uniform float uWinA, uWinZ, uWinR;
  uniform vec3 uGlowPos;
  uniform vec4 uWind;
  ${CLOUDSHADOW}
  // Пламя в бойнице: медленные неровные пульсации, без резких миганий.
  float flameFlick(){
    return 0.86 + 0.10 * sin(uTime * 6.7 + 1.1) * sin(uTime * 2.9 + 0.4) + 0.05 * sin(uTime * 11.3 + 0.3) + 0.03 * sin(uTime * 19.0 + 2.2);
  }
  void main(){
    vec3 N = normalize(vNrm);
    vec3 L = normalize(uLightDir);
    vec3 col;
    float fl = flameFlick();
    // Днём огонь едва тлеет, с сумерками разгорается; в метель горит в полную силу и днём — башня-маяк.
    float fireK = 0.10 + 1.0 * uNightK + 1.25 * uBeacon;
    float wa = vUV.x * (6.2831853 / 8.0);
    float da = atan(sin(wa - uWinA), cos(wa - uWinA)) * uWinR;
    float dz = vUV.y * 2.4 - uWinZ;
    if (vMat > 1.5) {
      // Сама бойница: горячее ядро в нижней части (там очаг), к краям и вверх — оранжевый и темнее.
      float ux = clamp(da / (uWinR * 0.055), -1.0, 1.0);
      float uy = clamp(dz / 0.95, -1.0, 1.0);
      float core = exp(-ux * ux * 1.7) * exp(-(uy + 0.30) * (uy + 0.30) * 0.9);
      float edge = smoothstep(1.0, 0.70, abs(ux)) * smoothstep(1.0, 0.84, abs(uy));
      vec3 cDeep = vec3(0.50, 0.14, 0.030);
      vec3 cMid = vec3(1.00, 0.48, 0.15);
      vec3 cHot = vec3(1.00, 0.82, 0.50);
      vec3 wcol = mix(cDeep, cMid, smoothstep(0.0, 0.5, core));
      wcol = mix(wcol, cHot, smoothstep(0.42, 1.0, core));
      // Языки пламени: яркость чуть бежит вверх по прорези.
      float lick = 0.9 + 0.1 * sin(uTime * 3.1 + uy * 4.5);
      // Вдали прямоугольную прорезь гасим: там свет должен читаться круглым огоньком (за счёт ореола),
      // а не светящимся столбиком в пиксель шириной.
      float wfar = smoothstep(55.0, 160.0, distance(uCam, vWorld));
      col = wcol * edge * (0.14 + 5.2 * uNightK + 4.8 * uBeacon) * fl * lick * 2.3 * (1.0 - 0.93 * wfar);
    } else if (vMat > 0.5) {
      // Тёмные проёмы (арочные пролёты машикулей): почти чёрные, только чуть синевы неба.
      col = vec3(0.012, 0.012, 0.016) + uAmbTop * 0.03;
    } else {
      vec3 alb = texture(uStoneTex, vUV).rgb;
      // Зима: снег лежит на площадках, зубцах и уступах (N.y > 0), а наветренные стены припорошены.
      if (uWinter > 0.001) {
        float nS = fbm3(vWorld.xz * 0.6 + vec2(vWorld.y * 0.4)) * 0.6 + vnoise(vWorld.xz * 3.1 + vWorld.y * 2.3) * 0.4;
        float topK = smoothstep(0.15, 0.85, N.y);
        float wallK = 0.14 + 0.24 * smoothstep(0.1, 0.9, dot(N.xz, normalize(uWind.xy + vec2(1e-5, 0.0))));
        float snT = clamp(uWinter * (topK * 0.95 + wallK * (0.35 + 0.65 * nS)) * (0.55 + 0.75 * nS), 0.0, 1.0);
        alb = mix(alb, vec3(0.82, 0.88, 0.97), snT);
      }
      float ndl = max(dot(N, L), 0.0);
      float csh = cloudShadowAt(vWorld.xz);
      vec3 direct = uLightCol * ndl * csh;
      // Вертикальные стены видят полнеба; сверху (гребни, зубцы, площадки) — всё небо.
      vec3 amb = mix(uAmbBot, uAmbTop, 0.5 + 0.5 * N.y);
      amb = mix((uAmbTop + uAmbBot) * 0.5, amb, mix(0.55, 1.0, abs(N.y)));
      // Тёплый отблеск золотого поля на стенах — теневой стороне не даёт уйти в синеву (зимой — холодный).
      vec3 bounce = mix(vec3(0.55, 0.42, 0.14), vec3(0.30, 0.38, 0.52), uWinter) * (uLightCol * max(L.y, 0.0) * 0.35 + uAmbTop * 0.25);
      amb += bounce * (1.0 - 0.5 * abs(N.y));
      col = alb * (direct * 1.05 + amb * 1.1);
      // Свет из бойницы как точечный источник на стене: ярче всего у самой прорези, с затуханием
      // по расстоянию до окна (а не по UV) — подсвечивает камень, зубцы и машикули вокруг.
      vec3 Lp = uGlowPos - vWorld;
      float pd2 = dot(Lp, Lp);
      float pdl = sqrt(pd2);
      float pndl = max(dot(N, Lp / max(pdl, 1e-3)), 0.0);
      float nearA = 1.0 / (1.0 + pd2 * 0.50);
      float broadA = 1.0 / (1.0 + pd2 * 0.045);
      float spill = (pndl * nearA * 2.6 + broadA * 0.16 * (0.5 + 0.5 * pndl)) * fireK * fl;
      col += alb * vec3(1.0, 0.52, 0.20) * spill;
      // Тёплый ореол вплотную к прорези (мягкое рассеяние в швах кладки).
      float halo = exp(-da * da / 0.16 - dz * dz / 0.55);
      col += vec3(0.30, 0.12, 0.035) * halo * fireK * fl * 0.55;
    }
    col += vec3(0.9, 0.95, 1.0) * uFlash * 0.06 * (1.0 - step(1.5, vMat));
    col = mix(col, uFogColor, fogAmount(distance(uCam, vWorld), uFogDensity));
    fragColor = vec4(col, 1.0);
  }
  `;

  // Ореол вокруг бойницы: вытянутый по вертикали (форма прорези), тёплое ядро → янтарная середина → оранжевая дымка.
  // Размер и яркость зависят от расстояния: вблизи — лишь лёгкое свечение поверх камня, вдали — заметный огонёк.
  const TOWERGLOW_VS = `#version 300 es
  precision highp float;
  layout(location = 0) in vec2 aCorner;
  uniform mat4 uVP;
  uniform vec3 uCam;
  uniform vec3 uGlowPos;
  uniform vec2 uGlowSize;
  uniform float uGlowBias; // сдвиг билборда к камере, чтобы стена/откос окна не срезали ореол по глубине
  out vec2 vUV;
  void main(){
    vec3 toCam = uCam - uGlowPos;
    float dist = length(toCam);
    vec3 fwd = toCam / max(dist, 1e-3);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam) + vec3(1e-5, 0.0, 0.0));
    vec3 up = normalize(cross(toCam, right));
    vec2 q = vec2(aCorner.x, aCorner.y * 2.0 - 1.0);
    vec3 wp = uGlowPos + right * (q.x * uGlowSize.x) + up * (q.y * uGlowSize.y) + fwd * uGlowBias;
    gl_Position = uVP * vec4(wp, 1.0);
    vUV = q;
  }
  `;
  const TOWERGLOW_FS = `#version 300 es
  precision highp float;
  in vec2 vUV;
  out vec4 fragColor;
  uniform float uGlowAlpha;
  uniform float uRound; // 0 — вытянутый ореол прорези вблизи, 1 — дальний светящийся огонёк
  uniform float uTime;
  uniform vec2 uLightOff; // положение огонька в кадре: x — вправо, y — вверх (доли полукадра)
  uniform float uCamTurn; // поворот камеры (yaw/pitch): от него «перестраивается» форма ореола

  float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }

  // Мягкий луч: тонкий поперёк, затухает вдоль, с разной длиной в + и - стороны и плавным
  // сходом к краю квада, поэтому строгой границы квада не видно.
  float ray(vec2 p, float ang, float thin, float fallPos, float fallNeg, float lenA, float lenB){
    float c = cos(ang), s = sin(ang);
    vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    float fall = q.x > 0.0 ? fallPos : fallNeg;
    float lim = q.x > 0.0 ? lenA : lenB;
    float along = exp(-abs(q.x) * fall) * (1.0 - smoothstep(lim * 0.45, lim, abs(q.x)));
    return exp(-q.y * q.y * thin) * along;
  }

  void main(){
    float x = vUV.x, y = vUV.y;
    float r = length(vUV);
    float core = exp(-(x * x * 64.0 + y * y * 2.4));
    // Ближний ореол прорези считается по vUV; дальний — по p (см. ниже).
    float mid  = exp(-(x * x * 10.0 + y * y * 0.95));
    float haze = exp(-(x * x * 2.4 + y * y * 0.50));
    vec3 slitCol = vec3(1.00, 0.86, 0.62) * core * 0.95
                 + vec3(1.00, 0.55, 0.22) * mid  * 0.36
                 + vec3(0.95, 0.38, 0.12) * haze * 0.10;

    // ---- Дальний огонёк: тёплый фонарь, увиденный сквозь ночную дымку и оптику ----
    // От поворота камеры свечение заметно перестраивается, как блик в настоящем объективе:
    //  • чем дальше огонёк от центра кадра, тем сильнее «косит» и вытягивается вдоль радиуса ореол,
    //  • лучи доворачиваются, удлиняются и ярчают у края кадра,
    //  • лепестки формы следуют за поворотом взгляда, а ядро остаётся точно на бойнице.
    vec2 off = clamp(uLightOff, vec2(-1.8), vec2(1.8));
    float offLen = length(off);
    vec2 ro = offLen > 1e-3 ? off / offLen : vec2(0.0, 0.0);
    vec2 rp = vec2(-ro.y, ro.x);
    // Смещение и растяжение ореола вдоль направления от центра кадра.
    vec2 p = vUV - off * (0.070 + 0.100 * offLen);
    float alongR = dot(p, ro), acrossR = dot(p, rp);
    vec2 pStretch = ro * (alongR * (1.0 - 0.26 * min(offLen, 1.7))) + rp * acrossR;
    float ang = atan(pStretch.y, pStretch.x);
    float t = uTime;
    float ph = uCamTurn * 1.9;
    float lobes = sin(ang * 2.0 + 0.9 + ph + t * 0.09) * 0.55
                + sin(ang * 3.0 - 0.6 - ph * 0.8 - t * 0.06) * 0.30
                + sin(ang * 5.0 + 1.7 + ph * 0.6 + t * 0.04) * 0.15;
    float rr = length(pStretch) * (1.0 + 0.10 * length(pStretch) * lobes);
    float r2 = rr * rr;
    float rc2 = dot(vUV, vUV); // ядро и ближний венчик — строго на месте огня

    vec3 cHot   = vec3(1.00, 0.90, 0.66);
    vec3 cGold  = vec3(1.00, 0.65, 0.26);
    vec3 cAmber = vec3(0.95, 0.41, 0.12);

    float coreF = exp(-rc2 * 130.0);
    float innerF = exp(-rc2 * 30.0);
    // Мягкий хвост, растворяющийся в воздухе до края квада (никакого обрезанного контура).
    float haloF = exp(-pow(r2 * 9.0, 0.80));

    // Три непохожих луча; при повороте камеры картина лучей доворачивается, удлиняется и ярчает.
    vec2 pRay = vUV - off * (0.030 + 0.040 * offLen);
    float turnR = 1.05 * off.x + 0.65 * off.y;
    float grow = 1.0 + 0.50 * offLen;
    float a1 = 0.09 + 0.045 * sin(t * 0.21 + 0.4) + turnR;
    float a2 = 1.27 + 0.055 * sin(t * 0.17 + 2.1) + turnR * 0.8;
    float a3 = -0.62 + 0.06 * sin(t * 0.13 + 4.0) + turnR * 1.15;
    float ray1 = ray(pRay, a1, 260.0, 2.35, 3.20, min(0.93, 0.80 * grow), min(0.93, 0.58 * grow));
    float ray2 = ray(pRay, a2, 420.0, 3.10, 2.55, min(0.93, 0.55 * grow), min(0.93, 0.72 * grow));
    float ray3 = ray(pRay, a3, 460.0, 3.90, 3.40, min(0.93, 0.46 * grow), min(0.93, 0.42 * grow));
    float soft1 = ray(pRay, a1, 26.0, 2.60, 3.20, min(0.95, 0.86 * grow), min(0.95, 0.70 * grow));
    float soft2 = ray(pRay, a2, 46.0, 3.20, 2.80, min(0.95, 0.70 * grow), min(0.95, 0.82 * grow));

    // Живое пламя: неровное, но не «мигающая лампочка» — несколько несоизмеримых частот.
    float brightness = 1.0 + 0.050 * sin(t * 4.1 + 0.3) * sin(t * 1.7 + 0.9) + 0.030 * sin(t * 7.3 + 2.0) + 0.016 * sin(t * 11.1 + 0.7);
    float rayDrift = (1.0 + 0.07 * sin(t * 0.83 + 1.3)) * (0.55 + 0.55 * min(offLen, 1.6));

    vec3 roundCol = cHot * (coreF * 4.2 + innerF * 0.36 + (ray1 * 0.50 + ray2 * 0.30 + ray3 * 0.13) * rayDrift)
                  + cGold * (innerF * 0.72 + haloF * 0.52 + (soft1 * 0.08 + soft2 * 0.055) * (0.7 + 0.45 * min(offLen, 1.6)))
                  + cAmber * (haloF * 0.46);
    roundCol *= brightness * (0.92 + 0.16 * min(offLen, 1.6));

    // Оконное затухание: всё гарантированно становится нулём задолго до края квада.
    float winEdge = 1.0 - smoothstep(0.60, 0.96, r);
    roundCol *= winEdge;

    float roundK = clamp(uRound, 0.0, 1.0);
    vec3 col = mix(slitCol, roundCol, roundK);
    float fade = mix(1.0, winEdge, roundK);
    fragColor = vec4(col * fade * uGlowAlpha, 1.0);
  }
  `;


  // ============================== ПОСТ-ОБРАБОТКА ==============================
  const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 fragColor;
uniform sampler2D uScene;
uniform float uThreshold;
void main(){
  vec3 c = texture(uScene, vUV).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = max(l - uThreshold, 0.0) / max(l, 1e-4);
  fragColor = vec4(c * k, 1.0);
}
`;
  const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 fragColor;
uniform sampler2D uTex;
uniform vec2 uDir;
void main(){
  vec3 c = texture(uTex, vUV).rgb * 0.227027;
  c += (texture(uTex, vUV + uDir * 1.384615).rgb + texture(uTex, vUV - uDir * 1.384615).rgb) * 0.316216;
  c += (texture(uTex, vUV + uDir * 3.230769).rgb + texture(uTex, vUV - uDir * 3.230769).rgb) * 0.070270;
  fragColor = vec4(c, 1.0);
}
`;
  const FINAL_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 fragColor;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uSoft;  // размытая сцена (полуразрешение) для смены сезона
uniform float uGauss;     // 0..1 — сила гауссова размытия при переходе лето ↔ зима
uniform vec2 uTexel;
uniform vec2 uBlur;      // смаз от шага/подъёма камеры (перенос), UV
uniform float uBlurZoom; // радиальный смаз от движения вперёд/назад
uniform vec3 uCamFwd, uCamRight, uCamUp;     // текущий базис камеры
uniform vec3 uPrevFwd, uPrevRight, uPrevUp;  // сглаженный «предыдущий» базис для перепроекции лучей
uniform vec2 uTan;       // (tanHalf*aspect, tanHalf) текущей камеры
uniform vec2 uPrevTan;
uniform vec2 uFlarePos;  // экранная позиция огонька башни (uv), для блика-«призрака» объектива
uniform float uFlareK;   // сила блика: растёт, когда огонёк уходит от центра кадра
uniform float uTime, uBloomStr, uExposure, uFxaa, uContrast, uSat, uVig, uGrain;
float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main(){
  vec2 uv = vUV;
  // Моушен-блюр камеры (перепроекционный, как в Genshin Impact и других ААА-играх): луч каждого пикселя текущего кадра
  // переводится в сглаженный «предыдущий» базис камеры — разница UV и есть вектор смаза этого пикселя.
  // Поэтому при повороте края кадра смазываются сильнее центра, а смаз плавно разгоняется и затухает.
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 rd = normalize(uCamFwd + uCamRight * (ndc.x * uTan.x) + uCamUp * (ndc.y * uTan.y));
  float pz = max(dot(rd, uPrevFwd), 0.05);
  vec2 uvPrev = vec2(0.5 + 0.5 * dot(rd, uPrevRight) / (pz * uPrevTan.x),
                     0.5 + 0.5 * dot(rd, uPrevUp) / (pz * uPrevTan.y));
  vec2 bv = (uvPrev - uv) + uBlur + (uv - 0.5) * uBlurZoom;
  float bl = length(bv);
  // Мягкое насыщение: слабое движение почти не размывает, сильное плавно упирается в предел (без обрыва).
  if (bl > 1e-5) bv *= 1.0 / (1.0 + bl * 60.0);
  bl = length(bv);
  vec3 rgbM;
  if (bl > 0.00035) {
    // 9 отсчётов вдоль вектора смаза с межпиксельным дизерингом — без ступенек на плавных градиентах.
    float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec3 sum = vec3(0.0); float wsum = 0.0;
    for (int i = 0; i < 9; i++) {
      float t = (float(i) + j) / 8.0 - 0.5;
      float w = exp(-t * t * 5.5);
      sum += texture(uScene, clamp(uv + bv * t, vec2(0.0005), vec2(0.9995))).rgb * w;
      wsum += w;
    }
    rgbM = sum / wsum;
  } else rgbM = texture(uScene, uv).rgb;
  vec3 col = rgbM;
  // FXAA берёт пиксели из неразмытой сцены и на контрастных краях (трава, горизонт) возвращал резкость,
  // «съедая» смаз. Поэтому при активном моушен-блюре FXAA отключается, а в покое работает как раньше.
  if (uFxaa > 0.5 && bl < 0.00035) {
    vec3 rgbNW = texture(uScene, uv + vec2(-1.0, -1.0) * uTexel).rgb;
    vec3 rgbNE = texture(uScene, uv + vec2( 1.0, -1.0) * uTexel).rgb;
    vec3 rgbSW = texture(uScene, uv + vec2(-1.0,  1.0) * uTexel).rgb;
    vec3 rgbSE = texture(uScene, uv + vec2( 1.0,  1.0) * uTexel).rgb;
    float lM = luma(rgbM), lNW = luma(rgbNW), lNE = luma(rgbNE), lSW = luma(rgbSW), lSE = luma(rgbSE);
    float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
    vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
    float dirReduce = max((lNW + lNE + lSW + lSE) * 0.25 * 0.125, 0.0078125);
    float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcp, vec2(-8.0), vec2(8.0)) * uTexel;
    vec3 rgbA = 0.5 * (texture(uScene, uv + dir * (1.0 / 3.0 - 0.5)).rgb + texture(uScene, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
    vec3 rgbB = rgbA * 0.5 + 0.25 * (texture(uScene, uv - dir * 0.5).rgb + texture(uScene, uv + dir * 0.5).rgb);
    float lB = luma(rgbB);
    col = (lB < lMin || lB > lMax) ? rgbA : rgbB;
  }
  col += texture(uBloom, uv).rgb * uBloomStr;
  // Блик-«призрак» объектива: слабое тёплое отражение с противоположной стороны кадра. Появляется,
  // когда огонёк смещается от центра взглядом, и ползёт по экрану навстречу повороту камеры.
  if (uFlareK > 0.001) {
    vec2 g = 0.5 - (uFlarePos - 0.5) * 1.5;
    vec2 fd = vUV - g;
    fd.x *= uTexel.y / uTexel.x;
    float fgr = dot(fd, fd) * 150.0 + 0.0001;
    float ghost = exp(-fgr * 1.1) * 0.55 + exp(-fgr * 5.0) * 0.45;
    col += vec3(1.0, 0.58, 0.26) * ghost * uFlareK * 0.30;
  }
  // Смена сезона: картинка уходит в гауссово размытие (мягкая копия сцены из полуразрешённого буфера).
  float gk = clamp(uGauss, 0.0, 1.0);
  if (gk > 0.001) col = mix(col, texture(uSoft, uv).rgb, gk);
  col = aces(col * uExposure);
  col = (col - 0.5) * uContrast + 0.5;
  float l = luma(col);
  col = mix(vec3(l), col, uSat);
  // Мягкое киношное разделение тонов: тёплые света, холодноватые тени.
  col = mix(col, col * vec3(1.025, 1.0, 0.965), smoothstep(0.45, 1.0, l));
  col += vec3(-0.006, 0.002, 0.012) * (1.0 - smoothstep(0.0, 0.45, l));
  col = pow(max(col, 0.0), vec3(0.98));
  vec2 q = uv - 0.5;
  col *= 1.0 - dot(q, q) * uVig;
  float g = fract(sin(dot(gl_FragCoord.xy + uTime * 11.0, vec2(12.9898, 78.233))) * 43758.5453);
  col += (g - 0.5) * uGrain;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

  W.Shaders = {
    COMMON, SHADOW, WIND, CLOUDSHADOW, FULLSCREEN_VS,
    SKY_FS, TERRAIN_VS, TERRAIN_FS,
    SOLID_VS, SOLID_FS, CARD_VS, CARD_FS, SHADOW_SOLID_FS, SHADOW_CARD_FS,
    TRAMPLE_FS, FOOT_VS, FOOT_FS, RAIN_VS, RAIN_FS, SPLASH_VS, SPLASH_FS, SNOW_VS, SNOW_FS, FIGURE_VS, FIGURE_FS,
    TOWER_VS, TOWER_FS, TOWERGLOW_VS, TOWERGLOW_FS,
    BRIGHT_FS, BLUR_FS, FINAL_FS
  };
})(window);
