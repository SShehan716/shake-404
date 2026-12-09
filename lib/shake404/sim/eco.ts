import { clamp, rng } from '../core/math';
/** What plants and fish need from the water. */
export interface WaterLike {
  surfaceAt(x: number): number;
  flow(x: number, depth: number, out: Float32Array): void;
}

const tmp = new Float32Array(2);

/** Seagrass: Verlet chains rooted in the sand, buoyant, dragged by the water's own velocity. */
export class Grass {
  readonly blades: { x: Float32Array; y: Float32Array; ox: Float32Array; oy: Float32Array; seg: number; width: number; tint: [number, number, number]; front: boolean }[] = [];
  private readonly K = 9;

  constructor(x0: number, x1: number, floorY: number, height: number, count: number, seed: number) {
    const r = rng(seed);
    for (let b = 0; b < count; b++) {
      const bx = x0 + 20 + r() * (x1 - x0 - 40);
      const len = height * (0.45 + r() * 0.55);
      const K = this.K;
      const x = new Float32Array(K);
      const y = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        x[k] = bx + (r() - 0.5) * 2;
        y[k] = floorY - (len * k) / (K - 1);
      }
      const g = 0.45 + r() * 0.35;
      this.blades.push({
        x,
        y,
        ox: x.slice(),
        oy: y.slice(),
        seg: len / (K - 1),
        width: 5 + r() * 6,
        tint: [0.25 * g, 0.62 * g + 0.12, 0.35 * g],
        front: r() < 0.3,
      });
    }
  }

  step(dt: number, gx: number, gy: number, water: WaterLike): void {
    const K = this.K;
    const dt2 = dt * dt;
    for (const b of this.blades) {
      for (let k = 1; k < K; k++) {
        const sy = water.surfaceAt(b.x[k]);
        const under = b.y[k] > sy;
        let vx = b.x[k] - b.ox[k];
        let vy = b.y[k] - b.oy[k];
        b.ox[k] = b.x[k];
        b.oy[k] = b.y[k];
        let ax = 0;
        let ay = 0;
        if (under) {
          water.flow(b.x[k], b.y[k] - sy, tmp);
          // relax toward the water's velocity, and float upward (buoyant blade)
          const e = 1 - Math.exp(-6 * dt);
          vx += (tmp[0] * dt - vx) * e;
          vy += (tmp[1] * dt - vy) * e;
          ax = -gx * 0.35;
          ay = -gy * 0.35;
        } else {
          ax = gx * 0.6;
          ay = gy * 0.6;
          vx *= 0.97;
          vy *= 0.97;
        }
        b.x[k] += vx + ax * dt2;
        b.y[k] += vy + ay * dt2;
      }
      // follow-the-leader: each joint is put back at its length from the one below
      // (moves only the child, so the chain can't fold into a zigzag), with a
      // little bending stiffness toward the straight continuation
      for (let k = 1; k < K; k++) {
        if (k >= 2) {
          const tx = 2 * b.x[k - 1] - b.x[k - 2];
          const ty = 2 * b.y[k - 1] - b.y[k - 2];
          b.x[k] += (tx - b.x[k]) * 0.12;
          b.y[k] += (ty - b.y[k]) * 0.12;
        }
        const dx = b.x[k] - b.x[k - 1];
        const dy = b.y[k] - b.y[k - 1];
        const d = Math.hypot(dx, dy) || 1;
        const nx = b.x[k - 1] + (dx / d) * b.seg;
        const ny = b.y[k - 1] + (dy / d) * b.seg;
        // keep the velocity the projection would otherwise invent out of the history
        b.ox[k] += (nx - b.x[k]) * 0.85;
        b.oy[k] += (ny - b.y[k]) * 0.85;
        b.x[k] = nx;
        b.y[k] = ny;
      }
    }
  }

  /** Triangle-strip vertices (as triangles) for the blades in one layer. */
  build(front: boolean, out: number[], tris: number[]): void {
    const K = this.K;
    for (const b of this.blades) {
      if (b.front !== front) continue;
      const base = out.length / 5;
      for (let k = 0; k < K; k++) {
        const k0 = Math.max(0, k - 1);
        const k1 = Math.min(K - 1, k + 1);
        let tx = b.x[k1] - b.x[k0];
        let ty = b.y[k1] - b.y[k0];
        const l = Math.hypot(tx, ty) || 1;
        tx /= l;
        ty /= l;
        const t = k / (K - 1);
        const w = b.width * (1 - t * 0.8) * 0.5;
        const light = 0.75 + 0.45 * t;
        out.push(b.x[k] - ty * w, b.y[k] + tx * w, 0, t, light);
        out.push(b.x[k] + ty * w, b.y[k] - tx * w, 1, t, light);
      }
      for (let k = 0; k < K - 1; k++) {
        const a = base + k * 2;
        tris.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
  }
}

export interface Fish {
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  face: number;
  turn: number;
  phase: number;
  len: number;
  species: number;
  timer: number;
}

/** A few fish that wander, school loosely, avoid the digits and flee a finger or a hard shake. */
export class School {
  readonly fish: Fish[] = [];
  private r = rng(5);

  constructor(
    private x0: number,
    private x1: number,
    private floorY: number,
    count: number,
    size: number,
  ) {
    for (let i = 0; i < count; i++) {
      const sp = i % 3;
      this.fish.push({
        x: x0 + (x1 - x0) * (0.2 + 0.6 * this.r()),
        y: floorY - 60 - this.r() * 80,
        vx: 0,
        vy: 0,
        tx: 0,
        ty: 0,
        face: this.r() < 0.5 ? -1 : 1,
        turn: 1,
        phase: this.r() * 10,
        len: size * (sp === 0 ? 1.15 : sp === 1 ? 0.8 : 0.95) * (0.85 + this.r() * 0.3),
        species: sp,
        timer: 0,
      });
    }
  }

  update(dt: number, water: WaterLike, avoid: { x: number; y: number; r: number }[], threat: { x: number; y: number } | null, shake: number): void {
    for (const f of this.fish) {
      const top = water.surfaceAt(f.x) + f.len * 0.6;
      const bottom = this.floorY - f.len * 0.5;
      f.timer -= dt;
      if (f.timer <= 0 || Math.hypot(f.tx - f.x, f.ty - f.y) < 30) {
        f.tx = this.x0 + 40 + this.r() * (this.x1 - this.x0 - 80);
        f.ty = top + 20 + this.r() * Math.max(10, bottom - top - 40);
        f.timer = 3 + this.r() * 5;
      }
      let speed = 55 + shake * 160;
      let dx = f.tx - f.x;
      let dy = (f.ty - f.y) * 0.6;
      if (threat) {
        const tx = f.x - threat.x;
        const ty = f.y - threat.y;
        const d = Math.hypot(tx, ty);
        if (d < 140) {
          dx = (tx / d) * 200;
          dy = (ty / d) * 120;
          speed = 260;
        }
      }
      for (const a of avoid) {
        const tx = f.x - a.x;
        const ty = f.y - a.y;
        const d = Math.hypot(tx, ty);
        if (d < a.r + 40) {
          dx += (tx / d) * 120;
          dy += (ty / d) * 120;
        }
      }
      const l = Math.hypot(dx, dy) || 1;
      const e = 1 - Math.exp(-dt * 1.6);
      f.vx += ((dx / l) * speed - f.vx) * e;
      f.vy += ((dy / l) * speed * 0.5 - f.vy) * e;
      water.flow(f.x, Math.max(0, f.y - water.surfaceAt(f.x)), tmp);
      f.x += (f.vx + tmp[0] * 0.7) * dt;
      f.y += (f.vy + tmp[1] * 0.7) * dt;
      f.x = clamp(f.x, this.x0 + f.len * 0.5, this.x1 - f.len * 0.5);
      f.y = clamp(f.y, Math.min(top, bottom), bottom);
      if (Math.abs(f.vx) > 12) f.face = f.vx > 0 ? 1 : -1;
      f.turn += (f.face - f.turn) * (1 - Math.exp(-dt * 5));
      f.phase += dt * (7 + Math.hypot(f.vx, f.vy) * 0.06);
    }
  }

  /** A bending strip per fish (8 segments): x, y, u, v, light. */
  build(f: Fish, out: number[], tris: number[]): void {
    const S = 8;
    const base = out.length / 5;
    const pitch = clamp(Math.atan2(f.vy, Math.abs(f.vx) + 20), -0.5, 0.5) * Math.sign(f.turn || 1);
    const c = Math.cos(pitch);
    const s = Math.sin(pitch);
    const hh = f.len * 0.33;
    for (let k = 0; k <= S; k++) {
      const t = k / S; // 0 head … 1 tail
      const lx = (0.5 - t) * f.len * f.turn;
      const ly = Math.sin(f.phase - t * 3.2) * t * t * f.len * 0.12;
      const px = f.x + c * lx - s * ly;
      const py = f.y + s * lx + c * ly;
      const nx = -s;
      const ny = c;
      out.push(px - nx * hh, py - ny * hh, t, 0, 1);
      out.push(px + nx * hh, py + ny * hh, t, 1, 1);
    }
    for (let k = 0; k < S; k++) {
      const a = base + k * 2;
      tris.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
}
