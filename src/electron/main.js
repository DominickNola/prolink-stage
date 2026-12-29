import { app, BrowserWindow, screen } from 'electron';
import { startStageServer } from '../server/index.js';

let stageServer = null;
let hudWindow = null;
let projectorWindow = null;

async function createStageWindows(port) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const externalProjector = displays.find((d) => d.id !== primary.id);

  // 1. Booth Control HUD on Primary Monitor
  hudWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    x: primary.bounds.x + 40,
    y: primary.bounds.y + 40,
    backgroundColor: '#08090c',
    title: 'PROLINK STAGE // V1',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  await hudWindow.loadURL(`http://localhost:${port}/`);

  // 2. Automatic Borderless Fullscreen Projector Output on HDMI Display #2 (if connected)
  if (externalProjector) {
    projectorWindow = new BrowserWindow({
      x: externalProjector.bounds.x,
      y: externalProjector.bounds.y,
      width: externalProjector.bounds.width,
      height: externalProjector.bounds.height,
      frame: false,
      fullscreen: true,
      backgroundColor: '#000000',
      title: 'PROLINK STAGE // PROJECTOR HDMI',
      webPreferences: {
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });
    await projectorWindow.loadURL(`http://localhost:${port}/projector`);
  }
}

app.whenReady().then(async () => {
  stageServer = await startStageServer({ port: Number(process.env.PORT || 3030) });
  await createStageWindows(stageServer.port);
});

app.on('window-all-closed', async () => {
  if (stageServer) await stageServer.stop();
  app.quit();
});
