// All positions are in stage CSS pixels, y down. Textures from canvases have v = 0
// at the top; the scene framebuffer has v = 0 at the bottom.

const STAGE_POS = /* glsl */ `
vec4 stagePos(vec2 p, vec2 res) {
  return vec4(p.x / res.x * 2.0 - 1.0, 1.0 - p.y / res.y * 2.0, 0.0, 1.0);
}`;

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  // one triangle that covers the screen; vUv is y-down like the stage
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Draws the static backdrop canvas into the scene. */
export const BLIT_FS = /* glsl */ `#version 300 es
precision mediump float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
void main() { o = texture(uTex, vUv); }`;

export const MESH_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aP;
layout(location = 1) in vec2 aUv;
layout(location = 2) in float aL;
uniform vec2 uRes;
uniform vec2 uOff;
out vec2 vUv;
out float vL;
${STAGE_POS}
void main() {
  vUv = aUv;
  vL = aL;
  gl_Position = stagePos(aP + uOff, uRes);
}`;

export const MESH_FS = /* glsl */ `#version 300 es
precision mediump float;
in vec2 vUv;
in float vL;
out vec4 o;
uniform sampler2D uTex;
uniform vec4 uTint;
uniform float uShadow;
void main() {
  vec4 t = texture(uTex, vUv);  // premultiplied
  if (uShadow > 0.0) { o = vec4(0.0, 0.0, 0.0, t.a * uShadow); return; }
  o = vec4(t.rgb * uTint.rgb * vL, t.a) * uTint.a;
}`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform highp sampler2D uSurf;
uniform vec2 uRes;
uniform vec4 uTank;     // x0 y0 x1 y1 (inner)
uniform int uMode;      // 0 none, 1 water, 2 sand
uniform int uCols;
uniform float uTime;
uniform float uBand;    // the top surface, seen from slightly above (px)
uniform vec3 uAbs;      // absorption per px
uniform vec3 uScat;     // in-scattered colour
uniform float uThick;   // light path through the tank (px)
uniform float uCaus;
uniform float uRays;
uniform vec3 uSandA;
uniform vec3 uSandB;
uniform float uHaze;
uniform float uGlass;
uniform sampler2D uFluid; // particle water: R density, G foam, A sharp peaks
uniform float uT;         // density at the water's edge
uniform vec3 uBg;         // page colour, behind spray thrown out of the tank
uniform float uRim;       // how bright the water's edges catch the light

vec4 scn(vec2 p) { return texture(uScene, vec2(p.x / uRes.x, 1.0 - p.y / uRes.y)); }
// offset lookups (refraction, reflection, haze) stay inside the tank
vec4 scnIn(vec2 p) { return scn(clamp(p, uTank.xy + 1.5, uTank.zw - 1.5)); }
vec4 surf(float x) {
  float f = clamp((x - uTank.x) / (uTank.z - uTank.x), 0.0, 1.0) * float(uCols - 1);
  int i = int(floor(f));
  int j = min(i + 1, uCols - 1);
  return mix(texelFetch(uSurf, ivec2(i, 0), 0), texelFetch(uSurf, ivec2(j, 0), 0), fract(f));
}
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// a light network like refracted sunlight on a pool floor
// (iterated, tileable warp: the well-known "tileable water caustic" construction)
float causticNet(vec2 uv, float time) {
  vec2 p = mod(uv * 6.28318, 6.28318) - 250.0;
  vec2 i = p;
  float c = 1.0;
  for (int n = 0; n < 4; n++) {
    float t = time * (1.0 - 3.5 / float(n + 1));
    i = p + vec2(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + t) / 0.005), p.y / (cos(i.y + t) / 0.005)));
  }
  c = 1.17 - pow(c / 4.0, 1.4);
  return clamp(pow(abs(c), 8.0), 0.0, 1.5);
}

vec4 fluidAt(vec2 p) { return texture(uFluid, vec2(p.x / uRes.x, 1.0 - p.y / uRes.y)); }
// > 1 inside the water: the smooth density, or a single drop's own peak
float field(vec2 p) {
  vec4 f = fluidAt(p);
  // a lone drop shows by its own peak; near the body of the water the smooth density rules
  float lone = 1.0 - smoothstep(0.15, 0.55, f.r / uT);
  return max(f.r / uT, f.a / 0.5 * lone);
}

vec3 glass(vec2 p, vec3 c) {
  if (uGlass <= 0.0) return c;
  float w = uTank.z - uTank.x;
  float u = (p.x - uTank.x) / w;
  // two broad, faint reflections on the front pane
  float s1 = smoothstep(0.08, 0.0, abs(u - 0.18 - (p.y - uTank.y) / w * 0.35));
  float s2 = smoothstep(0.03, 0.0, abs(u - 0.27 - (p.y - uTank.y) / w * 0.35));
  c += vec3(1.0) * (s1 * 0.05 + s2 * 0.035) * uGlass;
  // thick-glass edges
  float e = min(p.x - uTank.x, uTank.z - p.x);
  c = mix(c, c * vec3(0.82, 0.92, 0.9) + 0.06, smoothstep(5.0, 0.0, e) * 0.6 * uGlass);
  c += smoothstep(1.5, 0.0, abs(e - 1.0)) * 0.25 * uGlass;
  float b = uTank.w - p.y;
  c = mix(c, c * vec3(0.7, 0.85, 0.82), smoothstep(4.0, 0.0, b) * 0.6 * uGlass);
  return c;
}

void main() {
  vec2 p = vUv * uRes;
  vec4 base = scn(p);
  bool inTank = p.x >= uTank.x && p.x <= uTank.z && p.y >= uTank.y && p.y <= uTank.w;
  if (uMode == 3) {
    // the particles stop a radius short of the glass: read the water a little way in,
    // so it meets the walls and the floor instead of showing an edge there
    vec2 pf = p;
    if (inTank) pf = vec2(clamp(p.x, uTank.x + 7.0, uTank.z - 7.0), min(p.y, uTank.w - 7.0));
    float F = field(pf);
    float water = smoothstep(0.82, 1.18, F);
    bool inX = p.x >= uTank.x && p.x <= uTank.z && p.y <= uTank.w && p.y > uTank.y - 260.0;
    float band = inX ? smoothstep(0.82, 1.18, field(p + vec2(0.0, uBand))) * (1.0 - water) : 0.0;
    if (water < 0.002 && band < 0.002) {
      o = inTank ? vec4(glass(p, base.rgb), base.a) : base;
      return;
    }
    vec2 g = vec2(field(p + vec2(2.5, 0.0)) - field(p - vec2(2.5, 0.0)), field(p + vec2(0.0, 2.5)) - field(p - vec2(0.0, 2.5)));
    float gn = length(g);
    vec2 nrm = gn > 1e-4 ? g / gn : vec2(0.0, 1.0); // points into the water
    vec4 s = surf(clamp(p.x, uTank.x, uTank.z));
    float d = max(0.0, p.y - s.r);
    // refraction: a lens at every edge of the water, plus the surface slope near the top
    float edgeLens = 1.0 - smoothstep(1.0, 1.5, F);
    vec2 off = -g * 10.0 * edgeLens + vec2(s.g * 14.0 * exp(-d / 40.0), 0.0);
    vec4 sb = inTank ? scnIn(p + off) : scn(p + off);
    vec3 sc = mix(uBg, sb.rgb / max(sb.a, 0.001), sb.a);
    float focus = clamp(1.0 / max(0.5, 1.0 - 0.25 * d * s.b), 0.7, 1.5);
    float net = causticNet(vec2(p.x, d * 1.4) * 0.0045, uTime * 0.5);
    float caus = ((focus - 1.0) * 0.35 * exp(-d / 110.0) + net * uCaus * exp(-d / 240.0)) * smoothstep(0.0, 14.0, d);
    sc *= 1.0 + caus;
    vec3 Tview = exp(-uAbs * uThick);
    vec3 Ld = exp(-uAbs * d * 0.9);
    vec3 wc = sc * Tview * (0.5 + 0.5 * Ld) + uScat * (0.35 + 0.65 * Ld) * (1.0 - Tview);
    float rays = smoothstep(0.55, 1.0, vnoise(vec2((p.x + d * 0.38) * 0.012 + uTime * 0.04, 0.5)));
    wc += uScat * rays * uRays * exp(-d / 260.0) * smoothstep(0.0, 30.0, d);
    // a glossy rim along every edge of the water (surface, sheets, drops), brightest on top
    float rim = water * (1.0 - smoothstep(1.0, 1.9, F));
    wc += rim * (0.22 + 0.45 * max(0.0, nrm.y)) * uRim;
    // whitewater
    vec4 fd = fluidAt(p);
    float foam = clamp(fd.g / max(fd.r, 0.06), 0.0, 1.0);
    float fn = vnoise(p * 0.11 + vec2(0.0, uTime * 1.5)) * 0.6 + vnoise(p * 0.27) * 0.4;
    wc = mix(wc, vec3(0.93), foam * smoothstep(0.3, 0.75, fn) * 0.8);
    // the top of the water seen from slightly above: mostly reflection, with glints
    vec3 bc = vec3(0.0);
    if (band > 0.0) {
      vec2 rp = vec2(p.x, p.y - uBand * 1.6 - 2.0);
      vec4 rs = inTank ? scnIn(rp) : scn(rp);
      vec3 refl = mix(uBg, rs.rgb / max(rs.a, 0.001), rs.a);
      bc = mix(uScat * 0.85, refl, 0.5) + 0.06;
      float gl2 = vnoise(vec2(p.x * 0.09 + uTime * 0.35, p.y * 0.35 + uTime * 0.25));
      bc += pow(gl2, 6.0) * 0.7;
    }
    vec3 col = mix(base.rgb, bc, band);
    col = mix(col, wc, water);
    if (inTank) {
      o = vec4(glass(p, col), 1.0);
      return;
    }
    // thrown water over the page: thin and full of air, so lighter, with bright edges
    float a = max(water, band) * 0.88;
    vec3 c = water >= band ? wc : bc;
    c = mix(c, vec3(0.78, 0.92, 0.95), 0.35 * uRim) + rim * 0.35 * uRim;
    o = vec4(c * a + base.rgb * (1.0 - a), a + base.a * (1.0 - a));
    return;
  }
  if (!inTank || uMode == 0) {
    o = inTank ? vec4(glass(p, base.rgb), base.a) : base;
    return;
  }
  vec4 s = surf(p.x);
  float sy = s.r, slope = s.g, foam = s.a;
  vec3 c = base.rgb;

  // sand (mode 2)
  {
    if (p.y >= sy) {
      float d = p.y - sy;
      vec2 tp = p - uTank.xy;
      float g = hash(floor(tp));
      float g2 = vnoise(tp * 0.35);
      float strata = sin(d * 0.085 + vnoise(vec2(tp.x * 0.008, d * 0.02)) * 3.0);
      vec3 sand = mix(uSandA, uSandB, 0.5 + 0.5 * strata);
      sand *= 0.86 + 0.18 * g + 0.1 * (g2 - 0.5);
      sand *= 1.0 - smoothstep(0.0, 300.0, d) * 0.22;
      vec2 nn = normalize(vec2(slope, -1.0));
      float lit = clamp(dot(nn, normalize(vec2(-0.55, -1.0))), 0.0, 1.0);
      sand *= mix(1.0, 0.72 + 0.42 * lit, smoothstep(7.0, 0.0, d));
      // fluidized sand looks looser: more contrast in the grains
      sand *= 1.0 + foam * (g - 0.5) * 0.25;
      c = sand;
    } else if (p.y > sy - uBand) {
      float t = (sy - p.y) / uBand;
      float rip = sin((p.x - uTank.x) * 0.23 + vnoise(vec2(p.x * 0.02, t * 3.0)) * 4.0 + t * 2.5);
      vec3 sand = mix(uSandA, uSandB, 0.25) * 1.1;
      sand *= 0.93 + 0.07 * rip + 0.06 * (hash(floor(p)) - 0.5);
      c = sand * (0.95 + 0.08 * t);
    } else if (uHaze > 0.0) {
      // heat shimmer over hot sand
      float h = sy - uBand - p.y;
      float k = exp(-h / 90.0) * uHaze;
      vec2 off = vec2(vnoise(vec2(p.x * 0.06, p.y * 0.09 + uTime * 3.0)) - 0.5,
                      vnoise(vec2(p.x * 0.05 + 7.0, p.y * 0.08 + uTime * 2.4)) - 0.5) * k * 6.0;
      c = scnIn(p + off).rgb;
    }
  }
  o = vec4(glass(p, c), 1.0);
}`;

