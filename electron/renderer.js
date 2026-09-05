'use strict';

const puzzleInput = document.getElementById('puzzle');
const workersInput = document.getElementById('workers');
const workersLabel = document.getElementById('workersLabel');
const modeSelect = document.getElementById('mode');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusEl = document.getElementById('status');
const logEl = document.getElementById('log');
const workDirEl = document.getElementById('workDir');

function appendLog(line) {
  const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  logEl.textContent += line + '\n';
  if (atBottom) logEl.scrollTop = logEl.scrollHeight;
}

function setRunning(running) {
  startBtn.disabled = running;
  stopBtn.disabled = !running;
  puzzleInput.disabled = running;
  workersInput.disabled = running;
  modeSelect.disabled = running;
  statusEl.textContent = running ? 'running' : 'idle';
  statusEl.className = running ? 'running' : '';
}

async function init() {
  const cpuCount = await window.bitcrack.getCpuCount();
  // Conservative default for a GUI app on someone's everyday computer -
  // don't peg every core out of the box, unlike the CLI's default (all
  // cores), which is meant for a dedicated search machine.
  workersInput.max = String(cpuCount);
  workersInput.value = String(Math.max(1, cpuCount - 1));
  workersLabel.firstChild.textContent = `Workers (1-${cpuCount} detected) `;

  const workDir = await window.bitcrack.getWorkDir();
  workDirEl.textContent = `Data directory (found.txt, checkpoints): ${workDir}`;

  setRunning(await window.bitcrack.isRunning());
}

startBtn.addEventListener('click', async () => {
  logEl.textContent = '';
  try {
    await window.bitcrack.startSearch({
      puzzle: Number(puzzleInput.value),
      workers: Number(workersInput.value),
      mode: modeSelect.value
    });
    setRunning(true);
  } catch (err) {
    appendLog(`Error: ${err.message}`);
  }
});

stopBtn.addEventListener('click', async () => {
  stopBtn.disabled = true;
  stopBtn.textContent = 'Stopping...';
  await window.bitcrack.stopSearch();
});

window.bitcrack.onLog(appendLog);
window.bitcrack.onExited((code) => {
  appendLog(`\n[process exited with code ${code}]`);
  setRunning(false);
  stopBtn.textContent = 'Stop';
});

init();
