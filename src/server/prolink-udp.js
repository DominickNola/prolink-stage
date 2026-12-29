import dgram from 'node:dgram';
import os from 'node:os';
import { EventEmitter } from 'node:events';

export const ANNOUNCE_PORT = 50000;
export const BEAT_PORT = 50001;
export const STATUS_PORT = 50002;
export const ANNOUNCE_INTERVAL_MS = 1500;
export const DEVICE_TIMEOUT_MS = 6000;

export const PROLINK_HEADER = Buffer.from([
  0x51, 0x73, 0x70, 0x74, 0x31,
  0x57, 0x6d, 0x4a, 0x4f, 0x4c, // "Qspt1WmJOL"
]);

export const PlayState = Object.freeze({
  0x00: 'EMPTY',
  0x02: 'LOADING',
  0x03: 'PLAYING',
  0x04: 'LOOPING',
  0x05: 'PAUSED',
  0x06: 'CUED',
  0x07: 'CUING',
  0x08: 'PLATTER_HELD',
  0x09: 'SEARCHING',
  0x0e: 'SPUN_DOWN',
  0x11: 'ENDED',
});

export const StatusFlag = Object.freeze({
  ON_AIR: 1 << 3,
  SYNC: 1 << 4,
  MASTER: 1 << 5,
  PLAYING: 1 << 6,
});

const MAX_UINT32 = 0xffffffff;
const MAX_UINT16 = 0xffff;
const MAX_UINT9 = 0x01ff;
const PITCH_ZERO = 0x100000;

/**
 * Converts a 3-byte Pioneer uint24 pitch value into percentage (-100% .. +100%).
 */
export function calcPitch(buf3) {
  const val = ((buf3[0] << 16) | (buf3[1] << 8) | buf3[2]) >>> 0;
  return Number((((val - PITCH_ZERO) / PITCH_ZERO) * 100).toFixed(3));
}

function readAsciiClean(buf, start, len) {
  return buf
    .subarray(start, start + len)
    .toString('ascii')
    .replace(/\0.*$/g, '')
    .trim();
}

/**
 * Parses a port 50000 device announce packet (54 bytes, subtype 0x06).
 */
export function parseAnnouncePacket(packet) {
  if (packet.length < 0x36 || !packet.subarray(0, 10).equals(PROLINK_HEADER)) {
    return null;
  }
  if (packet[0x0a] !== 0x06) {
    return null;
  }
  const ipBytes = packet.subarray(0x2c, 0x30);
  const macBytes = Array.from(packet.subarray(0x26, 0x2c), (b) =>
    b.toString(16).padStart(2, '0')
  );
  return {
    name: readAsciiClean(packet, 0x0c, 20),
    deviceId: packet[0x24],
    deviceType: packet[0x34], // 0x01 = CDJ/DJS, 0x02 = DJM, 0x04 = Rekordbox
    mac: macBytes.join(':'),
    ip: `${ipBytes[0]}.${ipBytes[1]}.${ipBytes[2]}.${ipBytes[3]}`,
  };
}

/**
 * Parses a port 50001 beat timing packet (96 bytes, subtype 0x28).
 */
export function parseBeatPacket(packet) {
  if (packet.length < 0x60 || !packet.subarray(0, 10).equals(PROLINK_HEADER)) {
    return null;
  }
  if (packet[0x0a] !== 0x28) {
    return null;
  }
  const rawBpm = packet.readUInt16BE(0x5a);
  const trackBpm = rawBpm === MAX_UINT16 || rawBpm === 0 ? null : rawBpm / 100;
  const pitch = calcPitch(packet.subarray(0x54, 0x57));
  return {
    name: readAsciiClean(packet, 0x0b, 20),
    deviceId: packet[0x21],
    nextBeatMs: packet.readUInt32BE(0x24),
    secondBeatMs: packet.readUInt32BE(0x28),
    nextBarMs: packet.readUInt32BE(0x2c),
    pitch,
    trackBpm,
    effectiveBpm: trackBpm ? Number((trackBpm * (1 + pitch / 100)).toFixed(2)) : null,
    beatInMeasure: packet[0x5c], // 1..4
  };
}

/**
 * Parses a port 50002 CDJ / DJS status packet (>= 0xcc bytes).
 */
