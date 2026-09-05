'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// Packaged apps often can't write to their own install directory (e.g.
// Program Files), so checkpoints/found.txt live in a location Electron
// guarantees is writable, not the app's source directory.
const workDir = path.join(app.getPath('userData'), 'run-data');
fs.mkdirSync(workDir, { recursive: true });

const solveScriptPath = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'bin', 'solve.js')
  : path.join(__dirname, '..', 'bin', 'solve.js');

let win = null;
let child = null;

function createWindow() {
  win = new BrowserWindow({
    width: 900,
    height: 700,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (child) child.kill();
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('get-work-dir', () => workDir);
ipcMain.handle('get-cpu-count', () => os.cpus().length);

ipcMain.handle('start-search', (event, options) => {
  if (child) throw new Error('A search is already running');

  const args = [solveScriptPath];
  if (options.puzzle) {
    args.push('--puzzle', String(options.puzzle));
  } else {
    args.push('--start', options.start, '--end', options.end, '--address', options.address);
  }
  if (options.workers) args.push('--workers', String(options.workers));
  if (options.mode) args.push('--mode', options.mode);

  // Electron's own binary can run as plain Node (ELECTRON_RUN_AS_NODE=1),
  // so the packaged app never needs a separate bundled node.exe - it just
  // re-invokes itself.
  child = spawn(process.execPath, args, {
    cwd: workDir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const forwardLines = (stream) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (win) win.webContents.send('log', line);
      }
    });
  };
  forwardLines(child.stdout);
  forwardLines(child.stderr);

  child.on('exit', (code) => {
    child = null;
    if (win) win.webContents.send('exited', code);
  });

  return true;
});

ipcMain.handle('stop-search', () => {
  if (!child) return false;
  // A real SIGINT isn't reliably deliverable to a child on Windows - ask
  // for the same graceful shutdown via stdin instead (see bin/solve.js).
  child.stdin.write('STOP\n');
  return true;
});

ipcMain.handle('is-running', () => child !== null);
