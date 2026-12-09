import { clamp, type Rect } from '../core/math';

const FLUID = 0;
const AIR = 1;
const SOLID = 2;

/** A rigid body as the fluid sees it: circles, moving with the body. */
export interface Obstacle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  a: number;
  circles: Float32Array;
  radius: number;
  /** Impulse the water gave the body this step (filled in by the fluid): linear and angular. */
  jx: number;
  jy: number;
  jw: number;
}

/**
 * Water as particles on a grid: FLIP/PIC (fluid-implicit-particle), the method used
 * for film and game water. The particles carry the water, so it can climb a wall,
 * overturn, break into sheets and drops, and fall back. The grid makes it
 * incompressible (a Gauss–Seidel pressure solve with drift compensation, so the
 * volume stays put). Bodies are moving solid cells that push the water; walls are
 * the tank. When everything is still the simulation sleeps and costs nothing.
 *
 * Axes are the stage's: x right, y down, px. Gravity is whatever the window feels.
 */
export class Fluid {
  readonly h: number;
  private readonly inv: number;
  readonly nx: number;
  readonly ny: number;
  readonly gx0: number;
  readonly gy0: number;
  private readonly u: Float32Array;
  private readonly v: Float32Array;
  private readonly du: Float32Array;
  private readonly dv: Float32Array;
  private readonly pu: Float32Array;
  private readonly pv: Float32Array;
  private readonly s: Float32Array;
  private readonly cell: Int32Array;
  private readonly dens: Float32Array;
  private restDensity = 0;

  readonly r: number;
  n = 0;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly foam: Float32Array;

  private readonly pInv: number;
  private readonly pnx: number;
  private readonly pny: number;
  private readonly count: Int32Array;
  private readonly first: Int32Array;
  private readonly ids: Int32Array;

  /** Per grid column: water surface (stage y), bodies' columns filled from their neighbours. */
  readonly colSurf: Float32Array;
  private readonly blocked: Uint8Array;
  readonly restY: number;

  /** Largest particle speed in the last step (px/s). */
  activity = 0;
  /** Mean particle speed in the last step (px/s). */
  meanSpeed = 0;
  /** Splash energy since last read (wall and body impacts). */
  impacts = 0;
  asleep = false;
  private calm = 0;
  /** How fast the surface is moving (RMS over the columns, px/s). */
  motion = 0;
  private snapT = 0;
  private quiet = 0;
  private snapX: Float32Array = new Float32Array(0);
  /** Instance data for the GPU: x, y, foam, weight (1 per particle). */
  readonly gpu: Float32Array;

