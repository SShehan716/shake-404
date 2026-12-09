import { G, clamp, fbm1, smoothstep } from '../core/math';

/**
 * Sand as a depth-averaged granular flow (the Savage–Hutter idea in one dimension).
 *
 * Each column has a height; each interface carries a flux. Gravity, tilted by the
 * window's acceleration, drives the flux down the surface, and Coulomb friction
 * holds it: below the angle of repose (about 32°) the sand stays put, above it the
 * slope avalanches until it is back at the angle of repose. Shaking hard enough lifts the
 * grains off one another and the friction collapses: the sand fluidizes and runs
 * like a liquid, which is also when buried things can rise (see Bodies).
 */
export class Sand {
  readonly M: number;
  readonly dx: number;
  readonly h: Float32Array;
  private readonly q: Float32Array;
  /** 0 (solid) … 1 (fully fluidized). */
  fluid = 0;
  activity = 0;

  /** Render columns. */
  readonly R: number;
  readonly packed: Float32Array;
  private readonly tmp: Float32Array;
  private readonly tmpQ: Float32Array;

  constructor(
    readonly x0: number,
    readonly L: number,
    readonly floorY: number,
    readonly topY: number,
    fill: number,
    seed = 3,
  ) {
    this.M = Math.round(clamp(L / 9, 40, 110));
    this.dx = L / this.M;
    this.h = new Float32Array(this.M);
    this.q = new Float32Array(this.M + 1);
    this.tmp = new Float32Array(this.M);
    this.tmpQ = new Float32Array(this.M + 1);
    const H = floorY - topY;
    for (let i = 0; i < this.M; i++) {
      const t = i / (this.M - 1);
      const dune = (fbm1(t * 3.2, seed, 3) - 0.5) * 0.22 + Math.sin(t * Math.PI * 1.3 + 0.4) * 0.05;
      this.h[i] = H * (fill + dune);
    }
    this.relax(200);
    this.R = this.M * 2;
    this.packed = new Float32Array(this.R * 4);
  }

  /** Settles the initial dunes to the angle of repose. */
  private relax(iterations: number): void {
    const mu = 0.6 * this.dx;
    for (let it = 0; it < iterations; it++) {
      for (let i = 0; i < this.M - 1; i++) {
        const d = this.h[i + 1] - this.h[i];
        if (Math.abs(d) > mu) {
          const m = (Math.abs(d) - mu) * 0.5 * Math.sign(d);
          this.h[i + 1] -= m;
          this.h[i] += m;
        }
      }
    }
  }

  step(dt: number, gx: number, gy: number, shake: number): void {
    const target = smoothstep(0.3, 1.2, shake);
    const tau = target > this.fluid ? 0.06 : 0.55;
    this.fluid += (target - this.fluid) * (1 - Math.exp(-dt / tau));
    const f = this.fluid;
    const g = clamp(gy, 0.25 * G, 2 * G);
    const mu = 0.62 * (1 - 0.92 * f);
    const { h, q, M, dx } = this;
    // Explicit shallow flow is only stable while a surface wave crosses less than one
    // column per substep (CFL). A hard shake heaps the sand on one side, and the deep
    // heap's fast waves then ring the grid into a saw-tooth: substep to keep CFL < 0.4.
    let hmax = 0;
    let umax = 0;
    for (let i = 0; i < M; i++) if (h[i] > hmax) hmax = h[i];
    for (let i = 1; i < M; i++) umax = Math.max(umax, Math.abs(q[i]) / Math.max(4, 0.5 * (h[i - 1] + h[i])));
    const c = Math.sqrt(g * hmax) + umax;
    const sub = clamp(Math.ceil((c * dt) / (0.4 * dx)), 2, 12);
    const st = dt / sub;
    const keep = 1 - st * (1.5 + 5 * (1 - f));
    // Fluidized grains are still very dissipative: a little flux viscosity damps the
    // two-column mode that the staggered grid cannot carry.
    const nu = 0.18 * f;
    const cap = this.floorY - this.topY - 6;
    const qs = this.tmpQ;
    let act = 0;
    for (let s = 0; s < sub; s++) {
      if (nu > 0) {
        qs.set(q);
        for (let i = 2; i < M - 1; i++) q[i] = qs[i] + nu * (qs[i - 1] - 2 * qs[i] + qs[i + 1]);
      }
      for (let i = 1; i < M; i++) {
        const ha = 0.5 * (h[i - 1] + h[i]);
        if (ha < 0.5) {
          q[i] = 0;
          continue;
        }
        const slope = (h[i] - h[i - 1]) / dx;
        const drive = ha * (gx - g * slope);
        const fr = mu * g * ha;
        const qi = q[i];
        if (qi === 0 && Math.abs(drive) <= fr) continue;
        const dir = qi !== 0 ? Math.sign(qi) : Math.sign(drive);
        let nq = qi + st * (drive - fr * dir);
        if (Math.sign(nq) !== dir) nq = 0;
        q[i] = nq * keep;
      }
      for (let i = 1; i < M; i++) {
        let F = (q[i] * st) / dx;
        // a column can't give more than it has, or fill above the tank
        if (F > 0) F = Math.min(F, h[i - 1] * 0.45, Math.max(0, cap - h[i]));
        else F = Math.max(F, -h[i] * 0.45, -Math.max(0, cap - h[i - 1]));
        if (F === 0) q[i] = 0;
        h[i - 1] -= F;
        h[i] += F;
        const a = Math.abs(q[i]) / Math.max(4, 0.5 * (h[i - 1] + h[i]));
        if (a > act) act = a;
      }
    }
    this.activity = act + f * 40;
  }

