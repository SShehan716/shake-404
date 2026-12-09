import { clamp, rng } from '../core/math';

export interface ClothItem {
  first: number;
  count: number;
  tris: Uint16Array;
  uv: Float32Array;
  hook: number;
  sl: number;
  sr: number;
  canvas: HTMLCanvasElement;
  verts: Float32Array;
  tex: WebGLTexture | null;
  pins: number[];
  clips: boolean;
}

/**
 * Garments on hangers on a rail: position-based (Verlet) cloth in 3D.
 *
 * Gravity and the window's inertial force act in the picture plane; cloth only
 * leaves that plane when it buckles under compression, which is what makes folds.
 * Each triangle feels air drag along its normal, so a swinging garment flutters
 * and settles instead of swinging like a rigid board. Hangers are three points
 * (hook and both shoulders) whose hook slides on the rail with rolling friction.
 */
export class Rail {
  n = 0;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  private readonly ox: Float32Array;
  private readonly oy: Float32Array;
  private readonly oz: Float32Array;
  readonly inv: Float32Array;
  private readonly fx: Float32Array;
  private readonly fy: Float32Array;
  private readonly fz: Float32Array;
  private readonly nx: Float32Array;
  private readonly ny: Float32Array;
  private readonly nz: Float32Array;
  private ca: number[] = [];
  private cb: number[] = [];
  private cr: number[] = [];
  private ck: number[] = [];
  readonly items: ClothItem[] = [];
  readonly hooks: number[] = [];
  /** Half the width each hanger's garment takes on the rail (for spacing). */
  private readonly hookHalf: number[] = [];
  private held = -1;
  private heldInv = 0;
  private hx = 0;
  private hy = 0;
  activity = 0;
  private rand = rng(11);

  constructor(
    readonly railY: number,
    readonly x0: number,
    readonly x1: number,
    readonly floorY: number,
    cap = 6000,
  ) {
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pz = new Float32Array(cap);
    this.ox = new Float32Array(cap);
    this.oy = new Float32Array(cap);
    this.oz = new Float32Array(cap);
    this.inv = new Float32Array(cap);
    this.fx = new Float32Array(cap);
    this.fy = new Float32Array(cap);
    this.fz = new Float32Array(cap);
    this.nx = new Float32Array(cap);
    this.ny = new Float32Array(cap);
    this.nz = new Float32Array(cap);
  }

  private point(x: number, y: number, z: number, inv: number): number {
    const i = this.n++;
    this.px[i] = this.ox[i] = x;
    this.py[i] = this.oy[i] = y;
    this.pz[i] = this.oz[i] = z;
    this.inv[i] = inv;
    return i;
  }

  private link(a: number, b: number, k: number): void {
    this.ca.push(a);
    this.cb.push(b);
    this.cr.push(Math.hypot(this.px[a] - this.px[b], this.py[a] - this.py[b], this.pz[a] - this.pz[b]));
    this.ck.push(k);
  }

