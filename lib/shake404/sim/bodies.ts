import { G, clamp } from '../core/math';
import type { Glyph } from '../render/glyph';

/** What a body is immersed in. */
export interface Medium {
  /** Surface (screen y) at x; Infinity when there is no medium. */
  surfaceAt(x: number): number;
  /** Medium velocity at x, depth under the surface → out[0], out[1] (screen axes); radius: the body's. */
  flow(x: number, depth: number, out: Float32Array, radius: number): void;
  density: number;
  /** Share of the buoyancy that acts (sand only floats things when fluidized). */
  lift: number;
  drag: number;
  angDrag: number;
  /** Coulomb friction, in g, per unit submerged fraction (sand when it is solid). */
  stick: number;
}

export class Body {
  x: number;
  y: number;
  a = 0;
  vx = 0;
  vy = 0;
  w = 0;
  readonly m: number;
  readonly I: number;
  readonly invM: number;
  readonly invI: number;
  sub = 0;
  held: { lx: number; ly: number; tx: number; ty: number } | null = null;
  idle = 0;
  impact = 0;

  constructor(
    readonly g: Glyph,
    x: number,
    y: number,
    readonly density: number,
    readonly homeX: number,
    readonly material: number,
    readonly color: [number, number, number],
  ) {
    this.x = x;
    this.y = y;
    this.m = g.mass * density;
    this.I = g.inertia * density;
    this.invM = 1 / this.m;
    this.invI = 1 / this.I;
  }
}

interface Contact {
  a: Body;
  b: Body | null;
  nx: number;
  ny: number;
  px: number;
  py: number;
  pen: number;
}

const tmp = new Float32Array(2);

/** A small impulse-based rigid body solver for a few digits in a tank. */
export class Bodies {
  readonly list: Body[] = [];
  private contacts: Contact[] = [];
  homeCurrent = true;

  constructor(
    public x0: number,
    public x1: number,
    public top: number,
    public floor: number,
  ) {}

  add(b: Body): Body {
    this.list.push(b);
    return b;
  }

  step(dt: number, gx: number, gy: number, med: Medium | null): void {
    for (const b of this.list) this.forces(b, dt, gx, gy, med);
    this.collide();
    this.solve();
    for (const b of this.list) {
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.a += b.w * dt;
      b.idle = b.held ? 0 : b.idle + dt;
    }
    this.correct();
  }

