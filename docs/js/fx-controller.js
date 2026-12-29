import { FX_BITS } from './webgl-mapper.js';

const BEAT_DIV_STEPS = [
  { label: '1/1', div: 4.0, yNorm: 0.1 },
  { label: '1/2', div: 2.0, yNorm: 0.3 },
  { label: '1/4', div: 1.0, yNorm: 0.5 },
  { label: '1/8', div: 0.5, yNorm: 0.7 },
  { label: '1/16', div: 0.25, yNorm: 0.9 },
];

const FX_NAME_TO_BIT = {
  NEON_EDGE: FX_BITS.NEON_EDGE,
  LIGHTBEAM: FX_BITS.LIGHTBEAM,
  STROBE_ROLL: FX_BITS.STROBE_ROLL,
  TUNNEL_ZOOM: FX_BITS.TUNNEL_ZOOM,
  RGB_PRISM: FX_BITS.RGB_PRISM,
  SLICE_GLITCH: FX_BITS.SLICE_GLITCH,
  KALEIDO: FX_BITS.KALEIDO,
  LED_MATRIX: FX_BITS.LED_MATRIX,
};

const BIT_TO_LABEL = new Map([
  [FX_BITS.NEON_EDGE, 'NEON EDGE'],
  [FX_BITS.LIGHTBEAM, 'LIGHTBEAM'],
  [FX_BITS.STROBE_ROLL, 'STROBE ROLL'],
  [FX_BITS.TUNNEL_ZOOM, 'TUNNEL ZOOM'],
  [FX_BITS.RGB_PRISM, 'RGB PRISM'],
  [FX_BITS.SLICE_GLITCH, 'SLICE GLITCH'],
  [FX_BITS.KALEIDO, 'KALEIDO'],
  [FX_BITS.LED_MATRIX, 'LED MATRIX'],
]);

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

/**
 * Interactive controller for the RMX-1000 & Beat FX Stage Rack:
 *  - 8 stackable Build-Up & Impact pads (LATCH or Piano HOLD mode)
 *  - Rotary dials (Macro Dry/Wet, Sub-Param, Resonance)
 *  - Touch X-Y modulation pad (X = Intensity, Y = Beat Division 1/1..1/16)
 *  - Hands-free 4-Bar & 8-Bar BPM-locked Auto-Build Riser + auto-drop release
 *  - RMX Release / Drop lever [R] + optional JSON sidecar fxCues automation
 */
export class StageFxController {
  constructor() {
    this.manualMask = 0;
    this.xyTempMask = 0;
    this.latchMode = true; // true = LATCH, false = Piano HOLD
    this.jsonAutoFx = true;
    this.collapsed = false;

    this.intensity = 0.72;
    this.subParam = 0.5;
    this.resonance = 0.45;
    this.beatDiv = 1.0;

    this.releaseFlash = 0.0;
    this.lastFrameMs = performance.now();

    // Auto-build one-shot state
    this.riser = {
      active: false,
      bars: 4,
      totalBeats: 16,
      startBeatFloat: 0,
      lastBeatFloat: 0,
    };

    this.currentBeatFloat = 0;
  }

