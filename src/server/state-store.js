import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_CORNERS = [
  { x: 0.0, y: 0.0 },
  { x: 1.0, y: 0.0 },
  { x: 1.0, y: 1.0 },
  { x: 0.0, y: 1.0 },
];

const DEFAULT_STATE = {
  mode: 'prolink', // 'prolink' | 'standalone'
  simulatorEnabled: true,
  autoFollowMaster: true,
  transitionType: 'xfade-4', // 'cut' | 'xfade-1' | 'xfade-4' | 'xfade-8'
  blendMode: 'mix', // 'mix' | 'add' | 'luma'
  crossfader: 0.0, // 0.0 = Deck A, 1.0 = Deck B
  djsOverlayActive: false,
  djsOverlayOpacity: 0.85,
  projectorOffsetMs: 25,
  fallbackOnSignalLoss: true,
  standaloneAudio: false,
  quantizeGo: 'bar', // 'instant' | 'beat' | 'bar'
  showCalibrationGrid: false,
  mediaDirs: ['./media'],
  activePreset: 'Main Stage',
  venuePresets: {
    'Main Stage': {
      corners: structuredClone(DEFAULT_CORNERS),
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
  savedSetlists: {},
};

export class StateStore {
  constructor(projectRoot) {
    this.configPath = path.join(projectRoot, 'data', 'stage-config.json');
    this.state = structuredClone(DEFAULT_STATE);
    this.#saveTimer = null;
  }

  #saveTimer;

  async load() {
    try {
      const raw = await fsp.readFile(this.configPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        venuePresets: {
          ...structuredClone(DEFAULT_STATE.venuePresets),
          ...(parsed.venuePresets || {}),
        },
      };
    } catch {
      await this.saveImmediate();
    }
    return this.state;
  }

  /**
   * Ensures the Set Cue List is populated with discovered clips on first boot
   * and prunes missing clip IDs cleanly.
   */
  reconcileQueueWithClips(clips) {
    const validIds = new Set(clips.map((c) => c.id));
    this.state.setQueue = (this.state.setQueue || []).filter((item) =>
      validIds.has(item.clipId)
    );

    if (this.state.setQueue.length === 0 && clips.length > 0) {
      this.state.setQueue = clips.map((clip, idx) => ({
        cueId: `cue-${idx + 1}-${clip.id.slice(0, 6)}`,
        clipId: clip.id,
        behavior: clip.mode === 'loop' ? 'loop' : 'auto', // 'auto' | 'loop'
        inBar: 1,
        outBar: clip.bars || null,
      }));
      this.state.activeCueIndex = 0;
      this.scheduleSave();
    }

    if (this.state.activeCueIndex >= this.state.setQueue.length) {
      this.state.activeCueIndex = Math.max(0, this.state.setQueue.length - 1);
    }
  }

  update(patch = {}) {
    const allowedTopKeys = [
      'mode',
      'simulatorEnabled',
      'autoFollowMaster',
      'transitionType',
      'blendMode',
      'crossfader',
      'djsOverlayActive',
      'djsOverlayOpacity',
      'projectorOffsetMs',
      'fallbackOnSignalLoss',
      'standaloneAudio',
      'quantizeGo',
      'showCalibrationGrid',
      'mediaDirs',
      'activePreset',
      'setQueue',
      'activeCueIndex',
    ];

    for (const key of allowedTopKeys) {
      if (patch[key] !== undefined) {
        this.state[key] = patch[key];
      }
    }

    if (patch.corners && Array.isArray(patch.corners) && patch.corners.length === 4) {
      const presetName = patch.presetName || this.state.activePreset || 'Main Stage';
      this.state.activePreset = presetName;
      this.state.venuePresets[presetName] = {
        corners: patch.corners.map((pt) => ({
          x: Math.max(0, Math.min(1, Number(pt.x) || 0)),
          y: Math.max(0, Math.min(1, Number(pt.y) || 0)),
        })),
      };
    }

    if (patch.savePresetAs) {
      const name = String(patch.savePresetAs).trim();
      if (name) {
        const current =
          this.state.venuePresets[this.state.activePreset]?.corners ||
          structuredClone(DEFAULT_CORNERS);
        this.state.venuePresets[name] = { corners: structuredClone(current) };
        this.state.activePreset = name;
      }
    }

    if (patch.resetCorners) {
      const presetName = this.state.activePreset || 'Main Stage';
      this.state.venuePresets[presetName] = {
        corners: structuredClone(DEFAULT_CORNERS),
      };
    }

    if (patch.saveSetlistName) {
      const listName = String(patch.saveSetlistName).trim();
      if (listName) {
        this.state.savedSetlists[listName] = structuredClone(this.state.setQueue);
      }
    }

    if (patch.loadSetlistName && this.state.savedSetlists[patch.loadSetlistName]) {
      this.state.setQueue = structuredClone(
        this.state.savedSetlists[patch.loadSetlistName]
      );
      this.state.activeCueIndex = 0;
    }

    this.scheduleSave();
    return this.state;
  }

  setRekordboxLink(trackId, clipId) {
    this.state.rekordboxLinks[String(trackId)] = clipId;
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.saveImmediate().catch(() => {});
    }, 350);
  }

  async saveImmediate() {
    const dir = path.dirname(this.configPath);
    if (!fs.existsSync(dir)) {
      await fsp.mkdir(dir, { recursive: true });
    }
    await fsp.writeFile(
      this.configPath,
      `${JSON.stringify(this.state, null, 2)}\n`,
      'utf8'
    );
  }
}