export function parseStatusPacket(packet) {
  if (packet.length < 0xc8 || !packet.subarray(0, 10).equals(PROLINK_HEADER)) {
    return null;
  }
  const rawBpm = packet.readUInt16BE(0x92);
  const trackBpm = rawBpm === MAX_UINT16 || rawBpm === 0 ? null : rawBpm / 100;

  const rawBeat = packet.readUInt32BE(0xa0);
  const beat = rawBeat === MAX_UINT32 ? null : rawBeat;

  const rawBeatsUntilCue = packet.readUInt16BE(0xa4);
  const beatsUntilCue = rawBeatsUntilCue === MAX_UINT9 ? null : rawBeatsUntilCue;

  const playStateCode = packet[0x7b];
  const flags = packet[0x89];
  const sliderPitch = calcPitch(packet.subarray(0x8d, 0x90));
  const effectivePitch = calcPitch(packet.subarray(0x99, 0x9c));

  const isPlayingFlag =
    (flags & StatusFlag.PLAYING) !== 0 ||
    playStateCode === 0x03 ||
    playStateCode === 0x04 ||
    playStateCode === 0x07;

  return {
    name: readAsciiClean(packet, 0x0b, 20),
    deviceId: packet[0x21],
    trackDeviceId: packet[0x28],
    trackSlot: packet[0x29],
    trackType: packet[0x2a],
    trackId: packet.readUInt32BE(0x2c),
    playStateCode,
    playState: PlayState[playStateCode] || 'UNKNOWN',
    isPlaying: isPlayingFlag,
    isOnAir: (flags & StatusFlag.ON_AIR) !== 0,
    isSync: (flags & StatusFlag.SYNC) !== 0,
    isMaster: (flags & StatusFlag.MASTER) !== 0,
    isEmergencyMode: Boolean(packet[0xba]),
    trackBpm,
    sliderPitch,
    effectivePitch,
    effectiveBpm: trackBpm ? Number((trackBpm * (1 + effectivePitch / 100)).toFixed(2)) : null,
    beat,
    bar: beat && beat > 0 ? Math.floor((beat - 1) / 4) + 1 : 1,
    beatInMeasure: packet[0xa6] || 1,
    beatsUntilCue,
    packetNum: packet.length >= 0xcc ? packet.readUInt32BE(0xc8) : 0,
  };
}

/**
 * Builds a 54-byte Virtual CDJ keepalive announce packet so CDJ-3000s and DJS-1000
 * stream full status packets directly to this host over the router.
 */
export function makeAnnouncePacket({ deviceId = 5, name = 'PROLINK-STAGE', ip = '0.0.0.0', mac = '00:00:00:00:00:00' }) {
  const buf = Buffer.alloc(0x36, 0);
  PROLINK_HEADER.copy(buf, 0x00);
  buf[0x0a] = 0x06;
  buf[0x0b] = 0x00;
  Buffer.from(name.slice(0, 20), 'ascii').copy(buf, 0x0c);
  buf[0x20] = 0x01;
  buf[0x21] = 0x02;
  buf.writeUInt16BE(0x36, 0x22);
  buf[0x24] = deviceId;
  buf[0x25] = 0x01; // CDJ peer type

  const macParts = mac.split(':').map((hex) => parseInt(hex, 16) || 0);
  for (let i = 0; i < 6; i++) buf[0x26 + i] = macParts[i] || 0;

  const ipParts = ip.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 4; i++) buf[0x2c + i] = ipParts[i] || 0;

  buf[0x30] = 0x01;
  buf[0x34] = 0x01;
  return buf;
}

function getActiveLanInterfaces() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [ifaceName, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const ipNums = addr.address.split('.').map(Number);
        const maskNums = addr.netmask.split('.').map(Number);
        const bcast = ipNums.map((octet, idx) => (octet | (~maskNums[idx] & 0xff))).join('.');
        list.push({
          ifaceName,
          ip: addr.address,
          mac: addr.mac || '02:00:00:00:00:05',
          broadcast: bcast,
        });
      }
    }
  }
  return list;
}

/**
 * Live Pro DJ Link UDP listener & Virtual CDJ announcer.
 */
export class ProlinkNetwork extends EventEmitter {
  constructor() {
    super();
    this.devices = new Map(); // deviceId -> rich live state
    this.virtualDeviceId = 5;
    this.sockets = [];
    this.announceTimer = null;
    this.tickTimer = null;
    this.boundPorts = [];
    this.errors = [];
  }

