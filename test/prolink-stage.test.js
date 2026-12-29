import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PROLINK_HEADER,
  calcPitch,
  makeAnnouncePacket,
  parseAnnouncePacket,
  parseBeatPacket,
  parseStatusPacket,
  StatusFlag,
} from '../src/server/prolink-udp.js';
import { parseFilenameHints } from '../src/server/media-library.js';
import { computeInverseHomographyMat3, FX_BITS } from '../src/public/js/webgl-mapper.js';
import { StageFxController } from '../src/public/js/fx-controller.js';
import { startStageServer } from '../src/server/index.js';

test('StageFxController ramps 4-Bar Auto-Build and auto-releases on Beat 17 drop', () => {
  globalThis.document = globalThis.document || { getElementById: () => null };
  const fx = new StageFxController();
  fx.currentBeatFloat = 0;
  fx.startAutoRiser(4); // 16 beats

  // Halfway through 4-bar riser (beat 8): active buildup mask + rising intensity
  const mid = fx.step({ beatFloat: 8 });
  assert.ok((mid.mask & FX_BITS.NEON_EDGE) !== 0);
  assert.ok(mid.intensity > 0.45 && mid.intensity < 0.8);

  // Final bar (beat 14): snare-roll Strobe chopper automatically joins at 1/16 rate
  const endBar = fx.step({ beatFloat: 14 });
  assert.ok((endBar.mask & FX_BITS.STROBE_ROLL) !== 0);
  assert.equal(endBar.beatDiv, 0.25);

  // Beat 17 (16 beats elapsed -> Drop!): auto-releases back to clean mask=0 with releaseFlash=1.0
  const drop = fx.step({ beatFloat: 16.05 });
  assert.equal(drop.mask, 0);
  assert.equal(fx.riser.active, false);
  assert.ok(drop.releaseFlash > 0.9);
});

test('StageFxController executes pre-production JSON sidecar fxCues hands-free', () => {
  globalThis.document = globalThis.document || { getElementById: () => null };
  const fx = new StageFxController();
  const mockClip = {
    fxCues: [{ startBar: 17, endBar: 21, fx: 'RGB_PRISM', intensity: 0.88, beatDiv: 0.5 }],
  };

  const before = fx.step({ beatFloat: 8, currentBar: 3, activeClip: mockClip });
  assert.equal(before.mask, 0);

  const during = fx.step({ beatFloat: 64, currentBar: 17, activeClip: mockClip });
  assert.equal(during.mask, FX_BITS.RGB_PRISM);
  assert.equal(during.intensity, 0.88);
  assert.equal(during.beatDiv, 0.5);
});

test('Pro DJ Link announce packet round-trips cleanly', () => {
  const pkt = makeAnnouncePacket({
    deviceId: 1,
    name: 'CDJ-3000',
    ip: '192.168.1.101',
    mac: 'aa:bb:cc:dd:ee:01',
  });
  const parsed = parseAnnouncePacket(pkt);
  assert.ok(parsed);
  assert.equal(parsed.name, 'CDJ-3000');
  assert.equal(parsed.deviceId, 1);
  assert.equal(parsed.ip, '192.168.1.101');
  assert.equal(parsed.mac, 'aa:bb:cc:dd:ee:01');
});

