import { PAD_VISUAL_BITS, FX_BITS } from './webgl-mapper.js';

export const NI_VENDOR_ID = 0x17cc;
export const S2_MK3_PRODUCT_ID = 0x1710;

export const PAD_VISUAL_ITEMS = Object.freeze([
  { index: 1, bit: PAD_VISUAL_BITS.LASER_FAN, label: 'LASER FAN', colorClass: 'pad-cyan', ledBright: 0x22, ledDim: 0x20 },
  { index: 2, bit: PAD_VISUAL_BITS.SHOCKWAVE, label: 'SHOCKWAVE', colorClass: 'pad-orange', ledBright: 0x0a, ledDim: 0x08 },
  { index: 3, bit: PAD_VISUAL_BITS.CYBER_GRID, label: 'CYBER GRID', colorClass: 'pad-cyan', ledBright: 0x22, ledDim: 0x20 },
  { index: 4, bit: PAD_VISUAL_BITS.MANDALA, label: 'MANDALA', colorClass: 'pad-emerald', ledBright: 0x1e, ledDim: 0x1c },
  { index: 5, bit: PAD_VISUAL_BITS.WARP_TUNNEL, label: 'WARP TUNNEL', colorClass: 'pad-cyan', ledBright: 0x22, ledDim: 0x20 },
  { index: 6, bit: PAD_VISUAL_BITS.BLINDER, label: 'BLINDER', colorClass: 'pad-amber', ledBright: 0x16, ledDim: 0x14 },
  { index: 7, bit: PAD_VISUAL_BITS.STARBURST, label: 'STARBURST', colorClass: 'pad-orange', ledBright: 0x0a, ledDim: 0x08 },
  { index: 8, bit: PAD_VISUAL_BITS.ACID_PLASMA, label: 'ACID PLASMA', colorClass: 'pad-emerald', ledBright: 0x1e, ledDim: 0x1c },
]);

export const RIGHT_FX_PAD_ITEMS = Object.freeze([
  { index: 1, bit: FX_BITS.NEON_EDGE, label: 'NEON EDGE', colorClass: 'pad-amber', ledBright: 0x12, ledDim: 0x10 },
  { index: 2, bit: FX_BITS.LIGHTBEAM, label: 'LIGHTBEAM', colorClass: 'pad-cyan', ledBright: 0x22, ledDim: 0x20 },
  { index: 3, bit: FX_BITS.STROBE_ROLL, label: 'STROBE ROLL', colorClass: 'pad-amber', ledBright: 0x12, ledDim: 0x10 },
  { index: 4, bit: FX_BITS.TUNNEL_ZOOM, label: 'TUNNEL ZOOM', colorClass: 'pad-cyan', ledBright: 0x22, ledDim: 0x20 },
  { index: 5, bit: FX_BITS.RGB_PRISM, label: 'RGB PRISM', colorClass: 'pad-orange', ledBright: 0x06, ledDim: 0x04 },
  { index: 6, bit: FX_BITS.SLICE_GLITCH, label: 'SLICE GLITCH', colorClass: 'pad-cyan', ledBright: 0x22, ledDim: 0x20 },
  { index: 7, bit: FX_BITS.KALEIDO, label: 'KALEIDO', colorClass: 'pad-orange', ledBright: 0x06, ledDim: 0x04 },
  { index: 8, bit: FX_BITS.LED_MATRIX, label: 'LED MATRIX', colorClass: 'pad-amber', ledBright: 0x12, ledDim: 0x10 },
]);

/**
 * Pure decoder for Traktor Kontrol S2 MK3 HID Input Report 0x01 (buttons, 16 pads, encoders, jogs).
 * Supports both W3C WebHID DataView (19 bytes, reportId stripped) and raw 20-byte HID frames.
 */
