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

/**
 * Bitmask constants for stackable Build-Up & Impact GPU FX.
 */
export const FX_BITS = Object.freeze({
  NEON_EDGE: 1 << 0,
  LIGHTBEAM: 1 << 1,
  STROBE_ROLL: 1 << 2,
  TUNNEL_ZOOM: 1 << 3,
  RGB_PRISM: 1 << 4,
  SLICE_GLITCH: 1 << 5,
  KALEIDO: 1 << 6,
  LED_MATRIX: 1 << 7,
});

/**
 * Bitmask constants for the 8 Embedded GPU Pad Visualizations (S2 MK3 Left Pads).
 */
export const PAD_VISUAL_BITS = Object.freeze({
  LASER_FAN: 1 << 0,
  SHOCKWAVE: 1 << 1,
  CYBER_GRID: 1 << 2,
  MANDALA: 1 << 3,
  WARP_TUNNEL: 1 << 4,
  BLINDER: 1 << 5,
  STARBURST: 1 << 6,
  ACID_PLASMA: 1 << 7,
});

export const DEFAULT_FX_RENDER_STATE = Object.freeze({
  mask: 0,
  intensity: 0.72,
  subParam: 0.5,
  resonance: 0.45,
  beatDiv: 1.0,
  beatFloat: 0.0,
  releaseFlash: 0.0,
});

