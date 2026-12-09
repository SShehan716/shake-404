import { clamp, type Rect } from './core/math';
import { glyphDistance, makeGlyph } from './render/glyph';
import { bladeCanvas, feltCanvas, fishCanvas, garmentCanvas, makeCanvas, paintInterior } from './render/paint';
import type { Renderer } from './render/renderer';
import { Bodies, Body, type Medium } from './sim/bodies';
import { Rail } from './sim/cloth';
import { Grass, School } from './sim/eco';
import { Kind, Particles } from './sim/particles';
import { Sand } from './sim/sand';
import { Fluid, type Obstacle } from './sim/fluid';
import type { Theme } from './themes';

export interface WorldOptions {
  reduced: boolean;
  small: boolean;
  backdropScale: number;
}

type Pointer =
  | { mode: 'body'; b: Body; x: number; y: number }
  | { mode: 'cloth' | 'stir' | 'dig'; x: number; y: number };

const rnd = Math.random;
const SUB = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
] as const;

/** One scene: the medium, the digits or clothes, the small things, and how they meet. */
export class World {
  /** Particle water (sea, town). */
  water: Fluid | null = null;
  sand: Sand | null = null;
  rail: Rail | null = null;
  readonly bodies: Bodies;
  readonly parts: Particles;
  grass: Grass | null = null;
  school: School | null = null;
  private medium: Medium | null = null;
  private textures: WebGLTexture[] = [];
  private fishTex: WebGLTexture[] = [];
  private bladeTex: WebGLTexture | null = null;
  private foot: Float32Array = new Float32Array(1);
  private prevFoot: Float32Array = new Float32Array(1);
  private dh: Float32Array = new Float32Array(1);
  private prevSub: number[] = [];
  private pointer: Pointer | null = null;
  private time = 0;
  private bubbleT = 0;
  private rainAcc = 0;
  private vb = new Float32Array(20000);
  private ib = new Uint16Array(40000);
  /** Splash and impact energy since the last read (for sound). */
  splash = 0;
  railY = 0;
  /** The camera the 3D digits are seen through: (x, y, -F), and their half thickness and bevel. */
  private eye: [number, number, number] = [0, 0, -1000];
  private hz = 20;
  private bevel = 6;
  private obs: Obstacle[] = [];
  private lgx = 0;
  private fluidAcc = 0;
  private splatBuf = new Float32Array(0);
  private splatN = 0;
  private lgy = 0;
  private readonly surfCols = 160;
  private readonly surfPacked = new Float32Array(160 * 4);
  private readonly surfRaw = new Float32Array(160);