  /** Sand surface (screen y) at x. */
  surfaceAt(x: number): number {
    const f = clamp((x - this.x0) / this.dx - 0.5, 0, this.M - 1.001);
    const i = f | 0;
    const t = f - i;
    return this.floorY - (this.h[i] + (this.h[i + 1] - this.h[i]) * t);
  }

  /** Mean horizontal grain velocity at x. */
  flowAt(x: number): number {
    const i = clamp(Math.round((x - this.x0) / this.dx), 1, this.M - 1);
    return this.q[i] / Math.max(6, 0.5 * (this.h[i - 1] + this.h[i]));
  }

  column(x: number): number {
    return clamp(Math.floor((x - this.x0) / this.dx), 0, this.M - 1);
  }

  /** Adds (or removes) height per column, spreading it into a rim. */
  addHeight(dh: Float32Array): void {
    const { M, h, tmp } = this;
    for (let i = 0; i < M; i++) {
      tmp[i] = 0.25 * dh[Math.max(0, i - 1)] + 0.5 * dh[i] + 0.25 * dh[Math.min(M - 1, i + 1)];
    }
    for (let i = 0; i < M; i++) h[i] = Math.max(0, h[i] + tmp[i]);
  }

  deposit(x: number, area: number): void {
    const i = this.column(x);
    this.h[i] = Math.min(this.floorY - this.topY - 4, this.h[i] + area / this.dx);
  }

  take(x: number, area: number): boolean {
    const i = this.column(x);
    const d = area / this.dx;
    if (this.h[i] < d + 2) return false;
    this.h[i] -= d;
    return true;
  }

  /** A finger dragged through the sand ploughs it aside. */
  plough(x: number, y: number, vx: number, radius: number): number {
    let moved = 0;
    const dir = vx >= 0 ? 1 : -1;
    for (let i = 0; i < this.M; i++) {
      const cx = this.x0 + (i + 0.5) * this.dx;
      const d = Math.abs(cx - x);
      if (d > radius) continue;
      const top = this.floorY - this.h[i];
      const dig = Math.min(this.h[i] - 1, (y - top) * 0.25 * (1 - d / radius));
      if (dig <= 0) continue;
      this.h[i] -= dig;
      const j = clamp(i + dir * (1 + Math.round(radius / this.dx)), 0, this.M - 1);
      this.h[j] += dig;
      moved += dig;
    }
    return moved;
  }

  /** Builds the render surface (Catmull–Rom over the columns). */
  rebuild(): void {
    const { M, R, h, packed, dx, floorY } = this;
    const at = (i: number) => h[clamp(i, 0, M - 1)];
    const rdx = this.L / (R - 1);
    const ys = this.tmp2 ?? (this.tmp2 = new Float32Array(R));
    for (let r = 0; r < R; r++) {
      const f = clamp((r * rdx) / dx - 0.5, 0, M - 1);
      const i = Math.floor(f);
      const t = f - i;
      const p0 = at(i - 1);
      const p1 = at(i);
      const p2 = at(i + 1);
      const p3 = at(i + 2);
      const v =
        p1 +
        0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
      ys[r] = floorY - v;
    }
    for (let r = 0; r < R; r++) {
      const a = ys[Math.max(0, r - 1)];
      const b = ys[r];
      const c = ys[Math.min(R - 1, r + 1)];
      packed[r * 4] = b;
      packed[r * 4 + 1] = (c - a) / (2 * rdx);
      packed[r * 4 + 2] = (a - 2 * b + c) / (rdx * rdx);
      packed[r * 4 + 3] = this.fluid;
    }
  }
  private tmp2: Float32Array | null = null;
}