export const DEFAULT_PAD_VISUAL_STATE = Object.freeze({
  mask: 0,
  mix: 0.85,
  triggerPhase: 0.0, // 0..1 one-shot expansion envelope on pad hit
  opacityA: 1.0,
  opacityB: 1.0,
});

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vScreenUv;
void main() {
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

// Per-deck channel upfaders (S2 MK3 Channel 1 & 2 volume faders)
uniform float uOpacityA;
uniform float uOpacityB;

// Embedded GPU Pad Visualizations (S2 MK3 Left 8 Pads)
uniform int uPadMask;
uniform float uPadMix;
uniform float uPadPulse;

// Stage FX Rack uniforms
uniform int uFxMask;
uniform float uFxIntensity;
uniform float uFxSub;
uniform float uFxResonance;
uniform float uFxBeatDiv;
uniform float uFxBeatFloat;
uniform float uFxReleaseFlash;

const float PI = 3.14159265359;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

/**
 * Generates real-time BPM-locked procedural visualizations for active S2 Pads (1..8).
 */
vec3 evalEmbeddedPadVisuals(vec2 uv, float beatFloat, float kickDecay) {
  if (uPadMask == 0 || uPadMix <= 0.01) return vec3(0.0);

  vec3 acc = vec3(0.0);
  vec2 p = (uv - 0.5) * vec2(1.7778, 1.0); // Aspect-corrected centered coords
  float r = length(p);
  float ang = atan(p.y, p.x);

  // Pad 1: LASER FAN (Sweeping club laser beams & horizon scanline)
  if ((uPadMask & 1) != 0) {
    vec2 origin = vec2(p.x, uv.y - 0.96);
    float fanAng = atan(origin.y, origin.x);
    float sweep = sin(fanAng * 14.0 + sin(beatFloat * PI * 0.5) * 4.5);
    float beams = pow(max(0.0, sweep), 14.0) * smoothstep(1.3, 0.05, length(origin));
    float horizon = exp(-abs(uv.y - 0.5 + 0.18 * sin(beatFloat * PI * 0.5)) * 55.0);
    acc += vec3(0.05, 0.92, 1.0) * beams * (0.7 + 0.5 * kickDecay);
    acc += vec3(0.1, 1.0, 0.75) * horizon * 0.8;
  }

  // Pad 2: SHOCKWAVE (Expanding neon impact rings on pad hit + beat)
  if ((uPadMask & 2) != 0) {
    float waveRadius = fract(uPadPulse) * 0.95;
    float beatRadius = fract(beatFloat * 0.5) * 0.9;
    float ring1 = exp(-abs(r - waveRadius) * 36.0) * (1.0 - fract(uPadPulse) * 0.65);
    float ring2 = exp(-abs(r - beatRadius) * 28.0) * 0.65;
    acc += vec3(1.0, 0.46, 0.08) * ring1 * 1.4 + vec3(0.06, 0.82, 0.98) * ring2;
  }

  // Pad 3: CYBER GRID (3D architectural perspective room wireframe rushing at BPM)
  if ((uPadMask & 4) != 0) {
    vec2 box = abs(p) / vec2(0.8889, 0.5);
    float depth = max(box.x, box.y);
    float z = 1.0 / max(0.06, depth);
    float zGrid = abs(fract(z * 0.55 - beatFloat * 0.5) - 0.5);
    float zLine = smoothstep(0.07, 0.0, zGrid) * smoothstep(0.05, 0.25, depth);
    float spokes = smoothstep(0.035, 0.0, abs(fract((ang / PI) * 6.0) - 0.5));
    float frame = smoothstep(0.03, 0.0, abs(depth - 0.42));
    vec3 gridCol = vec3(0.04, 0.85, 0.98) * (zLine + spokes * 0.55 * smoothstep(0.08, 0.3, depth));
    gridCol += vec3(0.98, 0.48, 0.1) * frame * (0.6 + 0.5 * kickDecay);
    acc += gridCol;
  }

  // Pad 4: MANDALA (Sacred geometry harmonic petal rings)
  if ((uPadMask & 8) != 0) {
    float petals = 0.34 + 0.12 * cos(ang * 6.0 + beatFloat * 0.8) + 0.06 * sin(ang * 12.0 - beatFloat * 1.6);
    float geo1 = exp(-abs(r - petals) * 38.0);
    float geo2 = exp(-abs(r - petals * 0.58) * 42.0);
    acc += vec3(0.08, 0.95, 0.68) * geo1 + vec3(0.98, 0.65, 0.12) * geo2;
  }

  // Pad 5: WARP TUNNEL (Infinite circular/hex corridor rings flying outward)
  if ((uPadMask & 16) != 0) {
    float invR = 0.32 / max(0.04, r);
    float rings = pow(0.5 + 0.5 * cos(invR * 6.0 - beatFloat * PI * 2.0), 10.0);
    float maskCenter = smoothstep(0.04, 0.16, r);
    acc += mix(vec3(0.04, 0.78, 1.0), vec3(0.98, 0.42, 0.12), fract(invR * 0.25)) * rings * maskCenter * 1.25;
  }

  // Pad 6: BLINDER (Concert stage vertical strobe bars synced to 1/8 notes)
  if ((uPadMask & 32) != 0) {
    float gate = step(fract(beatFloat * 2.0), 0.45);
    float colIdx = floor(uv.x * 8.0);
    float alt = mod(colIdx + floor(beatFloat * 2.0), 2.0);
    float barShape = smoothstep(0.45, 0.15, abs(fract(uv.x * 8.0) - 0.5));
    acc += vec3(1.0, 0.86, 0.62) * barShape * gate * (0.45 + 0.55 * alt);
  }

  // Pad 7: STARBURST (Radial spark rays shooting outward on beat)
  if ((uPadMask & 64) != 0) {
    float rayId = floor((ang + PI) / (2.0 * PI) * 32.0);
    float raySeed = hash11(rayId * 19.7);
    float travel = fract(beatFloat * (0.5 + raySeed * 0.75) + raySeed);
    float spark = exp(-abs(r - travel * 0.95) * 30.0) *
                  smoothstep(0.38, 0.05, abs(fract((ang + PI) / (2.0 * PI) * 32.0) - 0.5));
    acc += mix(vec3(1.0, 0.55, 0.12), vec3(0.2, 0.95, 1.0), raySeed) * spark * 1.5;
  }

  // Pad 8: ACID PLASMA (Topographic neon isoline contour waves)
  if ((uPadMask & 128) != 0) {
    float field = sin(p.x * 6.5 + beatFloat * 1.5) +
                  cos(p.y * 6.5 - beatFloat * 1.2) +
                  sin((p.x + p.y) * 5.0 + beatFloat * 0.9);
    float iso = smoothstep(0.14, 0.0, abs(fract(field * 1.1) - 0.5));
    acc += mix(vec3(0.06, 0.92, 0.58), vec3(0.05, 0.75, 0.98), 0.5 + 0.5 * sin(field)) * iso * 0.95;
  }

  return clamp(acc * uPadMix, 0.0, 1.0);
}

vec3 sampleMixedDeck(vec2 uv, float beatFloat, float kickDecay) {
  vec2 cUv = clamp(uv, 0.0, 1.0);
  vec3 colA = texture(uTexA, cUv).rgb * clamp(uOpacityA, 0.0, 1.0);
  vec3 colB = texture(uTexB, cUv).rgb * clamp(uOpacityB, 0.0, 1.0);
  vec3 mixed;

  if (uBlendMode == 1) {
    float wA = clamp(1.0 - max(0.0, uCrossfader - 0.5) * 2.0, 0.0, 1.0);
    float wB = clamp(min(1.0, uCrossfader * 2.0), 0.0, 1.0);
    mixed = clamp(colA * wA + colB * wB, 0.0, 1.0);
  } else if (uBlendMode == 2) {
    float lumaB = dot(colB, vec3(0.299, 0.587, 0.114));
    float mask = smoothstep(0.12, 0.65, lumaB * uCrossfader * 1.35);
    mixed = mix(colA, colB, clamp(max(mask, uCrossfader * 0.85), 0.0, 1.0));
  } else {
    mixed = mix(colA, colB, uCrossfader);
  }

  if (uDjsWeight > 0.01) {
    vec3 colDjs = texture(uTexDjs, cUv).rgb;
    mixed = clamp(mixed + colDjs * uDjsWeight, 0.0, 1.0);
  }

  // Layer Embedded Pad Visualizations additively/screen over MP4 (or solo when MP4 is dark)
  if (uPadMask != 0 && uPadMix > 0.01) {
    vec3 padCol = evalEmbeddedPadVisuals(cUv, beatFloat, kickDecay);
    mixed = clamp(mixed + padCol - mixed * padCol * 0.35, 0.0, 1.0);
  }

  return mixed;
}

void main() {
  vec3 q = uInvH * vec3(vScreenUv, 1.0);
  if (abs(q.z) < 1e-6) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec2 rawUv = q.xy / q.z;

  // Matte black outside 4-corner mapped quad (zero projector light spill)
  if (rawUv.x < 0.0 || rawUv.x > 1.0 || rawUv.y < 0.0 || rawUv.y > 1.0) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec2 uv = rawUv;
  float amt = clamp(uFxIntensity, 0.0, 1.0);
  float divBeats = max(0.125, uFxBeatDiv);
  float divPhase = fract(uFxBeatFloat / divBeats);
  float kickDecay = pow(1.0 - fract(uFxBeatFloat), 2.2);

  // --- UV-SPACE GEOMETRY FX ---

  // 7. KALEIDO (6- to 10-way polar mirror symmetry)
  if ((uFxMask & 64) != 0 && amt > 0.01) {
    vec2 centered = uv - 0.5;
    float r = length(centered);
    float angle = atan(centered.y, centered.x) + uFxBeatFloat * 0.15 * uFxSub;
    float slices = floor(4.0 + uFxSub * 6.0);
    float sector = (2.0 * PI) / slices;
    angle = mod(angle, sector);
    angle = abs(angle - sector * 0.5);
    vec2 kUv = vec2(cos(angle), sin(angle)) * r + 0.5;
    uv = mix(uv, clamp(kUv, 0.0, 1.0), amt);
  }

  // 4. TUNNEL ZOOM (Beat-pulsing spiral vortex riser)
  if ((uFxMask & 8) != 0 && amt > 0.01) {
    vec2 c = uv - 0.5;
    float dist = length(c);
    float twist = amt * (0.65 + uFxResonance * 1.2) * (1.0 - dist) * sin(divPhase * 2.0 * PI);
    float s = sin(twist);
    float co = cos(twist);
    c = mat2(co, -s, s, co) * c;
    float zoomFactor = 1.0 - amt * (0.32 + 0.18 * kickDecay);
    uv = clamp(c * zoomFactor + 0.5, 0.0, 1.0);
  }

  // 6. SLICE GLITCH (Quantized horizontal block tearing)
  float glitchShiftRgb = 0.0;
  if ((uFxMask & 32) != 0 && amt > 0.01) {
    float stepSeed = floor(uFxBeatFloat / divBeats);
    float bandCount = floor(8.0 + uFxSub * 22.0);
    float band = floor(uv.y * bandCount);
    float rnd = hash11(band * 17.3 + stepSeed * 43.7);
    float gate = step(1.0 - amt * 0.72, rnd);
    float offset = (rnd - 0.5) * 0.24 * amt * gate;
    uv.x = fract(uv.x + offset);
    glitchShiftRgb = offset * 0.45;
  }

  // 8. LED MATRIX (Hardware circular LED wall rasterizer)
  float ledMask = 1.0;
  if ((uFxMask & 128) != 0 && amt > 0.01) {
    float cells = mix(160.0, 36.0, amt * (0.55 + 0.45 * uFxSub));
    vec2 grid = vec2(cells, cells * 0.5625);
    vec2 cellUv = fract(uv * grid) - 0.5;
    uv = (floor(uv * grid) + 0.5) / grid;
    float dotDist = length(cellUv);
    float circle = 1.0 - smoothstep(0.34, 0.47, dotDist);
    ledMask = mix(1.0, circle, amt);
  }

  // --- COLOR & MULTI-TAP OPTICAL FX ---

  // Base sample or 5. RGB PRISM (Kick-envelope chromatic separation)
  vec3 mixed;
  if (((uFxMask & 16) != 0 && amt > 0.01) || abs(glitchShiftRgb) > 0.001) {
    vec2 dir = uv - 0.5;
    float prismAmt = ((uFxMask & 16) != 0)
      ? amt * (0.016 + 0.036 * kickDecay * (0.5 + uFxResonance))
      : 0.0;
    vec2 shift = dir * prismAmt + vec2(glitchShiftRgb, 0.0);
    float rCh = sampleMixedDeck(uv + shift, uFxBeatFloat, kickDecay).r;
    float gCh = sampleMixedDeck(uv, uFxBeatFloat, kickDecay).g;
    float bCh = sampleMixedDeck(uv - shift, uFxBeatFloat, kickDecay).b;
    mixed = vec3(rCh, gCh, bCh);
  } else {
    mixed = sampleMixedDeck(uv, uFxBeatFloat, kickDecay);
  }

  // 1. NEON EDGE (High-pass Sobel wireframe washout sweep)
  if ((uFxMask & 1) != 0 && amt > 0.01) {
    vec2 texel = vec2(1.0 / 640.0, 1.0 / 360.0) * (1.0 + uFxResonance * 1.6);
    vec3 tl = sampleMixedDeck(uv + vec2(-texel.x, -texel.y), uFxBeatFloat, kickDecay);
    vec3 tr = sampleMixedDeck(uv + vec2(texel.x, -texel.y), uFxBeatFloat, kickDecay);
    vec3 bl = sampleMixedDeck(uv + vec2(-texel.x, texel.y), uFxBeatFloat, kickDecay);
    vec3 br = sampleMixedDeck(uv + vec2(texel.x, texel.y), uFxBeatFloat, kickDecay);
    vec3 gx = (tr + br) - (tl + bl);
    vec3 gy = (bl + br) - (tl + tr);
    vec3 edge = sqrt(gx * gx + gy * gy) * (1.8 + uFxResonance * 2.4);
    vec3 neonTint = mix(vec3(0.05, 0.88, 1.0), vec3(1.0, 0.48, 0.1), uFxSub);
    vec3 neonCol = clamp(edge * neonTint * 1.5 + edge * 0.5, 0.0, 1.0);
    mixed = mix(mixed, neonCol, amt);
  }

  // 2. LIGHTBEAM (Radial god-ray zoom bloom)
  if ((uFxMask & 2) != 0 && amt > 0.01) {
    vec2 toCenter = vec2(0.5) - uv;
    vec3 accum = vec3(0.0);
    for (int i = 1; i <= 6; i++) {
      float t = float(i) / 6.0;
      accum += sampleMixedDeck(uv + toCenter * t * amt * (0.28 + 0.16 * uFxSub), uFxBeatFloat, kickDecay);
    }
    vec3 rays = (accum / 6.0) * (1.0 + uFxResonance * 0.9 + 0.35 * kickDecay);
    mixed = clamp(mixed + rays * amt * 0.85, 0.0, 1.0);
  }

  mixed *= ledMask;

  // 3. STROBE ROLL (Beat-quantized shutter gate & flash)
  if ((uFxMask & 4) != 0 && amt > 0.01) {
    float duty = mix(0.55, 0.22, uFxSub);
    float open = step(divPhase, duty);
    vec3 flashFrame = mix(mixed * 1.45 + vec3(0.28 * uFxResonance), vec3(1.0), amt * 0.35);
    vec3 gated = mix(vec3(0.0), flashFrame, open);
    mixed = mix(mixed, gated, amt);
  }

  // RMX RELEASE / DROP SNAP FLASH
  if (uFxReleaseFlash > 0.005) {
    mixed = clamp(mixed + vec3(0.95, 0.88, 0.78) * pow(uFxReleaseFlash, 1.6) * 0.85, 0.0, 1.0);
  }

  // Soundcheck Calibration Grid
  if (uShowGrid == 1) {
    vec2 g = abs(fract(rawUv * 8.0 - 0.5) - 0.5) / fwidth(rawUv * 8.0);
    float line = 1.0 - min(min(g.x, g.y), 1.0);
    float border = (rawUv.x < 0.006 || rawUv.x > 0.994 || rawUv.y < 0.009 || rawUv.y > 0.991) ? 1.0 : 0.0;
    float center = (abs(rawUv.x - 0.5) < 0.003 || abs(rawUv.y - 0.5) < 0.005) ? 1.0 : 0.0;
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
 * High-efficiency single-pass WebGL2 Dual-Deck + Embedded Pad Visuals + Stage FX + 4-Corner Mapper.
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

    this.uOpacityA = gl.getUniformLocation(prog, 'uOpacityA');
    this.uOpacityB = gl.getUniformLocation(prog, 'uOpacityB');
    this.uPadMask = gl.getUniformLocation(prog, 'uPadMask');
    this.uPadMix = gl.getUniformLocation(prog, 'uPadMix');
    this.uPadPulse = gl.getUniformLocation(prog, 'uPadPulse');

    this.uFxMask = gl.getUniformLocation(prog, 'uFxMask');
    this.uFxIntensity = gl.getUniformLocation(prog, 'uFxIntensity');
    this.uFxSub = gl.getUniformLocation(prog, 'uFxSub');
    this.uFxResonance = gl.getUniformLocation(prog, 'uFxResonance');
    this.uFxBeatDiv = gl.getUniformLocation(prog, 'uFxBeatDiv');
    this.uFxBeatFloat = gl.getUniformLocation(prog, 'uFxBeatFloat');
    this.uFxReleaseFlash = gl.getUniformLocation(prog, 'uFxReleaseFlash');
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
    fx = DEFAULT_FX_RENDER_STATE,
    padVisuals = DEFAULT_PAD_VISUAL_STATE,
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

      gl.uniform1f(this.uOpacityA, padVisuals?.opacityA ?? 1.0);
      gl.uniform1f(this.uOpacityB, padVisuals?.opacityB ?? 1.0);
      gl.uniform1i(this.uPadMask, padVisuals?.mask || 0);
      gl.uniform1f(this.uPadMix, padVisuals?.mix ?? 0.85);
      gl.uniform1f(this.uPadPulse, padVisuals?.triggerPhase ?? 0.0);

      gl.uniform1i(this.uFxMask, fx?.mask || 0);
      gl.uniform1f(this.uFxIntensity, fx?.intensity ?? 0.72);
      gl.uniform1f(this.uFxSub, fx?.subParam ?? 0.5);
      gl.uniform1f(this.uFxResonance, fx?.resonance ?? 0.45);
      gl.uniform1f(this.uFxBeatDiv, fx?.beatDiv ?? 1.0);
      gl.uniform1f(this.uFxBeatFloat, fx?.beatFloat ?? 0.0);
      gl.uniform1f(this.uFxReleaseFlash, fx?.releaseFlash ?? 0.0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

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
        ctx.globalAlpha = (1 - crossfader) * (padVisuals?.opacityA ?? 1.0);
        ctx.drawImage(videoA, 0, 0, w, h);
      }
      if (videoB && videoB.readyState >= 2 && crossfader > 0) {
        ctx.globalAlpha = crossfader * (padVisuals?.opacityB ?? 1.0);
        ctx.drawImage(videoB, 0, 0, w, h);
      }
      ctx.restore();
    }
  }
}
