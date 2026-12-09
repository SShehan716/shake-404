import { fbm1, hash1, rng, type Rect } from '../core/math';
import type { Glyph } from './glyph';
import type { SceneId } from '../themes';

type Ctx = CanvasRenderingContext2D;

export function makeCanvas(w: number, h: number): { c: HTMLCanvasElement; ctx: Ctx } {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return { c, ctx: c.getContext('2d')! };
}

function lin(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, stops: [number, string][]): CanvasGradient {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [t, c] of stops) g.addColorStop(t, c);
  return g;
}

function glow(ctx: Ctx, x: number, y: number, r: number, color: string, a: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color.replace('A', String(a)));
  g.addColorStop(1, color.replace('A', '0'));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** A filled silhouette (hills, dunes, rocks) from fractal noise. */
function ridge(ctx: Ctx, x0: number, x1: number, baseY: number, amp: number, freq: number, seed: number, fill: string | CanvasGradient, bottom: number, sharp = 0): void {
  ctx.beginPath();
  ctx.moveTo(x0, bottom);
  for (let x = x0; x <= x1 + 4; x += 4) {
    let n = fbm1(x * freq, seed, 4);
    if (sharp) n = 1 - Math.abs(n - 0.5) * 2 * sharp - (1 - sharp) * (1 - n);
    ctx.lineTo(x, baseY - n * amp);
  }
  ctx.lineTo(x1, bottom);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function windows(ctx: Ctx, x: number, y: number, w: number, h: number, r: () => number, density: number, warm: string, cool: string): void {
  const cw = 5;
  const ch = 7;
  for (let yy = y + 6; yy < y + h - 8; yy += ch + 5) {
    for (let xx = x + 5; xx < x + w - cw - 3; xx += cw + 5) {
      if (r() > density) continue;
      ctx.fillStyle = r() < 0.8 ? warm : cool;
      ctx.globalAlpha = 0.35 + r() * 0.6;
      ctx.fillRect(xx, yy, cw, ch);
    }
  }
  ctx.globalAlpha = 1;
}

function skyline(ctx: Ctx, x0: number, x1: number, baseY: number, minH: number, maxH: number, fill: string, r: () => number, winDensity: number, warm: string, cool: string): void {
  let x = x0 - 10;
  while (x < x1) {
    const w = 26 + r() * 60;
    const h = minH + r() * (maxH - minH);
    ctx.fillStyle = fill;
    ctx.fillRect(x, baseY - h, w, h + 2);
    if (r() < 0.3) ctx.fillRect(x + w * 0.4, baseY - h - 10, 3, 10);
    if (winDensity > 0) windows(ctx, x, baseY - h, w, h, r, winDensity, warm, cool);
    x += w + r() * 4;
  }
}

/** Paints what is inside the tank, behind the water, sand or clothes. */
export function paintInterior(id: SceneId, ctx: Ctx, tank: Rect, railY: number): void {
  const { x0, y0, x1, y1 } = tank;
  const w = x1 - x0;
  const h = y1 - y0;
  const r = rng(42);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  ctx.clip();

  if (id === 'sea') {
    // a deep tank: dark above the water, lit teal back glass below, rockwork
    ctx.fillStyle = lin(ctx, 0, y0, 0, y1, [
      [0, '#0c1a1e'],
      [0.3, '#1b4049'],
      [0.62, '#2a6670'],
      [1, '#174049'],
    ]);
    ctx.fillRect(x0, y0, w, h);
    glow(ctx, x0 + w * 0.3, y0 + h * 0.35, h * 0.9, 'rgba(120,220,220,A)', 0.18);
    glow(ctx, x0 + w * 0.78, y0 + h * 0.45, h * 0.7, 'rgba(120,210,200,A)', 0.12);
    ridge(ctx, x0, x1, y1 - h * 0.14, h * 0.34, 2.2 / w, 7, 'rgba(10,40,46,0.55)', y1, 0.6);
    ridge(ctx, x0, x1, y1 - h * 0.1, h * 0.22, 3.4 / w, 9, 'rgba(8,32,38,0.7)', y1, 0.5);
    // sand bed
    const sandTop = y1 - h * 0.11;
    ridge(ctx, x0, x1, sandTop + h * 0.03, h * 0.035, 5 / w, 4, lin(ctx, 0, sandTop - 10, 0, y1, [
      [0, '#d9c69c'],
      [1, '#8a7655'],
    ]), y1);
    for (let i = 0; i < w * 0.5; i++) {
      const px = x0 + r() * w;
      const py = sandTop + h * 0.02 + r() * (y1 - sandTop);
      const s = 1 + r() * r() * 5;
      const g = 120 + r() * 90;
      ctx.fillStyle = `rgba(${g + 20},${g},${g - 25},0.9)`;
      ctx.beginPath();
      ctx.ellipse(px, py, s * 1.2, s * 0.8, r(), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.ellipse(px - s * 0.3, py - s * 0.3, s * 0.4, s * 0.25, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // rocks
    for (const [fx, rs] of [
      [0.12, 0.13],
      [0.9, 0.1],
      [0.62, 0.06],
    ] as const) {
      const cx = x0 + w * fx;
      const R = h * rs;
      ctx.beginPath();
      for (let a = 0; a <= 24; a++) {
        const t = (a / 24) * Math.PI;
        const rr = R * (0.75 + 0.35 * fbm1(a * 0.4, cx | 0, 3));
        ctx.lineTo(cx + Math.cos(Math.PI + t) * rr * 1.4, sandTop + h * 0.03 - Math.sin(t) * rr);
      }
      ctx.closePath();
      const g = ctx.createRadialGradient(cx - R * 0.5, sandTop - R * 0.6, R * 0.1, cx, sandTop, R * 1.6);
      g.addColorStop(0, '#7f8a86');
      g.addColorStop(1, '#22292a');
      ctx.fillStyle = g;
      ctx.fill();
    }
  } else if (id === 'desert') {
    ctx.fillStyle = lin(ctx, 0, y0, 0, y1, [
      [0, '#a8cbe0'],
      [0.5, '#ead9be'],
      [1, '#f3e2c4'],
    ]);
    ctx.fillRect(x0, y0, w, h);
    const sx = x0 + w * 0.78;
    const sy = y0 + h * 0.2;
    glow(ctx, sx, sy, h * 0.5, 'rgba(255,246,220,A)', 0.7);
    ctx.fillStyle = '#fffaf0';
    ctx.beginPath();
    ctx.arc(sx, sy, h * 0.045, 0, Math.PI * 2);
    ctx.fill();
    // mesas, then dunes, each layer warmer and closer
    ctx.fillStyle = 'rgba(196,150,118,0.55)';
    ctx.beginPath();
    ctx.moveTo(x0, y1);
    const mesaY = y1 - h * 0.52;
    ctx.lineTo(x0, mesaY + 30);
    ctx.lineTo(x0 + w * 0.08, mesaY + 18);
    ctx.lineTo(x0 + w * 0.1, mesaY - 12);
    ctx.lineTo(x0 + w * 0.24, mesaY - 14);
    ctx.lineTo(x0 + w * 0.27, mesaY + 14);
    ctx.lineTo(x0 + w * 0.55, mesaY + 22);
    ctx.lineTo(x0 + w * 0.58, mesaY - 2);
    ctx.lineTo(x0 + w * 0.66, mesaY - 4);
    ctx.lineTo(x0 + w * 0.69, mesaY + 20);
    ctx.lineTo(x1, mesaY + 26);
    ctx.lineTo(x1, y1);
    ctx.fill();
    ridge(ctx, x0, x1, y1 - h * 0.4, h * 0.1, 2 / w, 21, '#e4b886', y1);
    ridge(ctx, x0, x1, y1 - h * 0.33, h * 0.12, 2.6 / w, 23, '#dba774', y1);
  } else if (id === 'town') {
    ctx.fillStyle = lin(ctx, 0, y0, 0, y1, [
      [0, '#070b18'],
      [0.6, '#17203a'],
      [1, '#2b2b45'],
    ]);
    ctx.fillRect(x0, y0, w, h);
    for (let i = 0; i < w / 14; i++) {
      ctx.fillStyle = `rgba(255,255,255,${0.2 + r() * 0.5})`;
      ctx.fillRect(x0 + r() * w, y0 + r() * h * 0.35, 1.2, 1.2);
    }
    glow(ctx, x0 + w * 0.5, y1 - h * 0.2, w * 0.6, 'rgba(255,140,90,A)', 0.12);
    skyline(ctx, x0, x1, y1 - h * 0.18, h * 0.25, h * 0.55, '#141b30', r, 0.18, '#f6c56f', '#cfe3ff');
    skyline(ctx, x0, x1, y1 - h * 0.1, h * 0.18, h * 0.42, '#0c1222', r, 0.32, '#ffd27e', '#bfe0ff');
    // a lit sign and a street lamp
    const nx = x0 + w * 0.7;
    const ny = y1 - h * 0.46;
    glow(ctx, nx + 34, ny + 12, 70, 'rgba(255,80,150,A)', 0.35);
    ctx.strokeStyle = '#ff7ab0';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(nx, ny, 68, 24);
    ctx.fillStyle = '#ffd1e4';
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillText('HOTEL', nx + 11, ny + 17);
    const lx = x0 + w * 0.16;
    ctx.fillStyle = '#05070c';
    ctx.fillRect(lx - 2, y1 - h * 0.62, 4, h * 0.62);
    ctx.fillRect(lx - 2, y1 - h * 0.62, 26, 4);
    glow(ctx, lx + 24, y1 - h * 0.6 + 8, h * 0.35, 'rgba(255,214,150,A)', 0.5);
    ctx.fillStyle = '#ffe9c2';
    ctx.fillRect(lx + 16, y1 - h * 0.6 + 2, 16, 6);
    ctx.fillStyle = lin(ctx, 0, y1 - h * 0.1, 0, y1, [
      [0, '#1a1f2c'],
      [1, '#0d1018'],
    ]);
    ctx.fillRect(x0, y1 - h * 0.1, w, h * 0.1);
  } else {
    ctx.fillStyle = lin(ctx, 0, y0, 0, y1, [
      [0, '#f3ece2'],
      [1, '#e3d6c4'],
    ]);
    ctx.fillRect(x0, y0, w, h);
    for (let x = x0; x < x1; x += 3) {
      ctx.fillStyle = `rgba(120,90,60,${0.015 + r() * 0.02})`;
      ctx.fillRect(x, y0, 1.5, h);
    }
    // wainscot
    const wy = y1 - h * 0.34;
    ctx.fillStyle = '#e2d3bf';
    ctx.fillRect(x0, wy, w, h);
    ctx.fillStyle = 'rgba(0,0,0,0.06)';
    ctx.fillRect(x0, wy, w, 3);
    for (let x = x0 + 30; x < x1; x += 90) {
      ctx.strokeStyle = 'rgba(110,80,50,0.12)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, wy + 14, 70, h * 0.34 - h * 0.11 - 28);
    }
    // spotlights
    for (const f of [0.2, 0.5, 0.8]) glow(ctx, x0 + w * f, y0, h * 0.75, 'rgba(255,250,240,A)', 0.55);
    // shelves of folded clothes, left and right
    const pal = ['#c9b8a6', '#8f9fae', '#d8c6ae', '#6d7b72', '#b3846b', '#e8e0d3', '#4f5a68'];
    for (const side of [0, 1]) {
      const sw = Math.min(170, w * 0.2);
      const sx = side ? x1 - sw - 16 : x0 + 16;
      const shelfY = y0 + h * 0.3;
      let cx = sx + 6;
      while (cx < sx + sw - 40) {
        const sw2 = 34 + r() * 14;
        let cy = shelfY;
        const n = 2 + Math.floor(r() * 3);
        for (let k = 0; k < n; k++) {
          const th = 8 + r() * 5;
          cy -= th;
          ctx.fillStyle = pal[Math.floor(r() * pal.length)];
          ctx.beginPath();
          ctx.roundRect(cx, cy, sw2, th, 3);
          ctx.fill();
          ctx.fillStyle = 'rgba(0,0,0,0.12)';
          ctx.fillRect(cx, cy + th - 2, sw2, 2);
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect(cx + 2, cy + 1, sw2 - 4, 1.5);
        }
        cx += sw2 + 6;
      }
      ctx.fillStyle = '#a47c55';
      ctx.fillRect(sx, shelfY, sw, 7);
      ctx.fillStyle = 'rgba(60,40,20,0.18)';
      ctx.fillRect(sx, shelfY + 7, sw, 8);
    }
    // floor
    const fy = y1 - h * 0.09;
    ctx.fillStyle = lin(ctx, 0, fy, 0, y1, [
      [0, '#b98d62'],
      [1, '#8f6744'],
    ]);
    ctx.fillRect(x0, fy, w, y1 - fy);
    for (let x = x0 - 40; x < x1; x += 70) {
      ctx.strokeStyle = 'rgba(60,35,15,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 20, fy);
      ctx.lineTo(x - 10, y1);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(x0, fy, w, 3);
    // the rail
    ctx.fillStyle = '#8a8f96';
    ctx.fillRect(x0 + 8, y0, 6, railY - y0 + 4);
    ctx.fillRect(x1 - 14, y0, 6, railY - y0 + 4);
    ctx.fillStyle = lin(ctx, 0, railY - 4, 0, railY + 4, [
      [0, '#f3f5f7'],
      [0.45, '#a9afb7'],
      [1, '#5b616a'],
    ]);
    ctx.fillRect(x0 + 6, railY - 4, w - 12, 8);
  }
  ctx.restore();
}

/** The desktop picture behind the window. */
export function paintWallpaper(id: SceneId, ctx: Ctx, w: number, h: number): void {
  const r = rng(7);
  if (id === 'sea') {
    ctx.fillStyle = lin(ctx, 0, 0, 0, h * 0.58, [
      [0, '#1d2846'],
      [0.55, '#6c5b7b'],
      [1, '#eba67e'],
    ]);
    ctx.fillRect(0, 0, w, h * 0.58);
    glow(ctx, w * 0.62, h * 0.57, h * 0.5, 'rgba(255,200,150,A)', 0.55);
    ridge(ctx, 0, w, h * 0.585, h * 0.05, 3 / w, 3, '#3b3550', h * 0.6, 0.4);
    ctx.fillStyle = lin(ctx, 0, h * 0.58, 0, h, [
      [0, '#3a3c5c'],
      [1, '#0b1122'],
    ]);
    ctx.fillRect(0, h * 0.58, w, h);
    for (let i = 0; i < 260; i++) {
      const y = h * 0.59 + r() * r() * h * 0.4;
      const spread = (y - h * 0.58) * 0.9 + 20;
      const x = w * 0.62 + (r() - 0.5) * spread;
      ctx.fillStyle = `rgba(255,${190 + r() * 50},${140 + r() * 60},${0.15 + r() * 0.4})`;
      ctx.fillRect(x, y, 6 + r() * 22, 1.2);
    }
  } else if (id === 'desert') {
    ctx.fillStyle = lin(ctx, 0, 0, 0, h * 0.6, [
      [0, '#79aed3'],
      [1, '#f2dbb6'],
    ]);
    ctx.fillRect(0, 0, w, h);
    glow(ctx, w * 0.25, h * 0.22, h * 0.4, 'rgba(255,250,230,A)', 0.6);
    const layers: [number, number, string, string][] = [
      [0.55, 0.12, '#e8bd8a', '#d9a36e'],
      [0.68, 0.16, '#dea46a', '#c4864e'],
      [0.82, 0.2, '#cf8f55', '#ad6f3c'],
    ];
    layers.forEach(([by, amp, a, b], i) => {
      ridge(ctx, 0, w, h * by, h * amp, (1.6 + i) / w, 30 + i, lin(ctx, 0, h * (by - amp), 0, h, [
        [0, a],
        [1, b],
      ]), h);
    });
  } else if (id === 'town') {
    ctx.fillStyle = lin(ctx, 0, 0, 0, h, [
      [0, '#04060d'],
      [0.62, '#1a1f38'],
      [1, '#2d2438'],
    ]);
    ctx.fillRect(0, 0, w, h);
    glow(ctx, w * 0.5, h * 0.75, w * 0.6, 'rgba(255,130,80,A)', 0.14);
    skyline(ctx, 0, w, h * 0.78, h * 0.12, h * 0.38, '#111830', r, 0.12, '#f6c56f', '#cfe3ff');
    skyline(ctx, 0, w, h * 0.92, h * 0.1, h * 0.3, '#0a0f1e', r, 0.22, '#ffd27e', '#bfe0ff');
    ctx.fillStyle = '#07090f';
    ctx.fillRect(0, h * 0.92, w, h);
  } else {
    ctx.fillStyle = lin(ctx, 0, 0, w, h, [
      [0, '#f4ede4'],
      [1, '#d6c6b2'],
    ]);
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 14; i++) {
      glow(ctx, r() * w, r() * h, 80 + r() * 260, r() < 0.5 ? 'rgba(255,255,255,A)' : 'rgba(190,150,110,A)', 0.18);
    }
  }
  // fine noise against banding
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (hash1(i >> 2, 9) - 0.5) * 6;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

/** A garment's front as a texture; its alpha is the cloth's shape. */
export function garmentCanvas(kind: 'tee' | 'dress', w: number, h: number, color: string, accent: string, res: number): HTMLCanvasElement {
  const { c, ctx } = makeCanvas(w * res, h * res);
  const W = c.width;
  const H = c.height;
  const pts: [number, number][] =
    kind === 'tee'
      ? [
          [0.36, 0.02],
          [0.86, 0.08],
          [1.0, 0.3],
          [0.86, 0.39],
          [0.8, 0.31],
          [0.8, 1],
          [0.2, 1],
          [0.2, 0.31],
          [0.14, 0.39],
          [0.0, 0.3],
          [0.14, 0.08],
        ]
      : [
          [0.37, 0.0],
          [0.63, 0.0],
          [0.7, 0.07],
          [0.66, 0.34],
          [0.96, 1],
          [0.04, 1],
          [0.34, 0.34],
          [0.3, 0.07],
        ];
  const path = new Path2D();
  pts.forEach(([x, y], i) => (i ? path.lineTo(x * W, y * H) : path.moveTo(x * W, y * H)));
  if (kind === 'tee') {
    path.lineTo(0.36 * W, 0.02 * H);
  }
  path.closePath();
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.save();
  ctx.clip(path);
  if (kind === 'tee') {
    // neck opening and Breton stripes
    ctx.fillStyle = accent;
    for (let y = 0.2; y < 1; y += 0.085) ctx.fillRect(0, y * H, W, 0.032 * H);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.ellipse(0.5 * W, 0.01 * H, 0.15 * W, 0.08 * H, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 0.012 * W;
    ctx.beginPath();
    ctx.ellipse(0.5 * W, 0.01 * H, 0.155 * W, 0.085 * H, 0, 0, Math.PI);
    ctx.stroke();
  } else {
    // a small floral print and a waist seam
    const r = rng(17);
    for (let i = 0; i < 160; i++) {
      const x = r() * W;
      const y = r() * H;
      ctx.fillStyle = r() < 0.5 ? accent : 'rgba(255,255,255,0.75)';
      for (let p = 0; p < 5; p++) {
        const a = (p / 5) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * 0.012 * W, y + Math.sin(a) * 0.012 * W, 0.009 * W, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0.335 * H, W, 0.012 * H);
  }
  // hem stitches and weave
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.setLineDash([0.02 * W, 0.015 * W]);
  ctx.lineWidth = 0.006 * W;
  ctx.beginPath();
  ctx.moveTo(0, 0.965 * H);
  ctx.lineTo(W, 0.965 * H);
  ctx.stroke();
  ctx.setLineDash([]);
  weave(ctx, W, H);
  ctx.restore();
  return c;
}

function weave(ctx: Ctx, W: number, H: number): void {
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (!d[i + 3]) continue;
      const n = (hash1(y * W + x, 3) - 0.5) * 18 + ((x + y) % 3 === 0 ? -5 : 0);
      d[i] += n;
      d[i + 1] += n;
      d[i + 2] += n;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** A felt digit with a stitched border, from its distance field. */
export function feltCanvas(g: Glyph, color: [number, number, number]): HTMLCanvasElement {
  const { c, ctx } = makeCanvas(g.tw, g.th);
  const img = ctx.createImageData(g.tw, g.th);
  const d = img.data;
  for (let y = 0; y < g.th; y++) {
    for (let x = 0; x < g.tw; x++) {
      const i = y * g.tw + x;
      const sd = g.sdf[i];
      const a = Math.min(1, Math.max(0, sd + 0.5));
      if (a <= 0) continue;
      const fib = (hash1(i, 5) - 0.5) * 0.16 + (hash1((x >> 1) + (y >> 1) * 977, 6) - 0.5) * 0.08;
      let k = 1 + fib - Math.max(0, 6 - sd) * 0.02;
      const stitch = Math.abs(sd - 11) < 1.3 && Math.sin(x * 0.55) * Math.sin(y * 0.55) > -0.1;
      if (stitch) k = 1.45;
      d[i * 4] = Math.min(255, color[0] * 255 * k);
      d[i * 4 + 1] = Math.min(255, color[1] * 255 * k);
      d[i * 4 + 2] = Math.min(255, color[2] * 255 * k);
      d[i * 4 + 3] = a * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Fish sprites, head on the left. */
export function fishCanvas(species: number): HTMLCanvasElement {
  const { c, ctx } = makeCanvas(160, 106);
  const cy = 53;
  const cols = [
    ['#ff9a3c', '#e2541c', '#fff1e0'],
    ['#4a7fd8', '#22408f', '#cfe0ff'],
    ['#e9e6d8', '#9a9a8c', '#ffffff'],
  ][species];
  // tail
  ctx.fillStyle = species === 1 ? '#f2c230' : cols[1];
  ctx.beginPath();
  ctx.moveTo(104, cy);
  ctx.quadraticCurveTo(130, cy - 10, 156, cy - 30);
  ctx.quadraticCurveTo(146, cy, 156, cy + 30);
  ctx.quadraticCurveTo(130, cy + 10, 104, cy);
  ctx.fill();
  // dorsal and anal fins
  ctx.fillStyle = cols[1];
  ctx.beginPath();
  ctx.moveTo(38, cy - 18);
  ctx.quadraticCurveTo(70, cy - 44, 96, cy - 14);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(60, cy + 16);
  ctx.quadraticCurveTo(80, cy + 34, 96, cy + 12);
  ctx.fill();
  // body
  const g = ctx.createLinearGradient(0, cy - 26, 0, cy + 26);
  g.addColorStop(0, cols[1]);
  g.addColorStop(0.45, cols[0]);
  g.addColorStop(1, cols[2]);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(58, cy, 54, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.clip();
  if (species === 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(30, cy - 30, 9, 60);
    ctx.fillRect(68, cy - 30, 9, 60);
  } else if (species === 2) {
    ctx.fillStyle = 'rgba(220,40,40,0.75)';
    ctx.fillRect(10, cy - 3, 100, 5);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.ellipse(48, cy - 12, 36, 6, -0.05, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // gill and eye
  ctx.strokeStyle = 'rgba(0,0,0,0.2)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(30, cy, 16, -0.9, 0.9);
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(18, cy - 5, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#111';
  ctx.beginPath();
  ctx.arc(17, cy - 5, 3.6, 0, Math.PI * 2);
  ctx.fill();
  return c;
}

/** A blade cross-section: soft edges and a darker midrib. */
export function bladeCanvas(): HTMLCanvasElement {
  const { c, ctx } = makeCanvas(16, 4);
  const img = ctx.createImageData(16, 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 16; x++) {
      const u = (x + 0.5) / 16;
      const a = Math.min(1, (1 - Math.abs(u - 0.5) * 2) * 3);
      const mid = 1 - Math.exp(-((u - 0.5) ** 2) / 0.004) * 0.25;
      const i = (y * 16 + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255 * mid;
      img.data[i + 3] = 255 * a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
