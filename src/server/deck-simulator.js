import { EventEmitter } from 'node:events';

/**
 * Built-in 2x CDJ-3000 + 1x DJS-1000 Booth Simulator.
 * Emits the exact same device snapshot format as ProlinkNetwork so you can
 * rehearse phrase transitions, Hot Cues, loops, and DJS-1000 overlays anywhere.
 */
export class DeckSimulator extends EventEmitter {
  constructor() {
    super();
    this.enabled = false;
    this.timer = null;
    this.lastTickMs = performance.now();

    this.devices = new Map([
      [
        1,
        this.#createDeck({
          deviceId: 1,
          name: 'CDJ-3000 #1',
          kind: 'CDJ-3000',
          trackId: 1001,
          trackBpm: 128,
          isPlaying: true,
          isMaster: true,
          playheadMs: 0,
          durationMs: 240000,
        }),
      ],
      [
        2,
        this.#createDeck({
          deviceId: 2,
          name: 'CDJ-3000 #2',
          kind: 'CDJ-3000',
          trackId: 1002,
          trackBpm: 128,
          isPlaying: false,
          isMaster: false,
          playheadMs: 0,
          durationMs: 240000,
        }),
      ],
      [
        3,
        this.#createDeck({
          deviceId: 3,
          name: 'DJS-1000',
          kind: 'DJS-1000',
          trackId: 3001,
          trackBpm: 128,
          isPlaying: false,
          isMaster: false,
          playheadMs: 0,
          durationMs: 15000, // 8-bar pattern @ 128 BPM
        }),
      ],
    ]);
  }

  #createDeck({
    deviceId,
    name,
    kind,
    trackId,
    trackBpm,
    isPlaying,
    isMaster,
    playheadMs,
    durationMs,
  }) {
    return {
      deviceId,
      name,
      kind,
      ip: `192.168.1.10${deviceId}`,
      source: 'simulator',
      trackId,
      trackBpm,
      effectiveBpm: trackBpm,
      sliderPitch: 0,
      effectivePitch: 0,
      playState: isPlaying ? 'PLAYING' : 'CUED',
      isPlaying,
      isMaster,
      isSync: true,
      isOnAir: isMaster,
      beat: 1,
      bar: 1,
      beatInMeasure: 1,
      playheadMs,
      durationMs,
      loopActive: false,
      loopStartMs: 0,
      loopEndMs: 0,
    };
  }

  setEnabled(flag) {
    const next = Boolean(flag);
    if (this.enabled === next) return;
    this.enabled = next;
    if (this.enabled) {
      this.lastTickMs = performance.now();
      this.timer = setInterval(() => this.#tick(), 33);
    } else if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.emit('update', this.getSnapshot());
  }

  seedTracksFromLibrary(clips) {
    if (!clips || clips.length === 0) return;
    const timelineClips = clips.filter((c) => c.mode !== 'loop');
    const loopClips = clips.filter((c) => c.mode === 'loop');
    const c1 = timelineClips[0] || clips[0];
    const c2 = timelineClips[1] || clips[1] || c1;
    const c3 = loopClips[0] || clips[clips.length - 1] || c1;

    const assign = (id, clip) => {
      const d = this.devices.get(id);
      if (!d || !clip) return;
      d.trackId = clip.rekordboxId || 1000 + id;
      d.trackBpm = clip.bpm || 128;
      d.effectiveBpm = Number((d.trackBpm * (1 + d.effectivePitch / 100)).toFixed(2));
      d.durationMs = Math.max(4000, Math.round((clip.durationSec || 30) * 1000));
    };
    assign(1, c1);
    assign(2, c2);
    assign(3, c3);
  }

  command(action) {
    const id = Number(action.deviceId || 1);
    const dev = this.devices.get(id);
    if (!dev) return;

    switch (action.type) {
      case 'togglePlay': {
        dev.isPlaying = !dev.isPlaying;
        dev.playState = dev.isPlaying ? (dev.loopActive ? 'LOOPING' : 'PLAYING') : 'PAUSED';
        // Auto-master handoff if current master stops while another deck is playing
        if (!dev.isPlaying && dev.isMaster) {
          const otherPlaying = Array.from(this.devices.values()).find(
            (d) => d.deviceId !== dev.deviceId && d.isPlaying
          );
          if (otherPlaying) {
            this.#setMaster(otherPlaying.deviceId);
          }
        }
        break;
      }
      case 'cue': {
        dev.isPlaying = false;
        dev.loopActive = false;
        dev.playState = 'CUED';
        dev.playheadMs = 0;
        this.#recalcBeatGrid(dev);
        break;
      }
      case 'setMaster': {
        this.#setMaster(id);
        break;
      }
      case 'setPitch': {
        const p = Math.max(-16, Math.min(16, Number(action.pitch) || 0));
        dev.sliderPitch = Number(p.toFixed(2));
        dev.effectivePitch = dev.sliderPitch;
        dev.effectiveBpm = Number((dev.trackBpm * (1 + p / 100)).toFixed(2));
        break;
      }
      case 'hotCue': {
        // Hot cues 1..8 jump cleanly to phrase boundaries (Bar 1, 5, 9, 17, 25, 33, 49, 65)
        const cueIndex = Math.max(1, Math.min(8, Number(action.index) || 1));
        const phraseBars = [1, 3, 5, 9, 13, 17, 25, 33];
        const targetBar = phraseBars[cueIndex - 1] || 1;
        const msPerBar = (60000 / dev.trackBpm) * 4;
        dev.playheadMs = ((targetBar - 1) * msPerBar) % Math.max(msPerBar, dev.durationMs);
        dev.loopActive = false;
        this.#recalcBeatGrid(dev);
        break;
      }
      case 'toggle4BarLoop': {
        const msPerBar = (60000 / dev.trackBpm) * 4;
        if (dev.loopActive) {
          dev.loopActive = false;
          dev.playState = dev.isPlaying ? 'PLAYING' : 'PAUSED';
        } else {
          const currentBarStart = Math.floor(dev.playheadMs / msPerBar) * msPerBar;
          dev.loopActive = true;
          dev.loopStartMs = currentBarStart;
          dev.loopEndMs = currentBarStart + msPerBar * 4;
          if (dev.isPlaying) dev.playState = 'LOOPING';
        }
        break;
      }
      case 'loadTrack': {
        if (action.rekordboxId) dev.trackId = Number(action.rekordboxId);
        if (action.bpm) {
          dev.trackBpm = Number(action.bpm);
          dev.effectiveBpm = Number((dev.trackBpm * (1 + dev.effectivePitch / 100)).toFixed(2));
        }
        if (action.durationSec) {
          dev.durationMs = Math.max(2000, Math.round(Number(action.durationSec) * 1000));
        }
        dev.playheadMs = 0;
        dev.loopActive = false;
        this.#recalcBeatGrid(dev);
        break;
      }
      case 'phraseHandoff': {
        // Simulates a DJ phrase handoff: starts incoming CDJ if paused and hands over Master
        const currentMaster = Array.from(this.devices.values()).find((d) => d.isMaster);
        const nextId = currentMaster?.deviceId === 1 ? 2 : 1;
        const nextDeck = this.devices.get(nextId);
        if (nextDeck) {
          if (!nextDeck.isPlaying) {
            nextDeck.isPlaying = true;
            nextDeck.playState = 'PLAYING';
          }
          this.#setMaster(nextId);
        }
        break;
      }
      default:
        break;
    }

    this.emit('update', this.getSnapshot());
  }

  #setMaster(targetId) {
    let newMaster = null;
    for (const d of this.devices.values()) {
      d.isMaster = d.deviceId === targetId;
      d.isOnAir = d.isMaster;
      if (d.isMaster) newMaster = d;
    }
    if (newMaster) {
      this.emit('masterChanged', { deviceId: newMaster.deviceId, device: { ...newMaster } });
    }
  }

  #recalcBeatGrid(dev) {
    const msPerBeat = 60000 / Math.max(20, dev.trackBpm);
    const totalBeatsZero = Math.floor(dev.playheadMs / msPerBeat);
    dev.beat = totalBeatsZero + 1;
    dev.bar = Math.floor(totalBeatsZero / 4) + 1;
    dev.beatInMeasure = (totalBeatsZero % 4) + 1;
  }

  #tick() {
    const now = performance.now();
    const dt = now - this.lastTickMs;
    this.lastTickMs = now;

    for (const dev of this.devices.values()) {
      if (!dev.isPlaying) continue;
      const prevBeat = dev.beat;
      const rate = 1 + dev.effectivePitch / 100;
      dev.playheadMs += dt * rate;

      if (dev.loopActive && dev.loopEndMs > dev.loopStartMs) {
        if (dev.playheadMs >= dev.loopEndMs) {
          dev.playheadMs = dev.loopStartMs + ((dev.playheadMs - dev.loopStartMs) % (dev.loopEndMs - dev.loopStartMs));
        }
      } else if (dev.durationMs > 0 && dev.playheadMs >= dev.durationMs) {
        dev.playheadMs = dev.playheadMs % dev.durationMs;
      }

      this.#recalcBeatGrid(dev);
      if (dev.beat !== prevBeat) {
        this.emit('beat', {
          deviceId: dev.deviceId,
          name: dev.name,
          bar: dev.bar,
          beatInMeasure: dev.beatInMeasure,
          effectiveBpm: dev.effectiveBpm,
          isMaster: dev.isMaster,
        });
      }
    }

    this.emit('update', this.getSnapshot());
  }

  getSnapshot() {
    if (!this.enabled) return [];
    return Array.from(this.devices.values()).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      kind: d.kind,
      ip: d.ip,
      source: 'simulator',
      trackId: d.trackId,
      trackBpm: d.trackBpm,
      effectiveBpm: d.effectiveBpm,
      sliderPitch: d.sliderPitch,
      effectivePitch: d.effectivePitch,
      playState: d.playState,
      isPlaying: d.isPlaying,
      isMaster: d.isMaster,
      isSync: d.isSync,
      isOnAir: d.isOnAir,
      beat: d.beat,
      bar: d.bar,
      beatInMeasure: d.beatInMeasure,
      playheadMs: Math.round(d.playheadMs),
      loopActive: d.loopActive,
    }));
  }
}
