/**
 * In-browser Stage Backend & 2x CDJ-3000 + DJS-1000 Booth Simulator fallback
 * used automatically when Prolink Stage is hosted statically (e.g. GitHub Pages)
 * without a local Node.js Pro DJ Link UDP daemon.
 */

const STORAGE_KEY = 'prolink_stage_static_state_v11';

const DEFAULT_STATIC_STATE = {
  mode: 'prolink',
  simulatorEnabled: true,
  autoFollowMaster: true,
  transitionType: 'xfade-4',
  blendMode: 'mix',
  crossfader: 0.0,
  djsOverlayActive: false,
  djsOverlayOpacity: 0.85,
  projectorOffsetMs: 25,
  fallbackOnSignalLoss: true,
  standaloneAudio: false,
  quantizeGo: 'bar',
  showCalibrationGrid: false,
  mediaDirs: ['./media'],
  activePreset: 'Main Stage',
  venuePresets: {
    'Main Stage': {
      corners: [
        { x: 0.0, y: 0.0 },
        { x: 1.0, y: 0.0 },
        { x: 1.0, y: 1.0 },
        { x: 0.0, y: 1.0 },
      ],
    },
    'Booth Facade': {
      corners: [
        { x: 0.08, y: 0.14 },
        { x: 0.92, y: 0.14 },
        { x: 0.98, y: 0.88 },
        { x: 0.02, y: 0.88 },
      ],
    },
    'Angled Left Wall': {
      corners: [
        { x: 0.05, y: 0.06 },
        { x: 0.88, y: 0.18 },
        { x: 0.86, y: 0.84 },
        { x: 0.05, y: 0.95 },
      ],
    },
  },
  rekordboxLinks: {},
  setQueue: [],
  activeCueIndex: 0,
};

export class StaticStageHost {
  constructor({ onMessage }) {
    this.onMessage = onMessage;
    this.clips = [];
    this.state = structuredClone(DEFAULT_STATIC_STATE);
    this.devices = new Map();
    this.lastTickMs = performance.now();
    this.timer = null;
  }