  private forces(b: Body, dt: number, gx: number, gy: number, med: Medium | null): void {
    const c = Math.cos(b.a);
    const s = Math.sin(b.a);
    let fx = b.m * gx;
    let fy = b.m * gy;
    let tq = 0;
    let sub = 0;
    const g = b.g;
    if (med) {
      const half = g.spacing * 0.5;
      const k = med.density * med.lift;
      for (let i = 0; i < g.pts.length; i += 3) {
        const rx = c * g.pts[i] - s * g.pts[i + 1];
        const ry = s * g.pts[i] + c * g.pts[i + 1];
        const d = b.y + ry - med.surfaceAt(b.x + rx);
        if (d <= -half) continue;
        const A = g.pts[i + 2] * Math.min(1, (d + half) / g.spacing);
        sub += A;
        const bx = -k * A * gx;
        const by = -k * A * gy;
        fx += bx;
        fy += by;
        tq += rx * by - ry * bx;
      }
    }
    b.sub = sub / g.area;

    if (b.held) {
      const h = b.held;
      const rx = c * h.lx - s * h.ly;
      const ry = s * h.lx + c * h.ly;
      const pvx = b.vx - b.w * ry;
      const pvy = b.vy + b.w * rx;
      const om = 22;
      let Fx = b.m * om * om * (h.tx - b.x - rx) - 2 * b.m * om * 0.8 * pvx;
      let Fy = b.m * om * om * (h.ty - b.y - ry) - 2 * b.m * om * 0.8 * pvy;
      const lim = b.m * 30 * G;
      const mag = Math.hypot(Fx, Fy);
      if (mag > lim) {
        Fx *= lim / mag;
        Fy *= lim / mag;
      }
      fx += Fx - b.m * gx * 0.6;
      fy += Fy - b.m * gy * 0.6;
      tq += rx * Fy - ry * Fx;
      b.w *= Math.exp(-4 * dt);
    } else if (this.homeCurrent && b.idle > 2.5 && b.sub > 0.05) {
      // a slow current that brings the digits back where they read as "404"
      fx += b.m * (clamp(b.homeX - b.x, -160, 160) * 4 - b.vx * 2.5);
    }

    b.vx += (fx * b.invM) * dt;
    b.vy += (fy * b.invM) * dt;
    b.w += tq * b.invI * dt;

    if (med && b.sub > 0) {
      const depth = Math.max(0, b.y - med.surfaceAt(b.x));
      med.flow(b.x, depth, tmp, b.g.radius);
      const e = Math.exp(-med.drag * b.sub * dt);
      b.vx = tmp[0] + (b.vx - tmp[0]) * e;
      b.vy = tmp[1] + (b.vy - tmp[1]) * e;
      b.w *= Math.exp(-med.angDrag * b.sub * dt);
      if (med.stick > 0 && !b.held) {
        const dv = med.stick * G * b.sub * dt;
        const sp = Math.hypot(b.vx - tmp[0], b.vy - tmp[1]);
        if (sp <= dv) {
          b.vx = tmp[0];
          b.vy = tmp[1];
        } else {
          const f = 1 - dv / sp;
          b.vx = tmp[0] + (b.vx - tmp[0]) * f;
          b.vy = tmp[1] + (b.vy - tmp[1]) * f;
        }
        const dw = med.stick * b.sub * dt * 30;
        b.w = Math.abs(b.w) <= dw ? 0 : b.w - Math.sign(b.w) * dw;
      }
    }
    const air = Math.exp(-0.05 * dt);
    b.vx *= air;
    b.vy *= air;
  }

  private collide(): void {
    const cs = this.contacts;
    cs.length = 0;
    for (const b of this.list) {
      const c = Math.cos(b.a);
      const s = Math.sin(b.a);
      const e = b.g.edge;
      if (
        b.x - b.g.radius > this.x0 &&
        b.x + b.g.radius < this.x1 &&
        b.y + b.g.radius < this.floor &&
        b.y - b.g.radius > this.top
      ) {
        continue;
      }
      for (let i = 0; i < e.length; i += 2) {
        const px = b.x + c * e[i] - s * e[i + 1];
        const py = b.y + s * e[i] + c * e[i + 1];
        if (px < this.x0) cs.push({ a: b, b: null, nx: 1, ny: 0, px, py, pen: this.x0 - px });
        else if (px > this.x1) cs.push({ a: b, b: null, nx: -1, ny: 0, px, py, pen: px - this.x1 });
        if (py > this.floor) cs.push({ a: b, b: null, nx: 0, ny: -1, px, py, pen: py - this.floor });
        else if (py < this.top) cs.push({ a: b, b: null, nx: 0, ny: 1, px, py, pen: this.top - py });
      }
    }
    const L = this.list;
    for (let i = 0; i < L.length; i++) {
      for (let j = i + 1; j < L.length; j++) {
        const A = L[i];
        const B = L[j];
        if (Math.hypot(A.x - B.x, A.y - B.y) > A.g.radius + B.g.radius) continue;
        const ca = Math.cos(A.a);
        const sa = Math.sin(A.a);
        const cb = Math.cos(B.a);
        const sb = Math.sin(B.a);
        const C1 = A.g.circles;
        const C2 = B.g.circles;
        for (let p = 0; p < C1.length; p += 3) {
          const ax = A.x + ca * C1[p] - sa * C1[p + 1];
          const ay = A.y + sa * C1[p] + ca * C1[p + 1];
          for (let q = 0; q < C2.length; q += 3) {
            const bx = B.x + cb * C2[q] - sb * C2[q + 1];
            const by = B.y + sb * C2[q] + cb * C2[q + 1];
            const r = C1[p + 2] + C2[q + 2];
            const dx = ax - bx;
            const dy = ay - by;
            const d2 = dx * dx + dy * dy;
            if (d2 >= r * r || d2 < 1e-6) continue;
            const d = Math.sqrt(d2);
            const nx = dx / d;
            const ny = dy / d;
            cs.push({ a: A, b: B, nx, ny, px: bx + nx * C2[q + 2], py: by + ny * C2[q + 2], pen: r - d });
          }
        }
      }
    }
  }

