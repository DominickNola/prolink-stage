import {
  WebGLSurfaceMapper,
  DEFAULT_FX_RENDER_STATE,
  DEFAULT_PAD_VISUAL_STATE,
} from './webgl-mapper.js';
import { VideoDeckController, CrossfadeAnimator } from './sync-engine.js';
import { StageFxController } from './fx-controller.js';
import { StaticStageHost } from './static-host.js';
import { TraktorS2Controller } from './s2-controller.js';

const $ = (id) => document.getElementById(id);

const videoA = $('video-deck-a');
const videoB = $('video-deck-b');
const videoDjs = $('video-djs-overlay');

const deckA = new VideoDeckController('A', videoA);
const deckB = new VideoDeckController('B', videoB);
const deckDjs = new VideoDeckController('DJS', videoDjs);

const masterMapper = new WebGLSurfaceMapper($('canvas-master-preview'));
const xfaderAnim = new CrossfadeAnimator();
const fxRack = new StageFxController();
const localBus = 'BroadcastChannel' in window ? new BroadcastChannel('prolink-stage-bus') : null;

let ws = null;
let staticHost = null;
let appState = null;
let clips = [];
let clipById = new Map();
let devices = [];
let searchQuery = '';
let pendingQuantizedGo = null; // { targetPerfMs, cueIndex }
let draggingCornerIdx = null;
let lastMasterDeviceId = null;
let latestFxState = { ...DEFAULT_FX_RENDER_STATE };
let latestPadVisState = { ...DEFAULT_PAD_VISUAL_STATE };
let lastObservedFxMask = -1;

function triggerHotCueOnDeck(deckKey, idx) {
  const deviceId = deckKey === 'A' ? 1 : 2;
  const deck = deckKey === 'A' ? deckA : deckB;
  if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
    sendSimCommand({ deviceId, type: 'hotCue', index: idx });
  } else if (deck.clip) {
    const totalBars = Math.max(1, deck.clip.bars || 8);
    const targetBar = Math.min(
      totalBars,
      (idx - 1) * Math.max(1, Math.floor(totalBars / 8)) + 1
    );
    const secPerBar = (60 / (deck.clip.bpm || 128)) * 4;
    deck.video.currentTime = Math.max(0, (targetBar - 1) * secPerBar);
  }
}

const s2Controller = new TraktorS2Controller({
  getMode: () => appState?.mode || 'prolink',
  onRequestStandalone: () => patchState({ mode: 'standalone' }),
  isDeckPlaying: (side) => !(side === 'A' ? deckA : deckB).video.paused,
  getFxMask: () => fxRack.manualMask | fxRack.xyTempMask,
  onTogglePlay: (side) => {
    const d = side === 'A' ? deckA : deckB;
    d.standalonePlaying = !d.standalonePlaying;
  },
  onCue: (side) => {
    const d = side === 'A' ? deckA : deckB;
    d.standalonePlaying = false;
    d.standaloneLoopActive = false;
    d.video.currentTime = 0;
  },
  onSyncDeck: (side) => {
    const target = side === 'A' ? deckA : deckB;
    const ref = side === 'A' ? deckB : deckA;
    const masterDev = devices.find((dv) => dv.isMaster) || devices[0];
    const refBpm =
      s2Controller.extClockFollow && masterDev?.effectiveBpm
        ? masterDev.effectiveBpm
        : ref.getMetrics().effectiveBpm;
    const baseBpm = target.clip?.bpm || 128;
    target.standalonePitch = Math.max(-16, Math.min(16, ((refBpm - baseBpm) / baseBpm) * 100));
    const slider = $(`slider-deck-${side.toLowerCase()}-pitch`);
    if (slider) slider.value = String(target.standalonePitch.toFixed(1));
  },
  onTapBpm: (side, tappedBpm) => {
    const target = side === 'A' ? deckA : deckB;
    const baseBpm = target.clip?.bpm || 128;
    target.standalonePitch = Math.max(-16, Math.min(16, ((tappedBpm - baseBpm) / baseBpm) * 100));
  },
  onHotCue: (side, idx) => triggerHotCueOnDeck(side, idx),
  onToggleLoop: (side) => {
    const d = side === 'A' ? deckA : deckB;
    if (!d.clip) return;
    if (d.standaloneLoopActive) {
      d.standaloneLoopActive = false;
    } else {
      const secPerBar = (60 / (d.clip.bpm || 128)) * 4;
      const barStart = Math.floor((d.video.currentTime || 0) / secPerBar) * secPerBar;
      d.standaloneLoopStartSec = barStart;
      d.standaloneLoopEndSec = barStart + secPerBar * 4;
      d.standaloneLoopActive = true;
    }
  },
  onBeatJump: (side, deltaBars) => {
    const d = side === 'A' ? deckA : deckB;
    if (!d.clip) return;
    const secPerBar = (60 / (d.clip.bpm || 128)) * 4;
    const dur = d.video.duration || d.clip.durationSec || 15;
    d.video.currentTime = Math.max(0, Math.min(dur - 0.05, (d.video.currentTime || 0) + deltaBars * secPerBar));
  },
  onJogNudge: (side, secDelta) => {
    const d = side === 'A' ? deckA : deckB;
    const dur = d.video.duration || d.clip?.durationSec || 15;
    d.video.currentTime = ((d.video.currentTime || 0) + secDelta + dur) % dur;
  },
  onPitch: (side, pitchPct) => {
    const d = side === 'A' ? deckA : deckB;
    d.standalonePitch = pitchPct;
    const slider = $(`slider-deck-${side.toLowerCase()}-pitch`);
    if (slider) slider.value = String(pitchPct.toFixed(1));
  },
  onCrossfader: (val) => {
    xfaderAnim.active = false;
    $('slider-crossfader').value = String(val.toFixed(3));
    patchState({ crossfader: Number(val.toFixed(3)) });
  },
  onBrowseQueue: (delta) => {
    const len = appState?.setQueue?.length || 1;
    const next = (((s2Controller.browseCursorIdx + delta) % len) + len) % len;
    s2Controller.browseCursorIdx = next;
    renderCrateTable();
    return next;
  },
  onLoadCueToDeck: (side, cueIdx) => {
    const cue = appState?.setQueue?.[cueIdx];
    const clip = cue ? clipById.get(cue.clipId) : null;
    if (!clip) return;
    (side === 'A' ? deckA : deckB).loadClip(clip, { autoPlay: false });
    renderCrateTable();
  },
  onPlayCueNow: (cueIdx) => fireCueNow(cueIdx, { forceStandalone: true }),
  onToggleFxBit: (bit) => {
    fxRack.manualMask ^= bit;
    fxRack.syncDom();
  },
  onFxMacro: (val) => {
    fxRack.intensity = val;
    fxRack.syncDom();
  },
  onFxSub: (val) => {
    fxRack.subParam = val;
    fxRack.syncDom();
  },
  onFxResonance: (val) => {
    fxRack.resonance = val;
    fxRack.syncDom();
  },
  onStartRiser: (bars) => fxRack.startAutoRiser(bars),
  onReleaseFx: () => fxRack.triggerReleaseDrop(),
  onCycleQuantize: () => {
    const order = ['instant', 'beat', 'bar'];
    const cur = appState?.quantizeGo || 'bar';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    patchState({ quantizeGo: next });
  },
});