  constructor(
    readonly tank: Rect,
    top: number,
    fill: number,
    target: number,
  ) {
    const L = tank.x1 - tank.x0;
    const depth = (tank.y1 - tank.y0) * fill;
    this.restY = tank.y1 - depth;
    // ~3.2 particles per filled cell on a hexagonal packing (r = 0.3 h)
    this.h = Math.sqrt((L * depth * 3.2) / target);
    const h = this.h;
    this.inv = 1 / h;
    this.nx = Math.ceil(L / h) + 2;
    this.ny = Math.ceil((tank.y1 - top) / h) + 2;
    this.gx0 = tank.x0 - h;
    this.gy0 = tank.y1 - (this.ny - 1) * h; // the solid floor row starts at the tank floor
    const nc = this.nx * this.ny;
    this.u = new Float32Array(nc);
    this.v = new Float32Array(nc);
    this.du = new Float32Array(nc);
    this.dv = new Float32Array(nc);
    this.pu = new Float32Array(nc);
    this.pv = new Float32Array(nc);
    this.s = new Float32Array(nc);
    this.cell = new Int32Array(nc);
    this.dens = new Float32Array(nc);
    this.colSurf = new Float32Array(this.nx);
    this.blocked = new Uint8Array(this.nx);

    this.r = 0.3 * h;
    const r = this.r;
    const dx = 2 * r;
    const dy = Math.sqrt(3) * r;
    const cols = Math.floor((L - 2 * r) / dx);
    const rows = Math.floor((depth - 2 * r) / dy);
    const cap = Math.ceil(cols * rows * 1.02) + 16;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.foam = new Float32Array(cap);
    this.gpu = new Float32Array(cap * 4);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const k = this.n++;
        this.px[k] = tank.x0 + r + dx * i + (j % 2 ? r : 0);
        this.py[k] = tank.y1 - r - dy * j;
      }
    }

    this.pInv = 1 / (2.2 * r);
    this.pnx = Math.floor(L * this.pInv) + 1;
    this.pny = Math.floor(this.ny * h * this.pInv) + 1;
    this.count = new Int32Array(this.pnx * this.pny);
    this.first = new Int32Array(this.pnx * this.pny + 1);
    this.ids = new Int32Array(cap);

    this.setSolids([]);
    this.surface();
  }

  /** Removes particles that start inside the bodies (the bodies displace that water). */
  carve(obs: Obstacle[]): void {
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      let inside = false;
      for (const o of obs) {
        if (insideCircles(o, Math.cos(o.a), Math.sin(o.a), this.px[i], this.py[i], this.r * 1.5)) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      this.px[k] = this.px[i];
      this.py[k] = this.py[i];
      this.vx[k] = this.vx[i];
      this.vy[k] = this.vy[i];
      k++;
    }
    this.n = k;
  }

  wake(): void {
    this.quiet = 0;
    if (this.asleep) this.motion = 1e3;
    this.asleep = false;
    this.calm = 0;
  }

  /** Marks the tank walls and the bodies as solid cells, with the bodies' velocities. */
  setSolids(obs: Obstacle[]): void {
    const { nx, ny, s, u, v, h, gx0, gy0 } = this;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        s[i * ny + j] = i === 0 || i === nx - 1 || j === ny - 1 ? 0 : 1;
      }
    }
    this.blocked.fill(0);
    for (const o of obs) {
      const c = Math.cos(o.a);
      const sn = Math.sin(o.a);
      const i0 = clamp(Math.floor((o.x - o.radius - gx0) / h), 1, nx - 2);
      const i1 = clamp(Math.floor((o.x + o.radius - gx0) / h), 1, nx - 2);
      const j0 = clamp(Math.floor((o.y - o.radius - gy0) / h), 1, ny - 2);
      const j1 = clamp(Math.floor((o.y + o.radius - gy0) / h), 1, ny - 2);
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const cx = gx0 + (i + 0.5) * h;
          const cy = gy0 + (j + 0.5) * h;
          if (!insideCircles(o, c, sn, cx, cy, h * 0.3)) continue;
          const k = i * ny + j;
          s[k] = 0;
          const rx = cx - o.x;
          const ry = cy - o.y;
          const bvx = o.vx - o.w * ry;
          const bvy = o.vy + o.w * rx;
          u[k] = bvx;
          u[k + ny] = bvx;
          v[k] = bvy;
          v[k + 1] = bvy;
          this.blocked[i] = 1;
        }
      }
    }
  }

  simulate(dt: number, gx: number, gy: number, obs: Obstacle[]): void {
    if (this.asleep) return;
    this.integrate(dt, gx, gy);
    this.pushApart(1);
    this.collide(dt, obs, gx, gy);
    this.toGrid();
    this.updateDensity();
    this.solve(25, 1.9);
    // lively when moving; when calm lean on PIC, which damps the grid noise
    this.fromGrid(this.meanSpeed > 120 ? 0.92 : 0.6);
    // Sleep once the surface has stopped moving. Particles inside never quite rest
    // (FLIP jitters and slowly circulates), but that is invisible; the surface isn't.
    this.quiet += dt;
    this.snapT += dt;
    if (this.snapT >= 0.25) {
      this.surface();
      const S = this.colSurf;
      if (this.snapX.length !== S.length) {
        this.snapX = S.slice();
        this.motion = 1e3;
      } else {
        // compare the surface smoothed over 5 columns (single columns jump a whole cell)
        let sum = 0;
        let cnt = 0;
        for (let k = 3; k < S.length - 3; k++) {
          let d = 0;
          for (let q = -2; q <= 2; q++) d += S[k + q] - this.snapX[k + q];
          d /= 5;
          sum += d * d;
          cnt++;
        }
        this.snapX.set(S);
        this.motion = Math.sqrt(sum / Math.max(1, cnt)) / this.snapT;
      }
      this.snapT = 0;
      this.calm = this.motion < 6 ? this.calm + 0.25 : 0;
      // asleep when the surface is still, or when nothing has stirred it for 8 s
      if (this.calm >= 0.75 || (this.quiet > 8 && this.motion < 25)) this.asleep = true;
    }
  }

  private integrate(dt: number, gx: number, gy: number): void {
    const { px, py, vx, vy, foam, n } = this;
    // a little bulk damping; more once nothing has stirred the water for a few
    // seconds (friction at the glass), so a slosh dies out instead of ringing on
    const keep = Math.exp(-(this.quiet > 3 ? 0.9 : 0.22) * dt);
    const fdec = Math.exp(-dt / 0.9);
    let act = 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      // speed as the grid left it (before this step's gravity): ~0 for still water
      const sp0 = Math.hypot(vx[i], vy[i]);
      let x = (vx[i] + gx * dt) * keep;
      let y = (vy[i] + gy * dt) * keep;
      const sp = Math.hypot(x, y);
      if (sp > 3200) {
        x *= 3200 / sp;
        y *= 3200 / sp;
      }
      vx[i] = x;
      vy[i] = y;
      px[i] += x * dt;
      py[i] += y * dt;
      foam[i] *= fdec;
      if (sp0 > act) act = sp0;
      sum += sp0;
    }
    this.activity = act;
    this.meanSpeed = n ? sum / n : 0;
  }

  private pushApart(iters: number): void {
    const { px, py, n, pInv, pnx, pny, count, first, ids } = this;
    count.fill(0);
    const xo = this.tank.x0;
    const yo = this.gy0;
    const cellOf = (i: number) => {
      const xi = clamp(Math.floor((px[i] - xo) * pInv), 0, pnx - 1);
      const yi = clamp(Math.floor((py[i] - yo) * pInv), 0, pny - 1);
      return xi * pny + yi;
    };
    for (let i = 0; i < n; i++) count[cellOf(i)]++;
    let acc = 0;
    for (let c = 0; c < pnx * pny; c++) {
      acc += count[c];
      first[c] = acc;
    }
    first[pnx * pny] = acc;
    for (let i = 0; i < n; i++) ids[--first[cellOf(i)]] = i;

    const minD = 2 * this.r;
    const minD2 = minD * minD;
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < n; i++) {
        const x = px[i];
        const y = py[i];
        const pxi = Math.floor((x - xo) * pInv);
        const pyi = Math.floor((y - yo) * pInv);
        const x0 = Math.max(pxi - 1, 0);
        const y0 = Math.max(pyi - 1, 0);
        const x1 = Math.min(pxi + 1, pnx - 1);
        const y1 = Math.min(pyi + 1, pny - 1);
        for (let xi = x0; xi <= x1; xi++) {
          for (let yi = y0; yi <= y1; yi++) {
            const c = xi * pny + yi;
            for (let f = first[c], e = first[c + 1]; f < e; f++) {
              const j = ids[f];
              if (j === i) continue;
              let dx = px[j] - px[i];
              let dy = py[j] - py[i];
              const d2 = dx * dx + dy * dy;
              if (d2 > minD2 || d2 === 0) continue;
              const d = Math.sqrt(d2);
              const s = (0.5 * (minD - d)) / d;
              dx *= s;
              dy *= s;
              px[i] -= dx;
              py[i] -= dy;
              px[j] += dx;
              py[j] += dy;
            }
          }
        }
      }
    }
  }

  private collide(dt: number, obs: Obstacle[], gx: number, gy: number): void {
    const { px, py, vx, vy, foam, n, r, h } = this;
    const minX = this.gx0 + h + r;
    const maxX = this.gx0 + (this.nx - 1) * h - r;
    const maxY = this.gy0 + (this.ny - 1) * h - r;
    const minY = this.gy0 + h + r;
    let hit = 0;
    const cs = obs.map((o) => [Math.cos(o.a), Math.sin(o.a)]);
    // a particle's mass in the bodies' units (area × density 1)
    const mp = 0.866 * (2 * r) ** 2;
    for (const o of obs) o.jx = o.jy = o.jw = 0;
    for (let i = 0; i < n; i++) {
      let x = px[i];
      let y = py[i];
      if (x < minX) {
        if (vx[i] < -500) {
          hit += -vx[i];
          foam[i] = 1;
        }
        x = minX;
        vx[i] = 0;
      } else if (x > maxX) {
        if (vx[i] > 500) {
          hit += vx[i];
          foam[i] = 1;
        }
        x = maxX;
        vx[i] = 0;
      }
      if (y > maxY) {
        y = maxY;
        vy[i] = 0;
      } else if (y < minY) {
        y = minY;
        vy[i] = 0;
      }
      for (let k = 0; k < obs.length; k++) {
        const o = obs[k];
        const ox = x - o.x;
        const oy = y - o.y;
        if (ox * ox + oy * oy > (o.radius + r) ** 2) continue;
        const [c, s] = cs[k];
        const C = o.circles;
        for (let q = 0; q < C.length; q += 3) {
          const cx = o.x + c * C[q] - s * C[q + 1];
          const cy = o.y + s * C[q] + c * C[q + 1];
          const R = C[q + 2] + r;
          const dx = x - cx;
          const dy = y - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 >= R * R) continue;
          const d = Math.sqrt(d2) || 1e-3;
          const nxn = dx / d;
          const nyn = dy / d;
          x = cx + nxn * R;
          y = cy + nyn * R;
          // keep only the body's motion along the normal: water slides along it
          const bvx = o.vx - o.w * (y - o.y);
          const bvy = o.vy + o.w * (x - o.x);
          const rvn = (vx[i] - bvx) * nxn + (vy[i] - bvy) * nyn;
          if (rvn < 0) {
            vx[i] -= rvn * nxn;
            vy[i] -= rvn * nyn;
            // and the body gets the opposite push: what makes a bobbing body lose its
            // energy to the waves it makes, and lets the water shove things around.
            // Only the moving part: the water's weight is already in the buoyancy.
            // (ignoring FLIP's resting jitter, a few tens of px/s)
            const dyn = rvn + (gx * nxn + gy * nyn) * dt + 60;
            if (dyn < 0) {
              const jx = mp * dyn * nxn;
              const jy = mp * dyn * nyn;
              o.jx += jx;
              o.jy += jy;
              o.jw += (x - o.x) * jy - (y - o.y) * jx;
            }
            if (rvn < -600) {
              foam[i] = Math.max(foam[i], 0.8);
              hit += -rvn * 0.3;
            }
          }
        }
      }
      px[i] = x;
      py[i] = y;
    }
    this.impacts += (hit * dt) / 400;
  }

  private toGrid(): void {
    const { nx, ny, u, v, du, dv, pu, pv, s, cell, px, py, n, inv, gx0, gy0 } = this;
    pu.set(u);
    pv.set(v);
    du.fill(0);
    dv.fill(0);
    u.fill(0);
    v.fill(0);
    for (let k = 0; k < nx * ny; k++) cell[k] = s[k] === 0 ? SOLID : AIR;
    for (let i = 0; i < n; i++) {
      const xi = clamp(Math.floor((px[i] - gx0) * inv), 0, nx - 1);
      const yi = clamp(Math.floor((py[i] - gy0) * inv), 0, ny - 1);
      const k = xi * ny + yi;
      if (cell[k] === AIR) cell[k] = FLUID;
    }
    this.transfer(0, true, 0);
    this.transfer(1, true, 0);
    for (let k = 0; k < nx * ny; k++) {
      if (du[k] > 0) u[k] /= du[k];
      if (dv[k] > 0) v[k] /= dv[k];
    }
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const k = i * ny + j;
        const solid = cell[k] === SOLID;
        if (solid || (i > 0 && cell[k - ny] === SOLID)) u[k] = pu[k];
        if (solid || (j > 0 && cell[k - 1] === SOLID)) v[k] = pv[k];
      }
    }
  }

  private fromGrid(flip: number): void {
    this.transfer(0, false, flip);
    this.transfer(1, false, flip);
  }

  /** Particle ↔ grid transfer of one velocity component (0: u on vertical faces, 1: v). */
  private transfer(comp: 0 | 1, toGrid: boolean, flip: number): void {
    const { nx, ny, h, inv, gx0, gy0, px, py, n, cell } = this;
    const f = comp === 0 ? this.u : this.v;
    const pf = comp === 0 ? this.pu : this.pv;
    const d = comp === 0 ? this.du : this.dv;
    const vel = comp === 0 ? this.vx : this.vy;
    const ox = comp === 0 ? 0 : 0.5 * h;
    const oy = comp === 0 ? 0.5 * h : 0;
    const off = comp === 0 ? ny : 1;
    for (let p = 0; p < n; p++) {
      const x = clamp(px[p] - gx0, h, (nx - 1) * h);
      const y = clamp(py[p] - gy0, h, (ny - 1) * h);
      const x0 = Math.min(Math.floor((x - ox) * inv), nx - 2);
      const tx = (x - ox - x0 * h) * inv;
      const x1 = Math.min(x0 + 1, nx - 2);
      const y0 = Math.min(Math.floor((y - oy) * inv), ny - 2);
      const ty = (y - oy - y0 * h) * inv;
      const y1 = Math.min(y0 + 1, ny - 2);
      const sx = 1 - tx;
      const sy = 1 - ty;
      const d0 = sx * sy;
      const d1 = tx * sy;
      const d2 = tx * ty;
      const d3 = sx * ty;
      const n0 = x0 * ny + y0;
      const n1 = x1 * ny + y0;
      const n2 = x1 * ny + y1;
      const n3 = x0 * ny + y1;
      if (toGrid) {
        const pv = vel[p];
        f[n0] += pv * d0;
        d[n0] += d0;
        f[n1] += pv * d1;
        d[n1] += d1;
        f[n2] += pv * d2;
        d[n2] += d2;
        f[n3] += pv * d3;
        d[n3] += d3;
      } else {
        const v0 = cell[n0] !== AIR || cell[n0 - off] !== AIR ? 1 : 0;
        const v1 = cell[n1] !== AIR || cell[n1 - off] !== AIR ? 1 : 0;
        const v2 = cell[n2] !== AIR || cell[n2 - off] !== AIR ? 1 : 0;
        const v3 = cell[n3] !== AIR || cell[n3 - off] !== AIR ? 1 : 0;
        const ds = v0 * d0 + v1 * d1 + v2 * d2 + v3 * d3;
        if (ds > 0) {
          const pic = (v0 * d0 * f[n0] + v1 * d1 * f[n1] + v2 * d2 * f[n2] + v3 * d3 * f[n3]) / ds;
          const corr =
            (v0 * d0 * (f[n0] - pf[n0]) + v1 * d1 * (f[n1] - pf[n1]) + v2 * d2 * (f[n2] - pf[n2]) + v3 * d3 * (f[n3] - pf[n3])) / ds;
          vel[p] = (1 - flip) * pic + flip * (vel[p] + corr);
        }
      }
    }
  }

  private updateDensity(): void {
    const { nx, ny, h, inv, gx0, gy0, px, py, n, dens, cell } = this;
    const h2 = 0.5 * h;
    dens.fill(0);
    for (let p = 0; p < n; p++) {
      const x = clamp(px[p] - gx0, h, (nx - 1) * h);
      const y = clamp(py[p] - gy0, h, (ny - 1) * h);
      const x0 = Math.floor((x - h2) * inv);
      const tx = (x - h2 - x0 * h) * inv;
      const x1 = Math.min(x0 + 1, nx - 2);
      const y0 = Math.floor((y - h2) * inv);
      const ty = (y - h2 - y0 * h) * inv;
      const y1 = Math.min(y0 + 1, ny - 2);
      const sx = 1 - tx;
      const sy = 1 - ty;
      if (x0 < nx && y0 < ny) dens[x0 * ny + y0] += sx * sy;
      if (x1 < nx && y0 < ny) dens[x1 * ny + y0] += tx * sy;
      if (x1 < nx && y1 < ny) dens[x1 * ny + y1] += tx * ty;
      if (x0 < nx && y1 < ny) dens[x0 * ny + y1] += sx * ty;
    }
    if (this.restDensity === 0) {
      let sum = 0;
      let cnt = 0;
      for (let k = 0; k < nx * ny; k++) {
        if (cell[k] === FLUID) {
          sum += dens[k];
          cnt++;
        }
      }
      if (cnt > 0) this.restDensity = sum / cnt;
    }
  }

  private solve(iters: number, over: number): void {
    const { nx, ny, u, v, s, cell, dens, restDensity } = this;
    // FLIP adds only what the pressure solve changes: snapshot the grid right before it
    this.pu.set(u);
    this.pv.set(v);
    // where particles have bunched up (volume drift), push them apart: ~h·30 px/s per extra particle
    const drift = this.h * 10;
    for (let it = 0; it < iters; it++) {
      for (let i = 1; i < nx - 1; i++) {
        for (let j = 1; j < ny - 1; j++) {
          const k = i * ny + j;
          if (cell[k] !== FLUID) continue;
          const sx0 = s[k - ny];
          const sx1 = s[k + ny];
          const sy0 = s[k - 1];
          const sy1 = s[k + 1];
          const ss = sx0 + sx1 + sy0 + sy1;
          if (ss === 0) continue;
          let div = u[k + ny] - u[k] + v[k + 1] - v[k];
          if (restDensity > 0) {
            const comp = dens[k] - restDensity;
            if (comp > 0) div -= Math.min(comp, 2) * drift;
          }
          const p = (-div / ss) * over;
          u[k] -= sx0 * p;
          u[k + ny] += sx1 * p;
          v[k] -= sy0 * p;
          v[k + 1] += sy1 * p;
        }
      }
    }
  }

  /** Recomputes the per-column surface (from the floor up through the water). */
  surface(): void {
    const { nx, ny, h, gy0, cell, colSurf, blocked } = this;
    const rest = this.restDensity || 3;
    for (let i = 1; i < nx - 1; i++) {
      let j = ny - 2;
      while (j > 0 && (cell[i * ny + j] === FLUID || cell[i * ny + j] === SOLID)) j--;
      // continuous: the top water cell counts as full as its particle density says
      const top = j + 1;
      const fillTop = top < ny - 1 && cell[i * ny + top] === FLUID ? clamp(this.dens[i * ny + top] / rest, 0, 1) : 1;
      colSurf[i] = gy0 + (top + 1 - fillTop) * h;
    }
    colSurf[0] = colSurf[1];
    colSurf[nx - 1] = colSurf[nx - 2];
    // columns with a body in them: take the level beside the body
    for (let i = 1; i < nx - 1; i++) {
      if (!blocked[i]) continue;
      let l = i;
      while (l > 1 && blocked[l]) l--;
      let r = i;
      while (r < nx - 2 && blocked[r]) r++;
      const a = blocked[l] ? colSurf[r] : colSurf[l];
      const b = blocked[r] ? colSurf[l] : colSurf[r];
      colSurf[i] = a + ((b - a) * (i - l)) / Math.max(1, r - l);
    }
  }

  /** Water surface (stage y) at x, from the column surfaces. */
  surfaceAt(x: number): number {
    const f = clamp((x - this.gx0) / this.h - 0.5, 0, this.nx - 1.001);
    const i = f | 0;
    const t = f - i;
    return this.colSurf[i] + (this.colSurf[i + 1] - this.colSurf[i]) * t;
  }

  /** Grid velocity at a point (bilinear). */
  flowAt(x: number, y: number, out: Float32Array): void {
    out[0] = this.sample(x, y, 0);
    out[1] = this.sample(x, y, 1);
  }

  /** Water velocity at x, a depth under the surface (for plants and fish). */
  flow(x: number, depth: number, out: Float32Array): void {
    this.flowAt(x, this.surfaceAt(x) + depth, out);
  }

  /**
   * The current a body is carried by: the mean water velocity on a ring around it
   * (from r0 to R). The flow the body itself pushes around (a dipole) averages to
   * zero on a ring, so this is the background current, without the body's own
   * wake feeding back into it.
   */
  flowAround(x: number, y: number, R: number, out: Float32Array, r0 = 0): void {
    const { nx, ny, h, gx0, gy0, cell, u, v } = this;
    const r02 = r0 * r0;
    const R2 = R * R;
    const i0 = clamp(Math.floor((x - R - gx0) / h), 1, nx - 2);
    const i1 = clamp(Math.floor((x + R - gx0) / h), 1, nx - 2);
    const j0 = clamp(Math.floor((y - R - gy0) / h), 1, ny - 2);
    const j1 = clamp(Math.floor((y + R - gy0) / h), 1, ny - 2);
    let su = 0;
    let sv = 0;
    let c = 0;
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const k = i * ny + j;
        if (cell[k] !== FLUID) continue;
        const d2 = (gx0 + (i + 0.5) * h - x) ** 2 + (gy0 + (j + 0.5) * h - y) ** 2;
        if (d2 < r02 || d2 > R2) continue;
        su += 0.5 * (u[k] + u[k + ny]);
        sv += 0.5 * (v[k] + v[k + 1]);
        c++;
      }
    }
    let ux = c ? su / c : 0;
    let uy = c ? sv / c : 0;
    // below FLIP's noise floor the water counts as still; asleep, it is still
    const sp = Math.hypot(ux, uy);
    const k = this.asleep ? 0 : Math.max(0, sp - 40) / Math.max(sp, 1e-6);
    ux *= k;
    uy *= k;
    out[0] = ux;
    out[1] = uy;
  }

  private sample(x: number, y: number, comp: 0 | 1): number {
    const { nx, ny, h, inv, gx0, gy0 } = this;
    const f = comp === 0 ? this.u : this.v;
    const ox = comp === 0 ? 0 : 0.5 * h;
    const oy = comp === 0 ? 0.5 * h : 0;
    const xx = clamp(x - gx0, h, (nx - 1) * h);
    const yy = clamp(y - gy0, h, (ny - 1) * h);
    const x0 = Math.min(Math.floor((xx - ox) * inv), nx - 2);
    const tx = (xx - ox - x0 * h) * inv;
    const y0 = Math.min(Math.floor((yy - oy) * inv), ny - 2);
    const ty = (yy - oy - y0 * h) * inv;
    const x1 = x0 + 1;
    const y1 = y0 + 1;
    return (
      (1 - tx) * (1 - ty) * f[x0 * ny + y0] + tx * (1 - ty) * f[x1 * ny + y0] + tx * ty * f[x1 * ny + y1] + (1 - tx) * ty * f[x0 * ny + y1]
    );
  }

  /** Pushes the water near a point (a finger stirring it). */
  stir(x: number, y: number, R: number, svx: number, svy: number): void {
    const { px, py, vx, vy, n } = this;
    const R2 = R * R;
    let any = false;
    for (let i = 0; i < n; i++) {
      const dx = px[i] - x;
      const dy = py[i] - y;
      const d2 = dx * dx + dy * dy;
      if (d2 > R2) continue;
      const w = 1 - d2 / R2;
      vx[i] += (svx - vx[i]) * w * 0.35;
      vy[i] += (svy - vy[i]) * w * 0.35;
      any = true;
    }
    if (any) this.wake();
  }

  pack(): number {
    const g = this.gpu;
    const { px, py, foam, n } = this;
    for (let i = 0; i < n; i++) {
      g[i * 4] = px[i];
      g[i * 4 + 1] = py[i];
      g[i * 4 + 2] = foam[i];
      g[i * 4 + 3] = 1;
    }
    return n;
  }
}

function insideCircles(o: Obstacle, c: number, s: number, x: number, y: number, pad: number): boolean {
  const C = o.circles;
  for (let q = 0; q < C.length; q += 3) {
    const cx = o.x + c * C[q] - s * C[q + 1];
    const cy = o.y + s * C[q] + c * C[q + 1];
    const R = C[q + 2] + pad;
    if ((x - cx) ** 2 + (y - cy) ** 2 < R * R) return true;
  }
  return false;
}
