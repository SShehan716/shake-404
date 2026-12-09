export const enum Kind {
  Drop = 0,
  Bubble = 1,
  Grain = 2,
  Rain = 3,
  Dust = 4,
  Bead = 5,
  /** A ripple ring spreading on the water's surface. */
  Ring = 6,
}

/** A fixed pool of small things: spray, beads on the glass, bubbles, grains, rain, dust. */
export class Particles {
  n = 0;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly size: Float32Array;
  readonly kind: Uint8Array;
  readonly life: Float32Array;
  readonly age: Float32Array;
  readonly seed: Float32Array;
  /** Instance data for the GPU: x, y, vx, vy, size, kind, alpha, seed. */
  readonly gpu: Float32Array;

  constructor(readonly cap: number) {
    this.x = new Float32Array(cap);
    this.y = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.size = new Float32Array(cap);
    this.kind = new Uint8Array(cap);
    this.life = new Float32Array(cap);
    this.age = new Float32Array(cap);
    this.seed = new Float32Array(cap);
    this.gpu = new Float32Array(cap * 8);
  }

  add(kind: Kind, x: number, y: number, vx: number, vy: number, size: number, life: number): number {
    if (this.n >= this.cap) return -1;
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.size[i] = size;
    this.kind[i] = kind;
    this.life[i] = life;
    this.age[i] = 0;
    this.seed[i] = Math.random();
    return i;
  }

  kill(i: number): void {
    const j = --this.n;
    if (i === j) return;
    this.x[i] = this.x[j];
    this.y[i] = this.y[j];
    this.vx[i] = this.vx[j];
    this.vy[i] = this.vy[j];
    this.size[i] = this.size[j];
    this.kind[i] = this.kind[j];
    this.life[i] = this.life[j];
    this.age[i] = this.age[j];
    this.seed[i] = this.seed[j];
  }

  clear(): void {
    this.n = 0;
  }

  pack(): number {
    const g = this.gpu;
    for (let i = 0; i < this.n; i++) {
      const o = i * 8;
      const t = this.age[i] / this.life[i];
      g[o] = this.x[i];
      g[o + 1] = this.y[i];
      g[o + 2] = this.vx[i];
      g[o + 3] = this.vy[i];
      g[o + 4] = this.size[i];
      g[o + 5] = this.kind[i];
      g[o + 6] = Math.min(1, (1 - t) * 4) * Math.min(1, this.age[i] * 20 + 0.3);
      g[o + 7] = this.seed[i];
    }
    return this.n;
  }
}