  /**
   * Hangs a shape (canvas alpha = cloth) of w × h px from a hanger at hookX.
   * 'shoulders' pins the top edge along the bar; 'clips' pins two points, like a
   * clip hanger.
   */
  addItem(canvas: HTMLCanvasElement, w: number, h: number, hookX: number, mode: 'shoulders' | 'clips', barHalf: number, heavy = 1): ClothItem {
    const drop = 30;
    const barY = this.railY + drop;
    const H = this.point(hookX, this.railY, 0, 0.35);
    const SL = this.point(hookX - barHalf, barY, 0, 0.5);
    const SR = this.point(hookX + barHalf, barY, 0, 0.5);
    this.link(H, SL, 1);
    this.link(H, SR, 1);
    this.link(SL, SR, 1);
    this.hooks.push(H);
    // half the visible width (felt digits have padding round the glyph, garments little)
    this.hookHalf.push(Math.max(barHalf * 1.15, w * (mode === 'clips' ? 0.31 : 0.45)));

    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const cw = canvas.width;
    const ch = canvas.height;
    const alpha = ctx.getImageData(0, 0, cw, ch).data;
    const at = (u: number, v: number) => {
      if (u < 0 || v < 0 || u >= 1 || v >= 1) return 0;
      return alpha[((Math.floor(v * ch) * cw + Math.floor(u * cw)) << 2) + 3];
    };

    const sp = clamp(h / 20, 9, 16);
    const cols = Math.round(w / sp) + 1;
    const rows = Math.round(h / sp) + 1;
    const sx = w / (cols - 1);
    const sy = h / (rows - 1);
    const left = hookX - w / 2;
    const top = barY - 2;
    const first = this.n;
    const idx = new Int32Array(cols * rows).fill(-1);
    const uv: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const u = (c * sx) / w;
        const v = (r * sy) / h;
        let a = at(u, v);
        for (let k = 0; k < 16 && a < 30; k++) {
          const ang = (k / 8) * Math.PI * 2;
          const rr = k < 8 ? 0.55 : 1.05;
          a = Math.max(a, at(u + (Math.cos(ang) * sx * rr) / w, v + (Math.sin(ang) * sy * rr) / h));
        }
        if (a < 30) continue;
        idx[r * cols + c] = this.point(left + c * sx, top + r * sy, (this.rand() - 0.5) * 0.8, heavy);
        uv.push(u, v);
      }
    }
    // the canvas may have empty margin above the shape: lift the cloth to the bar
    let minY = Infinity;
    for (let i = first; i < this.n; i++) minY = Math.min(minY, this.py[i]);
    const lift = minY - top - 3;
    for (let i = first; i < this.n; i++) {
      this.py[i] -= lift;
      this.oy[i] -= lift;
    }
    const id = (r: number, c: number) => (r < 0 || c < 0 || r >= rows || c >= cols ? -1 : idx[r * cols + c]);
    const tris: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = id(r, c);
        if (a < 0) continue;
        const R = id(r, c + 1);
        const D = id(r + 1, c);
        const RD = id(r + 1, c + 1);
        const LD = id(r + 1, c - 1);
        if (R >= 0) this.link(a, R, 1);
        if (D >= 0) this.link(a, D, 1);
        if (RD >= 0) this.link(a, RD, 0.9);
        if (LD >= 0) this.link(a, LD, 0.9);
        const R2 = id(r, c + 2);
        const D2 = id(r + 2, c);
        if (R2 >= 0) this.link(a, R2, 0.3);
        if (D2 >= 0) this.link(a, D2, 0.3);
        if (R >= 0 && D >= 0 && RD >= 0) tris.push(a, R, RD, a, RD, D);
        else if (R >= 0 && D >= 0) tris.push(a, R, D);
        else if (R >= 0 && RD >= 0) tris.push(a, R, RD);
        else if (D >= 0 && RD >= 0) tris.push(a, RD, D);
      }
    }

    // pins
    const topmost = (c: number) => {
      for (let r = 0; r < rows; r++) if (id(r, c) >= 0) return id(r, c);
      return -1;
    };
    const pins: number[] = [];
    if (mode === 'shoulders') {
      for (let c = 0; c < cols; c++) {
        const x = left + c * sx;
        if (Math.abs(x - hookX) > barHalf + sp * 0.3) continue;
        const p = topmost(c);
        if (p >= 0 && this.py[p] - top < h * 0.3 - lift) pins.push(p);
      }
    } else {
      for (const side of [-1, 1]) {
        const c0 = Math.round((hookX + side * barHalf * 0.82 - left) / sx);
        for (let c = c0 - 1; c <= c0 + 1; c++) {
          const p = topmost(c);
          if (p >= 0) pins.push(p);
        }
      }
    }
    for (const p of pins) {
      this.link(p, H, 1);
      this.link(p, SL, 1);
      this.link(p, SR, 1);
    }

    const count = this.n - first;
    const item: ClothItem = {
      first,
      count,
      tris: new Uint16Array(tris.map((t) => t - first)),
      uv: new Float32Array(uv),
      hook: H,
      sl: SL,
      sr: SR,
      canvas,
      verts: new Float32Array(count * 5),
      tex: null,
      pins,
      clips: mode === 'clips',
    };
    this.items.push(item);
    return item;
  }

  step(dt: number, gx: number, gy: number): void {
    const { px, py, pz, ox, oy, oz, inv, fx, fy, fz, n } = this;
    fx.fill(0, 0, n);
    fy.fill(0, 0, n);
    fz.fill(0, 0, n);

    // air drag on every triangle, along its normal (≈ 6 /s per unit normal velocity)
    const aero = 6 / 3;
    for (const it of this.items) {
      const T = it.tris;
      const f = it.first;
      for (let t = 0; t < T.length; t += 3) {
        const a = T[t] + f;
        const b = T[t + 1] + f;
        const c = T[t + 2] + f;
        const e1x = px[b] - px[a];
        const e1y = py[b] - py[a];
        const e1z = pz[b] - pz[a];
        const e2x = px[c] - px[a];
        const e2y = py[c] - py[a];
        const e2z = pz[c] - pz[a];
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-6) continue;
        nx /= len;
        ny /= len;
        nz /= len;
        const vx = (px[a] + px[b] + px[c] - ox[a] - ox[b] - ox[c]) / 3;
        const vy = (py[a] + py[b] + py[c] - oy[a] - oy[b] - oy[c]) / 3;
        const vz = (pz[a] + pz[b] + pz[c] - oz[a] - oz[b] - oz[c]) / 3;
        const acc = (-aero * (vx * nx + vy * ny + vz * nz)) / dt;
        fx[a] += acc * nx;
        fy[a] += acc * ny;
        fz[a] += acc * nz;
        fx[b] += acc * nx;
        fy[b] += acc * ny;
        fz[b] += acc * nz;
        fx[c] += acc * nx;
        fy[c] += acc * ny;
        fz[c] += acc * nz;
      }
    }

    const dt2 = dt * dt;
    const keep = Math.exp(-0.9 * dt);
    let act = 0;
    for (let i = 0; i < n; i++) {
      if (inv[i] === 0) continue;
      const vx = (px[i] - ox[i]) * keep;
      const vy = (py[i] - oy[i]) * keep;
      const vz = (pz[i] - oz[i]) * keep;
      ox[i] = px[i];
      oy[i] = py[i];
      oz[i] = pz[i];
      px[i] += vx + (gx + fx[i]) * dt2;
      py[i] += vy + (gy + fy[i]) * dt2;
      pz[i] += vz + fz[i] * dt2;
      const s = Math.abs(vx) + Math.abs(vy);
      if (s > act) act = s;
    }
    this.activity = act / dt;
    if (this.held >= 0) {
      const h = this.held;
      ox[h] = px[h];
      oy[h] = py[h];
      px[h] = this.hx;
      py[h] = this.hy;
      pz[h] = 0;
    }

    const { ca, cb, cr, ck } = this;
    const m = ca.length;
    for (let iter = 0; iter < 8; iter++) {
      for (let c = 0; c < m; c++) {
        const a = ca[c];
        const b = cb[c];
        const wa = inv[a];
        const wb = inv[b];
        const ws = wa + wb;
        if (ws === 0) continue;
        const dx = px[b] - px[a];
        const dy = py[b] - py[a];
        const dz = pz[b] - pz[a];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 1e-6) continue;
        const s = ((d - cr[c]) / d) * ck[c];
        const sa = (s * wa) / ws;
        const sb = (s * wb) / ws;
        px[a] += dx * sa;
        py[a] += dy * sa;
        pz[a] += dz * sa;
        px[b] -= dx * sb;
        py[b] -= dy * sb;
        pz[b] -= dz * sb;
      }
      for (const hk of this.hooks) {
        py[hk] = this.railY;
        pz[hk] = 0;
        px[hk] = clamp(px[hk], this.x0 + 24, this.x1 - 24);
      }
      for (let i = 0; i < n; i++) {
        if (py[i] > this.floorY) py[i] = this.floorY;
        if (pz[i] < -26) pz[i] = -26;
        else if (pz[i] > 40) pz[i] = 40;
        if (px[i] < this.x0 + 2) px[i] = this.x0 + 2;
        else if (px[i] > this.x1 - 2) px[i] = this.x1 - 2;
      }
    }

    // hooks keep their spacing: garments hang flat side by side and can't pass through
    // each other, so neighbours stay (almost) a full width apart. A few sweeps settle a
    // whole bunch pushed to one end; if the rail is too short they share what there is.
    const order = this.hooks.map((_, i) => i).sort((a, b) => px[this.hooks[a]] - px[this.hooks[b]]);
    const lo = this.x0 + 24;
    const hi = this.x1 - 24;
    let need = 0;
    for (let k = 1; k < order.length; k++) need += this.hookHalf[order[k - 1]] + this.hookHalf[order[k]];
    const fit = need > 0 ? Math.min(0.92, (hi - lo) / need) : 0.92;
    for (let sweep = 0; sweep < 4; sweep++) {
      for (let k = 1; k < order.length; k++) {
        const ia = order[k - 1];
        const ib = order[k];
        const a = this.hooks[ia];
        const b = this.hooks[ib];
        const gap = (this.hookHalf[ia] + this.hookHalf[ib]) * fit - (px[b] - px[a]);
        if (gap > 0) {
          px[a] -= gap / 2;
          px[b] += gap / 2;
        }
      }
      for (const hk of this.hooks) px[hk] = clamp(px[hk], lo, hi);
    }
    // … and Coulomb friction on the rail: a hook only slides when the jolt beats μ·g
    const stick = 0.3 * gy * dt2;
    for (const hk of this.hooks) {
      const v = px[hk] - ox[hk];
      if (this.held === hk) continue;
      ox[hk] = Math.abs(v) <= stick ? px[hk] : px[hk] - (v - Math.sign(v) * stick);
    }
  }

  grab(x: number, y: number): boolean {
    let best = -1;
    let bd = 28 * 28;
    for (let i = 0; i < this.n; i++) {
      const d = (this.px[i] - x) ** 2 + (this.py[i] - y) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best < 0) return false;
    this.held = best;
    this.heldInv = this.inv[best];
    this.inv[best] = 0;
    this.hx = x;
    this.hy = y;
    return true;
  }

  drag(x: number, y: number): void {
    this.hx = x;
    this.hy = y;
  }

  release(): void {
    if (this.held < 0) return;
    this.inv[this.held] = this.heldInv;
    this.held = -1;
  }

  get holding(): boolean {
    return this.held >= 0;
  }

  /** Fills item.verts: x, y, u, v, light (two-sided Lambert from the cloth's normals). */
  buildVerts(it: ClothItem): void {
    const { px, py, pz, nx, ny, nz } = this;
    const f = it.first;
    nx.fill(0, f, f + it.count);
    ny.fill(0, f, f + it.count);
    nz.fill(0, f, f + it.count);
    const T = it.tris;
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t] + f;
      const b = T[t + 1] + f;
      const c = T[t + 2] + f;
      const e1x = px[b] - px[a];
      const e1y = py[b] - py[a];
      const e1z = pz[b] - pz[a];
      const e2x = px[c] - px[a];
      const e2y = py[c] - py[a];
      const e2z = pz[c] - pz[a];
      const x = e1y * e2z - e1z * e2y;
      const y = e1z * e2x - e1x * e2z;
      const z = e1x * e2y - e1y * e2x;
      nx[a] += x;
      ny[a] += y;
      nz[a] += z;
      nx[b] += x;
      ny[b] += y;
      nz[b] += z;
      nx[c] += x;
      ny[c] += y;
      nz[c] += z;
    }
    // light from the upper left, slightly toward the viewer (screen y is down)
    const lx = -0.32;
    const ly = -0.55;
    const lz = 0.77;
    const v = it.verts;
    for (let k = 0; k < it.count; k++) {
      const i = f + k;
      let x = nx[i];
      let y = ny[i];
      let z = nz[i];
      const l = Math.hypot(x, y, z) || 1;
      x /= l;
      y /= l;
      z /= l;
      let back = 1;
      if (z < 0) {
        x = -x;
        y = -y;
        z = -z;
        back = 0.86;
      }
      const d = Math.max(0, x * lx + y * ly + z * lz);
      const light = (0.5 + 0.62 * d) * back * (0.93 + 0.07 * z);
      v[k * 5] = px[i];
      v[k * 5 + 1] = py[i];
      v[k * 5 + 2] = it.uv[k * 2];
      v[k * 5 + 3] = it.uv[k * 2 + 1];
      v[k * 5 + 4] = light;
    }
  }
}
