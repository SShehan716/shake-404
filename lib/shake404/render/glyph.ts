/**
 * Turns a character into everything a physical digit needs: a signed distance
 * field (the renderer extrudes and ray-marches it as a 3D solid), sample points
 * with area (for buoyancy and mass), inscribed circles (for collisions between
 * digits and with the water) and edge points (for collisions with the tank).
 */
export interface Glyph {
  tw: number;
  th: number;
  sdf: Float32Array;
  scale: number;
  w: number;
  h: number;
  comX: number;
  comY: number;
  pts: Float32Array;
  circles: Float32Array;
  edge: Float32Array;
  area: number;
  mass: number;
  inertia: number;
  spacing: number;
  radius: number;
}

export const SDF_RANGE = 24;
const INF = 1e20;

export const FONT_STACK =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export function glyphCanvas(ch: string, font: string, weight: number, glyphPx: number, pad: number) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const probe = 300;
  ctx.font = `${weight} ${probe}px ${font}`;
  let m = ctx.measureText(ch);
  const fs = (probe * glyphPx) / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
  ctx.font = `${weight} ${fs}px ${font}`;
  m = ctx.measureText(ch);
  const gw = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
  const gh = Math.ceil(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
  c.width = gw + pad * 2;
  c.height = gh + pad * 2;
  ctx.font = `${weight} ${fs}px ${font}`;
  ctx.fillStyle = '#fff';
  ctx.fillText(ch, pad + m.actualBoundingBoxLeft, pad + m.actualBoundingBoxAscent);
  return { canvas: c, ctx, gw, gh };
}