// FPS measurement
let frameCounter = 0;
let lastFpsStamp = performance.now();

function formatTimeSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function padBar(bar) {
  return String(Math.max(1, bar || 1)).padStart(3, '0');
}

function getActiveCorners() {
  if (!appState) {
    return [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
  }
  return (
    appState.venuePresets?.[appState.activePreset]?.corners || [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ]
  );
}

async function postJson(url, body = {}) {
  if (staticHost) {
    if (url.endsWith('/api/media/link')) {
      staticHost.linkClipToTrack(body.clipId, body.rekordboxId);
    } else if (url.endsWith('/api/state')) {
      staticHost.receiveClientMessage({ type: 'statePatch', patch: body });
    }
    return { ok: true };
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

function sendWs(payload) {
  if (staticHost) {
    staticHost.receiveClientMessage(payload);
    return;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function patchState(patch) {
  if (!appState) return;
  Object.assign(appState, patch);
  sendWs({ type: 'statePatch', patch });
  renderControlsFromState();
}

function sendSimCommand(action) {
  sendWs({ type: 'simCommand', action });
}

/* ==================== INITIAL CLIP SEEDING ==================== */
function ensureInitialClipsLoaded() {
  if (clips.length === 0) return;
  const timeline = clips.filter((c) => c.mode !== 'loop');
  const loops = clips.filter((c) => c.mode === 'loop');

  if (!deckA.clip) {
    deckA.loadClip(timeline[0] || clips[0], { autoPlay: true });
  }
  if (!deckB.clip) {
    deckB.loadClip(timeline[1] || clips[1] || clips[0], { autoPlay: false });
  }
  if (!deckDjs.clip) {
    deckDjs.loadClip(loops[0] || clips[clips.length - 1], { autoPlay: true });
  }
}

/* ==================== SET CUE QUEUE & "PLAY NOW" / "GO NEXT" ==================== */
function fireCueNow(cueIndex, { forceStandalone = true } = {}) {
  if (!appState || !appState.setQueue?.length) return;
  const boundedIdx =
    ((cueIndex % appState.setQueue.length) + appState.setQueue.length) %
    appState.setQueue.length;
  const cueItem = appState.setQueue[boundedIdx];
  const clip = clipById.get(cueItem.clipId);
  if (!clip) return;

  pendingQuantizedGo = null;
  $('btn-go-next').textContent = 'GO NEXT [SPACE]';

  if (forceStandalone && appState.mode !== 'standalone') {
    appState.mode = 'standalone';
  }

  // Decide which deck is currently less visible so transition is seamless
  const curXf = Number(appState.crossfader) || 0;
  const targetDeck = curXf <= 0.5 ? deckB : deckA;
  const targetXf = targetDeck === deckB ? 1.0 : 0.0;

  targetDeck.video.loop = cueItem.behavior === 'loop' || clip.mode === 'loop';
  targetDeck.loadClip(clip, { autoPlay: true, startAtBar: cueItem.inBar || 1 });
  targetDeck.standalonePlaying = true;

  const activeBpm = (curXf <= 0.5 ? deckA : deckB).clip?.bpm || clip.bpm || 128;
  const nextXf = xfaderAnim.trigger(
    curXf,
    targetXf,
    appState.transitionType,
    activeBpm
  );

  appState.activeCueIndex = boundedIdx;
  appState.crossfader = nextXf;

  sendWs({
    type: 'statePatch',
    patch: {
      mode: appState.mode,
      activeCueIndex: boundedIdx,
      crossfader: targetXf,
    },
  });

  renderControlsFromState();
  renderCrateTable();
}

function triggerGoNext() {
  if (!appState || !appState.setQueue?.length) return;
  const nextIdx = (appState.activeCueIndex + 1) % appState.setQueue.length;

  const quant = appState.quantizeGo || 'bar';
  const activeDeck = (appState.crossfader || 0) <= 0.5 ? deckA : deckB;
  const metrics = activeDeck.getMetrics();

  if (quant === 'instant' || !metrics.isPlaying) {
    fireCueNow(nextIdx);
    return;
  }

  // Compute exact ms until next beat or bar boundary on active deck
  const secPerBeat = 60 / Math.max(30, metrics.effectiveBpm || 128);
  const curSec = metrics.currentTimeSec;
  let waitSec = 0;

  if (quant === 'beat') {
    const nextBeatSec = (Math.floor(curSec / secPerBeat) + 1) * secPerBeat;
    waitSec = Math.max(0, nextBeatSec - curSec);
  } else {
    const secPerBar = secPerBeat * 4;
    const nextBarSec = (Math.floor(curSec / secPerBar) + 1) * secPerBar;
    waitSec = Math.max(0, nextBarSec - curSec);
  }

  if (waitSec < 0.04) {
    fireCueNow(nextIdx);
    return;
  }

  pendingQuantizedGo = {
    targetPerfMs: performance.now() + waitSec * 1000,
    cueIndex: nextIdx,
  };
  $('btn-go-next').textContent = `ARMED -> CUE #${String(nextIdx + 1).padStart(2, '0')}`;
}

/* ==================== PHRASE STRIP RENDERER ==================== */
function drawPhraseStrip(canvas, deck, deviceOverride = null) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = '#07090d';
  ctx.fillRect(0, 0, w, h);

  const clip = deck.clip;
  if (!clip) return;

  const totalBars = Math.max(1, clip.bars || 8);
  const durSec = Math.max(0.5, deck.video.duration || clip.durationSec || 15);
  const curSec = deviceOverride
    ? ((deviceOverride.playheadMs / 1000) % durSec)
    : (deck.video.currentTime || 0);

  // Phrase blocks from JSON sidecar
  const phrases = clip.phrases?.length
    ? clip.phrases
    : [{ bar: 1, label: clip.title, color: clip.accentColor || '#06b6d4' }];

  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i];
    const nextBar = phrases[i + 1]?.bar || totalBars + 1;
    const xStart = ((p.bar - 1) / totalBars) * w;
    const xEnd = ((nextBar - 1) / totalBars) * w;

    ctx.fillStyle = `${p.color}2b`;
    ctx.fillRect(xStart, 2, Math.max(2, xEnd - xStart - 1), h - 4);
    ctx.fillStyle = p.color;
    ctx.fillRect(xStart, h - 4, Math.max(2, xEnd - xStart - 1), 3);

    ctx.fillStyle = 'rgba(243,245,248,0.78)';
    ctx.font = '600 9px Inter, sans-serif';
    ctx.fillText(p.label, xStart + 5, 13);
  }

  // Bar grid lines & synthetic waveform ticks
  for (let b = 0; b < totalBars * 4; b++) {
    const x = (b / (totalBars * 4)) * w;
    const isBar = b % 4 === 0;
    ctx.fillStyle = isBar ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.07)';
    ctx.fillRect(x, isBar ? 0 : 16, 1, isBar ? h : h - 16);
  }

  // Playhead needle
  const playX = Math.max(0, Math.min(w - 2, (curSec / durSec) * w));
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(playX - 1, 0, 2.5, h);
}

/* ==================== 4-CORNER MAPPER OVERLAY & DRAGGING ==================== */
function updateMapperHandlesDom() {
  const corners = getActiveCorners();
  const polyPts = corners.map((c) => `${(c.x * 100).toFixed(2)},${(c.y * 100).toFixed(2)}`).join(' ');
  $('mapper-quad-poly').setAttribute('points', polyPts);

  $('mapper-diag-1').setAttribute('x1', (corners[0].x * 100).toFixed(2));
  $('mapper-diag-1').setAttribute('y1', (corners[0].y * 100).toFixed(2));
  $('mapper-diag-1').setAttribute('x2', (corners[2].x * 100).toFixed(2));
  $('mapper-diag-1').setAttribute('y2', (corners[2].y * 100).toFixed(2));

  $('mapper-diag-2').setAttribute('x1', (corners[1].x * 100).toFixed(2));
  $('mapper-diag-2').setAttribute('y1', (corners[1].y * 100).toFixed(2));
  $('mapper-diag-2').setAttribute('x2', (corners[3].x * 100).toFixed(2));
  $('mapper-diag-2').setAttribute('y2', (corners[3].y * 100).toFixed(2));

  for (let i = 0; i < 4; i++) {
    const el = $(`pin-handle-${i}`);
    el.style.left = `${(corners[i].x * 100).toFixed(2)}%`;
    el.style.top = `${(corners[i].y * 100).toFixed(2)}%`;
  }
}

function initCornerPinDragging() {
  const stageEl = $('mapper-stage-wrap');
  for (let i = 0; i < 4; i++) {
    const handle = $(`pin-handle-${i}`);
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      draggingCornerIdx = i;
      handle.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (draggingCornerIdx !== i || !appState) return;
      const rect = stageEl.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const corners = structuredClone(getActiveCorners());
      corners[i] = { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
      appState.venuePresets[appState.activePreset] = { corners };
      updateMapperHandlesDom();
      broadcastTransportToProjector();
    });
    const endDrag = () => {
      if (draggingCornerIdx !== i) return;
      draggingCornerIdx = null;
      handle.classList.remove('dragging');
      sendWs({
        type: 'statePatch',
        patch: {
          presetName: appState.activePreset,
          corners: getActiveCorners(),
        },
      });
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
  }
}

/* ==================== UI RENDERING ==================== */
function renderControlsFromState() {
  if (!appState) return;

  const isProlink = appState.mode === 'prolink';
  $('btn-mode-prolink').className = `mode-btn ${isProlink ? 'active-prolink' : ''}`;
  $('btn-mode-standalone').className = `mode-btn ${!isProlink ? 'active-standalone' : ''}`;

  $('deck-a-source-label').textContent = isProlink ? 'CDJ-3000 #1' : 'VIRTUAL DECK A';
  $('deck-b-source-label').textContent = isProlink ? 'CDJ-3000 #2' : 'VIRTUAL DECK B';

  const off = Number(appState.projectorOffsetMs) || 0;
  $('slider-projector-offset').value = String(off);
  $('label-projector-offset').textContent = `${off >= 0 ? '+' : ''}${off}ms`;

  const simBtn = $('btn-toggle-sim');
  simBtn.textContent = `SIM: ${appState.simulatorEnabled ? 'ON' : 'OFF'}`;
  simBtn.className = `mini-btn ${appState.simulatorEnabled ? 'active-toggle' : ''}`;

  const audBtn = $('btn-standalone-audio');
  audBtn.textContent = `STANDALONE AUDIO: ${appState.standaloneAudio ? 'LIVE' : 'MUTED'}`;
  audBtn.className = `mini-btn ${appState.standaloneAudio ? 'active-toggle' : ''}`;

  const failBtn = $('btn-fallback-safe');
  failBtn.textContent = `FAIL-SAFE LOOP: ${appState.fallbackOnSignalLoss ? 'ON' : 'OFF'}`;
  failBtn.className = `mini-btn ${appState.fallbackOnSignalLoss ? 'active-toggle' : ''}`;

  const autoBtn = $('btn-auto-master');
  autoBtn.textContent = `AUTO-FOLLOW MASTER: ${appState.autoFollowMaster ? 'ON' : 'OFF'}`;
  autoBtn.className = `auto-master-btn ${appState.autoFollowMaster ? 'on' : ''}`;

  const gridBtn = $('btn-toggle-grid');
  gridBtn.className = `mini-btn ${appState.showCalibrationGrid ? 'active-toggle' : ''}`;

  const djsBtn = $('btn-djs-overlay');
  djsBtn.className = `djs-overlay-pad ${appState.djsOverlayActive ? 'active' : ''}`;

  document.querySelectorAll('#transition-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.trans === appState.transitionType);
  });
  document.querySelectorAll('#blend-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.blend === appState.blendMode);
  });
  document.querySelectorAll('#quantize-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.quant === (appState.quantizeGo || 'bar'));
  });

  // Venue presets dropdown
  const presetSelect = $('select-venue-preset');
  const names = Object.keys(appState.venuePresets || {});
  presetSelect.innerHTML = names
    .map(
      (n) =>
        `<option value="${n.replace(/"/g, '&quot;')}" ${
          n === appState.activePreset ? 'selected' : ''
        }>${n}</option>`
    )
    .join('');

  if (!xfaderAnim.active) {
    $('slider-crossfader').value = String(appState.crossfader ?? 0);
  }
  updateMapperHandlesDom();
}