  async start() {
    this.stop();
    const bindSocket = (port, handler) =>
      new Promise((resolve) => {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', (err) => {
          this.errors.push(`UDP ${port}: ${err.message}`);
          resolve(null);
        });
        sock.on('message', (msg, rinfo) => {
          try {
            handler(msg, rinfo);
          } catch {
            // Ignore malformed non-Prolink UDP broadcast packets on LAN
          }
        });
        sock.bind(port, () => {
          try {
            sock.setBroadcast(true);
          } catch {
            // Ignore if interface doesn't support broadcast
          }
          this.boundPorts.push(port);
          this.sockets.push(sock);
          resolve(sock);
        });
      });

    const announceSock = await bindSocket(ANNOUNCE_PORT, (msg, rinfo) =>
      this.#onAnnounce(msg, rinfo)
    );
    await bindSocket(BEAT_PORT, (msg, rinfo) => this.#onBeat(msg, rinfo));
    await bindSocket(STATUS_PORT, (msg, rinfo) => this.#onStatus(msg, rinfo));

    if (announceSock) {
      this.#sendVirtualAnnounce(announceSock);
      this.announceTimer = setInterval(
        () => this.#sendVirtualAnnounce(announceSock),
        ANNOUNCE_INTERVAL_MS
      );
    }

    // 30Hz interpolation & stale-device pruning loop
    this.tickTimer = setInterval(() => this.#tick(), 33);
    return {
      boundPorts: this.boundPorts,
      interfaces: getActiveLanInterfaces(),
      errors: this.errors,
    };
  }

  stop() {
    if (this.announceTimer) clearInterval(this.announceTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.announceTimer = null;
    this.tickTimer = null;
    for (const sock of this.sockets) {
      try {
        sock.close();
      } catch {
        // Ignore close errors
      }
    }
    this.sockets = [];
    this.boundPorts = [];
  }

  #chooseVirtualId() {
    const candidates = [5, 6, 4, 3];
    for (const id of candidates) {
      const existing = this.devices.get(id);
      if (!existing || existing.isVirtual) return id;
    }
    return 7;
  }

  #sendVirtualAnnounce(sock) {
    this.virtualDeviceId = this.#chooseVirtualId();
    const ifaces = getActiveLanInterfaces();
    for (const iface of ifaces) {
      const pkt = makeAnnouncePacket({
        deviceId: this.virtualDeviceId,
        name: 'PROLINK-STAGE',
        ip: iface.ip,
        mac: iface.mac,
      });
      // Send to subnet broadcast and directly to known physical devices
      sock.send(pkt, ANNOUNCE_PORT, iface.broadcast);
      for (const dev of this.devices.values()) {
        if (dev.ip && dev.deviceId !== this.virtualDeviceId) {
          sock.send(pkt, ANNOUNCE_PORT, dev.ip);
        }
      }
    }
  }

  #ensureDevice(deviceId, name, ip) {
    if (deviceId === this.virtualDeviceId && name === 'PROLINK-STAGE') {
      return null;
    }
    let dev = this.devices.get(deviceId);
    const now = performance.now();
    if (!dev) {
      dev = {
        deviceId,
        name: name || `CDJ #${deviceId}`,
        kind: /djs/i.test(name || '') ? 'DJS-1000' : 'CDJ-3000',
        ip: ip || '',
        source: 'hardware',
        trackId: 0,
        trackBpm: 128,
        effectiveBpm: 128,
        sliderPitch: 0,
        effectivePitch: 0,
        playState: 'CUED',
        isPlaying: false,
        isMaster: false,
        isSync: false,
        isOnAir: false,
        beat: 1,
        bar: 1,
        beatInMeasure: 1,
        playheadMs: 0,
        lastBeatAnchor: 1,
        lastAnchorPerfMs: now,
        lastSeenPerfMs: now,
      };
      this.devices.set(deviceId, dev);
    } else {
      if (name) {
        dev.name = name;
        if (/djs/i.test(name)) dev.kind = 'DJS-1000';
      }
      if (ip) dev.ip = ip;
      dev.lastSeenPerfMs = now;
    }
    return dev;
  }

  #onAnnounce(msg, rinfo) {
    const parsed = parseAnnouncePacket(msg);
    if (!parsed || parsed.name === 'PROLINK-STAGE') return;
    // Ignore Rekordbox laptop software (deviceType === 0x04) or DJM mixers (0x02) in player list
    if (parsed.deviceType === 0x02 || parsed.deviceType === 0x04) return;
    const dev = this.#ensureDevice(parsed.deviceId, parsed.name, parsed.ip || rinfo.address);
    if (dev) this.emit('update', this.getSnapshot());
  }

  #onBeat(msg, rinfo) {
    const parsed = parseBeatPacket(msg);
    if (!parsed || parsed.name === 'PROLINK-STAGE') return;
    const dev = this.#ensureDevice(parsed.deviceId, parsed.name, rinfo.address);
    if (!dev) return;

    const now = performance.now();
    if (parsed.trackBpm) dev.trackBpm = parsed.trackBpm;
    dev.effectivePitch = parsed.pitch;
    if (parsed.effectiveBpm) dev.effectiveBpm = parsed.effectiveBpm;
    if (parsed.beatInMeasure >= 1 && parsed.beatInMeasure <= 4) {
      dev.beatInMeasure = parsed.beatInMeasure;
    }
    dev.lastAnchorPerfMs = now;
    this.emit('beat', {
      deviceId: dev.deviceId,
      name: dev.name,
      bar: dev.bar,
      beatInMeasure: dev.beatInMeasure,
      effectiveBpm: dev.effectiveBpm,
      isMaster: dev.isMaster,
    });
  }

  #onStatus(msg, rinfo) {
    const parsed = parseStatusPacket(msg);
    if (!parsed || parsed.name === 'PROLINK-STAGE') return;
    const dev = this.#ensureDevice(parsed.deviceId, parsed.name, rinfo.address);
    if (!dev) return;

    const now = performance.now();
    const prevTrackId = dev.trackId;
    const prevMaster = dev.isMaster;

    dev.trackId = parsed.trackId;
    dev.playState = parsed.playState;
    dev.isPlaying = parsed.isPlaying;
    dev.isMaster = parsed.isMaster;
    dev.isSync = parsed.isSync;
    dev.isOnAir = parsed.isOnAir;
    dev.sliderPitch = parsed.sliderPitch;
    dev.effectivePitch = parsed.effectivePitch;
    if (parsed.trackBpm) dev.trackBpm = parsed.trackBpm;
    if (parsed.effectiveBpm) dev.effectiveBpm = parsed.effectiveBpm;
    if (parsed.beatInMeasure >= 1 && parsed.beatInMeasure <= 4) {
      dev.beatInMeasure = parsed.beatInMeasure;
    }

    if (parsed.beat !== null && parsed.beat >= 1 && dev.trackBpm > 0) {
      const beatChanged = parsed.beat !== dev.lastBeatAnchor;
      const trackChanged = parsed.trackId !== prevTrackId;
      dev.beat = parsed.beat;
      dev.bar = parsed.bar;
      if (beatChanged || trackChanged || !dev.isPlaying) {
        const msPerBaseBeat = 60000 / dev.trackBpm;
        dev.playheadMs = Math.max(0, (parsed.beat - 1) * msPerBaseBeat);
        dev.lastBeatAnchor = parsed.beat;
        dev.lastAnchorPerfMs = now;
      }
    }

    if (!prevMaster && dev.isMaster) {
      this.emit('masterChanged', { deviceId: dev.deviceId, device: { ...dev } });
    }
    if (prevTrackId !== dev.trackId) {
      this.emit('trackChanged', { deviceId: dev.deviceId, trackId: dev.trackId, device: { ...dev } });
    }
    this.emit('update', this.getSnapshot());
  }

  #tick() {
    const now = performance.now();
    let changed = false;

    for (const [id, dev] of this.devices.entries()) {
      if (now - dev.lastSeenPerfMs > DEVICE_TIMEOUT_MS) {
        this.devices.delete(id);
        changed = true;
        continue;
      }
      if (dev.isPlaying && dev.trackBpm > 0) {
        const elapsedWallMs = now - dev.lastAnchorPerfMs;
        const rate = 1 + dev.effectivePitch / 100;
        const msPerBaseBeat = 60000 / dev.trackBpm;
        const anchorMs = Math.max(0, (dev.lastBeatAnchor - 1) * msPerBaseBeat);
        dev.playheadMs = Math.max(0, anchorMs + elapsedWallMs * rate);
        changed = true;
      }
    }

    if (changed) {
      this.emit('update', this.getSnapshot());
    }
  }

  getSnapshot() {
    return Array.from(this.devices.values())
      .sort((a, b) => a.deviceId - b.deviceId)
      .map((d) => ({
        deviceId: d.deviceId,
        name: d.name,
        kind: d.kind,
        ip: d.ip,
        source: 'hardware',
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
      }));
  }
}
