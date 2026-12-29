/**
 * Phase-Locked Loop (PLL) Video Deck Controller.
 * Avoids frame-dropping continuous seeks by snapping only on large jumps (>115ms:
 * Hot Cues, loops, track load) and micro-slewing playbackRate within +-6% for tight <6ms lock.
 */
export class VideoDeckController {
  constructor(id, videoEl) {
    this.id = id; // 'A' | 'B' | 'DJS'
    this.video = videoEl;
    this.clip = null;
    this.driftMs = 0;

    // Standalone internal state
    this.standalonePlaying = id === 'A';
    this.standalonePitch = 0; // percentage -8..+8
    this.standaloneLoopActive = false;
    this.standaloneLoopStartSec = 0;
    this.standaloneLoopEndSec = 0;
    this.lastSeekPerfMs = 0;
  }

  loadClip(clip, { autoPlay = false, startAtBar = 1 } = {}) {
    if (!clip) return;
    const isSameClip = this.clip && this.clip.id === clip.id;
    this.clip = clip;

    if (!isSameClip) {
      this.video.src = clip.blobUrl || clip.streamUrl;
      this.video.loop = clip.mode === 'loop';
      this.video.load();
    }

    const barSec = (60 / Math.max(20, clip.bpm || 128)) * 4;
    const startSec = Math.max(0, (Math.max(1, startAtBar) - 1) * barSec);

    const applyStart = () => {
      try {
        this.video.currentTime = startSec % Math.max(0.5, this.video.duration || clip.durationSec || 10);
      } catch {
        // Ignore before metadata ready
      }
      if (autoPlay) {
        this.standalonePlaying = true;
        this.video.play().catch(() => {});
      }
    };

    if (this.video.readyState >= 1) {
      applyStart();
    } else {
      this.video.addEventListener('loadedmetadata', applyStart, { once: true });
    }
  }

  /**
   * Locks this deck's HTML5 VideoToolbox decoder to a live Pioneer CDJ-3000 / DJS-1000 telemetry state.
   */
  syncToDevice(device, projectorOffsetMs = 25) {
    if (!this.clip || !device) return;
    this.video.muted = true; // Audio always muted in Pro DJ Link Sync Mode

    const durationMs = Math.max(
      500,
      ((this.video.duration && Number.isFinite(this.video.duration))
        ? this.video.duration
        : this.clip.durationSec || 15) * 1000
    );

    const clipBpm = this.clip.bpm || device.trackBpm || 128;
    const liveEffectiveBpm = device.effectiveBpm || device.trackBpm || clipBpm;

    let targetMs;
    if (this.clip.mode === 'loop' || device.kind === 'DJS-1000') {
      // Bar & Beat phase lock for looping animations and DJS-1000 patterns
      const barsInLoop = Math.max(1, this.clip.bars || 4);
      const beatsInLoop = barsInLoop * 4;
      const msPerLiveBeat = 60000 / Math.max(20, device.trackBpm || clipBpm);
      const beatFloat = (device.playheadMs + projectorOffsetMs + (this.clip.offsetMs || 0)) / msPerLiveBeat;
      const wrappedBeatPhase = ((beatFloat % beatsInLoop) + beatsInLoop) % beatsInLoop;
      targetMs = (wrappedBeatPhase / beatsInLoop) * durationMs;
    } else {
      // 1:1 Timeline lock with CDJ-3000 playhead milliseconds
      const rawMs = device.playheadMs + projectorOffsetMs + (this.clip.offsetMs || 0);
      targetMs = ((rawMs % durationMs) + durationMs) % durationMs;
    }

    const currentMs = (this.video.currentTime || 0) * 1000;
    let errMs = targetMs - currentMs;
    // Shortest wrap-around distance across loop boundary
    if (errMs > durationMs / 2) errMs -= durationMs;
    if (errMs < -durationMs / 2) errMs += durationMs;
    this.driftMs = Math.round(errMs);

    if (!device.isPlaying) {
      if (!this.video.paused) this.video.pause();
      if (Math.abs(errMs) > 25 && this.video.readyState >= 2) {
        this.video.currentTime = targetMs / 1000;
      }
      return;
    }

    if (this.video.paused && this.video.readyState >= 2) {
      this.video.play().catch(() => {});
    }

    const baseRate =
      this.clip.mode === 'loop' || device.kind === 'DJS-1000'
        ? liveEffectiveBpm / clipBpm
        : 1 + (device.effectivePitch || 0) / 100;

    const now = performance.now();
    if (Math.abs(errMs) > 115 && now - this.lastSeekPerfMs > 140 && this.video.readyState >= 2) {
      // Instant jump for Hot Cues, Needle Drops, or Master Switches
      this.video.currentTime = Math.max(0, Math.min((durationMs - 16) / 1000, targetMs / 1000));
      this.video.playbackRate = Math.max(0.25, Math.min(3.0, baseRate));
      this.lastSeekPerfMs = now;
    } else if (Math.abs(errMs) > 7) {
      // Smooth PLL micro-rate convergence (zero dropped frames)
      const correction = Math.max(-0.065, Math.min(0.065, errMs * 0.0014));
      this.video.playbackRate = Math.max(0.25, Math.min(3.0, baseRate * (1 + correction)));
    } else {
      this.video.playbackRate = Math.max(0.25, Math.min(3.0, baseRate));
    }
  }

