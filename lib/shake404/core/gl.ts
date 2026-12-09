export type GL = WebGL2RenderingContext;

export interface Program {
  p: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

export function program(gl: GL, vs: string, fs: string): Program {
  const p = gl.createProgram();
  if (!p) throw new Error('createProgram failed');
  const shaders: WebGLShader[] = [];
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type);
    if (!s) throw new Error('createShader failed');
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader compile error:\n${gl.getShaderInfoLog(s)}`);
    }
    gl.attachShader(p, s);
    shaders.push(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Program link error:\n${gl.getProgramInfoLog(p)}`);
  }
  for (const s of shaders) gl.deleteShader(s);
  const u: Program['u'] = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    if (!info) continue;
    u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

export interface TexOptions {
  mip?: boolean;
  nearest?: boolean;
  repeat?: boolean;
}

/** Uploads a canvas (premultiplied, top row first: v = 0 is the top). */
export function canvasTexture(gl: GL, src: TexImageSource, opts: TexOptions = {}, reuse?: WebGLTexture | null): WebGLTexture {
  const t = reuse ?? gl.createTexture();
  if (!t) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  setParams(gl, opts);
  if (opts.mip) gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}

/** Uploads raw RGBA8 bytes (not premultiplied). */
export function bytesTexture(gl: GL, data: Uint8Array, w: number, h: number, opts: TexOptions = {}): WebGLTexture {
  const t = gl.createTexture();
  if (!t) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  setParams(gl, opts);
  if (opts.mip) gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}

function setParams(gl: GL, o: TexOptions): void {
  const mag = o.nearest ? gl.NEAREST : gl.LINEAR;
  const min = o.nearest ? gl.NEAREST : o.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR;
  const wrap = o.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
}