export const PARTICLE_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec4 aA;  // x, y, vx, vy
layout(location = 1) in vec4 aB;  // size, kind, alpha, seed
uniform vec2 uRes;
out vec2 vL;
out vec2 vC;
out float vS;
out float vA;
flat out int vK;
${STAGE_POS}
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  int k = int(aB.y + 0.5);
  float sz = aB.x;
  vec2 v = aA.zw;
  float sp = length(v);
  vec2 dir = sp > 1.0 ? v / sp : vec2(0.0, 1.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float len = sz;
  if (k == 3) len = sz + sp * 0.018;
  else if (k == 0 || k == 2) len = sz + min(sp * 0.005, sz * 1.5);
  vec2 p = aA.xy + dir * c.y * len + nrm * c.x * sz;
  if (k == 6) p = aA.xy + vec2(c.x * sz, c.y * sz * 0.26); // a ripple ring, seen at a low angle
  vL = c;
  vC = aA.xy;
  vS = sz;
  vA = aB.z;
  vK = k;
  gl_Position = stagePos(p, uRes);
}`;

export const PARTICLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vL;
in vec2 vC;
in float vS;
in float vA;
flat in int vK;
out vec4 o;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform vec3 uBg;
uniform vec3 uGrain;
uniform vec3 uRain;
void main() {
  float r = length(vL);
  if (vK == 3) {
    float a = (1.0 - abs(vL.x)) * smoothstep(-1.0, 0.6, vL.y) * 0.32 * vA;
    o = vec4(uRain * a, a);
    return;
  }
  if (r > 1.0) discard;
  if (vK == 6) {
    float a = smoothstep(0.62, 0.84, r) * smoothstep(1.0, 0.86, r) * vA * 0.55;
    o = vec4(uRain * a, a);
    return;
  }
  float edge = smoothstep(1.0, 0.82, r);
  if (vK == 0 || vK == 5) {
    // a water drop is a lens: it shows what is behind it, upside down and small
    vec2 sp = vC - vL * vS * 0.9;
    vec4 s = texture(uScene, vec2(sp.x / uRes.x, 1.0 - sp.y / uRes.y));
    vec3 c = mix(uBg, s.rgb / max(s.a, 0.001), s.a) * 0.9;
    c *= 1.0 - smoothstep(0.5, 1.0, r) * (0.45 + 0.25 * vL.y);
    c += smoothstep(0.38, 0.0, length(vL - vec2(-0.32, -0.42))) * 0.85;
    c += smoothstep(0.7, 1.0, r) * smoothstep(0.2, 0.8, vL.y) * 0.25;
    float a = edge * vA * (vK == 5 ? 0.85 : 0.95);
    o = vec4(c * a, a);
  } else if (vK == 1) {
    float rim = smoothstep(0.62, 0.92, r) * edge;
    float hl = smoothstep(0.32, 0.0, length(vL - vec2(-0.35, -0.35)));
    float a = (rim * 0.55 + hl * 0.8 + 0.05) * vA;
    o = vec4(vec3(0.92, 0.97, 1.0) * a, a);
  } else if (vK == 2) {
    vec3 c = uGrain * (0.75 + 0.35 * (1.0 - r));
    float a = edge * vA;
    o = vec4(c * a, a);
  } else {
    float a = (1.0 - r) * (1.0 - r) * 0.3 * vA;
    o = vec4(uGrain * 1.05 * a, a);
  }
}`;