function renderCrateTable() {
  if (!appState) return;
  const tbody = $('crate-tbody');
  const queue = appState.setQueue || [];
  const q = searchQuery.trim().toLowerCase();

  $('label-crate-count').textContent = `(${queue.length} CUES)`;

  const rowsHtml = [];
  queue.forEach((cue, idx) => {
    const clip = clipById.get(cue.clipId);
    if (!clip) return;
    if (
      q &&
      !clip.title.toLowerCase().includes(q) &&
      !clip.fileName.toLowerCase().includes(q)
    ) {
      return;
    }

    const onDeckA = deckA.clip?.id === clip.id;
    const onDeckB = deckB.clip?.id === clip.id;
    const xf = Number(appState.crossfader) || 0;
    const isActiveCue = idx === appState.activeCueIndex;
    const isNextCue = idx === (appState.activeCueIndex + 1) % Math.max(1, queue.length);

    let statusLabel = 'READY';
    let statusClass = 'ready';
    if (onDeckA && xf < 0.75) {
      statusLabel = 'PLAYING (DECK A)';
      statusClass = 'playing';
    } else if (onDeckB && xf > 0.25) {
      statusLabel = 'PLAYING (DECK B)';
      statusClass = 'playing';
    } else if (onDeckA) {
      statusLabel = 'CUED (DECK A)';
      statusClass = 'cued';
    } else if (onDeckB) {
      statusLabel = 'CUED (DECK B)';
      statusClass = 'cued';
    } else if (isNextCue) {
      statusLabel = 'NEXT UP';
      statusClass = 'next';
    }

    rowsHtml.push(`
      <tr class="crate-row ${isActiveCue ? 'is-active-cue' : ''} ${isNextCue ? 'is-next-cue' : ''}" data-cue-idx="${idx}">
        <td class="cue-num">#${String(idx + 1).padStart(2, '0')}</td>
        <td>
          <div class="clip-title-cell">
            <span class="clip-color-bar" style="background:${clip.accentColor || '#06b6d4'}"></span>
            <div class="clip-name-stack">
              <span class="clip-main-title">${clip.title}</span>
              <span class="clip-sub-meta">${clip.fileName} ${clip.hasSidecar ? '· JSON' : ''} ${clip.optimized ? '· GOP-15' : ''}</span>
            </div>
          </div>
        </td>
        <td class="mono-cell">${clip.bpm.toFixed(1)} BPM</td>
        <td class="mono-cell">${clip.bars} BARS · ${formatTimeSec(clip.durationSec)}</td>
        <td>
          <button class="mini-btn btn-toggle-follow" data-cue-idx="${idx}" type="button">
            ${cue.behavior === 'loop' ? 'LOOP HOLD' : 'AUTO-ADV'}
          </button>
        </td>
        <td class="mono-cell">${clip.rekordboxId ? `ID #${clip.rekordboxId}` : 'UNLINKED'}</td>
        <td><span class="status-text ${statusClass}">${statusLabel}</span></td>
        <td>
          <div class="row-actions">
            ${!clip.optimized ? `<button class="mini-btn btn-opt-clip" data-clip-id="${clip.id}" type="button" title="Re-keyframe MP4 for instant <10ms Hot Cue jumps">OPT</button>` : ''}
            <button class="load-deck-btn btn-load-a" data-clip-id="${clip.id}" type="button">LOAD A</button>
            <button class="load-deck-btn btn-load-b" data-clip-id="${clip.id}" type="button">LOAD B</button>
            <button class="play-now-btn btn-play-now" data-cue-idx="${idx}" id="btn-play-now-${idx}" type="button">PLAY NOW</button>
          </div>
        </td>
      </tr>
    `);
  });

  tbody.innerHTML = rowsHtml.join('');
}

function updateDeckDom(prefix, deck, device = null, isMasterRole = false) {
  const clip = deck.clip;
  $(`deck-${prefix}-track-title`).textContent = clip
    ? clip.title
    : 'Drop MP4 in ./media';

  let bar = 1;
  let beatInMeasure = 1;
  let bpm = clip?.bpm || 128;
  let pitch = 0;
  let curSec = deck.video.currentTime || 0;
  const durSec = deck.video.duration || clip?.durationSec || 15;
  let isPlaying = !deck.video.paused;
  let loopActive = deck.standaloneLoopActive;

  if (device && appState?.mode === 'prolink') {
    bar = device.bar || 1;
    beatInMeasure = device.beatInMeasure || 1;
    bpm = device.effectiveBpm || device.trackBpm || bpm;
    pitch = device.effectivePitch || 0;
    isPlaying = device.isPlaying;
    loopActive = Boolean(device.loopActive || device.playState === 'LOOPING');
  } else {
    const m = deck.getMetrics();
    bar = m.bar;
    beatInMeasure = m.beatInMeasure;
    bpm = m.effectiveBpm;
    pitch = m.pitch;
    isPlaying = m.isPlaying;
  }

  $(`deck-${prefix}-barbeat`).textContent = `${padBar(bar)} : ${beatInMeasure}`;
  $(`deck-${prefix}-bpm`).textContent = `${bpm.toFixed(1)} BPM`;
  $(`deck-${prefix}-pitch`).textContent = `PITCH: ${pitch >= 0 ? '+' : ''}${pitch.toFixed(1)}%`;
  $(`deck-${prefix}-timecode`).textContent = formatTimeSec(curSec);
  $(`deck-${prefix}-remain`).textContent = `REMAIN: ${formatTimeSec(Math.max(0, durSec - curSec))}`;
  $(`deck-${prefix}-drift`).textContent =
    appState?.mode === 'prolink' ? `${deck.driftMs >= 0 ? '+' : ''}${deck.driftMs}ms` : 'INTERNAL';

  const badge = $(`deck-${prefix}-badge`);
  const card = $(`deck-card-${prefix}`);
  if (isMasterRole) {
    badge.textContent = 'MASTER';
    badge.className = 'role-badge master';
    card.classList.add('is-master-deck');
  } else {
    badge.textContent = isPlaying ? 'LIVE' : 'CUED';
    badge.className = 'role-badge cued';
    card.classList.remove('is-master-deck');
  }

  $(`btn-deck-${prefix}-play`).classList.toggle('is-playing', isPlaying);
  $(`btn-deck-${prefix}-loop4`).classList.toggle('active', loopActive);

  const leds = $(`deck-${prefix}-leds`).children;
  for (let i = 0; i < 4; i++) {
    const active = i + 1 === beatInMeasure;
    leds[i].className = `beat-led ${active ? (i === 0 ? 'active downbeat' : 'active') : ''}`;
  }
}

function updateHardwarePills() {
  const d1 = devices.find((d) => d.deviceId === 1);
  const d2 = devices.find((d) => d.deviceId === 2);
  const d3 = devices.find((d) => d.deviceId === 3 || d.kind === 'DJS-1000');

  const setPill = (elId, dev, defaultLabel, kindClass) => {
    const el = $(elId);
    if (!dev) {
      el.className = `hw-pill ${kindClass}`;
      el.querySelector('.pill-text').textContent = `${defaultLabel} (OFFLINE)`;
      return;
    }
    el.className = `hw-pill ${kindClass} online ${dev.isMaster ? 'master' : ''}`;
    el.querySelector('.pill-text').textContent = `${dev.name}${dev.isMaster ? ' · MASTER' : ''}`;
  };

  setPill('pill-cdj-1', d1, 'CDJ-3000 #1', 'cdj');
  setPill('pill-cdj-2', d2, 'CDJ-3000 #2', 'cdj');
  setPill('pill-djs-3', d3, 'DJS-1000', 'djs');

  const masterDev = devices.find((d) => d.isMaster) || d1 || d2;
  if (appState?.mode === 'prolink') {
    if (masterDev) {
      $('label-master-clock').textContent = `${(masterDev.effectiveBpm || 128).toFixed(2)} BPM`;
      $('label-sync-status').textContent =
        masterDev.source === 'simulator' ? 'SIM LOCKED' : 'PROLINK LOCKED';
    } else {
      $('label-sync-status').textContent = appState.fallbackOnSignalLoss
        ? 'FAIL-SAFE HOLD'
        : 'WAITING SIGNAL';
    }
  } else {
    const activeDeck = (appState?.crossfader || 0) <= 0.5 ? deckA : deckB;
    $('label-master-clock').textContent = `${activeDeck.getMetrics().effectiveBpm.toFixed(2)} BPM`;
    $('label-sync-status').textContent = 'STANDALONE';
  }
}

/* ==================== MASTER HANDOFF & PRO DJ LINK DEVICE SYNC ==================== */
function handleMasterTransition(masterDeviceId) {
  if (!appState || appState.mode !== 'prolink' || !appState.autoFollowMaster) return;
  const masterDev = devices.find((d) => d.deviceId === masterDeviceId);
  const bpm = masterDev?.effectiveBpm || 128;

  let targetXf = Number(appState.crossfader) || 0;
  if (masterDeviceId === 1) {
    appState.djsOverlayActive = false;
    targetXf = 0.0;
    appState.crossfader = xfaderAnim.trigger(
      Number(appState.crossfader) || 0,
      0.0,
      appState.transitionType,
      bpm
    );
  } else if (masterDeviceId === 2) {
    appState.djsOverlayActive = false;
    targetXf = 1.0;
    appState.crossfader = xfaderAnim.trigger(
      Number(appState.crossfader) || 0,
      1.0,
      appState.transitionType,
      bpm
    );
  } else if (masterDeviceId === 3 || masterDev?.kind === 'DJS-1000') {
    // When DJS-1000 becomes Master, engage DJS-1000 visual loop layer automatically
    appState.djsOverlayActive = true;
    deckDjs.video.play().catch(() => {});
  }
  sendWs({
    type: 'statePatch',
    patch: {
      crossfader: targetXf,
      djsOverlayActive: appState.djsOverlayActive,
    },
  });
  renderControlsFromState();
  renderCrateTable();
}

function applyDevicesToDecks() {
  if (!appState || appState.mode !== 'prolink') return;

  const d1 = devices.find((d) => d.deviceId === 1);
  const d2 = devices.find((d) => d.deviceId === 2);
  const d3 = devices.find((d) => d.deviceId === 3 || d.kind === 'DJS-1000');

  if (d1) {
    if (d1.matchedClipId && deckA.clip?.id !== d1.matchedClipId) {
      const c = clipById.get(d1.matchedClipId);
      if (c) deckA.loadClip(c, { autoPlay: d1.isPlaying });
    }
    deckA.syncToDevice(d1, appState.projectorOffsetMs);
  } else if (appState.fallbackOnSignalLoss && deckA.clip && deckA.video.paused) {
    // Fail-safe hold: never go black if router/Ethernet disconnects mid-set
    deckA.video.loop = true;
    deckA.video.play().catch(() => {});
  }

  if (d2) {
    if (d2.matchedClipId && deckB.clip?.id !== d2.matchedClipId) {
      const c = clipById.get(d2.matchedClipId);
      if (c) deckB.loadClip(c, { autoPlay: d2.isPlaying });
    }
    deckB.syncToDevice(d2, appState.projectorOffsetMs);
  }

  if (d3) {
    if (d3.matchedClipId && deckDjs.clip?.id !== d3.matchedClipId) {
      const c = clipById.get(d3.matchedClipId);
      if (c) deckDjs.loadClip(c, { autoPlay: true });
    }
    deckDjs.syncToDevice({ ...d3, isPlaying: d3.isPlaying || appState.djsOverlayActive }, appState.projectorOffsetMs);
  }

  const currentMaster = devices.find((d) => d.isMaster);
  if (currentMaster && currentMaster.deviceId !== lastMasterDeviceId) {
    lastMasterDeviceId = currentMaster.deviceId;
    handleMasterTransition(currentMaster.deviceId);
  }
}

/* ==================== PROJECTOR WINDOW TRANSPORT SYNC ==================== */
let lastRemoteWsBroadcastMs = 0;

function broadcastTransportToProjector() {
  if (!appState) return;
  const payload = {
    type: 'transportSync',
    corners: getActiveCorners(),
    crossfader: Number(appState.crossfader) || 0,
    blendMode: appState.blendMode || 'mix',
    djsWeight: appState.djsOverlayActive ? appState.djsOverlayOpacity || 0.85 : 0,
    showGrid: Boolean(appState.showCalibrationGrid),
    fx: latestFxState,
    padVisuals: latestPadVisState,
    deckA: {
      streamUrl: deckA.clip?.streamUrl || '',
      currentTime: deckA.video.currentTime || 0,
      playbackRate: deckA.video.playbackRate || 1,
      playing: !deckA.video.paused,
      loop: deckA.video.loop,
    },
    deckB: {
      streamUrl: deckB.clip?.streamUrl || '',
      currentTime: deckB.video.currentTime || 0,
      playbackRate: deckB.video.playbackRate || 1,
      playing: !deckB.video.paused,
      loop: deckB.video.loop,
    },
    deckDjs: {
      streamUrl: deckDjs.clip?.streamUrl || '',
      currentTime: deckDjs.video.currentTime || 0,
      playbackRate: deckDjs.video.playbackRate || 1,
      playing: !deckDjs.video.paused,
      loop: true,
    },
  };

  if (localBus) localBus.postMessage(payload);

  const now = performance.now();
  if (now - lastRemoteWsBroadcastMs > 75) {
    lastRemoteWsBroadcastMs = now;
    sendWs(payload);
  }
}

/* ==================== 60FPS MAIN RENDER LOOP ==================== */
function mainAnimationLoop() {
  try {
    const now = performance.now();
    frameCounter++;
    if (now - lastFpsStamp >= 1000) {
      $('footer-fps').textContent = `RENDER: ${frameCounter} FPS`;
      frameCounter = 0;
      lastFpsStamp = now;
    }

    if (appState) {
      if (xfaderAnim.active) {
        appState.crossfader = xfaderAnim.step(appState.crossfader);
        $('slider-crossfader').value = String(appState.crossfader.toFixed(3));
        if (!xfaderAnim.active) {
          renderCrateTable();
        }
      }

      if (pendingQuantizedGo && now >= pendingQuantizedGo.targetPerfMs) {
        const idx = pendingQuantizedGo.cueIndex;
        pendingQuantizedGo = null;
        fireCueNow(idx);
      }

      if (appState.mode === 'prolink') {
        applyDevicesToDecks();
      } else {
        const endedA = deckA.tickStandalone({ allowAudio: appState.standaloneAudio && appState.crossfader < 0.7 });
        const endedB = deckB.tickStandalone({ allowAudio: appState.standaloneAudio && appState.crossfader > 0.3 });
        if (appState.djsOverlayActive && deckDjs.video.paused) {
          deckDjs.video.play().catch(() => {});
        }
        const activeEnded = (appState.crossfader <= 0.5 && endedA) || (appState.crossfader > 0.5 && endedB);
        if (activeEnded && appState.setQueue?.length > 1) {
          const curCue = appState.setQueue[appState.activeCueIndex];
          if (!curCue || curCue.behavior === 'auto') {
            fireCueNow((appState.activeCueIndex + 1) % appState.setQueue.length);
          }
        }
      }

      const d1 = devices.find((d) => d.deviceId === 1);
      const d2 = devices.find((d) => d.deviceId === 2);
      const isMasterA =
        appState.mode === 'prolink' ? Boolean(d1?.isMaster) : (appState.crossfader || 0) <= 0.5;
      const isMasterB =
        appState.mode === 'prolink' ? Boolean(d2?.isMaster) : (appState.crossfader || 0) > 0.5;

      updateDeckDom('a', deckA, d1, isMasterA);
      updateDeckDom('b', deckB, d2, isMasterB);
      drawPhraseStrip($('canvas-phrase-a'), deckA, appState.mode === 'prolink' ? d1 : null);
      drawPhraseStrip($('canvas-phrase-b'), deckB, appState.mode === 'prolink' ? d2 : null);

      // Compute continuous musical beat phase (slaves to guest DJ on CDJs if CDJ EXT CLOCK is ON!)
      const activeDeck = (appState.crossfader || 0) <= 0.5 ? deckA : deckB;
      const masterDev = devices.find((d) => d.isMaster) || d1 || d2;
      let beatFloat = 0;
      let currentBar = 1;

      if (
        (appState.mode === 'prolink' || (s2Controller.extClockFollow && masterDev?.isPlaying)) &&
        masterDev
      ) {
        const msPerBeat = 60000 / Math.max(30, masterDev.trackBpm || 128);
        beatFloat = Math.max(0, (masterDev.playheadMs || 0) / msPerBeat);
        currentBar = masterDev.bar || 1;
      } else {
        const m = activeDeck.getMetrics();
        const secPerBeat = 60 / Math.max(30, m.bpm || 128);
        beatFloat = Math.max(0, m.currentTimeSec / secPerBeat);
        currentBar = m.bar;
      }

      latestFxState = fxRack.step({
        beatFloat,
        currentBar,
        activeClip: activeDeck.clip,
      });

      latestPadVisState = s2Controller.step();

      if (latestFxState.mask !== lastObservedFxMask) {
        lastObservedFxMask = latestFxState.mask;
        s2Controller.syncDom();
        s2Controller.pushLeds();
      }

      masterMapper.render({
        videoA,
        videoB,
        videoDjs,
        corners: getActiveCorners(),
        crossfader: Number(appState.crossfader) || 0,
        blendMode: appState.blendMode || 'mix',
        djsWeight: appState.djsOverlayActive ? appState.djsOverlayOpacity || 0.85 : 0,
        showGrid: Boolean(appState.showCalibrationGrid),
        fx: latestFxState,
        padVisuals: latestPadVisState,
      });

      broadcastTransportToProjector();
    }
  } finally {
    requestAnimationFrame(mainAnimationLoop);
  }
}

/* ==================== EVENT BINDINGS ==================== */
function bindEvents() {
  $('btn-mode-prolink').addEventListener('click', () => patchState({ mode: 'prolink' }));
  $('btn-mode-standalone').addEventListener('click', () => patchState({ mode: 'standalone' }));

  $('slider-projector-offset').addEventListener('input', (e) => {
    const val = Number(e.target.value) || 0;
    $('label-projector-offset').textContent = `${val >= 0 ? '+' : ''}${val}ms`;
    patchState({ projectorOffsetMs: val });
  });

  $('btn-open-projector').addEventListener('click', () => {
    window.open('./projector.html', 'ProlinkStageProjector', 'width=1280,height=720');
  });

  // Booth Simulator bar
  $('btn-toggle-sim').addEventListener('click', () =>
    patchState({ simulatorEnabled: !appState?.simulatorEnabled })
  );
  $('btn-sim-phrase-handoff').addEventListener('click', () =>
    sendSimCommand({ type: 'phraseHandoff' })
  );
  $('btn-sim-master-1').addEventListener('click', () =>
    sendSimCommand({ deviceId: 1, type: 'setMaster' })
  );
  $('btn-sim-master-2').addEventListener('click', () =>
    sendSimCommand({ deviceId: 2, type: 'setMaster' })
  );
  $('btn-sim-master-3').addEventListener('click', () =>
    sendSimCommand({ deviceId: 3, type: 'setMaster' })
  );

  $('btn-standalone-audio').addEventListener('click', () =>
    patchState({ standaloneAudio: !appState?.standaloneAudio })
  );
  $('btn-fallback-safe').addEventListener('click', () =>
    patchState({ fallbackOnSignalLoss: !appState?.fallbackOnSignalLoss })
  );

  // Media folders modal & rescan
  $('btn-media-folder').addEventListener('click', () => {
    $('input-media-dirs').value = (appState?.mediaDirs || ['./media']).join(', ');
    $('modal-folders').hidden = false;
  });
  $('btn-cancel-folders').addEventListener('click', () => {
    $('modal-folders').hidden = true;
  });
  $('btn-save-folders').addEventListener('click', async () => {
    const dirs = $('input-media-dirs')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    $('modal-folders').hidden = true;
    await postJson('/api/state', { mediaDirs: dirs.length ? dirs : ['./media'] });
  });
  $('btn-rescan-media').addEventListener('click', async () => {
    await postJson('/api/media/rescan');
  });

  // Deck A & Deck B controls (drive Simulator in Prolink Sim mode, or internal Deck in Standalone mode)
  const bindDeckControls = (prefix, deck, deviceId) => {
    $(`btn-deck-${prefix}-play`).addEventListener('click', () => {
      if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
        sendSimCommand({ deviceId, type: 'togglePlay' });
      } else {
        deck.standalonePlaying = !deck.standalonePlaying;
      }
    });

    $(`btn-deck-${prefix}-cue`).addEventListener('click', () => {
      if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
        sendSimCommand({ deviceId, type: 'cue' });
      } else {
        deck.standalonePlaying = false;
        deck.standaloneLoopActive = false;
        deck.video.currentTime = 0;
      }
    });

    $(`btn-deck-${prefix}-loop4`).addEventListener('click', () => {
      if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
        sendSimCommand({ deviceId, type: 'toggle4BarLoop' });
      } else if (deck.clip) {
        if (deck.standaloneLoopActive) {
          deck.standaloneLoopActive = false;
        } else {
          const secPerBar = (60 / (deck.clip.bpm || 128)) * 4;
          const barStart = Math.floor((deck.video.currentTime || 0) / secPerBar) * secPerBar;
          deck.standaloneLoopStartSec = barStart;
          deck.standaloneLoopEndSec = barStart + secPerBar * 4;
          deck.standaloneLoopActive = true;
        }
      }
    });

    $(`btn-deck-${prefix}-master`).addEventListener('click', () => {
      if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
        sendSimCommand({ deviceId, type: 'setMaster' });
      } else {
        const targetXf = deviceId === 1 ? 0.0 : 1.0;
        appState.crossfader = xfaderAnim.trigger(
          Number(appState.crossfader) || 0,
          targetXf,
          appState.transitionType,
          deck.clip?.bpm || 128
        );
        patchState({ crossfader: targetXf });
      }
    });

    $(`slider-deck-${prefix}-pitch`).addEventListener('input', (e) => {
      const p = Number(e.target.value) || 0;
      if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
        sendSimCommand({ deviceId, type: 'setPitch', pitch: p });
      } else {
        deck.standalonePitch = p;
      }
    });

    $(`phrase-strip-${prefix}`).addEventListener('click', (e) => {
      if (!deck.clip) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const dur = deck.video.duration || deck.clip.durationSec || 15;
      if (appState?.mode === 'prolink') {
        patchState({ mode: 'standalone' });
      }
      deck.video.currentTime = ratio * dur;
    });

    $(`btn-link-cdj-${prefix}`).addEventListener('click', async () => {
      const dev = devices.find((d) => d.deviceId === deviceId);
      if (!deck.clip || !dev || !dev.trackId) return;
      await postJson('/api/media/link', {
        clipId: deck.clip.id,
        rekordboxId: dev.trackId,
      });
    });
  };

  bindDeckControls('a', deckA, 1);
  bindDeckControls('b', deckB, 2);

  document.querySelectorAll('.hotcue-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const deckKey = btn.dataset.deck;
      const idx = Number(btn.dataset.cue) || 1;
      const deviceId = deckKey === 'A' ? 1 : 2;
      const deck = deckKey === 'A' ? deckA : deckB;

      if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
        sendSimCommand({ deviceId, type: 'hotCue', index: idx });
      } else if (deck.clip) {
        const totalBars = Math.max(1, deck.clip.bars || 8);
        const targetBar = Math.min(totalBars, (idx - 1) * Math.max(1, Math.floor(totalBars / 8)) + 1);
        const secPerBar = (60 / (deck.clip.bpm || 128)) * 4;
        deck.video.currentTime = Math.max(0, (targetBar - 1) * secPerBar);
      }
    });
  });

  // Center mixer & mapper controls
  $('btn-auto-master').addEventListener('click', () =>
    patchState({ autoFollowMaster: !appState?.autoFollowMaster })
  );

  document.querySelectorAll('#transition-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => patchState({ transitionType: btn.dataset.trans }));
  });
  document.querySelectorAll('#blend-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => patchState({ blendMode: btn.dataset.blend }));
  });
  document.querySelectorAll('#quantize-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => patchState({ quantizeGo: btn.dataset.quant }));
  });

  $('btn-djs-overlay').addEventListener('click', () => {
    const next = !appState?.djsOverlayActive;
    if (next) deckDjs.video.play().catch(() => {});
    patchState({ djsOverlayActive: next });
  });

  $('slider-crossfader').addEventListener('input', (e) => {
    xfaderAnim.active = false;
    patchState({ crossfader: Number(e.target.value) || 0 });
  });

  $('select-venue-preset').addEventListener('change', (e) => {
    patchState({ activePreset: e.target.value });
  });
  $('btn-toggle-grid').addEventListener('click', () =>
    patchState({ showCalibrationGrid: !appState?.showCalibrationGrid })
  );
  $('btn-reset-corners').addEventListener('click', () =>
    patchState({ resetCorners: true })
  );
  $('btn-save-preset-venue').addEventListener('click', () => {
    const name = window.prompt('Save current 4-corner projection layout as Venue Preset:', 'Club Facade');
    if (name && name.trim()) {
      patchState({ savePresetAs: name.trim() });
    }
  });

  // Crate actions (delegated)
  $('input-crate-search').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderCrateTable();
  });

  $('btn-load-local-mp4').addEventListener('click', () => {
    $('input-local-mp4').click();
  });

  $('input-local-mp4').addEventListener('change', (e) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    if (staticHost) {
      staticHost.addLocalBrowserFiles(fileList);
    } else {
      for (const file of fileList) {
        const blobUrl = URL.createObjectURL(file);
        const cleanName = file.name.replace(/\.[^.]+$/, '');
        const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const clip = {
          id,
          fileName: file.name,
          title: cleanName,
          matchTitle: cleanName,
          streamUrl: blobUrl,
          blobUrl,
          sizeBytes: file.size,
          hasSidecar: false,
          bpm: 128,
          bars: 16,
          durationSec: 30,
          mode: 'timeline',
          key: '4A',
          offsetMs: 0,
          rekordboxId: null,
          djsDefault: false,
          optimized: true,
          accentColor: '#06b6d4',
          phrases: [{ bar: 1, label: cleanName, color: '#06b6d4' }],
          fxCues: [],
        };
        blobCache.set(id, blobUrl);
        clips.push(clip);
        clipById.set(id, clip);
        appState.setQueue.push({
          cueId: `cue-${appState.setQueue.length + 1}`,
          clipId: id,
          behavior: 'auto',
          inBar: 1,
          outBar: 16,
        });
      }
      renderCrateTable();
    }
    e.target.value = '';
  });

  $('btn-go-next').addEventListener('click', triggerGoNext);

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      triggerGoNext();
    }
  });

  $('crate-tbody').addEventListener('click', async (e) => {
    const playNowBtn = e.target.closest('.btn-play-now');
    if (playNowBtn) {
      const idx = Number(playNowBtn.dataset.cueIdx);
      fireCueNow(idx, { forceStandalone: true });
      return;
    }

    const loadABtn = e.target.closest('.btn-load-a');
    if (loadABtn) {
      const clip = clipById.get(loadABtn.dataset.clipId);
      if (clip) {
        deckA.loadClip(clip, { autoPlay: false });
        if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
          sendSimCommand({
            deviceId: 1,
            type: 'loadTrack',
            rekordboxId: clip.rekordboxId,
            bpm: clip.bpm,
            durationSec: clip.durationSec,
          });
        }
        renderCrateTable();
      }
      return;
    }

    const loadBBtn = e.target.closest('.btn-load-b');
    if (loadBBtn) {
      const clip = clipById.get(loadBBtn.dataset.clipId);
      if (clip) {
        deckB.loadClip(clip, { autoPlay: false });
        if (appState?.mode === 'prolink' && appState?.simulatorEnabled) {
          sendSimCommand({
            deviceId: 2,
            type: 'loadTrack',
            rekordboxId: clip.rekordboxId,
            bpm: clip.bpm,
            durationSec: clip.durationSec,
          });
        }
        renderCrateTable();
      }
      return;
    }

    const followBtn = e.target.closest('.btn-toggle-follow');
    if (followBtn) {
      const idx = Number(followBtn.dataset.cueIdx);
      const nextQueue = structuredClone(appState.setQueue);
      if (nextQueue[idx]) {
        nextQueue[idx].behavior = nextQueue[idx].behavior === 'loop' ? 'auto' : 'loop';
        patchState({ setQueue: nextQueue });
        renderCrateTable();
      }
      return;
    }

    const optBtn = e.target.closest('.btn-opt-clip');
    if (optBtn) {
      optBtn.disabled = true;
      optBtn.textContent = '...';
      await postJson('/api/media/optimize', { clipId: optBtn.dataset.clipId });
    }
  });

  initCornerPinDragging();
}

/* ==================== WEBSOCKET CONNECTION & RAM PRE-WARMER ==================== */
const MAX_PREWARM_BYTES = 30 * 1024 * 1024;
const blobCache = new Map();

function prewarmCrateClips(list) {
  for (const clip of list) {
    if (clip.blobUrl) {
      blobCache.set(clip.id, clip.blobUrl);
      continue;
    }
    if (blobCache.has(clip.id)) {
      clip.blobUrl = blobCache.get(clip.id);
      continue;
    }
    if (clip.sizeBytes && clip.sizeBytes > MAX_PREWARM_BYTES) continue;
    fetch(clip.streamUrl)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        blobCache.set(clip.id, url);
        clip.blobUrl = url;
        const live = clipById.get(clip.id);
        if (live) live.blobUrl = url;
      })
      .catch(() => {});
  }
}

function setClips(nextClips) {
  clips = nextClips || [];
  prewarmCrateClips(clips);
  clipById = new Map(clips.map((c) => [c.id, c]));
  ensureInitialClipsLoaded();
  renderCrateTable();
}

function handleServerMessage(msg) {
  if (msg.type === 'bootstrap') {
    appState = msg.state;
    devices = msg.devices || [];
    setClips(msg.clips || []);
    renderControlsFromState();
    updateHardwarePills();
    if (msg.network?.lanUrls?.length) {
      $('footer-lan-url').textContent =
        msg.network.lanUrls[1] || msg.network.lanUrls[0];
    }
    if (msg.network?.isStaticPreview) {
      $('footer-prolink-ports').textContent = 'GITHUB PAGES WEB PREVIEW (BOOTH SIMULATOR ACTIVE)';
    } else if (msg.network?.boundPorts?.length) {
      $('footer-prolink-ports').textContent = `PRO DJ LINK UDP: ${msg.network.boundPorts.join(', ')}`;
    }
  } else if (msg.type === 'state') {
    const keepXf = xfaderAnim.active ? appState?.crossfader : undefined;
    appState = msg.state;
    if (keepXf !== undefined) appState.crossfader = keepXf;
    if (msg.clips) setClips(msg.clips);
    renderControlsFromState();
    renderCrateTable();
  } else if (msg.type === 'clips') {
    if (msg.state) appState = msg.state;
    setClips(msg.clips || []);
    renderControlsFromState();
  } else if (msg.type === 'devices') {
    devices = msg.devices || [];
    updateHardwarePills();
  } else if (msg.type === 'masterChanged') {
    lastMasterDeviceId = msg.deviceId;
    handleMasterTransition(msg.deviceId);
  }
}

function activateStaticHost() {
  if (staticHost) return;
  staticHost = new StaticStageHost({ onMessage: handleServerMessage });
  staticHost.start();
}

function connectBackend() {
  const isGithubPages =
    location.hostname.endsWith('github.io') || location.protocol === 'file:';
  if (isGithubPages) {
    activateStaticHost();
    return;
  }

  let bootstrappedFromNode = false;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  const fallbackTimer = setTimeout(() => {
    if (!bootstrappedFromNode && !appState) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      activateStaticHost();
    }
  }, 1400);

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'bootstrap') {
        bootstrappedFromNode = true;
        clearTimeout(fallbackTimer);
      }
      handleServerMessage(msg);
    } catch {
      // Ignore parse errors
    }
  };

  ws.onerror = () => {
    if (!bootstrappedFromNode && !appState) {
      clearTimeout(fallbackTimer);
      activateStaticHost();
    }
  };

  ws.onclose = () => {
    if (bootstrappedFromNode) {
      setTimeout(connectBackend, 1200);
    } else if (!appState) {
      clearTimeout(fallbackTimer);
      activateStaticHost();
    }
  };
}

bindEvents();
fxRack.bindDom();
s2Controller.bindDom();
connectBackend();
requestAnimationFrame(mainAnimationLoop);
