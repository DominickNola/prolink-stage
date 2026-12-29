import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_DIR = path.resolve(__dirname, '../media/samples');

/**
 * Generates 4 authentic 60fps, short-GOP (15-frame keyframe), audio-free 128 BPM MP4 visuals
 * paired with pre-production JSON sidecars so Prolink Stage runs live out of the box.
 */
const SAMPLES = [
  {
    baseName: '01 - Cybernetic Echoes (VJ Cut)',
    title: 'Cybernetic Echoes (VJ Cut)',
    rekordboxId: 1001,
    bpm: 128,
    bars: 8,
    mode: 'timeline',
    key: '4A',
    accentColor: '#f97316',
    phrases: [
      { bar: 1, label: 'Intro Pulse', color: '#f97316' },
      { bar: 3, label: 'Build Grid', color: '#f59e0b' },
      { bar: 5, label: 'Main Drop', color: '#ef4444' },
      { bar: 7, label: 'Outro Cut', color: '#06b6d4' },
    ],
    // Warm amber/orange symmetric tunnel diamond rings pulsing on 128 BPM beats (2.1333 Hz)
    lavfi:
      "geq=r='clip(255*pow(0.5+0.5*sin((abs(X-W/2)+abs(Y-H/2))*0.035 - T*13.404),4) * (0.55+0.45*cos(6.28318*T*2.1333)),0,255)':g='clip(155*pow(0.5+0.5*sin((abs(X-W/2)+abs(Y-H/2))*0.035 - T*13.404),5) * (0.5+0.5*cos(6.28318*T*2.1333)),0,255)':b='clip(90*pow(0.5+0.5*cos((X-W/2)*(Y-H/2)*0.00025 + T*6.702),6),0,255)'",
  },
  {
    baseName: '02 - Hyperdrive Wireframe Sequence',
    title: 'Hyperdrive Wireframe Sequence',
    rekordboxId: 1002,
    bpm: 128,
    bars: 8,
    mode: 'timeline',
    key: '7B',
    accentColor: '#06b6d4',
    phrases: [
      { bar: 1, label: 'Vector Lock', color: '#06b6d4' },
      { bar: 5, label: 'Warp Tunnel', color: '#22d3ee' },
    ],
    // Crisp cyan perspective corridor grid synced to 128 BPM
    lavfi:
      "geq=r='clip(25*pow(0.5+0.5*cos(hypot(X-W/2,Y-H/2)*0.045 - T*13.404),6),0,255)':g='clip(220*(pow(0.5+0.5*cos(hypot(X-W/2,Y-H/2)*0.045 - T*13.404),8) + 0.45*pow(0.5+0.5*cos(atan2(Y-H/2,X-W/2)*12),10)),0,255)':b='clip(255*(pow(0.5+0.5*cos(hypot(X-W/2,Y-H/2)*0.045 - T*13.404),6) + 0.55*pow(0.5+0.5*cos(atan2(Y-H/2,X-W/2)*12),10)),0,255)'",
  },
  {
    baseName: '03 - Liquid Luma Distortion',
    title: 'Liquid Luma Distortion',
    rekordboxId: 1003,
    bpm: 128,
    bars: 8,
    mode: 'timeline',
    key: '2B',
    accentColor: '#10b981',
    phrases: [
      { bar: 1, label: 'Wave Phase', color: '#10b981' },
      { bar: 5, label: 'Peak Modulation', color: '#f97316' },
    ],
    // Emerald & cyan interference plasma waves
    lavfi:
      "geq=r='clip(90*pow(0.5+0.5*sin(X*0.018 + sin(Y*0.02+T*4.266)*2.5 - T*6.702),4),0,255)':g='clip(245*pow(0.5+0.5*sin(X*0.015 + cos(Y*0.018-T*4.266)*3.0 + T*6.702),3),0,255)':b='clip(200*pow(0.5+0.5*cos(Y*0.022 + sin(X*0.015+T*4.266)*2.5 - T*6.702),3),0,255)'",
  },
  {
    baseName: '04 - DJS-1000 Strobe Matrix [128bpm 4bar loop]',
    title: 'DJS-1000 Strobe Matrix',
    rekordboxId: 3001,
    bpm: 128,
    bars: 4,
    mode: 'loop',
    djsDefault: true,
    key: '4A',
    accentColor: '#eab308',
    phrases: [{ bar: 1, label: '4-Bar Pattern Loop', color: '#eab308' }],
    // High-contrast luma/additive architectural strobe bars for DJS-1000 overlay or solo Master
    lavfi:
      "geq=r='clip(255*pow(0.5+0.5*cos(X*0.04 + T*13.404),12)*(0.4+0.6*pow(0.5+0.5*cos(6.28318*T*2.1333),2)),0,255)':g='clip(200*pow(0.5+0.5*cos(Y*0.04 - T*13.404),12)*(0.4+0.6*pow(0.5+0.5*cos(6.28318*T*2.1333),2)),0,255)':b='clip(60*pow(0.5+0.5*cos((X+Y)*0.03),10),0,255)'",
  },
];

async function generateSamples() {
  await fs.mkdir(MEDIA_DIR, { recursive: true });

  for (const sample of SAMPLES) {
    const durationSec = Number(((60 / sample.bpm) * 4 * sample.bars).toFixed(3));
    const mp4Path = path.join(MEDIA_DIR, `${sample.baseName}.mp4`);
    const jsonPath = path.join(MEDIA_DIR, `${sample.baseName}.json`);

    console.log(`Rendering ${sample.baseName}.mp4 (${durationSec}s @ 60fps, GOP=15)...`);
    // Render fast at 640x360 internally and upscale cleanly to 960x540 60fps short-GOP H.264
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black:s=320x180:r=60:d=${durationSec},${sample.lavfi},scale=640:360:flags=bicubic`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '31',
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
      mp4Path,
    ]);

    const sidecar = {
      title: sample.title,
      matchTitle: sample.title,
      bpm: sample.bpm,
      bars: sample.bars,
      durationSec,
      mode: sample.mode,
      djsDefault: Boolean(sample.djsDefault),
      key: sample.key,
      offsetMs: 0,
      rekordboxId: sample.rekordboxId,
      optimized: true,
      accentColor: sample.accentColor,
      phrases: sample.phrases,
    };

    await fs.writeFile(jsonPath, `${JSON.stringify(sidecar, null, 2)}\n`, 'utf8');
  }

  console.log(`Generated ${SAMPLES.length} stage-ready sample MP4s + JSON sidecars in ${MEDIA_DIR}`);
}

generateSamples().catch((err) => {
  console.error('Failed to generate sample MP4 clips:', err);
  process.exit(1);
});