  bindDom() {
    const $ = (id) => document.getElementById(id);

    // Collapse / Expand rack
    $('btn-toggle-fx-rack').addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      $('fx-rack-panel').classList.toggle('collapsed', this.collapsed);
      $('btn-toggle-fx-rack').textContent = this.collapsed
        ? 'SHOW FX RACK'
        : 'HIDE FX RACK';
      $('btn-toggle-fx-rack').setAttribute('aria-expanded', String(!this.collapsed));
    });

    // JSON Auto-FX toggle
    $('btn-json-autofx').addEventListener('click', () => {
      this.jsonAutoFx = !this.jsonAutoFx;
      const btn = $('btn-json-autofx');
      btn.textContent = `JSON AUTO-FX: ${this.jsonAutoFx ? 'ON' : 'OFF'}`;
      btn.classList.toggle('active-toggle', this.jsonAutoFx);
    });

    // HOLD (Piano) vs LATCH mode switch
    $('btn-fx-latch').addEventListener('click', () => {
      this.latchMode = !this.latchMode;
      const btn = $('btn-fx-latch');
      btn.textContent = this.latchMode ? 'MODE: LATCH' : 'MODE: HOLD';
      btn.classList.toggle('is-hold', !this.latchMode);
      if (!this.latchMode) {
        this.manualMask = 0;
        this.syncDom();
      }
    });

    // 8 FX Performance Pads
    document.querySelectorAll('.fx-pad').forEach((pad) => {
      const bit = Number(pad.dataset.fxBit) || 0;
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (this.latchMode) {
          this.manualMask ^= bit;
        } else {
          this.manualMask |= bit;
          pad.setPointerCapture(e.pointerId);
        }
        this.syncDom();
      });

      const releasePad = () => {
        if (!this.latchMode && (this.manualMask & bit) !== 0) {
          this.manualMask &= ~bit;
          this.syncDom();
        }
      };
      pad.addEventListener('pointerup', releasePad);
      pad.addEventListener('pointercancel', releasePad);
    });

    // Rotary knobs helper
    this.#bindKnob($('knob-fx-macro'), () => this.intensity, (val) => {
      this.intensity = val;
      this.syncDom();
    }, 0.72);

    this.#bindKnob($('knob-fx-sub'), () => this.subParam, (val) => {
      this.subParam = val;
      this.syncDom();
    }, 0.5);

    this.#bindKnob($('knob-fx-res'), () => this.resonance, (val) => {
      this.resonance = val;
      this.syncDom();
    }, 0.45);

    // Beat division rate pills
    document.querySelectorAll('#fx-rate-pills .rate-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        this.beatDiv = Number(pill.dataset.div) || 1.0;
        this.syncDom();
      });
    });

    // Touch X-Y Pad
    const xySurface = $('fx-xy-pad');
    let xyDragging = false;
    const applyXyEvent = (e) => {
      const rect = xySurface.getBoundingClientRect();
      const x = clamp01((e.clientX - rect.left) / rect.width);
      const y = clamp01((e.clientY - rect.top) / rect.height);
      this.intensity = Math.max(0.05, x);

      // Map Y (top=1/1 -> bottom=1/16) to closest beat division step
      const stepIdx = Math.min(
        BEAT_DIV_STEPS.length - 1,
        Math.max(0, Math.floor(y * BEAT_DIV_STEPS.length))
      );
      this.beatDiv = BEAT_DIV_STEPS[stepIdx].div;
      this.syncDom();
    };

    xySurface.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      xyDragging = true;
      xySurface.setPointerCapture(e.pointerId);
      // Auto-engage RGB Prism + Strobe Roll while touching X-Y if no pad is latched
      if (this.manualMask === 0 && !this.riser.active) {
        this.xyTempMask = FX_BITS.RGB_PRISM | FX_BITS.STROBE_ROLL;
      }
      applyXyEvent(e);
    });
    xySurface.addEventListener('pointermove', (e) => {
      if (!xyDragging) return;
      applyXyEvent(e);
    });
    const endXy = () => {
      if (!xyDragging) return;
      xyDragging = false;
      this.xyTempMask = 0;
      this.syncDom();
    };
    xySurface.addEventListener('pointerup', endXy);
    xySurface.addEventListener('pointercancel', endXy);

    // Hands-free 4-Bar & 8-Bar Auto-Build Risers
    $('btn-riser-4bar').addEventListener('click', () => this.startAutoRiser(4));
    $('btn-riser-8bar').addEventListener('click', () => this.startAutoRiser(8));

    // RMX Release / Drop Paddle + Hotkey [R]
    $('btn-fx-release').addEventListener('click', () => this.triggerReleaseDrop());
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.triggerReleaseDrop();
      }
    });

    this.syncDom();
  }

  #bindKnob(el, getter, setter, defaultVal) {
    let dragging = false;
    let startY = 0;
    let startVal = 0;

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      startY = e.clientY;
      startVal = getter();
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dy = startY - e.clientY;
      setter(clamp01(startVal + dy / 110));
    });

    const stop = () => {
      dragging = false;
    };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);

    el.addEventListener('dblclick', () => setter(defaultVal));
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        setter(clamp01(getter() - Math.sign(e.deltaY) * 0.04));
      },
      { passive: false }
    );
  }

  startAutoRiser(bars = 4) {
    if (this.riser.active && this.riser.bars === bars) {
      // Clicking again cancels the riser cleanly
      this.riser.active = false;
      this.syncDom();
      return;
    }
    this.riser = {
      active: true,
      bars,
      totalBeats: bars * 4,
      startBeatFloat: this.currentBeatFloat,
      lastBeatFloat: this.currentBeatFloat,
    };
    this.syncDom();
  }

  triggerReleaseDrop() {
    this.manualMask = 0;
    this.xyTempMask = 0;
    this.riser.active = false;
    this.releaseFlash = 1.0;
    this.syncDom();
  }

  /**
   * Evaluates live FX uniforms at 60fps from the active Master beat clock and active clip sidecar.
   */
  step({ beatFloat = 0, currentBar = 1, activeClip = null }) {
    const now = performance.now();
    const dtSec = Math.min(0.1, (now - this.lastFrameMs) / 1000);
    this.lastFrameMs = now;
    this.currentBeatFloat = beatFloat;

    if (this.releaseFlash > 0.001) {
      this.releaseFlash = Math.max(0, this.releaseFlash - dtSec * 4.2);
    }

    let effectiveMask = this.manualMask | this.xyTempMask;
    let effectiveIntensity = this.intensity;
    let effectiveDiv = this.beatDiv;

    // 1. Hands-free 4-Bar / 8-Bar Auto-Build Riser envelope
    if (this.riser.active) {
      // Handle track loop wraparound gracefully
      if (beatFloat < this.riser.lastBeatFloat - 2) {
        const progressed = this.riser.lastBeatFloat - this.riser.startBeatFloat;
        this.riser.startBeatFloat = beatFloat - progressed;
      }
      this.riser.lastBeatFloat = beatFloat;

      const elapsedBeats = Math.max(0, beatFloat - this.riser.startBeatFloat);
      const progress = elapsedBeats / this.riser.totalBeats;

      if (progress >= 1.0) {
        // Peak reached on Beat 1 of the drop -> auto-fire Release snap & reset clean!
        this.triggerReleaseDrop();
        effectiveMask = 0;
      } else {
        // Default buildup combo if user didn't pre-select a specific pad
        if (effectiveMask === 0) {
          effectiveMask = FX_BITS.NEON_EDGE | FX_BITS.LIGHTBEAM | FX_BITS.TUNNEL_ZOOM;
        }
        // Final 25% of riser adds snare-roll Strobe chopper automatically
        if (progress >= 0.75) {
          effectiveMask |= FX_BITS.STROBE_ROLL;
        }
        effectiveIntensity = 0.18 + 0.82 * Math.pow(progress, 1.25);
        effectiveDiv = progress < 0.5 ? 1.0 : progress < 0.75 ? 0.5 : 0.25;
        this.#updateRiserLeds(progress);
      }
    } else {
      this.#updateRiserLeds(0);
    }

    // 2. Optional pre-production JSON sidecar fxCues automation
    if (
      effectiveMask === 0 &&
      !this.riser.active &&
      this.jsonAutoFx &&
      activeClip?.fxCues?.length
    ) {
      const cue = activeClip.fxCues.find(
        (fc) => currentBar >= fc.startBar && currentBar < fc.endBar
      );
      if (cue) {
        effectiveMask = FX_NAME_TO_BIT[cue.fx] || FX_BITS.NEON_EDGE;
        effectiveIntensity = clamp01(cue.intensity);
        effectiveDiv = Number(cue.beatDiv) || 0.5;
      }
    }

    return {
      mask: effectiveMask,
      intensity: Number(effectiveIntensity.toFixed(3)),
      subParam: Number(this.subParam.toFixed(3)),
      resonance: Number(this.resonance.toFixed(3)),
      beatDiv: effectiveDiv,
      beatFloat: Number(beatFloat.toFixed(4)),
      releaseFlash: Number(this.releaseFlash.toFixed(3)),
    };
  }

  #updateRiserLeds(progress) {
    const container = document.getElementById('fx-riser-leds');
    if (!container) return;
    const litCount = this.riser.active ? Math.max(1, Math.ceil(progress * 16)) : 0;
    const children = container.children;
    for (let i = 0; i < children.length; i++) {
      if (i < litCount) {
        children[i].className = i >= 12 ? 'r-led lit-hot' : 'r-led lit-warm';
      } else {
        children[i].className = 'r-led';
      }
    }
  }

  syncDom() {
    const $ = (id) => document.getElementById(id);
    if (!$('fx-rack-panel')) return;

    const activeVisualMask = this.manualMask | this.xyTempMask;

    document.querySelectorAll('.fx-pad').forEach((pad) => {
      const bit = Number(pad.dataset.fxBit) || 0;
      pad.classList.toggle('active', (activeVisualMask & bit) !== 0);
    });

    // Rotary needle angles (-135deg to +135deg)
    const pct = Math.round(this.intensity * 100);
    $('label-fx-macro').textContent = `${pct}%`;
    $('knob-fx-macro').setAttribute('aria-valuenow', String(pct));
    $('needle-fx-macro').style.transform = `rotate(${(-135 + this.intensity * 270).toFixed(1)}deg)`;
    $('needle-fx-sub').style.transform = `rotate(${(-135 + this.subParam * 270).toFixed(1)}deg)`;
    $('needle-fx-res').style.transform = `rotate(${(-135 + this.resonance * 270).toFixed(1)}deg)`;

    // Beat rate pills & X-Y crosshair position
    let yNorm = 0.5;
    document.querySelectorAll('#fx-rate-pills .rate-pill').forEach((pill) => {
      const d = Number(pill.dataset.div);
      const match = Math.abs(d - this.beatDiv) < 0.01;
      pill.classList.toggle('active', match);
      if (match) {
        const found = BEAT_DIV_STEPS.find((s) => Math.abs(s.div - d) < 0.01);
        if (found) yNorm = found.yNorm;
      }
    });

    const xPct = `${(this.intensity * 100).toFixed(1)}%`;
    const yPct = `${(yNorm * 100).toFixed(1)}%`;
    $('fx-xy-reticle').style.left = xPct;
    $('fx-xy-reticle').style.top = yPct;
    $('fx-xy-line-v').style.left = xPct;
    $('fx-xy-line-h').style.top = yPct;

    $('btn-riser-4bar').classList.toggle('running', this.riser.active && this.riser.bars === 4);
    $('btn-riser-8bar').classList.toggle('running', this.riser.active && this.riser.bars === 8);

    // Status pill readout
    const pill = $('fx-active-readout');
    const names = [];
    for (const [bit, label] of BIT_TO_LABEL.entries()) {
      if ((activeVisualMask & bit) !== 0) names.push(label);
    }
    if (this.riser.active) {
      pill.textContent = `AUTO-BUILD (${this.riser.bars} BAR RISER)`;
      pill.className = 'fx-status-pill live';
    } else if (names.length > 0) {
      const rateLabel = BEAT_DIV_STEPS.find((s) => Math.abs(s.div - this.beatDiv) < 0.01)?.label || '1/4';
      pill.textContent = `${names.join(' + ')} · ${pct}% · ${rateLabel}`;
      pill.className = 'fx-status-pill live';
    } else {
      pill.textContent = 'BYPASS · CLEAN';
      pill.className = 'fx-status-pill';
    }
  }
}