export function makeGlyph(ch: string, heightPx: number, ballast: number, font = FONT_STACK): Glyph {
  const pad = SDF_RANGE + 10;
  const { canvas, ctx, gh } = glyphCanvas(ch, font, 800, 200, pad);
  const tw = canvas.width;
  const th = canvas.height;
  const img = ctx.getImageData(0, 0, tw, th).data;
  const n = tw * th;

  const inside = new Uint8Array(n);
  for (let i = 0; i < n; i++) inside[i] = img[i * 4 + 3] > 127 ? 1 : 0;
  const dOut = new Float64Array(n);
  const dIn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    dOut[i] = inside[i] ? INF : 0; // distance to the nearest outside pixel
    dIn[i] = inside[i] ? 0 : INF; // distance to the nearest inside pixel
  }
  edt2d(dOut, tw, th);
  edt2d(dIn, tw, th);
  const sdf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    sdf[i] = inside[i] ? Math.sqrt(dOut[i]) - 0.5 : -(Math.sqrt(dIn[i]) - 0.5);
  }

  const scale = heightPx / gh;
  const cx = tw / 2;
  const cy = th / 2;

  // area samples with a ballast that makes the base heavier, so digits float upright
  const st = 12;
  const raw: number[] = [];
  let area = 0;
  let mass = 0;
  let mx = 0;
  let my = 0;
  for (let y = 0; y < th; y += st) {
    for (let x = 0; x < tw; x += st) {
      let cnt = 0;
      let sx = 0;
      let sy = 0;
      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
          const px = Math.min(tw - 1, x + ((i + 0.5) * st) / 4);
          const py = Math.min(th - 1, y + ((j + 0.5) * st) / 4);
          if (sdf[(py | 0) * tw + (px | 0)] > 0) {
            cnt++;
            sx += px;
            sy += py;
          }
        }
      }
      if (!cnt) continue;
      const a = (cnt / 16) * st * st * scale * scale;
      const lx = (sx / cnt - cx) * scale;
      const ly = (sy / cnt - cy) * scale;
      const t = Math.min(1, Math.max(0, (sy / cnt - pad) / gh));
      raw.push(lx, ly, a, 1 + ballast * (t - 0.5) * 2);
      area += a;
    }
  }
  let wsum = 0;
  for (let i = 0; i < raw.length; i += 4) wsum += raw[i + 2] * raw[i + 3];
  for (let i = 0; i < raw.length; i += 4) {
    const m = (raw[i + 2] * raw[i + 3] * area) / wsum;
    mass += m;
    mx += m * raw[i];
    my += m * raw[i + 1];
  }
  const comX = mx / mass;
  const comY = my / mass;
  let inertia = 0;
  const cellI = (st * scale) ** 2 / 6;
  const pts = new Float32Array((raw.length / 4) * 3);
  for (let i = 0, k = 0; i < raw.length; i += 4, k += 3) {
    const m = (raw[i + 2] * raw[i + 3] * area) / wsum;
    const dx = raw[i] - comX;
    const dy = raw[i + 1] - comY;
    inertia += m * (dx * dx + dy * dy + cellI);
    pts[k] = dx;
    pts[k + 1] = dy;
    pts[k + 2] = raw[i + 2];
  }

  // inscribed circles, greedily, largest first
  const cand: number[] = [];
  for (let y = 0; y < th; y += 3) for (let x = 0; x < tw; x += 3) if (sdf[y * tw + x] >= 6) cand.push(y * tw + x);
  cand.sort((a, b) => sdf[b] - sdf[a]);
  const circ: number[] = [];
  for (const i of cand) {
    const x = i % tw;
    const y = (i / tw) | 0;
    const r = sdf[i];
    let ok = true;
    for (let c = 0; c < circ.length; c += 3) {
      const d = Math.hypot(x - circ[c], y - circ[c + 1]);
      if (d < Math.max(r, circ[c + 2]) * 0.95) {
        ok = false;
        break;
      }
    }
    if (ok) circ.push(x, y, r);
    if (circ.length >= 30 * 3) break;
  }
  const circles = new Float32Array(circ.length);
  for (let c = 0; c < circ.length; c += 3) {
    circles[c] = (circ[c] - cx) * scale - comX;
    circles[c + 1] = (circ[c + 1] - cy) * scale - comY;
    circles[c + 2] = circ[c + 2] * scale;
  }

  // edge points, about one every 10 texture pixels of outline
  const edgeArr: number[] = [];
  const es = 10;
  for (let y = 0; y < th; y += es) {
    for (let x = 0; x < tw; x += es) {
      let best = -1;
      let bd = 9;
      for (let j = 0; j < es && y + j < th; j++) {
        for (let i = 0; i < es && x + i < tw; i++) {
          const k = (y + j) * tw + x + i;
          const d = Math.abs(sdf[k] - 0.5);
          if (sdf[k] >= 0 && d < bd) {
            bd = d;
            best = k;
          }
        }
      }
      if (best >= 0 && bd < 1.5) {
        edgeArr.push(((best % tw) - cx) * scale - comX, (((best / tw) | 0) - cy) * scale - comY);
      }
    }
  }
  const edge = new Float32Array(edgeArr);
  let radius = 0;
  for (let i = 0; i < edge.length; i += 2) radius = Math.max(radius, Math.hypot(edge[i], edge[i + 1]));

  return {
    tw,
    th,
    sdf,
    scale,
    w: tw * scale,
    h: th * scale,
    comX,
    comY,
    pts,
    circles,
    edge,
    area,
    mass,
    inertia,
    spacing: st * scale,
    radius,
  };
}

/** Signed distance (stage px, + inside) at a point given in the glyph's COM frame. */
export function glyphDistance(g: Glyph, lx: number, ly: number): number {
  const x = Math.round((lx + g.comX) / g.scale + g.tw / 2);
  const y = Math.round((ly + g.comY) / g.scale + g.th / 2);
  if (x < 0 || y < 0 || x >= g.tw || y >= g.th) return -1e9;
  return g.sdf[y * g.tw + x] * g.scale;
}

// Felzenszwalb & Huttenlocher exact squared Euclidean distance transform.
function edt2d(grid: Float64Array, w: number, h: number): void {
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }
}

function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}