  private solve(): void {
    const mu = 0.45;
    for (let it = 0; it < 6; it++) {
      for (const k of this.contacts) {
        const A = k.a;
        const B = k.b;
        const rax = k.px - A.x;
        const ray = k.py - A.y;
        const rbx = B ? k.px - B.x : 0;
        const rby = B ? k.py - B.y : 0;
        let vx = A.vx - A.w * ray;
        let vy = A.vy + A.w * rax;
        if (B) {
          vx -= B.vx - B.w * rby;
          vy -= B.vy + B.w * rbx;
        }
        const vn = vx * k.nx + vy * k.ny;
        if (vn >= 0) continue;
        const ran = rax * k.ny - ray * k.nx;
        const rbn = rbx * k.ny - rby * k.nx;
        const kn = A.invM + A.invI * ran * ran + (B ? B.invM + B.invI * rbn * rbn : 0);
        const e = it === 0 && vn < -150 ? 0.2 : 0;
        const j = (-(1 + e) * vn) / kn;
        if (it === 0) A.impact = Math.max(A.impact, -vn);
        this.apply(A, B, k.nx * j, k.ny * j, rax, ray, rbx, rby);
        // friction
        const tx = -k.ny;
        const ty = k.nx;
        let wx = A.vx - A.w * ray;
        let wy = A.vy + A.w * rax;
        if (B) {
          wx -= B.vx - B.w * rby;
          wy -= B.vy + B.w * rbx;
        }
        const vt = wx * tx + wy * ty;
        const rat = rax * ty - ray * tx;
        const rbt = rbx * ty - rby * tx;
        const kt = A.invM + A.invI * rat * rat + (B ? B.invM + B.invI * rbt * rbt : 0);
        const jt = clamp(-vt / kt, -mu * j, mu * j);
        this.apply(A, B, tx * jt, ty * jt, rax, ray, rbx, rby);
      }
    }
  }

  private apply(A: Body, B: Body | null, jx: number, jy: number, rax: number, ray: number, rbx: number, rby: number): void {
    A.vx += jx * A.invM;
    A.vy += jy * A.invM;
    A.w += (rax * jy - ray * jx) * A.invI;
    if (B) {
      B.vx -= jx * B.invM;
      B.vy -= jy * B.invM;
      B.w -= (rbx * jy - rby * jx) * B.invI;
    }
  }

  /** Pushes bodies out of penetration, once per wall and once per pair (the deepest contact). */
  private correct(): void {
    const deepest = new Map<string, Contact>();
    for (const k of this.contacts) {
      const ia = this.list.indexOf(k.a);
      const key = k.b ? `${ia}:${this.list.indexOf(k.b)}` : `${ia}:w${k.nx},${k.ny}`;
      const d = deepest.get(key);
      if (!d || k.pen > d.pen) deepest.set(key, k);
    }
    for (const k of deepest.values()) {
      const A = k.a;
      const B = k.b;
      const pen = Math.max(0, k.pen - 0.2) * 0.8;
      if (!pen) continue;
      const wa = A.invM;
      const wb = B ? B.invM : 0;
      const sum = wa + wb;
      A.x += (k.nx * pen * wa) / sum;
      A.y += (k.ny * pen * wa) / sum;
      if (B) {
        B.x -= (k.nx * pen * wb) / sum;
        B.y -= (k.ny * pen * wb) / sum;
      }
    }
  }
}