export function parseS2ShortReport(view) {
  const base = view.byteLength >= 20 && view.getUint8(0) === 0x01 ? 1 : 0;
  if (view.byteLength < base + 19) return null;

  const b = (mixxxOffset) => view.getUint8(base + mixxxOffset - 1);
  const flag = (mixxxOffset, mask) => (b(mixxxOffset) & mask) !== 0;

  return {
    deckA: {
      reverse: flag(0x01, 0x01),
      flux: flag(0x01, 0x02),
      addTrack: flag(0x01, 0x04),
      maxLib: flag(0x01, 0x08),
      grid: flag(0x01, 0x10),
      shift: flag(0x01, 0x20),
      hotcuesMode: flag(0x01, 0x40),
      samplesMode: flag(0x01, 0x80),
      sync: flag(0x02, 0x01),
      keylock: flag(0x02, 0x02),
      cue: flag(0x02, 0x04),
      play: flag(0x02, 0x08),
      pads: [
        flag(0x02, 0x10),
        flag(0x02, 0x20),
        flag(0x02, 0x40),
        flag(0x02, 0x80),
        flag(0x03, 0x01),
        flag(0x03, 0x02),
        flag(0x03, 0x04),
        flag(0x03, 0x08),
      ],
      browsePush: flag(0x07, 0x01),
      movePush: flag(0x07, 0x02),
      loopPush: flag(0x07, 0x04),
      jogTouch: flag(0x08, 0x40),
      browseNibble: b(0x09) & 0x0f,
      moveNibble: (b(0x09) >> 4) & 0x0f,
      loopNibble: b(0x0a) & 0x0f,
      jogTicks: view.getUint16(base + 0x0c - 1, true),
    },
    deckB: {
      reverse: flag(0x04, 0x04),
      flux: flag(0x04, 0x08),
      addTrack: flag(0x04, 0x10),
      maxLib: flag(0x04, 0x20),
      grid: flag(0x04, 0x40),
      shift: flag(0x04, 0x80),
      hotcuesMode: flag(0x05, 0x01),
      samplesMode: flag(0x05, 0x02),
      sync: flag(0x05, 0x04),
      keylock: flag(0x05, 0x08),
      cue: flag(0x05, 0x10),
      play: flag(0x05, 0x20),
      pads: [
        flag(0x05, 0x40),
        flag(0x05, 0x80),
        flag(0x06, 0x01),
        flag(0x06, 0x02),
        flag(0x06, 0x04),
        flag(0x06, 0x08),
        flag(0x06, 0x10),
        flag(0x06, 0x20),
      ],
      browsePush: flag(0x07, 0x08),
      movePush: flag(0x07, 0x10),
      loopPush: flag(0x07, 0x20),
      jogTouch: flag(0x08, 0x80),
      browseNibble: (b(0x0a) >> 4) & 0x0f,
      moveNibble: b(0x0b) & 0x0f,
      loopNibble: (b(0x0b) >> 4) & 0x0f,
      jogTicks: view.getUint16(base + 0x10 - 1, true),
    },
    mixer: {
      fx1: flag(0x03, 0x10),
      fx2: flag(0x03, 0x20),
      fx3: flag(0x03, 0x40),
      fx4: flag(0x03, 0x80),
      quantize: flag(0x06, 0x40),
    },
  };
}

/**
 * Pure decoder for Traktor Kontrol S2 MK3 HID Input Report 0x02 (12-bit 0..4095 analog pots/faders).
 */
export function parseS2LongReport(view) {
  const base = view.byteLength >= 39 && view.getUint8(0) === 0x02 ? 1 : 0;
  if (view.byteLength < base + 38) return null;

  const u12 = (mixxxOffset) =>
    Math.min(4095, view.getUint16(base + mixxxOffset - 1, true)) / 4095;

  return {
    tempoA: u12(0x01),
    opacityA: u12(0x03),
    crossfader: u12(0x05),
    opacityB: u12(0x07),
    tempoB: u12(0x09),
    eqHiA: u12(0x0d),
    eqMidA: u12(0x0f),
    eqLowA: u12(0x11),
    filterFxA: u12(0x13),
    samplerMix: u12(0x17),
    eqHiB: u12(0x1f),
    eqMidB: u12(0x21),
    eqLowB: u12(0x23),
    filterFxB: u12(0x25),
  };
}