// ---------------------------------------------------------------- 3D digits

/** A screen rectangle (the digit's projected bounds); the fragment shader ray-marches inside it. */
export const DIGIT3D_VS = /* glsl */ `#version 300 es
uniform vec2 uRes;
uniform vec4 uRect;
out vec2 vPx;
${STAGE_POS}
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 p = mix(uRect.xy, uRect.zw, c);
  vPx = p;
  gl_Position = stagePos(p, uRes);
}`;

/**
 * The digit as a real solid: its 2D distance field extruded to a slab of half
 * thickness uHz with rounded edges, ray-marched from a perspective eye. Axes:
 * x right, y down, z into the screen; the eye sits at z = -F above the tank, so
 * sides and top faces show the way they would through a camera.
 */
export const DIGIT3D_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vPx;
out vec4 o;
uniform sampler2D uSdf;   // signed distance in texture px, + inside
uniform vec2 uTex;        // texture size
uniform float uScale;     // stage px per texture px
uniform vec2 uCom;        // centre of mass, from the texture centre (stage px)
uniform vec2 uPos;
uniform float uAng;
uniform float uHz;
uniform float uBevel;
uniform vec3 uEye;
uniform sampler2D uBack;
uniform vec2 uRes;
uniform int uMat;         // 0 glass, 1 sandstone, 2 lit sign
uniform vec3 uCol;
uniform vec3 uBg;
uniform float uTime;