  async start() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        this.state = {
          ...structuredClone(DEFAULT_STATIC_STATE),
          ...parsed,
          venuePresets: {
            ...structuredClone(DEFAULT_STATIC_STATE.venuePresets),
            ...(parsed.venuePresets || {}),
          },
        };
      }
    } catch {
      // Ignore storage restrictions
    }

    try {
      const res = await fetch('./static-manifest.json');
      if (res.ok) {
        const manifest = await res.json();
        this.clips = manifest.clips || [];
      }
    } catch {
      this.clips = [];
    }

    this.#reconcileQueue();
    this.#initSimulatorDecks();

    this.onMessage({
      type: 'bootstrap',
      state: structuredClone(this.state),
      clips: structuredClone(this.clips),
      devices: this.#enrichedDevices(),
      network: {
        boundPorts: [],
        lanUrls: [location.href.replace(/\/[^/]*$/, '/')],
        ffmpegAvailable: false,
        hardwareDetected: false,
        isStaticPreview: true,
      },
    });

    this.lastTickMs = performance.now();
    this.timer = setInterval(() => this.#tick(), 33);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Allows dropping/picking local .mp4 files directly inside the GitHub Pages browser preview.
   */
  addLocalBrowserFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    for (const file of fileList) {
      const blobUrl = URL.createObjectURL(file);
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      const bpmMatch = cleanName.match(/(\d{2,3}(?:\.\d+)?)\s*bpm/i);
      const barMatch = cleanName.match(/(\d{1,4})\s*bar/i);
      const bpm = bpmMatch ? Number(bpmMatch[1]) : 128;
      const bars = barMatch ? Number(barMatch[1]) : 16;
      const mode = /\bloop\b/i.test(cleanName) ? 'loop' : 'timeline';
      const durationSec = Number(((60 / bpm) * 4 * bars).toFixed(3));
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
        bpm,
        bars,
        durationSec,
        mode,
        key: '4A',
        offsetMs: 0,
        rekordboxId: null,
        djsDefault: mode === 'loop',
        optimized: true,
        accentColor: '#06b6d4',
        phrases: [{ bar: 1, label: cleanName, color: '#06b6d4' }],
        fxCues: [],
      };
      this.clips.push(clip);
      this.state.setQueue.push({
        cueId: `cue-${this.state.setQueue.length + 1}-${id.slice(-5)}`,
        clipId: id,
        behavior: mode === 'loop' ? 'loop' : 'auto',
        inBar: 1,
        outBar: bars,
      });
    }
    this.#persist();
    this.onMessage({
      type: 'clips',
      clips: structuredClone(this.clips),
      state: structuredClone(this.state),
    });
  }

  receiveClientMessage(msg) {
    if (!msg) return;
    if (msg.type === 'simCommand') {
      this.#handleSimCommand(msg.action || {});
    } else if (msg.type === 'statePatch') {
      this.#applyStatePatch(msg.patch || {});
    }
  }

  linkClipToTrack(clipId, rekordboxId) {
    const clip = this.clips.find((c) => c.id === clipId);
    if (!clip) return;
    clip.rekordboxId = Number(rekordboxId);
    this.state.rekordboxLinks[String(rekordboxId)] = clipId;
    this.#persist();
    this.onMessage({
      type: 'clips',
      clips: structuredClone(this.clips),
      state: structuredClone(this.state),
    });
  }

  #reconcileQueue() {
    const valid = new Set(this.clips.map((c) => c.id));
    this.state.setQueue = (this.state.setQueue || []).filter((q) => valid.has(q.clipId));
    if (this.state.setQueue.length === 0 && this.clips.length > 0) {
      this.state.setQueue = this.clips.map((clip, idx) => ({
        cueId: `cue-${idx + 1}-${clip.id.slice(0, 6)}`,
        clipId: clip.id,
        behavior: clip.mode === 'loop' ? 'loop' : 'auto',
        inBar: 1,
        outBar: clip.bars || null,
      }));
      this.state.activeCueIndex = 0;
    }
  }

  #initSimulatorDecks() {
    const timeline = this.clips.filter((c) => c.mode !== 'loop');
    const loops = this.clips.filter((c) => c.mode === 'loop');
    const c1 = timeline[0] || this.clips[0];
    const c2 = timeline[1] || this.clips[1] || c1;
    const c3 = loops[0] || this.clips[this.clips.length - 1] || c1;

    const mk = (id, name, kind, clip, playing, master) => ({
      deviceId: id,
      name,
      kind,
      ip: `192.168.1.10${id}`,
      source: 'simulator',
      trackId: clip?.rekordboxId || 1000 + id,
      trackBpm: clip?.bpm || 128,
      effectiveBpm: clip?.bpm || 128,
      sliderPitch: 0,
      effectivePitch: 0,
      playState: playing ? 'PLAYING' : 'CUED',
      isPlaying: playing,
      isMaster: master,
      isSync: true,
      isOnAir: master,
      beat: 1,
      bar: 1,
      beatInMeasure: 1,
      playheadMs: 0,
      durationMs: Math.max(4000, Math.round((clip?.durationSec || 15) * 1000)),
      loopActive: false,
      loopStartMs: 0,
      loopEndMs: 0,
    });

    this.devices.set(1, mk(1, 'CDJ-3000 #1', 'CDJ-3000', c1, true, true));
    this.devices.set(2, mk(2, 'CDJ-3000 #2', 'CDJ-3000', c2, false, false));
    this.devices.set(3, mk(3, 'DJS-1000', 'DJS-1000', c3, false, false));
  }

  #applyStatePatch(patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'corners' && Array.isArray(v) && v.length === 4) {
        const pName = patch.presetName || this.state.activePreset || 'Main Stage';
        this.state.activePreset = pName;
        this.state.venuePresets[pName] = { corners: structuredClone(v) };
      } else if (k === 'savePresetAs' && v) {
        const cur =
          this.state.venuePresets[this.state.activePreset]?.corners ||
          DEFAULT_STATIC_STATE.venuePresets['Main Stage'].corners;
        this.state.venuePresets[v] = { corners: structuredClone(cur) };
        this.state.activePreset = v;
      } else if (k === 'resetCorners' && v) {
        const pName = this.state.activePreset || 'Main Stage';
        this.state.venuePresets[pName] = {
          corners: structuredClone(DEFAULT_STATIC_STATE.venuePresets['Main Stage'].corners),
        };
      } else if (k in this.state) {
        this.state[k] = v;
      }
    }
    this.#persist();
  }

  #handleSimCommand(action) {
    const id = Number(action.deviceId || 1);
    const dev = this.devices.get(id);
    if (!dev) return;

    const setMaster = (targetId) => {
      for (const d of this.devices.values()) {
        d.isMaster = d.deviceId === targetId;
        d.isOnAir = d.isMaster;
      }
      const m = this.devices.get(targetId);
      if (m) {
        this.onMessage({ type: 'masterChanged', deviceId: targetId, device: { ...m } });
      }
    };

    const recalc = (d) => {
      const msPerBeat = 60000 / Math.max(20, d.trackBpm);
      const totalBeats = Math.floor(d.playheadMs / msPerBeat);
      d.beat = totalBeats + 1;
      d.bar = Math.floor(totalBeats / 4) + 1;
      d.beatInMeasure = (totalBeats % 4) + 1;
    };

    switch (action.type) {
      case 'togglePlay':
        dev.isPlaying = !dev.isPlaying;
        dev.playState = dev.isPlaying ? (dev.loopActive ? 'LOOPING' : 'PLAYING') : 'PAUSED';
        break;
      case 'cue':
        dev.isPlaying = false;
        dev.loopActive = false;
        dev.playState = 'CUED';
        dev.playheadMs = 0;
        recalc(dev);
        break;
      case 'setMaster':
        setMaster(id);
        break;
      case 'setPitch': {
        const p = Math.max(-16, Math.min(16, Number(action.pitch) || 0));
        dev.sliderPitch = Number(p.toFixed(2));
        dev.effectivePitch = dev.sliderPitch;
        dev.effectiveBpm = Number((dev.trackBpm * (1 + p / 100)).toFixed(2));
        break;
      }
      case 'hotCue': {
        const idx = Math.max(1, Math.min(8, Number(action.index) || 1));
        const bars = [1, 2, 3, 4, 5, 6, 7, 8];
        const msPerBar = (60000 / dev.trackBpm) * 4;
        dev.playheadMs = ((bars[idx - 1] - 1) * msPerBar) % Math.max(msPerBar, dev.durationMs);
        dev.loopActive = false;
        recalc(dev);
        break;
      }
      case 'toggle4BarLoop': {
        const msPerBar = (60000 / dev.trackBpm) * 4;
        if (dev.loopActive) {
          dev.loopActive = false;
          dev.playState = dev.isPlaying ? 'PLAYING' : 'PAUSED';
        } else {
          const start = Math.floor(dev.playheadMs / msPerBar) * msPerBar;
          dev.loopActive = true;
          dev.loopStartMs = start;
          dev.loopEndMs = start + msPerBar * 4;
          if (dev.isPlaying) dev.playState = 'LOOPING';
        }
        break;
      }
      case 'loadTrack':
        if (action.rekordboxId) dev.trackId = Number(action.rekordboxId);
        if (action.bpm) {
          dev.trackBpm = Number(action.bpm);
          dev.effectiveBpm = Number((dev.trackBpm * (1 + dev.effectivePitch / 100)).toFixed(2));
        }
        if (action.durationSec) dev.durationMs = Math.round(Number(action.durationSec) * 1000);
        dev.playheadMs = 0;
        recalc(dev);
        break;
      case 'phraseHandoff': {
        const curMaster = Array.from(this.devices.values()).find((d) => d.isMaster);
        const nextId = curMaster?.deviceId === 1 ? 2 : 1;
        const nextDeck = this.devices.get(nextId);
        if (nextDeck) {
          nextDeck.isPlaying = true;
          nextDeck.playState = 'PLAYING';
          setMaster(nextId);
        }
        break;
      }
      default:
        break;
    }

    this.onMessage({
      type: 'devices',
      devices: this.#enrichedDevices(),
      hardwareDetected: false,
    });
  }

  #enrichedDevices() {
    if (!this.state.simulatorEnabled) return [];
    return Array.from(this.devices.values()).map((d) => {
      let matched = null;
      if (d.kind === 'DJS-1000') {
        matched = this.clips.find((c) => c.djsDefault || c.mode === 'loop') || this.clips[0];
      } else if (d.trackId) {
        const linkedId = this.state.rekordboxLinks[String(d.trackId)];
        matched =
          this.clips.find((c) => c.id === linkedId) ||
          this.clips.find((c) => c.rekordboxId === d.trackId);
      }
      return {
        ...d,
        playheadMs: Math.round(d.playheadMs),
        matchedClipId: matched?.id || null,
        matchedClipTitle: matched?.title || null,
      };
    });
  }

  #tick() {
    const now = performance.now();
    const dt = now - this.lastTickMs;
    this.lastTickMs = now;
    if (!this.state.simulatorEnabled) return;

    for (const dev of this.devices.values()) {
      if (!dev.isPlaying) continue;
      const rate = 1 + dev.effectivePitch / 100;
      dev.playheadMs += dt * rate;
      if (dev.loopActive && dev.loopEndMs > dev.loopStartMs) {
        if (dev.playheadMs >= dev.loopEndMs) {
          dev.playheadMs =
            dev.loopStartMs + ((dev.playheadMs - dev.loopStartMs) % (dev.loopEndMs - dev.loopStartMs));
        }
      } else if (dev.durationMs > 0 && dev.playheadMs >= dev.durationMs) {
        dev.playheadMs = dev.playheadMs % dev.durationMs;
      }
      const msPerBeat = 60000 / Math.max(20, dev.trackBpm);
      const totalBeats = Math.floor(dev.playheadMs / msPerBeat);
      dev.beat = totalBeats + 1;
      dev.bar = Math.floor(totalBeats / 4) + 1;
      dev.beatInMeasure = (totalBeats % 4) + 1;
    }

    this.onMessage({
      type: 'devices',
      devices: this.#enrichedDevices(),
      hardwareDetected: false,
    });
  }

  #persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore quota errors
    }
  }
}