/**
 * Builds the 61-byte Output Report 0x80 payload lighting all 16 RGB pads and transport LEDs on the S2 MK3.
 */
export function buildS2LedReport({
  deckAPlaying = false,
  deckBPlaying = false,
  padModeA = 'visuals', // 'hotcues' | 'visuals'
  padModeB = 'fx',      // 'hotcues' | 'fx'
  padVisualMask = 0,
  fxMask = 0,
}) {
  const buf = new Uint8Array(0x3d);
  buf.fill(0x7c); // Dimmed baseline state

  const set = (mixxxOffset, val) => {
    buf[mixxxOffset - 1] = val;
  };

  set(0x0c, deckAPlaying ? 0x7e : 0x7c); // Deck A Play
  set(0x33, deckBPlaying ? 0x7e : 0x7c); // Deck B Play
  set(0x0b, 0x7e); // Deck A Cue
  set(0x32, 0x7e); // Deck B Cue

  set(0x07, padModeA === 'hotcues' ? 0x7e : 0x7c);
  set(0x08, padModeA === 'visuals' ? 0x7e : 0x7c);
  set(0x2e, padModeB === 'hotcues' ? 0x7e : 0x7c);
  set(0x2f, padModeB === 'fx' ? 0x7e : 0x7c);

  // Left 8 RGB Pads (0x0D .. 0x14)
  for (let i = 0; i < 8; i++) {
    const item = PAD_VISUAL_ITEMS[i];
    if (padModeA === 'visuals') {
      const lit = (padVisualMask & item.bit) !== 0;
      set(0x0d + i, lit ? item.ledBright : item.ledDim);
    } else {
      set(0x0d + i, 0x20); // Dim cyan hotcues
    }
  }

  // Right 8 RGB Pads (0x34 .. 0x3B)
  for (let i = 0; i < 8; i++) {
    const item = RIGHT_FX_PAD_ITEMS[i];
    if (padModeB === 'fx') {
      const lit = (fxMask & item.bit) !== 0;
      set(0x34 + i, lit ? item.ledBright : item.ledDim);
    } else {
      set(0x34 + i, 0x10); // Dim amber hotcues
    }
  }

  return buf;
}

function nibbleDelta(prev, next) {
  let d = next - prev;
  if (d > 8) d -= 16;
  if (d < -8) d += 16;
  return d;
}

function int16WrapDelta(prev, next) {
  let d = next - prev;
  if (d > 32768) d -= 65536;
  if (d < -32768) d += 65536;
  return d;
}

/**
 * Isolated Traktor Kontrol S2 MK3 Controller & Embedded Pad Visualizations Manager.
 * Hard-gated to STANDALONE mode so hardware bumps never interfere with live Pro DJ Link sync.
 */
export class TraktorS2Controller {
  constructor(callbacks) {
    this.cb = callbacks;
    this.hidDevice = null;
    this.connected = false;
    this.deviceName = '';

    // Pad Visuals state (usable via mouse/iPad even without S2 connected!)
    this.padModeA = 'visuals'; // 'visuals' | 'hotcues'
    this.padModeB = 'fx';      // 'fx' | 'hotcues'
    this.latchedVisualMask = 0;
    this.heldVisualMask = 0;
    this.padVisualMix = 0.85;
    this.triggerPhase = 0.0;
    this.triggerActive = false;
    this.opacityA = 1.0;
    this.opacityB = 1.0;
    this.extClockFollow = true; // Slave BPM to guest DJ on CDJs when available!

    this.browseCursorIdx = 0;
    this.tapTimestamps = [];
    this.lastTelemetry = 'READY (STANDALONE)';

    this.prevShort = null;
    this.prevPots = null;
    this.lastFrameMs = performance.now();
  }

  get activeVisualMask() {
    return this.latchedVisualMask | this.heldVisualMask;
  }

