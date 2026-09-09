'use strict';

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const srcDir = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src')
  : path.join(__dirname, '..', 'src');
const { listNvidiaGpus } = require(path.join(srcDir, 'gpuDetect.js'));
const { findBundledBitcrack } = require(path.join(srcDir, 'bitcrackBundle.js'));
const { countAddressFile } = require(path.join(srcDir, 'target.js'));

// Packaged apps often can't write to their own install directory (e.g.
// Program Files), so checkpoints/found.txt live in a location Electron
// guarantees is writable, not the app's source directory.
const workDir = path.join(app.getPath('userData'), 'run-data');
fs.mkdirSync(workDir, { recursive: true });

const solveScriptPath = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'bin', 'solve.js')
  : path.join(__dirname, '..', 'bin', 'solve.js');

const puzzlesJsonPath = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'data', 'puzzles.json')
  : path.join(__dirname, '..', 'data', 'puzzles.json');

let win = null;
let child = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 600,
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
ipcMain.handle('get-gpus', () => listNvidiaGpus());
ipcMain.handle('get-bitcrack-path', () => findBundledBitcrack());
ipcMain.handle('get-puzzles', () => JSON.parse(fs.readFileSync(puzzlesJsonPath, 'utf8')));

// Passes just the picked file's path back to solve.js as --address-file -
// the renderer never reads or holds the (possibly huge) file content
// itself, so a multi-million-line list doesn't have to touch the DOM/IPC
// message size at all. The parse here is only to show a quick preview
// count before the user commits to starting a search.
ipcMain.handle('pick-address-file', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Load address list',
    filters: [{ name: 'Text files', extensions: ['txt', 'csv'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const parsed = await countAddressFile(filePath);
  return { filePath, count: parsed.matched, skipped: parsed.skipped };
});

ipcMain.handle('start-search', (event, options) => {
  if (child) throw new Error('A search is already running');

  const args = [solveScriptPath];
  if (options.puzzle) {
    args.push('--puzzle', String(options.puzzle));
  } else {
    args.push('--start', options.start, '--end', options.end);
    for (const address of options.addresses || []) {
      args.push('--address', address);
    }
    if (options.addressFilePath) args.push('--address-file', options.addressFilePath);
    if (options.mode) args.push('--mode', options.mode);
  }
  // Explicit undefined-check, not truthiness - 0 is a deliberate "no CPU
  // workers" for a GPU-only run and must not fall back to solve.js's
  // own all-cores default.
  if (options.workers !== undefined) args.push('--workers', String(options.workers));
  if (options.payoutAddress) args.push('--payout-address', options.payoutAddress);
  for (const gpuId of options.gpuDeviceIds || []) {
    args.push('--gpu-device', String(gpuId));
  }
  // No --run-id or --chunk-size override here for a GPU run - GPU workers
  // always join the exact same run as CPU workers on the same puzzle/range
  // and claim a BATCH of many zones per BitCrack invocation instead of
  // needing a separate, bigger-chunked run (see bin/solve.js's GPU support
  // section). A separate run would mean CPU and GPU pools have zero
  // visibility into each other's completed work and could genuinely
  // rescan the same keys - this is what rules that out entirely.
  if (options.gpuDeviceIds && options.gpuDeviceIds.length > 0 && options.bitcrackPath) {
    args.push('--bitcrack-path', options.bitcrackPath);
  }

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
