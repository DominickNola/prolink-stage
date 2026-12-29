import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { ProlinkNetwork } from './prolink-udp.js';
import { DeckSimulator } from './deck-simulator.js';
import { MediaLibrary } from './media-library.js';
import { StateStore } from './state-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'src', 'public');
const PORT = Number(process.env.PORT || 3030);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

function getLanUrls(port) {
  const urls = [`http://localhost:${port}`];
  const nets = os.networkInterfaces();
  for (const addrs of Object.values(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return urls;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const MAX_RANGE_CHUNK = 1024 * 1024; // 1 MB streaming chunks for fast HTML5 video startup

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0e1015"/><polygon points="11,8 25,16 11,24" fill="#f97316"/></svg>`;

/**
 * Zero-copy HTTP 206 byte-range video streamer so HTML5 / VideoToolbox
 * seeks instantaneously to any bar & beat in local MP4 files.
 */
async function streamVideoFile(req, res, clip) {
  let stat;
  try {
    stat = await fsp.stat(clip.filePath);
  } catch {
    res.writeHead(404);
    res.end('Video file not found');
    return;
  }

  const ext = path.extname(clip.filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'video/mp4';
  const total = stat.size;
  const range = req.headers.range;
  const isHead = req.method === 'HEAD';

  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    const start = match && match[1] ? parseInt(match[1], 10) : 0;
    const maxChunkEnd = start + MAX_RANGE_CHUNK - 1;
    const requestedEnd =
      match && match[2] ? parseInt(match[2], 10) : maxChunkEnd;
    const end = Math.min(total - 1, requestedEnd, maxChunkEnd);

    if (start >= total || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    if (isHead) {
      res.end();
      return;
    }
    fs.createReadStream(clip.filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': total,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    if (isHead) {
      res.end();
      return;
    }
    fs.createReadStream(clip.filePath).pipe(res);
  }
}

export async function startStageServer({ port = PORT, host = HOST } = {}) {
  const store = new StateStore(PROJECT_ROOT);
  const library = new MediaLibrary(PROJECT_ROOT);
  const prolink = new ProlinkNetwork();
  const simulator = new DeckSimulator();

  await store.load();
  const clips = await library.scanDirectories(store.state.mediaDirs);
  store.reconcileQueueWithClips(clips);

  simulator.seedTracksFromLibrary(clips);
  simulator.setEnabled(store.state.simulatorEnabled);

  const netStatus = await prolink.start();

  const getActiveDevices = () => {
    const hw = prolink.getSnapshot();
    if (hw.length > 0) return hw;
    return store.state.simulatorEnabled ? simulator.getSnapshot() : [];
  };

  const buildFullBootstrap = () => ({
    type: 'bootstrap',
    state: store.state,
    clips: library.listClips(),
    devices: getActiveDevices(),
    network: {
      boundPorts: netStatus.boundPorts,
      lanUrls: getLanUrls(port),
      ffmpegAvailable: library.ffmpegAvailable,
      hardwareDetected: prolink.getSnapshot().length > 0,
    },
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);

      if (pathname === '/favicon.ico') {
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'public, max-age=86400',
        });
        res.end(FAVICON_SVG);
        return;
      }

      // Video streaming endpoint
      if (
        (req.method === 'GET' || req.method === 'HEAD') &&
        pathname.startsWith('/api/media/stream/')
      ) {
        const clipId = pathname.slice('/api/media/stream/'.length);
        const clip = library.getClip(clipId);
        if (!clip) {
          sendJson(res, 404, { error: 'Clip not found' });
          return;
        }
        await streamVideoFile(req, res, clip);
        return;
      }

      // REST API endpoints
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        sendJson(res, 200, buildFullBootstrap());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/state') {
        const patch = await readJsonBody(req);
        if (patch.simulatorEnabled !== undefined) {
          simulator.setEnabled(Boolean(patch.simulatorEnabled));
        }
        store.update(patch);
        if (patch.mediaDirs) {
          const rescanned = await library.scanDirectories(store.state.mediaDirs);
          store.reconcileQueueWithClips(rescanned);
          simulator.seedTracksFromLibrary(rescanned);
        }
        broadcast({ type: 'state', state: store.state, clips: library.listClips() });
        sendJson(res, 200, { ok: true, state: store.state, clips: library.listClips() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/media/rescan') {
        const rescanned = await library.scanDirectories(store.state.mediaDirs);
        store.reconcileQueueWithClips(rescanned);
        simulator.seedTracksFromLibrary(rescanned);
        broadcast({ type: 'clips', clips: rescanned, state: store.state });
        sendJson(res, 200, { ok: true, clips: rescanned, state: store.state });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/media/link') {
        const { clipId, rekordboxId, offsetMs } = await readJsonBody(req);
        const updated = await library.linkRekordboxTrack(clipId, rekordboxId, { offsetMs });
        store.setRekordboxLink(rekordboxId, clipId);
        broadcast({ type: 'clips', clips: library.listClips(), state: store.state });
        sendJson(res, 200, { ok: true, clip: updated });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/media/meta') {
        const { clipId, ...patch } = await readJsonBody(req);
        const updated = await library.updateClipMetadata(clipId, patch);
        broadcast({ type: 'clips', clips: library.listClips(), state: store.state });
        sendJson(res, 200, { ok: true, clip: updated });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/media/optimize') {
        const { clipId } = await readJsonBody(req);
        const optimized = await library.optimizeClipForLive(clipId);
        broadcast({ type: 'clips', clips: library.listClips(), state: store.state });
        sendJson(res, 200, { ok: true, clip: optimized });
        return;
      }

      // Clean routes for HUD & Projector Window
      let assetRel = pathname;
      if (pathname === '/' || pathname === '/hud') assetRel = '/index.html';
      else if (pathname === '/projector') assetRel = '/projector.html';

      const safePath = path.normalize(path.join(PUBLIC_DIR, assetRel));
      if (!safePath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const stat = await fsp.stat(safePath);
      if (stat.isFile()) {
        const ext = path.extname(safePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        res.writeHead(404);
        res.end('Not found');
      } else {
        sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
      }
    }
  });

  const wss = new WebSocketServer({ server, path: '/ws' });

  function broadcast(payload, excludeSocket = null) {
    const raw = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client !== excludeSocket && client.readyState === 1) {
        client.send(raw);
      }
    }
  }

  wss.on('connection', (socket) => {
    socket.send(JSON.stringify(buildFullBootstrap()));

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'simCommand') {
          simulator.command(msg.action || {});
        } else if (msg.type === 'statePatch') {
          if (msg.patch?.simulatorEnabled !== undefined) {
            simulator.setEnabled(Boolean(msg.patch.simulatorEnabled));
          }
          store.update(msg.patch || {});
          broadcast({ type: 'state', state: store.state }, socket);
        } else if (msg.type === 'transportSync') {
          // Relay real-time HUD deck/mixer render state to remote Projector & iPad clients
          broadcast(msg, socket);
        } else if (msg.type === 'triggerAction') {
          // Relay remote iPad PLAY NOW / GO NEXT triggers to master HUD engine
          broadcast(msg, socket);
        }
      } catch {
        // Ignore invalid WS messages
      }
    });
  });

  const pushDeviceTelemetry = () => {
    const devices = getActiveDevices();
    const enriched = devices.map((d) => {
      const matched = library.matchForDevice(d, store.state.rekordboxLinks);
      return {
        ...d,
        matchedClipId: matched?.id || null,
        matchedClipTitle: matched?.title || null,
      };
    });
    broadcast({
      type: 'devices',
      devices: enriched,
      hardwareDetected: prolink.getSnapshot().length > 0,
    });
  };

  prolink.on('update', pushDeviceTelemetry);
  prolink.on('masterChanged', ({ deviceId, device }) => {
    broadcast({ type: 'masterChanged', deviceId, device });
  });
  prolink.on('beat', (beatInfo) => {
    broadcast({ type: 'beat', ...beatInfo });
  });

  simulator.on('update', () => {
    if (prolink.getSnapshot().length === 0) pushDeviceTelemetry();
  });
  simulator.on('masterChanged', ({ deviceId, device }) => {
    if (prolink.getSnapshot().length === 0) {
      broadcast({ type: 'masterChanged', deviceId, device });
    }
  });
  simulator.on('beat', (beatInfo) => {
    if (prolink.getSnapshot().length === 0) {
      broadcast({ type: 'beat', ...beatInfo });
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const urls = getLanUrls(port);
  console.log('\n============================================================');
  console.log('  PROLINK STAGE // V1 — Live DJ Video Sync & Surface Mapper');
  console.log('============================================================');
  console.log(`  Control HUD (Mac / iPad):  ${urls[0]}`);
  if (urls[1]) {
    console.log(`  Router Remote (iPad/WiFi): ${urls[1]}`);
  }
  console.log(`  Projector HDMI Output:     ${urls[0]}/projector`);
  console.log(`  Pro DJ Link UDP Ports:     ${netStatus.boundPorts.join(', ') || 'Simulator Mode'}`);
  console.log(`  Clips Loaded in Crate:     ${library.listClips().length}`);
  console.log('============================================================\n');

  const stop = async () => {
    prolink.stop();
    simulator.setEnabled(false);
    for (const c of wss.clients) c.terminate();
    await new Promise((resolve) => server.close(resolve));
  };

  return { server, stop, port, store, library, prolink, simulator };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStageServer().catch((err) => {
    console.error('Failed to start Prolink Stage:', err);
    process.exit(1);
  });
}