float hash(vec2 p) { p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float sd2(vec2 L) {
  vec2 t = (L + uCom) / uScale + uTex * 0.5;
  float inside = texture(uSdf, t / uTex).r;
  vec2 q = max(abs(t - uTex * 0.5) - uTex * 0.5, 0.0);
  return (length(q) - inside) * uScale;
}
float map(vec3 P) {
  float s = sd2(P.xy);
  vec2 w = vec2(s + uBevel, abs(P.z) - uHz + uBevel);
  return min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - uBevel;
}
// a photo studio around the digits: dark floor, bright sky, one big soft light up left
vec3 envMap(vec3 R) {
  float up = -R.y;
  vec3 c = mix(vec3(0.07, 0.12, 0.14), vec3(0.72, 0.86, 0.9), smoothstep(-0.25, 0.75, up));
  float box = smoothstep(0.42, 0.12, length(vec2(R.x + 0.35, (R.y + 0.72) * 1.5)));
  c += box * 1.8;
  c += smoothstep(0.05, 0.0, abs(up - 0.04)) * 0.3;
  return c;
}

void main() {
  vec3 rd = normalize(vec3(vPx - uEye.xy, -uEye.z));
  float cs = cos(uAng), sn = sin(uAng);
  mat2 toL = mat2(cs, -sn, sn, cs);
  vec3 ro = vec3(toL * (uEye.xy - uPos), uEye.z);
  vec3 ld = vec3(toL * rd.xy, rd.z);
  float t = (-uHz - 2.0 - ro.z) / ld.z;
  float t1 = (uHz + 2.0 - ro.z) / ld.z;
  bool hit = false;
  for (int i = 0; i < 56; i++) {
    float d = map(ro + ld * t);
    if (d < 0.2) { hit = true; break; }
    t += max(d * 0.9, 0.35);
    if (t > t1) break;
  }
  if (!hit) {
    if (uMat == 2) {
      vec3 Pm = ro + ld * ((0.0 - ro.z) / ld.z);
      float s = sd2(Pm.xy);
      float g = exp(-max(s, 0.0) / 11.0) * 0.55 * smoothstep(70.0, 30.0, s);
      o = vec4(uCol * g, g * 0.9);
      return;
    }
    discard;
  }
  vec3 P = ro + ld * t;
  vec2 e = vec2(0.8, 0.0);
  vec3 nl = normalize(vec3(map(P + e.xyy) - map(P - e.xyy), map(P + e.yxy) - map(P - e.yxy), map(P + e.yyx) - map(P - e.yyx)));
  mat2 toW = mat2(cs, sn, -sn, cs);
  vec3 N = vec3(toW * nl.xy, nl.z);
  vec3 V = -rd;
  vec3 Lt = normalize(vec3(-0.45, -0.8, -0.55));
  vec3 H = normalize(Lt + V);
  float diff = max(dot(N, Lt), 0.0);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  vec3 col;
  if (uMat == 0) {
    // frosted glass: refracts the tank behind, reflects the studio, absorbs a little red
    float F = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
    vec3 R = reflect(rd, N);
    vec3 T = refract(rd, N, 1.0 / 1.45);
    vec2 sp = vPx + T.xy * 70.0;
    vec4 bk = textureLod(uBack, sp / uRes, 2.5);
    vec3 behind = mix(uBg, bk.rgb / max(bk.a, 0.001), bk.a);
    float thick = 2.0 * uHz / max(0.3, abs(rd.z));
    vec3 tint = exp(-vec3(0.0024, 0.0009, 0.0006) * thick);
    // frosted, slightly milky glass: the tank shows through, lit from inside the volume
    vec3 body = mix(behind * tint, uCol * (0.72 + 0.35 * diff), 0.58);
    body += (1.0 - abs(nl.z)) * 0.12 + pow(1.0 - ndv, 2.0) * 0.18;
    col = body * (1.0 - F) + envMap(R) * F;
    col += pow(max(dot(N, H), 0.0), 90.0) * 1.2;
  } else if (uMat == 1) {
    vec2 q = P.xy * 0.11 + vec2(P.z * 0.37, P.z * 0.19);
    float g = vnoise(q) * 0.6 + vnoise(q * 3.7) * 0.4;
    vec3 alb = uCol * (0.82 + 0.3 * g);
    alb *= 0.9 + 0.1 * sin(P.y * 0.32 + g * 3.0);
    col = alb * (0.3 + 0.85 * diff);
    col *= mix(0.78, 1.0, abs(nl.z));
    col += pow(max(dot(N, H), 0.0), 14.0) * 0.05;
  } else {
    float face = smoothstep(-0.55, -0.9, nl.z);
    float flick = 0.97 + 0.03 * sin(uTime * 41.0 + uPos.x);
    vec3 em = uCol * 1.35 * flick;
    vec3 metal = vec3(0.08, 0.09, 0.11) * (0.4 + diff) + pow(max(dot(N, H), 0.0), 40.0) * 0.7 + envMap(reflect(rd, N)) * 0.12;
    col = mix(metal, em, face);
  }
  o = vec4(col, 1.0);
}`;

// ---------------------------------------------------------------- particle water

/** Each water particle adds a soft blob to a density field (R), foam (G) and a sharp peak (A, max-blended). */
export const SPLAT_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec4 aP; // x, y, foam, weight
uniform vec2 uRes;
uniform float uR;
out vec2 vL;
out float vFoam;
out float vW;
${STAGE_POS}
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vL = c * uR;
  vFoam = aP.z;
  vW = aP.w;
  gl_Position = stagePos(aP.xy + vL, uRes);
}`;

export const SPLAT_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vL;
in float vFoam;
in float vW;
out vec4 o;
uniform float uSig;
uniform float uK;
uniform float uSharp;
uniform float uGain;
void main() {
  float r2 = dot(vL, vL);
  float w = exp(-r2 / (2.0 * uSig * uSig)) / uK * vW;
  float m = exp(-r2 / (2.0 * uSharp * uSharp));
  o = vec4(w, w * vFoam, 0.0, m) * vec4(uGain, uGain, 1.0, 1.0);
}`;