test('Pro DJ Link pitch & CDJ-3000 status packet decode Bar 33 : Beat 1 Master state', () => {
  assert.equal(calcPitch(Buffer.from([0x10, 0x00, 0x00])), 0);

  const pkt = Buffer.alloc(0xd0, 0);
  PROLINK_HEADER.copy(pkt, 0);
  Buffer.from('CDJ-3000', 'ascii').copy(pkt, 0x0b);
  pkt[0x21] = 2; // Deck #2
  pkt.writeUInt32BE(4821, 0x2c); // Rekordbox Track ID
  pkt[0x7b] = 0x03; // PLAYING
  pkt[0x89] = StatusFlag.MASTER | StatusFlag.PLAYING | StatusFlag.SYNC;

  // +4.0% pitch -> 0x100000 * 1.04 = 1090519 = 0x10a3d7
  pkt[0x8d] = 0x10;
  pkt[0x8e] = 0xa3;
  pkt[0x8f] = 0xd7;
  pkt[0x99] = 0x10;
  pkt[0x9a] = 0xa3;
  pkt[0x9b] = 0xd7;

  pkt.writeUInt16BE(12800, 0x92); // 128.00 BPM
  pkt.writeUInt32BE(129, 0xa0); // Beat 129 -> Bar 33, Beat 1
  pkt[0xa6] = 1;

  const status = parseStatusPacket(pkt);
  assert.ok(status);
  assert.equal(status.name, 'CDJ-3000');
  assert.equal(status.deviceId, 2);
  assert.equal(status.trackId, 4821);
  assert.equal(status.isMaster, true);
  assert.equal(status.isPlaying, true);
  assert.equal(status.trackBpm, 128);
  assert.equal(status.bar, 33);
  assert.equal(status.beatInMeasure, 1);
  assert.ok(Math.abs(status.effectivePitch - 4.0) < 0.02);
  assert.ok(Math.abs(status.effectiveBpm - 133.12) < 0.05);
});

test('Pro DJ Link port 50001 beat packet decodes DJS-1000 timing', () => {
  const pkt = Buffer.alloc(0x60, 0);
  PROLINK_HEADER.copy(pkt, 0);
  pkt[0x0a] = 0x28;
  Buffer.from('DJS-1000', 'ascii').copy(pkt, 0x0b);
  pkt[0x21] = 3;
  pkt[0x54] = 0x10;
  pkt[0x55] = 0x00;
  pkt[0x56] = 0x00;
  pkt.writeUInt16BE(12650, 0x5a);
  pkt[0x5c] = 4;

  const beat = parseBeatPacket(pkt);
  assert.ok(beat);
  assert.equal(beat.name, 'DJS-1000');
  assert.equal(beat.deviceId, 3);
  assert.equal(beat.trackBpm, 126.5);
  assert.equal(beat.beatInMeasure, 4);
});

test('3x3 Projective Homography maps warped 4-corner quad back to exact unit UV corners', () => {
  const corners = [
    { x: 0.08, y: 0.12 },
    { x: 0.89, y: 0.19 },
    { x: 0.94, y: 0.86 },
    { x: 0.04, y: 0.91 },
  ];
  const invH = computeInverseHomographyMat3(corners);

  const expectedUvs = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];

  corners.forEach((pt, idx) => {
    // Column-major mat3 * vec3(pt.x, pt.y, 1.0)
    const qx = invH[0] * pt.x + invH[3] * pt.y + invH[6];
    const qy = invH[1] * pt.x + invH[4] * pt.y + invH[7];
    const qz = invH[2] * pt.x + invH[5] * pt.y + invH[8];
    const u = qx / qz;
    const v = qy / qz;
    assert.ok(Math.abs(u - expectedUvs[idx][0]) < 1e-5, `Corner ${idx} u=${u}`);
    assert.ok(Math.abs(v - expectedUvs[idx][1]) < 1e-5, `Corner ${idx} v=${v}`);
  });
});

test('Filename parser extracts BPM, Bar count, and Loop mode hints', () => {
  const hints = parseFilenameHints('04 - DJS-1000 Strobe Matrix [128bpm 4bar loop]');
  assert.equal(hints.bpm, 128);
  assert.equal(hints.bars, 4);
  assert.equal(hints.mode, 'loop');
  assert.equal(hints.title, '04 - DJS-1000 Strobe Matrix');
});

test('HTTP Range streaming & bootstrap API serve stage clips cleanly', async () => {
  const instance = await startStageServer({ port: 0, host: '127.0.0.1' });
  try {
    const addr = instance.server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    const bootRes = await fetch(`${base}/api/bootstrap`);
    assert.equal(bootRes.status, 200);
    const boot = await bootRes.json();
    assert.ok(boot.clips.length >= 4);
    assert.equal(boot.state.setQueue.length, boot.clips.length);

    // Test HTTP 206 Partial Content byte-range video streaming
    const streamUrl = `${base}${boot.clips[0].streamUrl}`;
    const rangeRes = await fetch(streamUrl, {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(rangeRes.status, 206);
    const buf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(buf.length, 1024);
  } finally {
    await instance.stop();
  }
});
