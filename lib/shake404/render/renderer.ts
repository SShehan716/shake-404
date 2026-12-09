import { bytesTexture, canvasTexture, program, type GL, type Program } from '../core/gl';
import type { Rect } from '../core/math';
import type { Glyph } from './glyph';
import * as S from './shaders';

export type RGB = [number, number, number];

/** How the medium and the small things in it look. */
export interface Look {
  /** 0 none, 2 sand, 3 particle water */
  mode: 0 | 2 | 3;
  band: number;
  abs: RGB;
  scat: RGB;
  thick: number;
  caus: number;
  rays: number;
  sandA: RGB;
  sandB: RGB;
  haze: number;
  glass: number;
  /** Brightness of the highlight along the water's edges (particle water). */
  rim: number;
  pageBg: RGB;
  grain: RGB;
  rain: RGB;
}

/**
 * Two passes. The scene (backdrop, digits, cloth, fish, plants) is drawn into an
 * offscreen texture; one full-screen pass then puts the water or sand over it
 * (refraction, absorption, caustics, the surface, the glass). Particles go last.
 */
export class Renderer {
  readonly gl: GL;
  W = 1;
  H = 1;
  scale = 1;
  private readonly fbo: WebGLFramebuffer;
  private sceneTex: WebGLTexture | null = null;
  private backTex: WebGLTexture | null = null;
  private readonly surfTex: WebGLTexture;
  readonly white: WebGLTexture;
  private readonly pBlit: Program;
  private readonly pMesh: Program;
  private readonly pComp: Program;
  private readonly pPart: Program;
  private readonly meshVao: WebGLVertexArrayObject;
  private readonly meshVbo: WebGLBuffer;
  private readonly meshIbo: WebGLBuffer;
  private readonly partVao: WebGLVertexArrayObject;
  private readonly partVbo: WebGLBuffer;
  private readonly sdfTex = new Map<Glyph, WebGLTexture>();
  private readonly pDigit3: Program;
  private readonly pSplat: Program;
  private readonly splatVao: WebGLVertexArrayObject;
  private readonly splatVbo: WebGLBuffer;
  private readonly fluidFbo: WebGLFramebuffer;
  private fluidTex: WebGLTexture | null = null;
  private readonly floatTarget: boolean;
  /** Density at the water's edge in the splat field (depends on the target's precision). */
  private fluidT = 0.42;
  private surfCols = 1;
  /** Page background (linear 0–1), for glass outside the tank. */
  pageBg: RGB = [1, 1, 1];

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.pBlit = program(gl, S.FULLSCREEN_VS, S.BLIT_FS);
    this.pMesh = program(gl, S.MESH_VS, S.MESH_FS);
    this.pComp = program(gl, S.FULLSCREEN_VS, S.COMPOSITE_FS);
    this.pPart = program(gl, S.PARTICLE_VS, S.PARTICLE_FS);
    this.pDigit3 = program(gl, S.DIGIT3D_VS, S.DIGIT3D_FS);
    this.pSplat = program(gl, S.SPLAT_VS, S.SPLAT_FS);
    this.fbo = gl.createFramebuffer()!;
    this.fluidFbo = gl.createFramebuffer()!;
    this.floatTarget = !!gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('EXT_float_blend');

    this.surfTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.surfTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.white = bytesTexture(gl, new Uint8Array([255, 255, 255, 255]), 1, 1);

    this.meshVao = gl.createVertexArray()!;
    this.meshVbo = gl.createBuffer()!;
    this.meshIbo = gl.createBuffer()!;
    gl.bindVertexArray(this.meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshVbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.meshIbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);

    this.partVao = gl.createVertexArray()!;
    this.partVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(1, 1);

