/**
 * Computes the column-major 3x3 inverse (adjugate) homography matrix mapping
 * normalized projector screen coordinates (x, y) in [0, 1]^2 to unit video UV [0, 1]^2
 * for an arbitrary 4-corner quad [P1(top-left), P2(top-right), P3(bottom-right), P4(bottom-left)].
 */
export function computeInverseHomographyMat3(corners, out = new Float32Array(9)) {
  const x0 = corners[0].x, y0 = corners[0].y;
  const x1 = corners[1].x, y1 = corners[1].y;
  const x2 = corners[2].x, y2 = corners[2].y;
  const x3 = corners[3].x, y3 = corners[3].y;

  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const sx = x0 - x1 + x2 - x3;

  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const sy = y0 - y1 + y2 - y3;

  const denom = dx1 * dy2 - dx2 * dy1;
  let g = 0;
  let h = 0;
  if (Math.abs(denom) > 1e-7) {
    g = (sx * dy2 - dx2 * sy) / denom;
    h = (dx1 * sy - sx * dy1) / denom;
  }

  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + h * x3;
  const c = x0;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + h * y3;
  const f = y0;

  // Adjugate of H = [[a, b, c], [d, e, f], [g, h, 1]]
  const m00 = e - f * h;
  const m01 = c * h - b;
  const m02 = b * f - c * e;

  const m10 = f * g - d;
  const m11 = a - c * g;
  const m12 = c * d - a * f;

  const m20 = d * h - e * g;
  const m21 = b * g - a * h;
  const m22 = a * e - b * d;

  // WebGL column-major order
  out[0] = m00; out[1] = m10; out[2] = m20;
  out[3] = m01; out[4] = m11; out[5] = m21;
  out[6] = m02; out[7] = m12; out[8] = m22;
  return out;
}

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vScreenUv;
void main() {
  // Convert clip space [-1..1] to top-left origin [0..1]
  vScreenUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vScreenUv;
out vec4 fragColor;

uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform sampler2D uTexDjs;
uniform mat3 uInvH;
uniform float uCrossfader;
uniform int uBlendMode;     // 0 = MIX, 1 = ADD, 2 = LUMA
uniform float uDjsWeight;
uniform int uShowGrid;

void main() {
  vec3 q = uInvH * vec3(vScreenUv, 1.0);
  if (abs(q.z) < 1e-6) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec2 uv = q.xy / q.z;

  // Black matte outside mapped surface polygon (zero projector spill)
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 colA = texture(uTexA, uv).rgb;
  vec3 colB = texture(uTexB, uv).rgb;
  vec3 mixed;

  if (uBlendMode == 1) {
    // Additive / Screen energy blend
    float wA = clamp(1.0 - max(0.0, uCrossfader - 0.5) * 2.0, 0.0, 1.0);
    float wB = clamp(min(1.0, uCrossfader * 2.0), 0.0, 1.0);
    mixed = clamp(colA * wA + colB * wB, 0.0, 1.0);
  } else if (uBlendMode == 2) {
    // Luma Key blend
    float lumaB = dot(colB, vec3(0.299, 0.587, 0.114));
    float mask = smoothstep(0.12, 0.65, lumaB * uCrossfader * 1.35);
    mixed = mix(colA, colB, clamp(max(mask, uCrossfader * 0.85), 0.0, 1.0));
  } else {
    // Classic linear crossfade
    mixed = mix(colA, colB, uCrossfader);
  }

  if (uDjsWeight > 0.01) {
    vec3 colDjs = texture(uTexDjs, uv).rgb;
    mixed = clamp(mixed + colDjs * uDjsWeight, 0.0, 1.0);
  }

  if (uShowGrid == 1) {
    vec2 g = abs(fract(uv * 8.0 - 0.5) - 0.5) / fwidth(uv * 8.0);
    float line = 1.0 - min(min(g.x, g.y), 1.0);
    float border = (uv.x < 0.006 || uv.x > 0.994 || uv.y < 0.009 || uv.y > 0.991) ? 1.0 : 0.0;
    float center = (abs(uv.x - 0.5) < 0.003 || abs(uv.y - 0.5) < 0.005) ? 1.0 : 0.0;
    mixed = mix(mixed, vec3(0.02, 0.72, 0.84), line * 0.55);
    mixed = mix(mixed, vec3(0.98, 0.45, 0.09), max(border, center * 0.8));
  }

  fragColor = vec4(mixed, 1.0);
}
`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`WebGL shader error: ${info}`);
  }
  return sh;
}

function createVideoTexture(gl, unitIndex) {
  gl.activeTexture(gl.TEXTURE0 + unitIndex);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  // Seed 1x1 black pixel before video first decodes
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([0, 0, 0, 255])
  );
  return tex;
}

/**
 * High-efficiency single-pass WebGL2 Dual-Deck + DJS-1000 4-Corner Surface Mapper
 * (with automatic Canvas2D fallback for headless environments without WebGL2).
 */
export class WebGLSurfaceMapper {
  constructor(canvas) {
    this.canvas = canvas;
    this.invH = new Float32Array(9);
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });

    if (this.gl) {
      this.#initWebGL(this.gl);
    } else {
      this.ctx2d = canvas.getContext('2d');
    }
  }

  #initWebGL(gl) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'WebGL link failed');
    }
    gl.useProgram(prog);
    this.program = prog;

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;

    this.texA = createVideoTexture(gl, 0);
    this.texB = createVideoTexture(gl, 1);
    this.texDjs = createVideoTexture(gl, 2);

    gl.uniform1i(gl.getUniformLocation(prog, 'uTexA'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTexB'), 1);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTexDjs'), 2);

    this.uInvH = gl.getUniformLocation(prog, 'uInvH');
    this.uCrossfader = gl.getUniformLocation(prog, 'uCrossfader');
    this.uBlendMode = gl.getUniformLocation(prog, 'uBlendMode');
    this.uDjsWeight = gl.getUniformLocation(prog, 'uDjsWeight');
    this.uShowGrid = gl.getUniformLocation(prog, 'uShowGrid');
  }

  #uploadVideo(unitIndex, tex, videoEl) {
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unitIndex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, videoEl);
  }

  render({
    videoA,
    videoB,
    videoDjs,
    corners,
    crossfader = 0,
    blendMode = 'mix',
    djsWeight = 0,
    showGrid = false,
  }) {
    if (this.gl) {
      const gl = this.gl;
      if (
        this.canvas.width !== this.canvas.clientWidth * (window.devicePixelRatio || 1) &&
        this.canvas.clientWidth > 0
      ) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
        this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
      }

      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.#uploadVideo(0, this.texA, videoA);
      this.#uploadVideo(1, this.texB, videoB);
      if (djsWeight > 0.01) {
        this.#uploadVideo(2, this.texDjs, videoDjs);
      }

      computeInverseHomographyMat3(corners, this.invH);
      const blendInt = blendMode === 'add' ? 1 : blendMode === 'luma' ? 2 : 0;

      gl.useProgram(this.program);
      gl.bindVertexArray(this.vao);
      gl.uniformMatrix3fv(this.uInvH, false, this.invH);
      gl.uniform1f(this.uCrossfader, crossfader);
      gl.uniform1i(this.uBlendMode, blendInt);
      gl.uniform1f(this.uDjsWeight, djsWeight);
      gl.uniform1i(this.uShowGrid, showGrid ? 1 : 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    // Fallback Canvas2D compositor
    if (this.ctx2d) {
      const ctx = this.ctx2d;
      const w = this.canvas.width;
      const h = this.canvas.height;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(corners[0].x * w, corners[0].y * h);
      ctx.lineTo(corners[1].x * w, corners[1].y * h);
      ctx.lineTo(corners[2].x * w, corners[2].y * h);
      ctx.lineTo(corners[3].x * w, corners[3].y * h);
      ctx.closePath();
      ctx.clip();
      if (videoA && videoA.readyState >= 2) {
        ctx.globalAlpha = 1 - crossfader;
        ctx.drawImage(videoA, 0, 0, w, h);
      }
      if (videoB && videoB.readyState >= 2 && crossfader > 0) {
        ctx.globalAlpha = crossfader;
        ctx.drawImage(videoB, 0, 0, w, h);
      }
      ctx.restore();
    }
  }
}