  constructor(
    readonly theme: Theme,
    private readonly r: Renderer,
    readonly W: number,
    readonly H: number,
    readonly tank: Rect,
    private readonly opt: WorldOptions,
  ) {
    const { x0, y0, x1, y1 } = tank;
    const w = x1 - x0;
    const h = y1 - y0;
    this.railY = y0 + Math.min(64, h * 0.13);
    this.bodies = new Bodies(x0, x1, 4, y1);
    this.parts = new Particles(opt.small ? 700 : 1400);

    const bs = opt.backdropScale;
    const { c, ctx } = makeCanvas(W * bs, H * bs);
    ctx.scale(bs, bs);
    paintInterior(theme.id, ctx, tank, this.railY);
    r.setBackdrop(c);
    r.pageBg = theme.look.pageBg;

    if (theme.medium === 'water') {
      const wt = (this.water = new Fluid(tank, 2, theme.fill, opt.small ? 2600 : 5400));
      this.medium = {
        surfaceAt: (x) => wt.surfaceAt(x),
        // a body is carried by the current around it (a ring just outside it)
        flow: (x, d, out, radius) => wt.flowAround(x, wt.surfaceAt(x) + d, radius * 2.2, out, radius * 1.1),
        density: 1,
        lift: 1,
        // a floating body settles in two or three bobs (wave radiation + viscosity)
        drag: 7,
        angDrag: 6,
        stick: 0,
      };
    } else if (theme.medium === 'sand') {
      const sd = (this.sand = new Sand(x0, w, y1, y0, theme.fill));
      this.medium = {
        surfaceAt: (x) => sd.surfaceAt(x),
        flow: (x, _d, out) => {
          out[0] = sd.flowAt(x);
          out[1] = 0;
        },
        // Bulk density of sand (1.6) always pushes up; static friction holds buried
        // things in place. Shaken sand also segregates: grains fall into the gaps
        // under a big object, so it ratchets upward (the Brazil-nut effect). That
        // shows up as extra upward pressure while the sand is fluid.
        get density() {
          return 1.6 + 1.5 * sd.fluid;
        },
        lift: 1,
        get drag() {
          return 3 + 22 * (1 - sd.fluid);
        },
        get angDrag() {
          return 4 + 30 * (1 - sd.fluid);
        },
        get stick() {
          return 2.6 * (1 - sd.fluid);
        },
      };
    }

    if (theme.medium === 'cloth') this.buildRail();
    else this.buildDigits();
    this.water?.carve(
      this.bodies.list.map((b) => ({ x: b.x, y: b.y, vx: 0, vy: 0, w: 0, a: b.a, circles: b.g.circles, radius: b.g.radius, jx: 0, jy: 0, jw: 0 })),
    );

    if (theme.id === 'sea' && this.water) {
      const bed = y1 - h * 0.08;
      this.bodies.floor = y1 - h * 0.05;
      this.grass = new Grass(x0, x1, bed, h * 0.5, Math.round(w / (opt.small ? 70 : 55)), 3);
      this.school = new School(x0, x1, bed - 10, opt.small ? 3 : 5, clamp(h * 0.13, 28, 58));
      this.bladeTex = this.own(r.texture(bladeCanvas(), false));
      for (let s = 0; s < 3; s++) this.fishTex.push(this.own(r.texture(fishCanvas(s))));
    }

    this.eye = [W / 2, y0 - h * 0.6, -1.5 * Math.max(W, 700)];
    const cols = this.sand ? this.sand.M : 1;
    this.foot = new Float32Array(cols);
    this.prevFoot = new Float32Array(cols);
    this.dh = new Float32Array(cols);
    this.footprint(this.prevFoot);
    this.prevSub = this.bodies.list.map((b) => b.sub);
  }

  private own(t: WebGLTexture): WebGLTexture {
    this.textures.push(t);
    return t;
  }

  private buildDigits(): void {
    const { x0, x1, y0, y1 } = this.tank;
    const w = x1 - x0;
    const h = y1 - y0;
    const dh = clamp(Math.min(h * 0.5, w * 0.17), 56, 210);
    // thick, chunky digits with rounded edges
    this.hz = dh * 0.17;
    this.bevel = this.hz * 0.4;
    const g4 = makeGlyph('4', dh, 0.9);
    const g0 = makeGlyph('0', dh, 0.9);
    const gap = dh * 1.25;
    const cx = (x0 + x1) / 2;
    const d = this.theme.digits;
    const specs = [
      { g: g4, x: cx - gap, a: -0.05 },
      { g: g0, x: cx, a: 0.28 },
      { g: g4, x: cx + gap, a: 0.06 },
    ];
    specs.forEach((s, i) => {
      let y: number;
      const bottom = maxY(s.g.edge);
      if (this.water) {
        y = d.density[i] > 1 ? y1 - h * 0.05 - bottom - 1 : this.water.restY - waterline(s.g.pts, d.density[i]);
      } else if (this.sand) {
        y = this.sand.surfaceAt(s.x) + dh * 0.24;
      } else {
        y = y1 - bottom - 1;
      }
      const b = this.bodies.add(new Body(s.g, s.x, y, d.density[i], s.x, d.mat, d.colors[i]));
      b.a = s.a;
    });
  }