  /**
   * Updates Standalone transport (loop boundaries, audio toggle, pitch, & auto-advance detection).
   * Returns true if a non-looping clip reached its Out-Bar / end for Set Queue Auto-Advance.
   */
  tickStandalone({ allowAudio = false } = {}) {
    if (!this.clip) return false;
    this.video.muted = !allowAudio;
    this.driftMs = 0;

    const rate = Math.max(0.5, Math.min(2.0, 1 + this.standalonePitch / 100));
    if (Math.abs(this.video.playbackRate - rate) > 0.002) {
      this.video.playbackRate = rate;
    }

    if (this.standalonePlaying && this.video.paused && this.video.readyState >= 2) {
      this.video.play().catch(() => {});
    } else if (!this.standalonePlaying && !this.video.paused) {
      this.video.pause();
    }

    if (
      this.standaloneLoopActive &&
      this.standaloneLoopEndSec > this.standaloneLoopStartSec &&
      this.video.currentTime >= this.standaloneLoopEndSec
    ) {
      this.video.currentTime = this.standaloneLoopStartSec;
      return false;
    }

    const dur = this.video.duration || this.clip.durationSec || 0;
    if (this.standalonePlaying && !this.video.loop && dur > 0.5 && this.video.currentTime >= dur - 0.08) {
      return true;
    }
    return false;
  }

  getMetrics() {
    const bpm = this.clip?.bpm || 128;
    const effectiveBpm = bpm * (1 + this.standalonePitch / 100);
    const curSec = this.video.currentTime || 0;
    const durSec =
      (this.video.duration && Number.isFinite(this.video.duration)
        ? this.video.duration
        : this.clip?.durationSec) || 15;
    const secPerBeat = 60 / Math.max(20, bpm);
    const beatIndex = Math.floor(curSec / secPerBeat);
    const bar = Math.floor(beatIndex / 4) + 1;
    const beatInMeasure = (beatIndex % 4) + 1;

    return {
      currentTimeSec: curSec,
      durationSec: durSec,
      remainSec: Math.max(0, durSec - curSec),
      bar,
      beatInMeasure,
      bpm,
      effectiveBpm,
      pitch: this.standalonePitch,
      isPlaying: !this.video.paused,
      loopActive: this.standaloneLoopActive,
      driftMs: this.driftMs,
    };
  }
}

/**
 * Smooth beat-timed crossfader animator for hands-off Master transitions & PLAY NOW triggers.
 */
export class CrossfadeAnimator {
  constructor() {
    this.active = false;
    this.from = 0;
    this.to = 0;
    this.startMs = 0;
    this.durationMs = 0;
  }

  trigger(currentVal, targetVal, transitionType = 'xfade-4', bpm = 128) {
    if (transitionType === 'cut' || Math.abs(targetVal - currentVal) < 0.01) {
      this.active = false;
      return targetVal;
    }
    const beats =
      transitionType === 'xfade-1' ? 1 : transitionType === 'xfade-8' ? 8 : 4;
    const msPerBeat = 60000 / Math.max(40, bpm || 128);
    this.from = currentVal;
    this.to = targetVal;
    this.startMs = performance.now();
    this.durationMs = Math.max(80, beats * msPerBeat);
    this.active = true;
    return currentVal;
  }

  step(currentVal) {
    if (!this.active) return currentVal;
    const t = Math.min(1, (performance.now() - this.startMs) / this.durationMs);
    // Smoothstep S-curve for natural optical video dissolve
    const eased = t * t * (3 - 2 * t);
    const val = this.from + (this.to - this.from) * eased;
    if (t >= 1) {
      this.active = false;
      return this.to;
    }
    return val;
  }
}