  bindDom() {
    const $ = (id) => document.getElementById(id);

    // Connect S2 MK3 button (WebHID)
    const connectBtn = $('btn-connect-s2');
    if (connectBtn) {
      connectBtn.addEventListener('click', () => this.connectWebHid());
    }

    const extClockBtn = $('btn-s2-ext-clock');
    if (extClockBtn) {
      extClockBtn.addEventListener('click', () => {
        this.extClockFollow = !this.extClockFollow;
        this.syncDom();
      });
    }

    // Pad Visuals Mix slider
    const mixSlider = $('slider-pad-visual-mix');
    if (mixSlider) {
      mixSlider.addEventListener('input', (e) => {
        this.padVisualMix = Math.max(0, Math.min(1, Number(e.target.value) || 0));
        this.#setTelemetry(`PAD VISUAL MIX ${Math.round(this.padVisualMix * 100)}%`);
      });
    }

    // Clear all Pad Visuals button
    const clearBtn = $('btn-clear-pad-visuals');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this.latchedVisualMask = 0;
        this.heldVisualMask = 0;
        this.syncDom();
        this.pushLeds();
      });
    }

    // Deck A & Deck B Pad Mode tabs
    document.querySelectorAll('[data-pad-tab-a]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.padModeA = btn.dataset.padTabA;
        this.syncDom();
        this.pushLeds();
      });
    });

    document.querySelectorAll('[data-pad-tab-b]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.padModeB = btn.dataset.padTabB;
        this.syncDom();
        this.pushLeds();
      });
    });

    // Render and bind 2x4 Pad Grids on Deck A and Deck B
    this.#renderPadGrids();

    // Auto-reconnect previously authorized S2 MK3 if plugged in
    if ('hid' in navigator) {
      navigator.hid
        .getDevices()
        .then((devs) => {
          const s2 = devs.find((d) => d.vendorId === NI_VENDOR_ID);
          if (s2) this.#openHidDevice(s2);
        })
        .catch(() => {});

      navigator.hid.addEventListener('disconnect', (e) => {
        if (this.hidDevice && e.device === this.hidDevice) {
          this.connected = false;
          this.hidDevice = null;
          this.#setTelemetry('S2 DISCONNECTED');
          this.syncDom();
        }
      });
    }
  }

  #renderPadGrids() {
    const gridA = document.getElementById('pad-matrix-a');
    const gridB = document.getElementById('pad-matrix-b');
    if (!gridA || !gridB) return;

    gridA.innerHTML = PAD_VISUAL_ITEMS.map(
      (p) => `
      <button class="s2-pad-btn ${p.colorClass}" data-side="A" data-idx="${p.index}" data-bit="${p.bit}" type="button">
        <span class="s2-pad-num">${p.index}</span>
        <span class="s2-pad-label" id="pad-a-label-${p.index}">${p.label}</span>
      </button>`
    ).join('');

    gridB.innerHTML = RIGHT_FX_PAD_ITEMS.map(
      (p) => `
      <button class="s2-pad-btn ${p.colorClass}" data-side="B" data-idx="${p.index}" data-bit="${p.bit}" type="button">
        <span class="s2-pad-num">${p.index}</span>
        <span class="s2-pad-label" id="pad-b-label-${p.index}">${p.label}</span>
      </button>`
    ).join('');

    gridA.querySelectorAll('.s2-pad-btn').forEach((btn) => {
      const idx = Number(btn.dataset.idx);
      const bit = Number(btn.dataset.bit);
      btn.addEventListener('click', (e) => {
        if (this.padModeA === 'hotcues') {
          this.cb.onHotCue('A', idx);
          this.#setTelemetry(`DECK A HOTCUE ${idx}`);
        } else {
          // Click toggles latch (Shift-click or regular click on GUI toggles cleanly)
          if (e.shiftKey) {
            this.latchedVisualMask = bit;
          } else {
            this.latchedVisualMask ^= bit;
          }
          if ((this.latchedVisualMask & bit) !== 0) this.#firePulse();
          const item = PAD_VISUAL_ITEMS[idx - 1];
          this.#setTelemetry(`PAD A${idx} [${item.label}]`);
          this.syncDom();
          this.pushLeds();
        }
      });
    });

    gridB.querySelectorAll('.s2-pad-btn').forEach((btn) => {
      const idx = Number(btn.dataset.idx);
      const bit = Number(btn.dataset.bit);
      btn.addEventListener('click', () => {
        if (this.padModeB === 'hotcues') {
          this.cb.onHotCue('B', idx);
          this.#setTelemetry(`DECK B HOTCUE ${idx}`);
        } else {
          this.cb.onToggleFxBit(bit);
          const item = RIGHT_FX_PAD_ITEMS[idx - 1];
          this.#setTelemetry(`PAD B${idx} [${item.label}]`);
          this.syncDom();
          this.pushLeds();
        }
      });
    });
  }

  async connectWebHid() {
    if (!('hid' in navigator)) {
      window.alert('WebHID requires Google Chrome, Edge, or Electron over HTTPS or localhost.');
      return;
    }
    try {
      const devices = await navigator.hid.requestDevice({
        filters: [{ vendorId: NI_VENDOR_ID }],
      });
      if (devices && devices.length > 0) {
        await this.#openHidDevice(devices[0]);
      }
    } catch {
      // User cancelled picker
    }
  }

  async #openHidDevice(device) {
    try {
      if (!device.opened) await device.open();
      this.hidDevice = device;
      this.connected = true;
      this.deviceName = device.productName || 'Traktor Kontrol S2 MK3';
      this.prevShort = null;
      this.prevPots = null;

      device.oninputreport = (event) => this.#onHidInputReport(event);

      // Automatically switch to STANDALONE mode when user explicitly pairs S2
      this.cb.onRequestStandalone?.();
      this.#setTelemetry(`${this.deviceName.toUpperCase()} LINKED`);
      this.syncDom();
      this.pushLeds();
    } catch (err) {
      this.#setTelemetry(`HID ERR: ${err.message}`);
    }
  }

  #firePulse() {
    this.triggerPhase = 0.01;
    this.triggerActive = true;
  }

  #setTelemetry(text) {
    this.lastTelemetry = text;
    const el = document.getElementById('s2-telemetry-text');
    if (el) el.textContent = `S2: ${text}`;
  }

  #onHidInputReport(event) {
    // Hard safety lock: ignore S2 controls while PRO DJ LINK SYNC is active
    if (this.cb.getMode() !== 'standalone') {
      if (event.reportId === 0x01) {
        this.#setTelemetry('LOCKED (PRO DJ LINK ACTIVE)');
      }
      return;
    }

    if (event.reportId === 0x01) {
      const cur = parseS2ShortReport(event.data);
      if (!cur) return;
      if (!this.prevShort) {
        this.prevShort = cur;
        return;
      }
      this.#diffShortReport(this.prevShort, cur);
      this.prevShort = cur;
    } else if (event.reportId === 0x02) {
      const pots = parseS2LongReport(event.data);
      if (!pots) return;
      if (!this.prevPots) {
        this.prevPots = pots;
        return;
      }
      this.#diffLongReport(this.prevPots, pots);
    }
  }

  #diffShortReport(prev, cur) {
    // Deck A & B transport, mode buttons, encoders, jogs, and 8 pads
    this.#diffDeckButtons('A', prev.deckA, cur.deckA);
    this.#diffDeckButtons('B', prev.deckB, cur.deckB);

    // Center FX 1..4 & Quantize buttons
    const shiftAny = cur.deckA.shift || cur.deckB.shift;
    if (!prev.mixer.fx1 && cur.mixer.fx1) {
      if (shiftAny) this.cb.onReleaseFx();
      else this.cb.onStartRiser(4);
      this.#setTelemetry(shiftAny ? 'RELEASE / DROP' : '4-BAR AUTO BUILD');
    }
    if (!prev.mixer.fx2 && cur.mixer.fx2) {
      if (shiftAny) this.cb.onReleaseFx();
      else this.cb.onStartRiser(8);
      this.#setTelemetry(shiftAny ? 'RELEASE / DROP' : '8-BAR AUTO BUILD');
    }
    if (!prev.mixer.fx3 && cur.mixer.fx3) {
      this.cb.onToggleFxBit(FX_BITS.RGB_PRISM);
      this.#setTelemetry('FX3 [RGB PRISM]');
    }
    if (!prev.mixer.fx4 && cur.mixer.fx4) {
      this.cb.onReleaseFx();
      this.#setTelemetry('RELEASE / DROP');
    }
    if (!prev.mixer.quantize && cur.mixer.quantize) {
      this.cb.onCycleQuantize();
      this.#setTelemetry('CYCLE QUANTIZE');
    }

    this.syncDom();
    this.pushLeds();
  }

  #diffDeckButtons(side, prevD, curD) {
    if (!prevD.play && curD.play) {
      this.cb.onTogglePlay(side);
      this.#setTelemetry(`DECK ${side} PLAY/PAUSE`);
    }
    if (!prevD.cue && curD.cue) {
      this.cb.onCue(side);
      this.#setTelemetry(`DECK ${side} CUE`);
    }
    if (!prevD.sync && curD.sync) {
      this.cb.onSyncDeck(side);
      this.#setTelemetry(`DECK ${side} BPM SYNC`);
    }
    if (!prevD.grid && curD.grid) {
      this.#handleTapTempo(side);
    }

    // Pad mode buttons (HOTCUES vs SAMPLES)
    if (!prevD.hotcuesMode && curD.hotcuesMode) {
      if (side === 'A') this.padModeA = 'hotcues';
      else this.padModeB = 'hotcues';
      this.#setTelemetry(`DECK ${side} HOTCUES MODE`);
    }
    if (!prevD.samplesMode && curD.samplesMode) {
      if (side === 'A') this.padModeA = 'visuals';
      else this.padModeB = 'fx';
      this.#setTelemetry(`DECK ${side} ${side === 'A' ? 'PAD VISUALS' : 'STAGE FX'} MODE`);
    }

    // 8 RGB Pads
    for (let i = 0; i < 8; i++) {
      if (prevD.pads[i] !== curD.pads[i]) {
        const pressed = curD.pads[i];
        if (side === 'A') {
          if (this.padModeA === 'hotcues') {
            if (pressed) {
              this.cb.onHotCue('A', i + 1);
              this.#setTelemetry(`PAD A${i + 1} HOTCUE`);
            }
          } else {
            const item = PAD_VISUAL_ITEMS[i];
            if (curD.shift) {
              if (pressed) this.latchedVisualMask ^= item.bit;
            } else if (pressed) {
              this.heldVisualMask |= item.bit;
              this.#firePulse();
              this.#setTelemetry(`PAD A${i + 1} [${item.label}]`);
            } else {
              this.heldVisualMask &= ~item.bit;
            }
          }
        } else {
          if (this.padModeB === 'hotcues') {
            if (pressed) {
              this.cb.onHotCue('B', i + 1);
              this.#setTelemetry(`PAD B${i + 1} HOTCUE`);
            }
          } else if (pressed) {
            if (curD.shift) {
              this.cb.onReleaseFx();
              this.#setTelemetry('SHIFT+PAD [RELEASE FX]');
            } else {
              const item = RIGHT_FX_PAD_ITEMS[i];
              this.cb.onToggleFxBit(item.bit);
              this.#setTelemetry(`PAD B${i + 1} [${item.label}]`);
            }
          }
        }
      }
    }

    // Browse encoder rotation & push (Load / SHIFT+Push = PLAY NOW)
    const browseSteps = nibbleDelta(prevD.browseNibble, curD.browseNibble);
    if (browseSteps !== 0) {
      this.browseCursorIdx = this.cb.onBrowseQueue(browseSteps);
      this.#setTelemetry(`BROWSE CUE #${String(this.browseCursorIdx + 1).padStart(2, '0')}`);
    }
    if (!prevD.browsePush && curD.browsePush) {
      if (curD.shift) {
        this.cb.onPlayCueNow(this.browseCursorIdx);
        this.#setTelemetry(`PLAY NOW CUE #${this.browseCursorIdx + 1}`);
      } else {
        this.cb.onLoadCueToDeck(side, this.browseCursorIdx);
        this.#setTelemetry(`LOAD ${side} <- CUE #${this.browseCursorIdx + 1}`);
      }
    }

    // Loop push & encoder
    if (!prevD.loopPush && curD.loopPush) {
      this.cb.onToggleLoop(side);
      this.#setTelemetry(`DECK ${side} 4-BAR LOOP`);
    }
    const moveSteps = nibbleDelta(prevD.moveNibble, curD.moveNibble);
    if (moveSteps !== 0) {
      this.cb.onBeatJump(side, moveSteps * (curD.shift ? 4 : 1));
      this.#setTelemetry(`DECK ${side} JUMP ${moveSteps > 0 ? '+' : ''}${moveSteps} BAR`);
    }

    // Jog wheel nudge / scratch
    const jogDelta = int16WrapDelta(prevD.jogTicks, curD.jogTicks);
    if (Math.abs(jogDelta) > 1) {
      const secDelta = jogDelta * (curD.jogTouch ? 0.0028 : 0.0009);
      this.cb.onJogNudge(side, secDelta);
    }
  }

  #diffLongReport(prev, cur) {
    const moved = (key, threshold = 0.004) => {
      if (Math.abs(cur[key] - prev[key]) >= threshold) {
        prev[key] = cur[key];
        return true;
      }
      return false;
    };

    if (moved('crossfader')) {
      this.cb.onCrossfader(cur.crossfader);
      this.#setTelemetry(`XFADER ${Math.round(cur.crossfader * 100)}%`);
    }
    if (moved('opacityA')) {
      this.opacityA = cur.opacityA;
      this.#setTelemetry(`CH A LEVEL ${Math.round(cur.opacityA * 100)}%`);
    }
    if (moved('opacityB')) {
      this.opacityB = cur.opacityB;
      this.#setTelemetry(`CH B LEVEL ${Math.round(cur.opacityB * 100)}%`);
    }
    if (moved('tempoA')) {
      const pitch = (cur.tempoA - 0.5) * 16; // -8% .. +8%
      this.cb.onPitch('A', pitch);
      this.#setTelemetry(`DECK A PITCH ${pitch >= 0 ? '+' : ''}${pitch.toFixed(1)}%`);
    }
    if (moved('tempoB')) {
      const pitch = (cur.tempoB - 0.5) * 16;
      this.cb.onPitch('B', pitch);
      this.#setTelemetry(`DECK B PITCH ${pitch >= 0 ? '+' : ''}${pitch.toFixed(1)}%`);
    }
    if (moved('samplerMix')) {
      this.padVisualMix = cur.samplerMix;
      const sl = document.getElementById('slider-pad-visual-mix');
      if (sl) sl.value = String(this.padVisualMix.toFixed(2));
      this.#setTelemetry(`PAD VISUAL MIX ${Math.round(cur.samplerMix * 100)}%`);
    }
    if (moved('filterFxA') || moved('filterFxB')) {
      const val = moved('filterFxA') ? cur.filterFxA : cur.filterFxB;
      // Distance from center 12-o'clock (0.5) drives Stage FX Macro Dry/Wet like Pioneer Color FX!
      const macro = Math.min(1, Math.abs(val - 0.5) * 2);
      this.cb.onFxMacro(macro);
      this.#setTelemetry(`FILTER FX ${Math.round(macro * 100)}%`);
    }
    if (moved('eqHiA') || moved('eqHiB')) {
      const val = moved('eqHiA') ? cur.eqHiA : cur.eqHiB;
      this.cb.onFxSub(val);
    }
    if (moved('eqMidA') || moved('eqMidB')) {
      const val = moved('eqMidA') ? cur.eqMidA : cur.eqMidB;
      this.cb.onFxResonance(val);
    }
  }

  #handleTapTempo(side) {
    const now = performance.now();
    this.tapTimestamps = this.tapTimestamps.filter((t) => now - t < 2500);
    this.tapTimestamps.push(now);
    if (this.tapTimestamps.length >= 3) {
      let sum = 0;
      for (let i = 1; i < this.tapTimestamps.length; i++) {
        sum += this.tapTimestamps[i] - this.tapTimestamps[i - 1];
      }
      const avgMs = sum / (this.tapTimestamps.length - 1);
      const tappedBpm = Math.max(60, Math.min(200, 60000 / avgMs));
      this.cb.onTapBpm(side, tappedBpm);
      this.#setTelemetry(`TAP BPM ${tappedBpm.toFixed(1)}`);
    }
  }

  pushLeds() {
    if (!this.hidDevice || !this.hidDevice.opened) return;
    try {
      const report = buildS2LedReport({
        deckAPlaying: this.cb.isDeckPlaying('A'),
        deckBPlaying: this.cb.isDeckPlaying('B'),
        padModeA: this.padModeA,
        padModeB: this.padModeB,
        padVisualMask: this.activeVisualMask,
        fxMask: this.cb.getFxMask(),
      });
      this.hidDevice.sendReport(0x80, report).catch(() => {});
    } catch {
      // Ignore transient USB HID send errors
    }
  }

  step() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastFrameMs) / 1000);
    this.lastFrameMs = now;

    if (this.triggerActive) {
      this.triggerPhase += dt * 1.45;
      if (this.triggerPhase >= 1.0) {
        this.triggerPhase = 0.0;
        this.triggerActive = false;
      }
    }

    return {
      mask: this.activeVisualMask,
      mix: Number(this.padVisualMix.toFixed(3)),
      triggerPhase: Number(this.triggerPhase.toFixed(4)),
      opacityA: Number(this.opacityA.toFixed(3)),
      opacityB: Number(this.opacityB.toFixed(3)),
    };
  }

  syncDom() {
    const $ = (id) => document.getElementById(id);

    const connectBtn = $('btn-connect-s2');
    if (connectBtn) {
      connectBtn.className = `hw-pill s2-pill ${this.connected ? 'online' : ''}`;
      connectBtn.querySelector('.pill-text').textContent = this.connected
        ? 'KONTROL S2 MK3 · HID ACTIVE'
        : 'CONNECT S2 MK3 (USB)';
    }

    const extBtn = $('btn-s2-ext-clock');
    if (extBtn) {
      extBtn.textContent = `CDJ EXT CLOCK: ${this.extClockFollow ? 'ON' : 'OFF'}`;
      extBtn.className = `mini-btn ${this.extClockFollow ? 'active-toggle' : ''}`;
    }

    document.querySelectorAll('[data-pad-tab-a]').forEach((b) => {
      b.classList.toggle('active', b.dataset.padTabA === this.padModeA);
    });
    document.querySelectorAll('[data-pad-tab-b]').forEach((b) => {
      b.classList.toggle('active', b.dataset.padTabB === this.padModeB);
    });

    // Update Deck A 2x4 pad labels & active states
    const visMask = this.activeVisualMask;
    document.querySelectorAll('#pad-matrix-a .s2-pad-btn').forEach((btn, i) => {
      const item = PAD_VISUAL_ITEMS[i];
      const lbl = $(`pad-a-label-${item.index}`);
      if (this.padModeA === 'hotcues') {
        if (lbl) lbl.textContent = `HOTCUE ${item.index}`;
        btn.classList.remove('active');
      } else {
        if (lbl) lbl.textContent = item.label;
        btn.classList.toggle('active', (visMask & item.bit) !== 0);
      }
    });

    // Update Deck B 2x4 pad labels & active states
    const fxMask = this.cb.getFxMask();
    document.querySelectorAll('#pad-matrix-b .s2-pad-btn').forEach((btn, i) => {
      const item = RIGHT_FX_PAD_ITEMS[i];
      const lbl = $(`pad-b-label-${item.index}`);
      if (this.padModeB === 'hotcues') {
        if (lbl) lbl.textContent = `HOTCUE ${item.index}`;
        btn.classList.remove('active');
      } else {
        if (lbl) lbl.textContent = item.label;
        btn.classList.toggle('active', (fxMask & item.bit) !== 0);
      }
    });
  }
}