  private buildRail(): void {
    const { x0, x1, y0, y1 } = this.tank;
    const w = x1 - x0;
    const h = y1 - y0;
    const rail = (this.rail = new Rail(this.railY, x0, x1, y1 - 4));
    const room = y1 - (this.railY + 34) - 12;
    const dh = clamp(Math.min(h * 0.42, w * 0.17, room * 0.9), 56, 170);
    const d = this.theme.digits;
    type Spec = { canvas: HTMLCanvasElement; w: number; h: number; mode: 'shoulders' | 'clips'; bar: number; heavy: number };
    const specs: Spec[] = [];
    const felt = (ch: string, i: number): Spec => {
      const g = makeGlyph(ch, dh, 0);
      return { canvas: feltCanvas(g, d.colors[i]), w: g.w, h: g.h, mode: 'clips', bar: g.w * 0.26, heavy: 0.8 };
    };
    const wide = w > 620;
    if (wide) {
      const tw = dh * 1.2;
      const th = Math.min(room, dh * 1.3);
      specs.push({ canvas: garmentCanvas('tee', tw, th, '#f4f1ea', '#22345a', 2), w: tw, h: th, mode: 'shoulders', bar: tw * 0.34, heavy: 1 });
    }
    specs.push(felt('4', 0), felt('0', 1), felt('4', 2));
    if (wide) {
      const tw = dh * 1.0;
      const th = Math.min(room * 0.92, dh * 1.45);
      specs.push({ canvas: garmentCanvas('dress', tw, th, '#7b2f3a', '#f3c9a8', 2), w: tw, h: th, mode: 'shoulders', bar: tw * 0.2, heavy: 1 });
    }
    // lay them out along the rail, slots proportional to their widths
    const usable = w - 90;
    const widths = specs.map((s) => (s.mode === 'clips' ? s.w * 0.62 : s.w * 0.9));
    const total = widths.reduce((a, b) => a + b, 0);
    const gapX = Math.max(8, (usable - total) / (specs.length + 1));
    let x = x0 + 45 + gapX;
    specs.forEach((s, i) => {
      const hookX = x + widths[i] / 2;
      const it = rail.addItem(s.canvas, s.w, s.h, hookX, s.mode, s.bar, s.heavy);
      it.tex = this.own(this.r.texture(s.canvas));
      x += widths[i] + gapX;
    });
  }

  /** Submerged area of all bodies per medium column, each sample spread over its own width. */
  private footprint(out: Float32Array): void {
    out.fill(0);
    const med = this.medium;
    if (!med || !this.sand) return;
    const n = out.length;
    const dx = this.sand.dx;
    const base = this.tank.x0 + dx * 0.5;
    const rest: number | null = null;
    for (const b of this.bodies.list) {
      const g = b.g;
      const c = Math.cos(b.a);
      const s = Math.sin(b.a);
      const half = g.spacing * 0.5;
      const reach = Math.max(dx, g.spacing);
      for (let i = 0; i < g.pts.length; i += 3) {
        const px = b.x + c * g.pts[i] - s * g.pts[i + 1];
        const py = b.y + s * g.pts[i] + c * g.pts[i + 1];
        // Water: measured against the resting level, not the live surface. The live
        // surface already contains this body's own bump, and feeding that back makes
        // the body and the waves pump each other. Against the rest level, waves come
        // only from the body's motion (passive), while buoyancy still uses the live
        // surface, so it rides the waves.
        const d = py - (rest ?? med.surfaceAt(px));
        if (d <= -half) continue;
        const A = g.pts[i + 2] * Math.min(1, (d + half) / g.spacing);
        // tent kernel: the area lands smoothly on the columns under the sample
        const f = (px - base) / dx;
        const r = reach / dx;
        const j0 = Math.max(0, Math.ceil(f - r));
        const j1 = Math.min(n - 1, Math.floor(f + r));
        let wsum = 0;
        for (let j = j0; j <= j1; j++) wsum += 1 - Math.abs(j - f) / r;
        if (wsum <= 0) continue;
        for (let j = j0; j <= j1; j++) out[j] += (A * (1 - Math.abs(j - f) / r)) / wsum;
      }
    }
  }

