import { Sound } from './core/audio';
import { G, clamp, type Rect } from './core/math';
import { makeCanvas, paintWallpaper } from './render/paint';
import { Renderer } from './render/renderer';
import { ORDER, THEMES, type SceneId, type Theme } from './themes';
import { World } from './world';

export interface AppOptions {
  /** Where "home" links go. */
  home: string;
}

const STEP = 1 / 120;
const CHROME_H = 74;

interface Params {
  scene: SceneId;
  phone: boolean;
  quality: 'low' | 'auto' | 'high';
  mute: boolean;
  stats: boolean;
}

function readParams(): Params {
  const q = new URLSearchParams(location.search);
  let scene = (q.get('scene') ?? '') as SceneId;
  for (const id of ORDER) if (q.has(id)) scene = id;
  if (!ORDER.includes(scene)) scene = 'sea';
  const coarse = matchMedia('(pointer: coarse)').matches;
  const narrow = Math.min(innerWidth, innerHeight) < 600;
  const qq = q.get('q');
  return {
    scene,
    phone: q.has('phone') || (coarse && narrow),
    quality: qq === 'low' ? 'low' : qq === 'high' ? 'high' : 'auto',
    mute: q.has('mute'),
    stats: q.has('stats'),
  };
}

/** Pointer capture can throw (e.g. the pointer is already gone); input must still work without it. */
function capture(el: HTMLElement, id: number): void {
  try {
    el.setPointerCapture(id);
  } catch {
    /* keep going uncaptured */
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class App {
  private readonly p: Params;
  private readonly reduced: boolean;
  private theme: Theme;
  private world: World | null = null;
  private readonly r: Renderer;
  private readonly sound: Sound;

  private readonly el: {
    wall: HTMLCanvasElement;
    win: HTMLElement;
    chrome: HTMLElement;
    stage: HTMLElement;
    gl: HTMLCanvasElement;
    page: HTMLElement;
    panel: HTMLElement;
    stats: HTMLElement;
  };

  // window placement (desktop)
  private winX = 0;
  private winY = 0;
  private winW = 0;
  private winH = 0;
  private offX = 0;
  private offY = 0;
  private anim: ((t: number) => [number, number]) | null = null;
  private animT = 0;
  private animDur = 0;
  private dragging: { id: number; sx: number; sy: number; wx: number; wy: number } | null = null;

  // motion → effective gravity in the window
  private mInit = false;
  private mpx = 0;
  private mpy = 0;
  private mvx = 0;
  private mvy = 0;
  private pvx = 0;
  private pvy = 0;
  private ax = 0;
  private ay = 0;
  private gx = 0;
  private gy = G;
  private shake = 0;
  private dev: { gx: number; gy: number; shake: number; flip: number; n: number; sum: number } | null = null;

  // loop
  private raf = 0;
  private lastTick = 0;
  private acc = 0;
  private time = 0;
  private wakeUntil = 0;
  private scale = 1;
  private maxScale = 1;
  private slow = 0;
  private fast = 0;
  private frameMs = 16;
  /** CPU time of one frame (simulation + draw calls), smoothed, in ms. */
  cpuMs = 0;
  private fpsCount = 0;
  private fpsT = 0;
  private fps = 0;
  private touch: { id: number; t: number } | null = null;
  private resizeTimer = 0;
  /** Removes every window/document listener on destroy(). */
  private readonly abort = new AbortController();
  private destroyed = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly opt: AppOptions,
  ) {
    this.p = readParams();
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.theme = THEMES[this.p.scene];
    this.sound = new Sound(!this.p.mute);

    root.classList.toggle('phone', this.p.phone);
    root.innerHTML = this.template();
    const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
    this.el = {
      wall: $('.wallpaper'),
      win: $('.win'),
      chrome: $('.chrome'),
      stage: $('.stage'),
      gl: $('.gl'),
      page: $('.page'),
      panel: $('.panel'),
      stats: $('.stats'),
    };
    this.r = new Renderer(this.el.gl);
    this.el.gl.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      cancelAnimationFrame(this.raf);
    });
    this.el.gl.addEventListener('webglcontextrestored', () => location.reload());

    this.bind();
    this.applyTheme(this.theme.id, false);
    this.layout(true);
    this.wake(1500);
  }

  /** Stops everything and gives back the GPU context, listeners and audio (for React unmount). */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.abort.abort();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.resizeTimer);
    this.world?.dispose();
    this.world = null;
    this.sound.close();
    this.r.dispose();
    this.root.innerHTML = '';
    this.root.classList.remove('phone', 'dark');
  }

  private template(): string {
    const path = esc(location.pathname + location.search);
    const host = esc(location.host || 'localhost');
    const scenes = ORDER.map((id) => `<button type="button" data-scene="${id}" aria-pressed="false">${THEMES[id].label}</button>`).join('');
    return `
<canvas class="wallpaper" aria-hidden="true"></canvas>
<div class="win">
  <div class="chrome">
    <div class="tabs">
      <div class="tab"><span class="fav" aria-hidden="true"></span><span class="tab-title">Page not found</span></div>
      <div class="win-btns">
        <button type="button" class="wb min" data-jolt="dip" aria-label="Minimise (it has nowhere to go)"></button>
        <button type="button" class="wb max" data-jolt="hop" aria-label="Maximise"></button>
        <button type="button" class="wb close" data-jolt="no" aria-label="Close (it won't)"></button>
      </div>
    </div>
    <div class="toolbar" aria-hidden="true">
      <span class="tb">&#8249;</span><span class="tb">&#8250;</span><span class="tb">&#8635;</span>
      <div class="addr"><span class="host">${host}</span><span class="path">${path}</span></div>
    </div>
  </div>
  <div class="stage">
    <div class="page">
      <header class="site-nav">
        <a class="brand" href="${esc(this.opt.home)}"></a>
        <nav class="links"></nav>
        <button type="button" class="menu-btn" aria-expanded="false" aria-controls="panel">Scenes</button>
      </header>
      <main class="hero">
        <p class="eyebrow">Error 404</p>
        <h1 class="title"></h1>
        <p class="lede"></p>
        <div class="actions">
          <a class="cta" href="${esc(this.opt.home)}"></a>
          <span class="hint"></span>
        </div>
      </main>
    </div>
    <canvas class="gl" aria-hidden="true"></canvas>
  </div>
</div>
<aside class="panel" id="panel" aria-label="Scene controls">
  <div class="panel-title">Scene</div>
  <div class="scenes">${scenes}</div>
  <div class="row">
    <button type="button" data-act="shake">Shake</button>
    <button type="button" data-act="sound" aria-pressed="${!this.p.mute}">Sound</button>
  </div>
  <button type="button" class="motion" data-act="motion" hidden>Use the phone's motion</button>
  <div class="stats" ${this.p.stats ? '' : 'hidden'}></div>
</aside>`;
  }

  // ---------------------------------------------------------------- theme

  private applyTheme(id: SceneId, rebuild = true): void {
    const t = (this.theme = THEMES[id]);
    const root = this.root;
    for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
    root.classList.toggle('dark', t.dark);
    const q = (s: string) => root.querySelector(s) as HTMLElement;
    q('.brand').textContent = t.brand;
    q('.links').innerHTML = t.nav.map((n) => `<a href="${esc(this.opt.home)}">${esc(n)}</a>`).join('');
    q('.title').textContent = t.title;
    q('.lede').textContent = this.p.phone ? t.body.replace('Drag the window', 'Shake your phone').replace('Shake the window', 'Shake your phone') : t.body;
    q('.cta').textContent = t.cta;
    q('.hint').textContent = this.p.phone ? t.hint.replace('Drag the window', 'Shake the phone').replace('Shake hard', 'Shake the phone') : t.hint;
    document.title = `Page not found · ${t.brand}`;
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-scene]')) b.setAttribute('aria-pressed', String(b.dataset.scene === id));
    const meta = document.querySelector('meta[name="theme-color"]') ?? document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'theme-color' }));
    meta.setAttribute('content', t.vars['--bg']);
    this.sound.setScene(id);
    if (!this.p.phone) this.paintWall();
    if (rebuild) {
      const u = new URL(location.href);
      for (const s of ORDER) u.searchParams.delete(s);
      u.searchParams.set('scene', id);
      history.replaceState(null, '', u);
      this.buildWorld();
    }
  }

  private paintWall(): void {
    const c = this.el.wall;
    const w = innerWidth;
    const h = innerHeight;
    c.width = w;
    c.height = h;
    const { c: off, ctx } = makeCanvas(w, h);
    paintWallpaper(this.theme.id, ctx, w, h);
    c.getContext('2d')!.drawImage(off, 0, 0);
  }

  // ---------------------------------------------------------------- layout

  private layout(first = false): void {
    const vw = innerWidth;
    const vh = innerHeight;
    if (this.p.phone) {
      this.winW = vw;
      this.winH = vh;
      this.winX = this.winY = 0;
    } else {
      // keep the control panel (bottom left) clear of the window when there is room
      const panelRoom = vw >= 900 ? 236 : 0;
      this.winW = Math.round(clamp(vw - panelRoom - 48, 360, 1180));
      this.winH = Math.round(clamp(vh - 110, 420, 800));
      if (first) {
        this.winX = Math.round(panelRoom + (vw - panelRoom - this.winW) / 2);
        this.winY = Math.round((vh - this.winH) / 2 - 6);
      }
      this.clampWin();
      this.el.win.style.width = `${this.winW}px`;
      this.el.win.style.height = `${this.winH}px`;
      this.placeWin();
      if (!first) this.paintWall();
    }
    this.mInit = false;
    this.buildWorld();
  }

  private clampWin(): void {
    const vw = innerWidth;
    const vh = innerHeight;
    this.winX = clamp(this.winX, -this.winW + 160, vw - 160);
    this.winY = clamp(this.winY, 0, vh - 60);
  }

  private placeWin(): void {
    if (this.p.phone) return;
    this.el.win.style.transform = `translate3d(${this.winX + this.offX}px, ${this.winY + this.offY}px, 0)`;
  }

  private stageSize(): { W: number; H: number } {
    const W = this.p.phone ? innerWidth : this.winW;
    const H = this.p.phone ? innerHeight : this.winH - CHROME_H;
    return { W, H };
  }

  private tankRect(W: number, H: number): Rect {
    const hero = this.root.querySelector('.hero') as HTMLElement;
    const sr = this.el.stage.getBoundingClientRect();
    const hb = hero.getBoundingClientRect().bottom - sr.top;
    const side = this.p.phone ? 10 : 22;
    const top = clamp(hb + (this.p.phone ? 12 : 20), H * 0.34, H * 0.62);
    return { x0: side, y0: Math.round(top), x1: W - side, y1: H - (this.p.phone ? 10 : 18) };
  }

  private buildWorld(): void {
    const { W, H } = this.stageSize();
    const dpr = devicePixelRatio || 1;
    this.maxScale = this.p.quality === 'low' ? 1 : this.p.quality === 'high' ? Math.min(dpr, 2) : Math.min(dpr, 1.5);
    if (!this.world) this.scale = this.maxScale;
    this.scale = Math.min(this.scale, this.maxScale);
    this.r.resize(W, H, this.scale);
    this.world?.dispose();
    this.world = new World(this.theme, this.r, W, H, this.tankRect(W, H), {
      reduced: this.reduced,
      small: W < 640,
      backdropScale: Math.min(2, dpr),
    });
    this.acc = 0;
    this.wake(1500);
  }

  // ---------------------------------------------------------------- input

  private bind(): void {
    const sig = { signal: this.abort.signal };
    addEventListener('resize', () => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        if (!this.p.phone) this.paintWall();
        this.layout(false);
      }, 150);
    }, sig);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.mInit = false;
        this.wake(800);
      }
    }, sig);

    // window drag by its title bar / toolbar
    const ch = this.el.chrome;
    ch.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button') || e.button !== 0) return;
      this.dragging = { id: e.pointerId, sx: e.clientX, sy: e.clientY, wx: this.winX, wy: this.winY };
      capture(ch, e.pointerId);
      ch.classList.add('grabbing');
      this.sound.start();
      this.wake(600);
    });
    ch.addEventListener('pointermove', (e) => {
      const d = this.dragging;
      if (!d || d.id !== e.pointerId) return;
      this.winX = d.wx + e.clientX - d.sx;
      this.winY = d.wy + e.clientY - d.sy;
      this.clampWin();
      this.placeWin();
      this.wake(600);
    });
    const endDrag = (e: PointerEvent) => {
      if (!this.dragging || this.dragging.id !== e.pointerId) return;
      this.dragging = null;
      ch.classList.remove('grabbing');
    };
    ch.addEventListener('pointerup', endDrag);
    ch.addEventListener('pointercancel', endDrag);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-jolt]')) {
      b.addEventListener('click', () => this.jolt(b.dataset.jolt as 'dip' | 'hop' | 'no'));
    }

    // touching the scene
    const st = this.el.stage;
    st.addEventListener('pointerdown', (e) => {
      this.sound.start();
      if (this.touch || !this.world) return;
      const { x, y } = this.toStage(e);
      if (this.world.pointerDown(x, y)) {
        e.preventDefault();
        capture(st, e.pointerId);
        this.touch = { id: e.pointerId, t: performance.now() };
        st.classList.toggle('holding', this.world.grabbing);
        this.wake(500);
      }
    });
    st.addEventListener('pointermove', (e) => {
      if (!this.touch || this.touch.id !== e.pointerId || !this.world) return;
      const now = performance.now();
      const dt = (now - this.touch.t) / 1000;
      this.touch.t = now;
      const { x, y } = this.toStage(e);
      this.world.pointerMove(x, y, dt);
      this.wake(500);
    });
    const end = (e: PointerEvent) => {
      if (!this.touch || this.touch.id !== e.pointerId) return;
      this.touch = null;
      this.world?.pointerUp();
      st.classList.remove('holding');
      this.wake(800);
    };
    st.addEventListener('pointerup', end);
    st.addEventListener('pointercancel', end);

    // controls
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-scene]')) {
      b.addEventListener('click', () => {
        if (b.dataset.scene !== this.theme.id) this.applyTheme(b.dataset.scene as SceneId);
        if (this.p.phone) this.togglePanel(false);
      });
    }
    this.root.querySelector('[data-act="shake"]')!.addEventListener('click', () => this.jolt('shake'));
    const snd = this.root.querySelector('[data-act="sound"]') as HTMLButtonElement;
    snd.addEventListener('click', () => {
      const on = snd.getAttribute('aria-pressed') !== 'true';
      snd.setAttribute('aria-pressed', String(on));
      this.sound.setEnabled(on);
    });
    const menu = this.root.querySelector('.menu-btn') as HTMLButtonElement;
    menu.addEventListener('click', () => this.togglePanel());

    if (this.p.phone) this.setupDeviceMotion();
  }

  private togglePanel(open?: boolean): void {
    const menu = this.root.querySelector('.menu-btn') as HTMLButtonElement;
    const o = open ?? !this.el.panel.classList.contains('open');
    this.el.panel.classList.toggle('open', o);
    menu.setAttribute('aria-expanded', String(o));
  }

  private toStage(e: PointerEvent): { x: number; y: number } {
    const r = this.el.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Moves the window by itself: the water feels it exactly as if you had done it. */
  private jolt(kind: 'shake' | 'dip' | 'hop' | 'no'): void {
    this.sound.start();
    if (this.p.phone) {
      // no window to move: shake the gravity instead
      this.anim = (t) => [Math.sin(t * Math.PI * 2 * 3.2) * Math.exp(-t * 2.2) * 70, 0];
      this.animDur = 1.2;
    } else if (kind === 'shake') {
      this.anim = (t) => [Math.sin(t * Math.PI * 2 * 3.4) * Math.exp(-t * 2.4) * 80, Math.sin(t * Math.PI * 2 * 1.7) * Math.exp(-t * 3) * 14];
      this.animDur = 1.4;
    } else if (kind === 'dip') {
      this.anim = (t) => [0, t < 0.32 ? Math.sin((t / 0.32) * Math.PI) * 46 : 0];
      this.animDur = 0.5;
    } else if (kind === 'hop') {
      this.anim = (t) => [0, t < 0.36 ? -Math.sin((t / 0.36) * Math.PI) * 40 : 0];
      this.animDur = 0.5;
    } else {
      this.anim = (t) => [Math.sin(t * Math.PI * 2 * 5) * Math.exp(-t * 5) * 26, 0];
      this.animDur = 0.8;
    }
    this.animT = 0;
    this.wake(this.animDur * 1000 + 800);
  }

  private setupDeviceMotion(): void {
    const btn = this.root.querySelector('.motion') as HTMLButtonElement;
    const DME = window.DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    const listen = () => {
      addEventListener('devicemotion', (e) => this.onMotion(e), { signal: this.abort.signal });
      btn.hidden = true;
    };
    if (DME && typeof DME.requestPermission === 'function') {
      btn.hidden = false;
      const ask = () => {
        DME.requestPermission!()
          .then((r) => r === 'granted' && listen())
          .catch(() => {});
      };
      btn.addEventListener('click', ask);
      this.el.stage.addEventListener('pointerup', ask, { once: true });
    } else if (DME) {
      listen();
    }
  }

  private onMotion(e: DeviceMotionEvent): void {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null || a.y == null) return;
    const ang = ((screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0) * Math.PI) / 180;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    // device axes (y up) → screen axes (y down); gravity is opposite to the measured reaction
    const sx = c * a.x - s * a.y;
    const sUp = s * a.x + c * a.y;
    const d = (this.dev ??= { gx: 0, gy: G, shake: 0, flip: 1, n: 0, sum: 0 });
    let gx = -sx * 1000;
    let gy = sUp * 1000;
    if (d.n < 15) {
      d.n++;
      d.sum += gy;
      if (d.n === 15 && d.sum / 15 < -2000) d.flip = -1; // some browsers report the opposite sign
    }
    gx *= d.flip;
    gy *= d.flip;
    const k = 0.35;
    const dx = gx - d.gx;
    const dy = gy - d.gy;
    d.gx += dx * k;
    d.gy += dy * k;
    const lin = e.acceleration;
    const jolt = lin && lin.x != null ? Math.hypot(lin.x, lin.y ?? 0, lin.z ?? 0) / 9.81 : Math.hypot(dx, dy) / G;
    d.shake = Math.max(jolt, d.shake * 0.9);
    if (Math.hypot(dx, dy) > 250 || jolt > 0.15) this.wake(400);
  }

  // ---------------------------------------------------------------- loop

  private wake(ms: number): void {
    if (this.destroyed) return;
    this.wakeUntil = Math.max(this.wakeUntil, performance.now() + ms);
    if (!this.raf) {
      this.lastTick = 0;
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  private frame = (now: number): void => {
    this.raf = 0;
    const w = this.world;
    if (!w || document.hidden) return;
    const energy = w.energy();
    const active = energy > 0.5 || now < this.wakeUntil || !!this.dragging || !!this.touch || !!this.anim;
    const idleFps = this.reduced ? 0 : this.theme.idleFps;
    if (!active && idleFps === 0) {
      this.lastTick = 0;
      this.showStats(true);
      return; // sleep until something happens
    }
    if (!active && this.lastTick && now - this.lastTick < 1000 / idleFps - 4) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    const dtReal = this.lastTick ? (now - this.lastTick) / 1000 : 1 / 60;
    this.lastTick = now;
    const dt = Math.min(dtReal, 0.1);
    const t0 = performance.now();
    this.tick(dt);
    this.cpuMs += (performance.now() - t0 - this.cpuMs) * 0.05;
    if (active) this.adapt(dtReal * 1000);
    this.fpsCount++;
    if (now - this.fpsT > 1000) {
      this.fps = (this.fpsCount * 1000) / (now - this.fpsT);
      this.fpsCount = 0;
      this.fpsT = now;
      this.showStats(false);
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  private tick(dt: number): void {
    const w = this.world!;
    if (this.anim) {
      this.animT += dt;
      const t = Math.min(this.animT, this.animDur);
      [this.offX, this.offY] = this.anim(t);
      if (this.animT >= this.animDur) {
        this.anim = null;
        this.offX = this.offY = 0;
      }
      this.placeWin();
    }
    this.sampleMotion(dt);
    this.acc += dt;
    let n = 0;
    while (this.acc >= STEP && n < 8) {
      w.step(STEP, this.gx, this.gy, this.shake);
      this.acc -= STEP;
      n++;
    }
    if (n === 8) this.acc = 0;
    w.frame(dt, this.gx, this.gy, this.shake);
    this.time += dt;
    w.draw(this.time);
    this.sound.update(w.energy(), w.splash, w.sand?.fluid ?? 0);
    w.splash = 0;
  }

  private sampleMotion(dt: number): void {
    if (this.p.phone) {
      const d = this.dev;
      const ox = this.anim ? this.offX * 400 : 0;
      this.gx = (d ? d.gx : 0) + ox;
      this.gy = d ? d.gy : G;
      this.shake = Math.max(d ? d.shake : 0, this.anim ? Math.abs(this.offX) / 40 : 0);
      if (d) d.shake *= Math.exp(-dt * 3);
      return;
    }
    const px = this.winX + this.offX;
    const py = this.winY + this.offY;
    if (!this.mInit || dt <= 0) {
      this.mInit = true;
      this.mpx = px;
      this.mpy = py;
      this.mvx = this.mvy = this.pvx = this.pvy = this.ax = this.ay = 0;
    }
    const h = Math.max(dt, 1 / 240);
    const kv = 1 - Math.exp(-h / 0.03);
    this.mvx += ((px - this.mpx) / h - this.mvx) * kv;
    this.mvy += ((py - this.mpy) / h - this.mvy) * kv;
    this.mpx = px;
    this.mpy = py;
    const ka = 1 - Math.exp(-h / 0.045);
    this.ax += ((this.mvx - this.pvx) / h - this.ax) * ka;
    this.ay += ((this.mvy - this.pvy) / h - this.ay) * ka;
    this.pvx = this.mvx;
    this.pvy = this.mvy;
    // soft limit at 4 g so a wild flick stays physical
    const a = Math.hypot(this.ax, this.ay);
    const lim = 4 * G;
    const f = a > 1 ? (lim * Math.tanh(a / lim)) / a : 1;
    this.gx = -this.ax * f;
    this.gy = G - this.ay * f;
    const target = (a * f) / G;
    this.shake += (target - this.shake) * (1 - Math.exp(-h / (target > this.shake ? 0.05 : 0.3)));
  }

  /** Lowers the render resolution if frames are slow, raises it back when there is headroom. */
  private adapt(ms: number): void {
    this.frameMs += (ms - this.frameMs) * 0.1;
    if (this.frameMs > 24) {
      this.fast = 0;
      if (++this.slow > 40 && this.scale > 0.6) {
        this.scale = Math.max(0.6, this.scale * 0.85);
        this.r.resize(this.r.W, this.r.H, this.scale);
        this.slow = 0;
      }
    } else if (this.frameMs < 14 && this.scale < this.maxScale) {
      this.slow = 0;
      if (++this.fast > 240) {
        this.scale = Math.min(this.maxScale, this.scale * 1.1);
        this.r.resize(this.r.W, this.r.H, this.scale);
        this.fast = 0;
      }
    } else {
      this.slow = this.fast = 0;
    }
  }

  private showStats(sleeping: boolean): void {
    if (!this.p.stats || !this.world) return;
    const w = this.world;
    this.el.stats.textContent = sleeping
      ? `asleep · 0 fps · scale ${this.scale.toFixed(2)}`
      : `${this.fps.toFixed(0)} fps · cpu ${this.cpuMs.toFixed(2)} ms · scale ${this.scale.toFixed(2)} · ${w.parts.n} particles · g (${(this.gx / G).toFixed(2)}, ${(this.gy / G).toFixed(2)})`;
  }
}
