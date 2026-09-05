'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bitcrack', {
  startSearch: (options) => ipcRenderer.invoke('start-search', options),
  stopSearch: () => ipcRenderer.invoke('stop-search'),
  isRunning: () => ipcRenderer.invoke('is-running'),
  getWorkDir: () => ipcRenderer.invoke('get-work-dir'),
  getCpuCount: () => ipcRenderer.invoke('get-cpu-count'),
  onLog: (callback) => ipcRenderer.on('log', (_event, line) => callback(line)),
  onExited: (callback) => ipcRenderer.on('exited', (_event, code) => callback(code))
});