  /** Bodies displace the medium: water rises and makes waves, sand is pushed into rims. */
  private couple(): void {
    if (!this.bodies.list.length) return;
    const { foot, prevFoot, dh } = this;
    this.footprint(foot);
    const dx = this.sand!.dx;
    for (let j = 0; j < foot.length; j++) dh[j] = (foot[j] - prevFoot[j]) / dx;
    if (this.sand) {
      const n = foot.length;
      const out = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        if (!dh[j]) continue;
        let l = j;
        while (l > 0 && foot[l] > 0) l--;
        let r = j;
        while (r < n - 1 && foot[r] > 0) r++;
        out[l] += dh[j] * 0.5;
        out[r] += dh[j] * 0.5;
      }
      this.sand.addHeight(out);
    }
    prevFoot.set(foot);
  }

  /** One fixed physics step. (gx, gy): gravity felt inside the window. */
  step(dt: number, gx: number, gy: number, shake: number): void {
    if (this.water) {
      const wt = this.water;
      // the water sleeps when still; a jolt, a finger or a moving body wakes it
      if (Math.abs(gx - this.lgx) + Math.abs(gy - this.lgy) > 150 || this.pointer) wt.wake();
      this.lgx = gx;
      this.lgy = gy;
      const obs = this.obs;
      obs.length = 0;
      for (const b of this.bodies.list) {
        // only a thrown or dropped digit wakes the water, not a gentle bob
        if (Math.abs(b.vx) + Math.abs(b.vy) > 160 || Math.abs(b.w) > 1.5 || b.held) wt.wake();
        obs.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, w: b.w, a: b.a, circles: b.g.circles, radius: b.g.radius, jx: 0, jy: 0, jw: 0 });
      }
      // the water steps at 60 Hz (bodies, sand and cloth at 120)
      this.fluidAcc += dt;
      if (this.fluidAcc >= 1 / 60 - 1e-6) {
        const fdt = Math.min(this.fluidAcc, 1 / 30);
        this.fluidAcc = 0;
        if (!wt.asleep) {
          wt.setSolids(obs);
          wt.simulate(fdt, gx, gy, obs);
          wt.surface();
          // two-way: the water's push back on each body
          this.bodies.list.forEach((b, i) => {
            const o = obs[i];
            if (b.held) return;
            b.vx += o.jx * b.invM;
            b.vy += o.jy * b.invM;
            b.w += o.jw * b.invI;
          });
        }
      }
    }
    this.sand?.step(dt, gx, gy, shake);
    if (this.bodies.list.length) this.bodies.step(dt, gx, gy, this.medium);
    this.rail?.step(dt, gx, gy);
  }

  /** Once per rendered frame: surfaces, coupling, spray, life, particles. */
  frame(dt: number, gx: number, gy: number, shake: number): void {
    this.time += dt;
    const { x0, x1 } = this.tank;
    const w = x1 - x0;
    if (this.water) {
      this.packSurface();
      this.spray();
    } else if (this.sand) {
      this.couple();
      this.sand.rebuild();
      this.sandFx(dt, gx);
    }
    if (this.grass && this.water) this.grass.step(dt, gx, gy, this.water);
    if (this.school && this.water) {
      const avoid = this.bodies.list.map((b) => ({ x: b.x, y: b.y, r: b.g.radius * 0.8 }));
      const p = this.pointer;
      this.school.update(dt, this.water, avoid, p && p.mode === 'stir' ? p : null, shake);
    }
    if (this.theme.id === 'sea' && !this.opt.reduced) {
      this.bubbleT -= dt;
      if (this.bubbleT <= 0) {
        this.bubbleT = 0.08 + rnd() * 0.3;
        this.parts.add(Kind.Bubble, x0 + w * 0.86 + rnd() * 6, this.bodies.floor - 4, 0, 0, 1.6 + rnd() * 3.4, 20);
      }
    }
    if (this.theme.id === 'town') {
      this.rainAcc += dt * (this.opt.reduced ? 40 : this.opt.small ? 90 : 150) * (w / 900);
      while (this.rainAcc >= 1) {
        this.rainAcc -= 1;
        this.parts.add(Kind.Rain, x0 + rnd() * w, this.tank.y0 - 10 - rnd() * 60, 40 + gx * 0.05, 1100 + rnd() * 350, 0.9, 2);
      }
    }
    this.updateParticles(dt, gx, gy);
  }

  /** Splash sounds from the water, and air dragged under by a body that plunges in. */
  private spray(): void {
    const wt = this.water!;
    this.splash += wt.impacts;
    wt.impacts = 0;
    this.bodies.list.forEach((b, i) => {
      const dSub = b.sub - this.prevSub[i];
      this.prevSub[i] = b.sub;
      if (dSub > 0.03 && b.vy > 260) {
        const n = Math.min(this.opt.small ? 8 : 16, b.vy / 60) | 0;
        for (let k = 0; k < n; k++) {
          const x = b.x + (rnd() - 0.5) * b.g.w * 0.6;
          this.parts.add(Kind.Bubble, x, wt.surfaceAt(x) + 10 + rnd() * 50, 0, 0, 1.5 + rnd() * 3, 6);
        }
        this.splash += b.vy / 1500;
      }
    });
  }

  /**
   * Particles to draw as water, plus fake ones filling the underwater part of
   * each digit: the digits push the real particles away, and without these the
   * gap would show as an outline of air around them.
   */
  private splatData(): Float32Array {
    const wt = this.water!;
    const n = wt.pack();
    let extra = 0;
    for (const b of this.bodies.list) extra += (b.g.pts.length / 3) * 4;
    if (this.splatBuf.length < (n + extra) * 4) this.splatBuf = new Float32Array((n + extra) * 4 * 1.25);
    const buf = this.splatBuf;
    buf.set(wt.gpu.subarray(0, n * 4));
    // each fake point stands for its own area, in units of one particle's (hexagonal, spacing 2r)
    const perParticle = 0.866 * (2 * wt.r) ** 2;
    let k = n;
    for (const b of this.bodies.list) {
      const c = Math.cos(b.a);
      const s = Math.sin(b.a);
      const P = b.g.pts;
      for (let i = 0; i < P.length; i += 3) {
        const x = b.x + c * P[i] - s * P[i + 1];
        const y = b.y + s * P[i] + c * P[i + 1];
        if (y < wt.surfaceAt(x) + 3) continue;
        // four sub-points per sample, so the filled region is as smooth as the water
        const q = b.g.spacing * 0.25;
        const wq = P[i + 2] / perParticle / 4;
        for (const [ox, oy] of SUB) {
          buf[k * 4] = x + (c * ox - s * oy) * q;
          buf[k * 4 + 1] = y + (s * ox + c * oy) * q;
          buf[k * 4 + 2] = 0;
          buf[k * 4 + 3] = wq;
          k++;
        }
      }
    }
    this.splatN = k;
    return buf;
  }

  /** The water's surface per render column (for light that fades with depth, and caustics). */
  private packSurface(): void {
    const wt = this.water!;
    const { x0, x1 } = this.tank;
    const C = this.surfCols;
    const p = this.surfPacked;
    const dx = (x1 - x0) / (C - 1);
    const raw = this.surfRaw;
    for (let i = 0; i < C; i++) raw[i] = wt.surfaceAt(x0 + i * dx);
    for (let i = 0; i < C; i++) {
      let sum = 0;
      let cnt = 0;
      for (let q = -3; q <= 3; q++) {
        const j = i + q;
        if (j < 0 || j >= C) continue;
        sum += raw[j];
        cnt++;
      }
      p[i * 4] = sum / cnt;
    }
    for (let i = 0; i < C; i++) {
      const a = p[Math.max(0, i - 1) * 4];
      const b = p[i * 4];
      const c = p[Math.min(C - 1, i + 1) * 4];
      p[i * 4 + 1] = (c - a) / (2 * dx);
      p[i * 4 + 2] = (a - 2 * b + c) / (dx * dx);
      p[i * 4 + 3] = 0;
    }
  }

  private sandFx(dt: number, gx: number): void {
    const sd = this.sand!;
    const { x0, x1 } = this.tank;
    const f = sd.fluid;
    if (f > 0.25) {
      const n = Math.floor(f * dt * (this.opt.small ? 70 : 130) + rnd());
      for (let k = 0; k < n; k++) {
        const x = x0 + 6 + rnd() * (x1 - x0 - 12);
        if (!sd.take(x, 1.2)) continue;
        this.parts.add(Kind.Grain, x, sd.surfaceAt(x) - 1, sd.flowAt(x) * 0.8 + gx * 0.03 + (rnd() - 0.5) * 100, -(80 + rnd() * 300 * f), 1 + rnd() * 0.9, 3);
      }
      if (rnd() < dt * f * 10) {
        const x = x0 + rnd() * (x1 - x0);
        this.parts.add(Kind.Dust, x, sd.surfaceAt(x) - 4, gx * 0.02 + (rnd() - 0.5) * 40, -20 - rnd() * 30, 8 + rnd() * 12, 1.5 + rnd());
      }
      this.splash += f * dt * 0.6;
    }
  }

  private updateParticles(dt: number, gx: number, gy: number): void {
    const P = this.parts;
    const wt = this.water;
    const sd = this.sand;
    const { x0, x1, y0 } = this.tank;
    const drag = Math.exp(-0.6 * dt);
    for (let i = P.n - 1; i >= 0; i--) {
      P.age[i] += dt;
      if (P.age[i] > P.life[i]) {
        P.kill(i);
        continue;
      }
      let x = P.x[i];
      let y = P.y[i];
      let vx = P.vx[i];
      let vy = P.vy[i];
      const k = P.kind[i];
      const size = P.size[i];
      if (k === Kind.Drop || k === Kind.Grain) {
        vx = (vx + gx * dt) * drag;
        vy = (vy + gy * dt) * drag;
        x += vx * dt;
        y += vy * dt;
        if (y > y0 - 600) {
          if (x < x0 + 2) {
            x = x0 + 2;
            vx = Math.abs(vx) * 0.3;
          } else if (x > x1 - 2) {
            x = x1 - 2;
            vx = -Math.abs(vx) * 0.3;
          }
        }
        if (k === Kind.Drop) {
          if (wt && vy > 0 && y >= wt.surfaceAt(x)) {
            if (size > 1.2) this.parts.add(Kind.Ring, x, wt.surfaceAt(x), 0, 0, 2, 0.7);
            P.kill(i);
            continue;
          }
          if (wt && P.seed[i] < 0.22 && vy > 0 && y > y0 + 4 && y < wt.surfaceAt(x) - 14) {
            P.kind[i] = Kind.Bead;
            vx = 0;
            vy = 0;
            P.size[i] = size * 1.1;
            P.life[i] = P.age[i] + 4 + P.seed[i] * 40;
          }
        } else if (sd && vy > 0 && y >= sd.surfaceAt(x)) {
          sd.deposit(x, 1.2);
          P.kill(i);
          continue;
        }
        if (y > this.H + 20) {
          P.kill(i);
          continue;
        }
      } else if (k === Kind.Bead) {
        // beads on the glass stick, then slip, then stick again
        if (rnd() < dt * (0.5 + size * 0.25)) vy = 25 + size * 22;
        else vy *= Math.exp(-6 * dt);
        y += vy * dt;
        if (wt && y >= wt.surfaceAt(x) - 2) {
          P.kill(i);
          continue;
        }
      } else if (k === Kind.Bubble) {
        const sy = wt ? wt.surfaceAt(x) : -1e9;
        vy = -(70 + size * 18);
        vx = Math.sin(P.age[i] * 7 + P.seed[i] * 30) * 16 - gx * 0.004;
        x = clamp(x + vx * dt, x0 + 3, x1 - 3);
        y += vy * dt;
        if (y <= sy + size) {
          P.kill(i);
          continue;
        }
      } else if (k === Kind.Rain) {
        x += vx * dt;
        y += vy * dt;
        if (wt && x > x0 && x < x1 && y >= wt.surfaceAt(x)) {
          this.parts.add(Kind.Ring, x, wt.surfaceAt(x), 0, 0, 1.5, 0.6 + rnd() * 0.3);
          if (rnd() < 0.18) this.parts.add(Kind.Drop, x, wt.surfaceAt(x) - 1, (rnd() - 0.5) * 60, -(120 + rnd() * 160), 1 + rnd() * 0.6, 1);
          P.kill(i);
          continue;
        }
        if (y > this.H) {
          P.kill(i);
          continue;
        }
      } else if (k === Kind.Ring) {
        P.size[i] = size + dt * 30;
        if (wt) y = wt.surfaceAt(x);
      } else {
        vx += (gx * 0.02 + 25 - vx) * dt * 0.8;
        vy -= 10 * dt;
        x += vx * dt;
        y += vy * dt;
      }
      P.x[i] = x;
      P.y[i] = y;
      P.vx[i] = vx;
      P.vy[i] = vy;
    }
  }

  /** How much is still moving (0 = at rest). */
  energy(): number {
    // 1 ≈ "visibly moving": below that the loop drops to the scene's idle rate or sleeps
    let e = 0;
    if (this.water && !this.water.asleep) e = Math.max(e, this.water.motion / 30);
    if (this.sand) e = Math.max(e, this.sand.activity / 30 + this.sand.fluid * 5);
    if (this.rail) e = Math.max(e, this.rail.activity / 25);
    for (const b of this.bodies.list) e = Math.max(e, (Math.abs(b.vx) + Math.abs(b.vy)) / 60 + Math.abs(b.w) * 1.5);
    const P = this.parts;
    for (let i = 0; i < P.n; i++) {
      const k = P.kind[i];
      if (k === Kind.Drop || k === Kind.Grain || k === Kind.Bead) {
        e = Math.max(e, 1);
        break;
      }
    }
    if (this.pointer) e = Math.max(e, 1);
    return e;
  }

  // ---- input (stage coordinates) ----

  pointerDown(x: number, y: number): boolean {
    const L = this.bodies.list;
    for (let i = L.length - 1; i >= 0; i--) {
      const b = L[i];
      const dx = x - b.x;
      const dy = y - b.y;
      const c = Math.cos(b.a);
      const s = Math.sin(b.a);
      const lx = c * dx + s * dy;
      const ly = -s * dx + c * dy;
      // forgiving: the stroke, a margin round it, or the middle (the hole of the 0)
      if (glyphDistance(b.g, lx, ly) > -10 || Math.hypot(dx, dy) < b.g.radius * 0.4) {
        b.held = { lx, ly, tx: x, ty: y };
        this.pointer = { mode: 'body', b, x, y };
        return true;
      }
    }
    if (this.rail && this.rail.grab(x, y)) {
      this.pointer = { mode: 'cloth', x, y };
      return true;
    }
    const { x0, x1, y0, y1 } = this.tank;
    if (x > x0 && x < x1 && y > y0 && y < y1) {
      if (this.water) {
        this.pointer = { mode: 'stir', x, y };
        const sy = this.water.surfaceAt(x);
        if (Math.abs(y - sy) < 40) this.water.stir(x, sy, 30, 0, 700);
        return true;
      }
      if (this.sand) {
        this.pointer = { mode: 'dig', x, y };
        return true;
      }
    }
    return false;
  }

  pointerMove(x: number, y: number, dt: number): void {
    const p = this.pointer;
    if (!p) return;
    const vx = (x - p.x) / Math.max(dt, 1 / 240);
    const vy = (y - p.y) / Math.max(dt, 1 / 240);
    if (p.mode === 'body') {
      p.b.held!.tx = x;
      p.b.held!.ty = y;
    } else if (p.mode === 'cloth') {
      this.rail!.drag(x, y);
    } else if (p.mode === 'stir' && this.water) {
      const sy = this.water.surfaceAt(x);
      if (y > sy - 6) {
        this.water.stir(x, y, 34, clamp(vx, -2500, 2500) * 0.8, clamp(vy, -2500, 2500) * 0.8);
        const sp = Math.hypot(vx, vy);
        if (y - sy > 12 && sp > 500 && rnd() < 0.5) this.parts.add(Kind.Bubble, x, y, 0, 0, 1.4 + rnd() * 2.5, 4);
        if (y - sy < 24 && sp > 700) {
          this.parts.add(Kind.Drop, x, sy - 2, vx * 0.4, -(sp * 0.3 + rnd() * 150), 1.4 + rnd() * 2.2, 3);
          this.splash += 0.02;
        }
      }
    } else if (p.mode === 'dig' && this.sand) {
      const moved = this.sand.plough(x, y, vx, 22);
      if (moved > 0.5) {
        for (let k = 0; k < Math.min(6, moved); k++) {
          this.parts.add(Kind.Grain, x, this.sand.surfaceAt(x) - 2, vx * 0.3 + (rnd() - 0.5) * 80, -(60 + rnd() * 160), 1 + rnd() * 0.8, 2);
        }
        this.splash += 0.01 * moved;
      }
    }
    p.x = x;
    p.y = y;
  }

  pointerUp(): void {
    const p = this.pointer;
    if (!p) return;
    if (p.mode === 'body') p.b.held = null;
    if (p.mode === 'cloth') this.rail!.release();
    this.pointer = null;
  }

  get grabbing(): boolean {
    return !!this.pointer && (this.pointer.mode === 'body' || this.pointer.mode === 'cloth');
  }

  // ---- drawing ----

  draw(time: number): void {
    const r = this.r;
    r.beginScene();
    const v: number[] = [];
    const t: number[] = [];
    if (this.grass && this.bladeTex) {
      this.grass.build(false, v, t);
      this.flush(this.bladeTex, v, t, [0.42, 0.78, 0.5, 1]);
    }
    if (this.school) {
      for (const f of this.school.fish) {
        this.school.build(f, v, t);
        this.flush(this.fishTex[f.species], v, t, [1, 1, 1, 1]);
      }
    }
    for (const b of this.bodies.list) r.digit3d(b.g, b.x, b.y, b.a, b.material, b.color, this.eye, this.hz, this.bevel, time);
    if (this.grass && this.bladeTex) {
      this.grass.build(true, v, t);
      this.flush(this.bladeTex, v, t, [0.38, 0.74, 0.46, 1]);
    }
    if (this.rail) this.drawRail();

    const look = this.theme.look;
    if (this.water) {
      r.splat(this.splatData(), this.splatN, this.water.r);
      r.composite(look, this.surfPacked, this.surfCols, this.tank, time);
    }
    else if (this.sand) r.composite(look, this.sand.packed, this.sand.R, this.tank, time);
    else r.composite(look, null, 1, this.tank, time);
    r.particles(this.parts.gpu, this.parts.pack(), look);
  }

  private flush(tex: WebGLTexture, v: number[], t: number[], tint: [number, number, number, number]): void {
    if (v.length > this.vb.length) this.vb = new Float32Array(v.length * 2);
    if (t.length > this.ib.length) this.ib = new Uint16Array(t.length * 2);
    this.vb.set(v);
    this.ib.set(t);
    this.r.mesh(tex, this.vb.subarray(0, v.length), this.ib, t.length, tint);
    v.length = 0;
    t.length = 0;
  }

  private drawRail(): void {
    const rail = this.rail!;
    const r = this.r;
    for (const it of rail.items) {
      rail.buildVerts(it);
      if (it.tex) r.mesh(it.tex, it.verts, it.tris, it.tris.length, [1, 1, 1, 1], 0.16, [7, 10]);
    }
    const v: number[] = [];
    const t: number[] = [];
    const { px, py } = rail;
    for (const it of rail.items) {
      const hx = px[it.hook];
      const hy = py[it.hook];
      line(v, t, [hx + 7, hy - 1, hx + 8, hy - 8, hx + 3, hy - 13, hx - 3, hy - 11, hx - 4, hy - 4, hx, hy + 3], 2.4);
      line(v, t, [hx, hy + 3, px[it.sl], py[it.sl], px[it.sr], py[it.sr], hx, hy + 3], 3.2);
      if (it.clips) {
        // one clip per group of pinned points: a short jaw from the bar down onto the felt
        for (let k = 1; k < it.pins.length; k += 3) {
          const p = it.pins[k];
          line(v, t, [px[p], py[p] - 9, px[p], py[p] + 5], 7);
        }
      }
    }
    this.flush(r.white, v, t, [0.36, 0.33, 0.31, 1]);
    for (const it of rail.items) if (it.tex) r.mesh(it.tex, it.verts, it.tris, it.tris.length);
  }

  dispose(): void {
    for (const t of this.textures) this.r.deleteTexture(t);
    this.textures.length = 0;
    this.r.forgetGlyphs();
  }
}