    this.splatVao = gl.createVertexArray()!;
    this.splatVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.splatVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.splatVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
  }

  /** Frees the GPU context right away instead of waiting for garbage collection. */
  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  resize(W: number, H: number, scale: number): void {
    const pw = Math.max(1, Math.round(W * scale));
    const ph = Math.max(1, Math.round(H * scale));
    this.W = W;
    this.H = H;
    this.scale = scale;
    if (this.canvas.width === pw && this.canvas.height === ph && this.sceneTex) return;
    this.canvas.width = pw;
    this.canvas.height = ph;
    const gl = this.gl;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    this.sceneTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);

    // the water's density field, at half resolution (it is smooth by construction)
    if (this.fluidTex) gl.deleteTexture(this.fluidTex);
    this.fluidTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.fluidTex);
    const fw = Math.max(1, Math.round(pw / 2));
    const fh = Math.max(1, Math.round(ph / 2));
    if (this.floatTarget) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, fw, fh, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fw, fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fluidFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fluidTex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Splats water particles (x, y, foam, speed) into the density field. The
   * Gaussian is normalized so the inside of the water reads about 1 on a
   * hexagonal packing of spacing 2r; without float targets it is scaled down to
   * stay in 8 bits.
   */
  splat(data: Float32Array, n: number, r: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fluidFbo);
    gl.viewport(0, 0, Math.max(1, Math.round(this.canvas.width / 2)), Math.max(1, Math.round(this.canvas.height / 2)));
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!n) return;
    const d = 2 * r;
    const sig = 0.95 * d;
    const K = (2 * Math.PI * sig * sig) / (0.866 * d * d);
    const gain = this.floatTarget ? 1 : 0.25;
    this.fluidT = 0.42 * gain;
    gl.enable(gl.BLEND);
    gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    const u = this.pSplat.u;
    gl.useProgram(this.pSplat.p);
    gl.bindVertexArray(this.splatVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.splatVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * 4), gl.DYNAMIC_DRAW);
    gl.uniform2f(u.uRes, this.W, this.H);
    gl.uniform1f(u.uR, sig * 3);
    gl.uniform1f(u.uSig, sig);
    gl.uniform1f(u.uK, K);
    gl.uniform1f(u.uSharp, 0.62 * d);
    gl.uniform1f(u.uGain, gain);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /**
   * Draws a digit as a ray-marched solid. eye: (x, y, -F) in stage px with z into
   * the screen; hz: half thickness; bevel: edge radius.
   */
  digit3d(g: Glyph, x: number, y: number, a: number, mat: number, col: RGB, eye: [number, number, number], hz: number, bevel: number, time: number): void {
    const gl = this.gl;
    let t = this.sdfTex.get(g);
    if (!t) {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      const data = new Float32Array(g.sdf.length);
      for (let i = 0; i < data.length; i++) data[i] = Math.max(-64, Math.min(64, g.sdf[i]));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, g.tw, g.th, 0, gl.RED, gl.FLOAT, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.sdfTex.set(g, t);
    }
    // the projected bounds of the box around the digit
    const F = -eye[2];
    const c = Math.cos(a);
    const s = Math.sin(a);
    const hw = g.w / 2;
    const hh = g.h / 2;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const lx of [-hw - g.comX, hw - g.comX]) {
      for (const ly of [-hh - g.comY, hh - g.comY]) {
        const wx = x + c * lx - s * ly;
        const wy = y + s * lx + c * ly;
        for (const z of [-hz, hz]) {
          const k = F / (F + z);
          const sx = eye[0] + (wx - eye[0]) * k;
          const sy = eye[1] + (wy - eye[1]) * k;
          x0 = Math.min(x0, sx);
          y0 = Math.min(y0, sy);
          x1 = Math.max(x1, sx);
          y1 = Math.max(y1, sy);
        }
      }
    }
    const u = this.pDigit3.u;
    gl.useProgram(this.pDigit3.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.backTex ?? this.white);
    gl.uniform1i(u.uSdf, 0);
    gl.uniform1i(u.uBack, 1);
    gl.uniform2f(u.uRes, this.W, this.H);
    gl.uniform4f(u.uRect, x0 - 2, y0 - 2, x1 + 2, y1 + 2);
    gl.uniform2f(u.uTex, g.tw, g.th);
    gl.uniform1f(u.uScale, g.scale);
    gl.uniform2f(u.uCom, g.comX, g.comY);
    gl.uniform2f(u.uPos, x, y);
    gl.uniform1f(u.uAng, a);
    gl.uniform1f(u.uHz, hz);
    gl.uniform1f(u.uBevel, bevel);
    gl.uniform3f(u.uEye, eye[0], eye[1], eye[2]);
    gl.uniform1i(u.uMat, mat);
    gl.uniform3f(u.uCol, col[0], col[1], col[2]);
    gl.uniform3fv(u.uBg, this.pageBg);
    gl.uniform1f(u.uTime, time);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  setBackdrop(c: HTMLCanvasElement): void {
    this.backTex = canvasTexture(this.gl, c, { mip: true }, this.backTex);
  }

  texture(c: HTMLCanvasElement, mip = true): WebGLTexture {
    return canvasTexture(this.gl, c, { mip });
  }

  deleteTexture(t: WebGLTexture | null): void {
    if (t) this.gl.deleteTexture(t);
  }

  beginScene(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.backTex) {
      gl.useProgram(this.pBlit.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.backTex);
      gl.uniform1i(this.pBlit.u.uTex, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  forgetGlyphs(): void {
    for (const t of this.sdfTex.values()) this.gl.deleteTexture(t);
    this.sdfTex.clear();
  }

  mesh(tex: WebGLTexture, verts: Float32Array, idx: Uint16Array, nIdx: number, tint: [number, number, number, number] = [1, 1, 1, 1], shadow = 0, off: [number, number] = [0, 0]): void {
    if (!nIdx) return;
    const gl = this.gl;
    const u = this.pMesh.u;
    gl.useProgram(this.pMesh.p);
    gl.bindVertexArray(this.meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshVbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx.subarray(0, nIdx), gl.DYNAMIC_DRAW);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(u.uTex, 0);
    gl.uniform2f(u.uRes, this.W, this.H);
    gl.uniform2f(u.uOff, off[0], off[1]);
    gl.uniform4f(u.uTint, tint[0], tint[1], tint[2], tint[3]);
    gl.uniform1f(u.uShadow, shadow);
    gl.drawElements(gl.TRIANGLES, nIdx, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  composite(look: Look, surf: Float32Array | null, cols: number, tank: Rect, time: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.surfTex);
    if (surf) {
      if (cols !== this.surfCols) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, 1, 0, gl.RGBA, gl.FLOAT, surf);
        this.surfCols = cols;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, 1, gl.RGBA, gl.FLOAT, surf);
      }
    }
    const u = this.pComp.u;
    gl.useProgram(this.pComp.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(u.uScene, 0);
    gl.uniform1i(u.uSurf, 1);
    gl.uniform2f(u.uRes, this.W, this.H);
    gl.uniform4f(u.uTank, tank.x0, tank.y0, tank.x1, tank.y1);
    gl.uniform1i(u.uMode, surf ? look.mode : 0);
    gl.uniform1i(u.uCols, this.surfCols);
    gl.uniform1f(u.uTime, time);
    gl.uniform1f(u.uBand, look.band);
    gl.uniform3fv(u.uAbs, look.abs);
    gl.uniform3fv(u.uScat, look.scat);
    gl.uniform1f(u.uThick, look.thick);
    gl.uniform1f(u.uCaus, look.caus);
    gl.uniform1f(u.uRays, look.rays);
    gl.uniform3fv(u.uSandA, look.sandA);
    gl.uniform3fv(u.uSandB, look.sandB);
    gl.uniform1f(u.uHaze, look.haze);
    gl.uniform1f(u.uGlass, look.glass);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fluidTex);
    gl.uniform1i(u.uFluid, 2);
    gl.uniform1f(u.uT, this.fluidT);
    gl.uniform3fv(u.uBg, look.pageBg);
    gl.uniform1f(u.uRim, look.rim);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  particles(data: Float32Array, n: number, look: Look): void {
    if (!n) return;
    const gl = this.gl;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const u = this.pPart.u;
    gl.useProgram(this.pPart.p);
    gl.bindVertexArray(this.partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * 8), gl.DYNAMIC_DRAW);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(u.uScene, 0);
    gl.uniform2f(u.uRes, this.W, this.H);
    gl.uniform3fv(u.uBg, look.pageBg);
    gl.uniform3fv(u.uGrain, look.grain);
    gl.uniform3fv(u.uRain, look.rain);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
  }
}
