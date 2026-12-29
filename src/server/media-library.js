import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm']);

function slugId(filePath) {
  return crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 12);
}

/**
 * Extracts optional inline tags from filenames such as:
 *   "Acid Grid [128bpm 8bar loop].mp4" or "01 - Cybernetic Echoes (126 BPM).mp4"
 */
export function parseFilenameHints(baseName) {
  let cleanTitle = baseName;
  let bpm = null;
  let bars = null;
  let mode = null;

  const bpmMatch = baseName.match(/(\d{2,3}(?:\.\d+)?)\s*bpm/i);
  if (bpmMatch) bpm = Number(bpmMatch[1]);

  const barMatch = baseName.match(/(\d{1,4})\s*bar/i);
  if (barMatch) bars = Number(barMatch[1]);

  if (/\bloop\b/i.test(baseName)) mode = 'loop';

  cleanTitle = cleanTitle
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\(\s*\d{2,3}(?:\.\d+)?\s*bpm[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: cleanTitle || baseName,
    bpm,
    bars,
    mode,
  };
}

/**
 * Normalizes sidecar JSON produced by the pre-production JSON animation maker.
 */
function normalizeSidecar(raw = {}, fallbackHints = {}) {
  const bpm = Number(raw.bpm ?? raw.baseBpm ?? raw.tempo ?? fallbackHints.bpm ?? 128) || 128;
  const bars = Number(raw.bars ?? raw.totalBars ?? fallbackHints.bars ?? 16) || 16;
  const durationFromBars = (60 / bpm) * 4 * bars;
  const durationSec = Number(raw.durationSec ?? raw.duration ?? durationFromBars) || durationFromBars;
  const mode = raw.mode === 'loop' || fallbackHints.mode === 'loop' ? 'loop' : 'timeline';

  const rawPhrases = Array.isArray(raw.phrases)
    ? raw.phrases
    : Array.isArray(raw.cues)
    ? raw.cues
    : Array.isArray(raw.markers)
    ? raw.markers
    : [];

  return {
    title: String(raw.title ?? raw.matchTitle ?? raw.trackTitle ?? fallbackHints.title ?? 'Untitled Visual'),
    matchTitle: String(raw.matchTitle ?? raw.trackTitle ?? raw.title ?? fallbackHints.title ?? ''),
    bpm,
    bars,
    durationSec: Number(durationSec.toFixed(3)),
    mode,
    key: String(raw.key ?? '4A'),
    offsetMs: Number(raw.offsetMs ?? 0) || 0,
    rekordboxId: raw.rekordboxId ? Number(raw.rekordboxId) : raw.trackId ? Number(raw.trackId) : null,
    djsDefault: Boolean(raw.djsDefault || mode === 'loop'),
    optimized: Boolean(raw.optimized),
    accentColor: raw.accentColor || (mode === 'loop' ? '#f59e0b' : '#06b6d4'),
    phrases: rawPhrases.map((p, idx) => ({
      bar: Number(p.bar ?? idx * 4 + 1) || 1,
      label: String(p.label ?? p.name ?? `Cue ${idx + 1}`),
      color: String(p.color ?? '#f97316'),
    })),
    fxCues: Array.isArray(raw.fxCues)
      ? raw.fxCues.map((fc) => ({
          startBar: Number(fc.startBar ?? fc.bar ?? 1) || 1,
          endBar: Number(fc.endBar ?? (Number(fc.startBar ?? fc.bar ?? 1) + Number(fc.bars ?? 2))) || 3,
          fx: String(fc.fx ?? 'NEON_EDGE'),
          intensity: Number(fc.intensity ?? 0.75),
          beatDiv: Number(fc.beatDiv ?? 0.5),
        }))
      : [],
  };
}

export class MediaLibrary {
  constructor(projectRoot) {
    this.projectRoot = projectRoot;
    this.clips = new Map(); // clipId -> clip object
    this.ffmpegAvailable = null;
  }

  async checkFfmpeg() {
    if (this.ffmpegAvailable !== null) return this.ffmpegAvailable;
    try {
      await execFileAsync('ffmpeg', ['-version']);
      this.ffmpegAvailable = true;
    } catch {
      this.ffmpegAvailable = false;
    }
    return this.ffmpegAvailable;
  }

  async scanDirectories(dirs = ['./media']) {
    await this.checkFfmpeg();
    const nextClips = new Map();

    for (const rawDir of dirs) {
      const resolvedDir = path.isAbsolute(rawDir)
        ? rawDir
        : path.resolve(this.projectRoot, rawDir);
      await this.#walkDir(resolvedDir, nextClips);
    }

    this.clips = nextClips;
    return this.listClips();
  }

  async #walkDir(dirPath, collector) {
    let entries;
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await this.#walkDir(fullPath, collector);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTENSIONS.has(ext)) continue;

      const baseName = path.basename(entry.name, ext);
      const sidecarPath = path.join(dirPath, `${baseName}.json`);
      const hints = parseFilenameHints(baseName);

      let sidecarRaw = {};
      let hasSidecar = false;
      try {
        const txt = await fsp.readFile(sidecarPath, 'utf8');
        sidecarRaw = JSON.parse(txt);
        hasSidecar = true;
      } catch {
        // Optional sidecar JSON not present
      }

      const stat = await fsp.stat(fullPath);
      const meta = normalizeSidecar(sidecarRaw, hints);
      const id = slugId(fullPath);

      collector.set(id, {
        id,
        fileName: entry.name,
        filePath: fullPath,
        sidecarPath,
        hasSidecar,
        sizeBytes: stat.size,
        streamUrl: `/api/media/stream/${id}`,
        ...meta,
      });
    }
  }

  listClips() {
    return Array.from(this.clips.values()).sort((a, b) =>
      a.fileName.localeCompare(b.fileName, undefined, { numeric: true })
    );
  }

  getClip(clipId) {
    return this.clips.get(clipId) || null;
  }

  /**
   * Resolves the best local MP4 for an incoming Pioneer CDJ-3000 or DJS-1000 status update.
   */
  matchForDevice(device, persistedLinks = {}) {
    const all = this.listClips();
    if (all.length === 0) return null;

    if (device.kind === 'DJS-1000') {
      return all.find((c) => c.djsDefault || c.mode === 'loop') || all[0];
    }

    const trackId = Number(device.trackId || 0);
    if (trackId > 0) {
      // 1. Explicit persisted link table
      const linkedId = persistedLinks[String(trackId)];
      if (linkedId && this.clips.has(linkedId)) {
        return this.clips.get(linkedId);
      }
      // 2. Sidecar JSON rekordboxId match
      const byRekordboxId = all.find((c) => c.rekordboxId === trackId);
      if (byRekordboxId) return byRekordboxId;
    }

    return null;
  }

  /**
   * Saves a Rekordbox trackId association directly into the clip's sidecar JSON
   * so future gigs recognize that CDJ track automatically.
   */
  async linkRekordboxTrack(clipId, rekordboxId, extraMeta = {}) {
    const clip = this.clips.get(clipId);
    if (!clip) throw new Error('Clip not found');

    clip.rekordboxId = Number(rekordboxId);
    if (extraMeta.offsetMs !== undefined) clip.offsetMs = Number(extraMeta.offsetMs);

    await this.#writeSidecar(clip);
    return clip;
  }

  async updateClipMetadata(clipId, patch = {}) {
    const clip = this.clips.get(clipId);
    if (!clip) throw new Error('Clip not found');

    if (patch.title !== undefined) clip.title = String(patch.title);
    if (patch.bpm !== undefined) clip.bpm = Math.max(20, Number(patch.bpm) || 128);
    if (patch.bars !== undefined) clip.bars = Math.max(1, Number(patch.bars) || 16);
    if (patch.mode !== undefined) clip.mode = patch.mode === 'loop' ? 'loop' : 'timeline';
    if (patch.offsetMs !== undefined) clip.offsetMs = Number(patch.offsetMs) || 0;
    if (patch.key !== undefined) clip.key = String(patch.key);

    await this.#writeSidecar(clip);
    return clip;
  }

  async #writeSidecar(clip) {
    let existing = {};
    try {
      existing = JSON.parse(await fsp.readFile(clip.sidecarPath, 'utf8'));
    } catch {
      existing = {};
    }
    const merged = {
      ...existing,
      title: clip.title,
      matchTitle: clip.matchTitle || clip.title,
      bpm: clip.bpm,
      bars: clip.bars,
      durationSec: clip.durationSec,
      mode: clip.mode,
      key: clip.key,
      offsetMs: clip.offsetMs,
      rekordboxId: clip.rekordboxId,
      djsDefault: clip.djsDefault,
      optimized: clip.optimized,
      accentColor: clip.accentColor,
      phrases: clip.phrases,
    };
    await fsp.writeFile(clip.sidecarPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    clip.hasSidecar = true;
  }

  /**
   * Re-encodes an MP4 with 15-frame (0.25s @ 60fps) keyframe intervals and strips audio
   * so Hot Cues, loops, and Master switches seek in <10ms on Mac mini M2 VideoToolbox.
   */
  async optimizeClipForLive(clipId) {
    const clip = this.clips.get(clipId);
    if (!clip) throw new Error('Clip not found');
    const hasFfmpeg = await this.checkFfmpeg();
    if (!hasFfmpeg) {
      throw new Error('FFmpeg is not installed. On macOS run: brew install ffmpeg');
    }

    const dir = path.dirname(clip.filePath);
    const ext = path.extname(clip.filePath);
    const base = path.basename(clip.filePath, ext);
    const tmpOut = path.join(dir, `.${base}.liveopt.mp4`);
    const finalOut = path.join(dir, `${base}.mp4`);

    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      clip.filePath,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '19',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '15',
      '-keyint_min',
      '15',
      '-sc_threshold',
      '0',
      '-an',
      '-movflags',
      '+faststart',
      tmpOut,
    ]);

    await fsp.rename(tmpOut, finalOut);
    if (finalOut !== clip.filePath && fs.existsSync(clip.filePath)) {
      await fsp.unlink(clip.filePath);
    }

    const stat = await fsp.stat(finalOut);
    clip.filePath = finalOut;
    clip.fileName = path.basename(finalOut);
    clip.sizeBytes = stat.size;
    clip.optimized = true;
    await this.#writeSidecar(clip);
    return clip;
  }
}