/** The local y (COM frame) where a body of this density floats with the surface: area below it = density × area. */
function waterline(pts: Float32Array, density: number): number {
  const order: number[] = [];
  let area = 0;
  for (let i = 0; i < pts.length; i += 3) {
    order.push(i);
    area += pts[i + 2];
  }
  order.sort((a, b) => pts[b + 1] - pts[a + 1]);
  let acc = 0;
  for (const i of order) {
    acc += pts[i + 2];
    if (acc >= density * area) return pts[i + 1];
  }
  return pts[order[order.length - 1] + 1];
}

function maxY(edge: Float32Array): number {
  let m = 0;
  for (let i = 1; i < edge.length; i += 2) m = Math.max(m, edge[i]);
  return m;
}

/** A polyline as quads (x, y, u, v, light) into v / t. */
function line(v: number[], t: number[], pts: number[], width: number): void {
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i];
    const ay = pts[i + 1];
    const bx = pts[i + 2];
    const by = pts[i + 3];
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const nx = (-(by - ay) / l) * width * 0.5;
    const ny = ((bx - ax) / l) * width * 0.5;
    const b = v.length / 5;
    v.push(ax - nx, ay - ny, 0.5, 0.5, 1, ax + nx, ay + ny, 0.5, 0.5, 1.25, bx - nx, by - ny, 0.5, 0.5, 1, bx + nx, by + ny, 0.5, 0.5, 1.25);
    t.push(b, b + 1, b + 3, b, b + 3, b + 2);
  }
}

