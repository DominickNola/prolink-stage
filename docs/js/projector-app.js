import { WebGLSurfaceMapper, DEFAULT_FX_RENDER_STATE } from './webgl-mapper.js';

const canvas = document.getElementById('projector-canvas');
const videoA = document.getElementById('proj-video-a');
const videoB = document.getElementById('proj-video-b');
const videoDjs = document.getElementById('proj-video-djs');
const hintBtn = document.getElementById('btn-projector-fullscreen');

const mapper = new WebGLSurfaceMapper(canvas);

let renderState = {
  corners: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ],
  crossfader: 0,
  blendMode: 'mix',
  djsWeight: 0,
  showGrid: false,
  fx: { ...DEFAULT_FX_RENDER_STATE },
};

const loadedUrls = { A: '', B: '', DJS: '' };
const MAX_PREWARM_BYTES = 30 * 1024 * 1024;
const blobByStreamUrl = new Map();

function prewarmClips(clips = []) {
  for (const clip of clips) {
    if (!clip?.streamUrl || blobByStreamUrl.has(clip.streamUrl)) continue;
    if (clip.sizeBytes && clip.sizeBytes > MAX_PREWARM_BYTES) continue;
    fetch(clip.streamUrl)
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (b) blobByStreamUrl.set(clip.streamUrl, URL.createObjectURL(b));
      })
      .catch(() => {});
  }
}

function syncDeckVideo(slot, videoEl, payload) {
  if (!payload || !payload.streamUrl) return;
  if (loadedUrls[slot] !== payload.streamUrl) {
    loadedUrls[slot] = payload.streamUrl;
    videoEl.src = blobByStreamUrl.get(payload.streamUrl) || payload.streamUrl;
    videoEl.loop = Boolean(payload.loop);
    videoEl.load();
  }
  if (videoEl.readyState >= 2) {
    const target = Number(payload.currentTime) || 0;
    const err = target - videoEl.currentTime;
    if (Math.abs(err) > 0.11) {
      videoEl.currentTime = target;
    } else if (payload.playing && Math.abs(err) > 0.01) {
      const rate = (Number(payload.playbackRate) || 1) * (1 + Math.max(-0.05, Math.min(0.05, err * 0.8)));
      videoEl.playbackRate = Math.max(0.25, Math.min(3.0, rate));
    } else {
      videoEl.playbackRate = Math.max(0.25, Math.min(3.0, Number(payload.playbackRate) || 1));
    }
    if (payload.playing && videoEl.paused) {
      videoEl.play().catch(() => {});
    } else if (!payload.playing && !videoEl.paused) {
      videoEl.pause();
    }
  }
}

function handleTransportMessage(msg) {
  if (!msg || msg.type !== 'transportSync') return;
  if (msg.corners) renderState.corners = msg.corners;
  if (msg.crossfader !== undefined) renderState.crossfader = Number(msg.crossfader) || 0;
  if (msg.blendMode) renderState.blendMode = msg.blendMode;
  if (msg.djsWeight !== undefined) renderState.djsWeight = Number(msg.djsWeight) || 0;
  if (msg.showGrid !== undefined) renderState.showGrid = Boolean(msg.showGrid);
  if (msg.fx) renderState.fx = msg.fx;

  syncDeckVideo('A', videoA, msg.deckA);
  syncDeckVideo('B', videoB, msg.deckB);
  syncDeckVideo('DJS', videoDjs, msg.deckDjs);
}

// 1. Sub-millisecond local BroadcastChannel when opened on same Mac mini browser/Electron
const bus = 'BroadcastChannel' in window ? new BroadcastChannel('prolink-stage-bus') : null;
if (bus) {
  bus.onmessage = (ev) => handleTransportMessage(ev.data);
}

// 2. WebSocket fallback & initial bootstrap (supports multi-machine / remote iPad setups)
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'bootstrap' || msg.type === 'state') {
        if (msg.clips) prewarmClips(msg.clips);
        const st = msg.state;
        const preset = st?.venuePresets?.[st.activePreset];
        if (preset?.corners) renderState.corners = preset.corners;
        if (st?.crossfader !== undefined) renderState.crossfader = st.crossfader;
        if (st?.blendMode) renderState.blendMode = st.blendMode;
        renderState.showGrid = Boolean(st?.showCalibrationGrid);
        renderState.djsWeight = st?.djsOverlayActive ? st.djsOverlayOpacity || 0.85 : 0;
      } else if (msg.type === 'clips') {
        prewarmClips(msg.clips);
      } else if (msg.type === 'transportSync') {
        handleTransportMessage(msg);
      }
    } catch {
      // Ignore malformed messages
    }
  };
  ws.onclose = () => setTimeout(connectWs, 1200);
}
if (!location.hostname.endsWith('github.io') && location.protocol !== 'file:') {
  connectWs();
} else {
  fetch('./static-manifest.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => {
      if (m?.clips) prewarmClips(m.clips);
    })
    .catch(() => {});
}

// Fullscreen & auto-hiding cursor UX for live stage projection
let hideTimer = null;
function showHintTemporarily() {
  document.body.classList.add('cursor-visible');
  hintBtn.classList.remove('hidden');
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    hintBtn.classList.add('hidden');
    document.body.classList.remove('cursor-visible');
  }, 2600);
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

hintBtn.addEventListener('click', toggleFullscreen);
window.addEventListener('mousemove', showHintTemporarily);
window.addEventListener('keydown', (e) => {
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
});
showHintTemporarily();

function renderLoop() {
  mapper.render({
    videoA,
    videoB,
    videoDjs,
    corners: renderState.corners,
    crossfader: renderState.crossfader,
    blendMode: renderState.blendMode,
    djsWeight: renderState.djsWeight,
    showGrid: renderState.showGrid,
    fx: renderState.fx,
  });
  requestAnimationFrame(renderLoop);
}
requestAnimationFrame(renderLoop);
