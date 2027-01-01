import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MediaLibrary } from '../src/server/media-library.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_SRC = path.join(PROJECT_ROOT, 'src', 'public');
const MEDIA_SAMPLES_SRC = path.join(PROJECT_ROOT, 'media', 'samples');
const DOCS_OUT = path.join(PROJECT_ROOT, 'docs');

async function copyDir(src, dest) {
  await fsp.mkdir(dest, { recursive: true });
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(s, d);
    } else {
      await fsp.copyFile(s, d);
    }
  }
}

async function buildPages() {
  await fsp.rm(DOCS_OUT, { recursive: true, force: true });
  await copyDir(PUBLIC_SRC, DOCS_OUT);
  await copyDir(MEDIA_SAMPLES_SRC, path.join(DOCS_OUT, 'media', 'samples'));

  // Prevent Jekyll from ignoring files or altering paths on GitHub Pages
  await fsp.writeFile(path.join(DOCS_OUT, '.nojekyll'), '', 'utf8');

  // Generate relative static-manifest.json from actual sample MP4 + sidecar JSON files
  const lib = new MediaLibrary(PROJECT_ROOT);
  const rawClips = await lib.scanDirectories(['./media/samples']);
  const staticClips = rawClips.map((clip) => ({
    id: clip.id,
    fileName: clip.fileName,
    hasSidecar: clip.hasSidecar,
    sizeBytes: clip.sizeBytes,
    streamUrl: `./media/samples/${encodeURIComponent(clip.fileName)}`,
    title: clip.title,
    matchTitle: clip.matchTitle,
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
    fxCues: clip.fxCues || [],
  }));

  await fsp.writeFile(
    path.join(DOCS_OUT, 'static-manifest.json'),
    `${JSON.stringify({ version: '1.2.0', clips: staticClips }, null, 2)}\n`,
    'utf8'
  );

  console.log(`Built GitHub Pages bundle in ${DOCS_OUT} (${staticClips.length} stage MP4 clips).`);
}

buildPages().catch((err) => {
  console.error('Failed to build GitHub Pages bundle:', err);
  process.exit(1);
});
