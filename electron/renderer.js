'use strict';

const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusEl = document.getElementById('status');
const workDirTopEl = document.getElementById('workDir');
const footerEl = document.getElementById('footer');
const logEl = document.getElementById('log');
const foundBanner = document.getElementById('foundBanner');

const puzzleSearch = document.getElementById('puzzleSearch');
const puzzleFilters = document.getElementById('puzzleFilters');
const puzzleSummary = document.getElementById('puzzleSummary');
const puzzleListEl = document.getElementById('puzzleList');

const detailNum = document.getElementById('detailNum');
const detailAddr = document.getElementById('detailAddr');
const detailStatus = document.getElementById('detailStatus');
const detailReward = document.getElementById('detailReward');
const detailRange = document.getElementById('detailRange');
const solvedNotice = document.getElementById('solvedNotice');
const solvedKey = document.getElementById('solvedKey');

const useCpuCheckbox = document.getElementById('useCpu');
const workersInput = document.getElementById('workers');
const workersLabel = document.getElementById('workersLabel');
const gpuField = document.getElementById('gpuField');
const gpuChecks = document.getElementById('gpuChecks');
const bitcrackPathField = document.getElementById('bitcrackPathField');
const bitcrackPathInput = document.getElementById('bitcrackPath');

const statElapsed = document.getElementById('statElapsed');
const statChecked = document.getElementById('statChecked');
const statRate = document.getElementById('statRate');
const statCpuWorkers = document.getElementById('statCpuWorkers');
const statGpuWorkers = document.getElementById('statGpuWorkers');
const statRunId = document.getElementById('statRunId');

let puzzles = [];
let selectedPuzzle = 71;
let selectedPuzzleSolved = false;
let activeFilter = 'all';
let isRunning = false;

function formatCommas(n) {
  return n.toLocaleString('en-US');
}

// A puzzle N's range is [2^(n-1), 2^n - 1] - shown as a human-scale
// approximation (keys, not the raw exponent) since that's what actually
// conveys "how big is this haystack" to someone picking a puzzle to try.
function rangeSizeLabel(n) {
  const bits = n;
  if (bits <= 53) return `${formatCommas(Math.round(2 ** (bits - 1)))} keys`;
  return `2^${bits - 1} keys`;
}

function renderPuzzleDetail(p) {
  if (!p) return;
  detailNum.textContent = `#${p.id}`;
  detailAddr.textContent = p.address;
  detailStatus.textContent = p.solved ? 'Solved' : 'Unsolved';
  detailStatus.style.color = p.solved ? 'var(--green)' : 'var(--orange)';
  detailReward.textContent = p.reward ? `${p.reward} BTC` : '-';
  detailRange.textContent = rangeSizeLabel(p.id);

  solvedNotice.hidden = !p.solved;
  if (p.solved) solvedKey.textContent = p.privateKeyHex || '(known, but not recorded in data/puzzles.json)';
}

function selectPuzzle(id) {
  selectedPuzzle = id;
  const p = puzzles.find((x) => x.id === id);
  selectedPuzzleSolved = !!(p && p.solved);
  renderPuzzleDetail(p);
  for (const row of puzzleListEl.querySelectorAll('.puzzleRow')) {
    row.classList.toggle('selected', Number(row.dataset.id) === id);
  }
  startBtn.disabled = isRunning || selectedPuzzleSolved;
}

function matchesFilter(p) {
  if (activeFilter === 'solved') return p.solved;
  if (activeFilter === 'open') return !p.solved;
  return true;
}

function renderPuzzleList() {
  const query = puzzleSearch.value.trim().toLowerCase();
  const filtered = puzzles.filter((p) => {
    if (!matchesFilter(p)) return false;
    if (!query) return true;
    return String(p.id).includes(query) || p.address.toLowerCase().includes(query);
  });

  puzzleSummary.textContent = `${filtered.length} of ${puzzles.length} puzzles shown - ${puzzles.filter((p) => !p.solved).length} unsolved`;

  puzzleListEl.innerHTML = '';
  for (const p of filtered) {
    const row = document.createElement('div');
    row.className = 'puzzleRow' + (p.id === selectedPuzzle ? ' selected' : '');
    row.dataset.id = String(p.id);
    row.innerHTML = `
      <span class="puzzleNum">#${p.id}</span>
      <span class="puzzleAddr">${p.address}</span>
      <span class="puzzleBadge ${p.solved ? 'solved' : 'open'}">${p.solved ? 'SOLVED' : (p.reward ? p.reward + ' BTC' : 'OPEN')}</span>
    `;
    row.addEventListener('click', () => selectPuzzle(p.id));
    puzzleListEl.appendChild(row);
  }
}

puzzleSearch.addEventListener('input', renderPuzzleList);
puzzleFilters.addEventListener('click', (e) => {
  const btn = e.target.closest('.filterBtn');
  if (!btn) return;
  activeFilter = btn.dataset.filter;
  for (const b of puzzleFilters.querySelectorAll('.filterBtn')) b.classList.toggle('active', b === btn);
  renderPuzzleList();
});

function appendLog(line) {
  const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  logEl.textContent += line + '\n';
  if (atBottom) logEl.scrollTop = logEl.scrollHeight;
  parseStatsFromLine(line);
}

// Rather than making a user read raw log text to know what's going on,
// pull the same information out of it into a small live dashboard - the
// log format here is solve.js's own console output (see bin/solve.js),
// not a separate structured protocol, so this is pattern-matched from it.
function parseStatsFromLine(line) {
  const progress = line.match(/^\[(\d+)h (\d+)m (\d+)s\] checked ([\d,]+) keys \(([\d,]+) keys\/sec\)/);
  if (progress) {
    statElapsed.textContent = `${progress[1]}h ${progress[2]}m ${progress[3]}s`;
    statChecked.textContent = formatCommas(Number(progress[4].replace(/,/g, '')));
    statRate.textContent = `${formatCommas(Number(progress[5].replace(/,/g, '')))}/s`;
    return;
  }
  const workers = line.match(/CPU workers: (\d+), GPU workers: (\d+)/);
  if (workers) {
    statCpuWorkers.textContent = workers[1];
    statGpuWorkers.textContent = workers[2];
    return;
  }
  const coord = line.match(/Coordination: distributed \(Supabase run "([^"]+)"/);
  if (coord) {
    statRunId.textContent = coord[1];
    return;
  }
  if (line.includes('MATCH FOUND')) {
    foundBanner.textContent = 'MATCH FOUND - check found.txt in the data directory below for the private key.';
    foundBanner.hidden = false;
  }
}

function resetStats() {
  statElapsed.textContent = '-';
  statChecked.textContent = '-';
  statRate.textContent = '-';
  statCpuWorkers.textContent = '-';
  statGpuWorkers.textContent = '-';
  statRunId.textContent = '-';
  foundBanner.hidden = true;
}

function setRunning(running) {
  isRunning = running;
  startBtn.disabled = running || selectedPuzzleSolved;
  stopBtn.disabled = !running;
  useCpuCheckbox.disabled = running;
  workersInput.disabled = running || !useCpuCheckbox.checked;
  bitcrackPathInput.disabled = running;
  puzzleSearch.disabled = false; // browsing puzzles while running is fine, just doesn't change the active run
  for (const checkbox of gpuChecks.querySelectorAll('input[type="checkbox"]')) {
    checkbox.disabled = running;
  }
  statusEl.textContent = running ? 'running' : 'idle';
  statusEl.className = running ? 'running' : '';
}

useCpuCheckbox.addEventListener('change', () => {
  workersInput.disabled = !useCpuCheckbox.checked;
});

function selectedGpuIds() {
  return Array.from(gpuChecks.querySelectorAll('input[type="checkbox"]:checked')).map((el) => Number(el.value));
}

async function init() {
  const cpuCount = await window.bitcrack.getCpuCount();
  // Conservative default for a GUI app on someone's everyday computer -
  // don't peg every core out of the box, unlike the CLI's default (all
  // cores), which is meant for a dedicated search machine.
  workersInput.max = String(cpuCount);
  workersInput.value = String(Math.max(1, cpuCount - 1));
  workersLabel.textContent = `Workers (1-${cpuCount})`;

  const workDir = await window.bitcrack.getWorkDir();
  footerEl.textContent = `Data directory (found.txt, checkpoints): ${workDir}`;
  workDirTopEl.textContent = workDir;

  puzzles = await window.bitcrack.getPuzzles();
  renderPuzzleList();
  selectPuzzle(selectedPuzzle);

  const gpus = await window.bitcrack.getGpus();
  if (gpus.length > 0) {
    gpuField.hidden = false;
    gpuChecks.innerHTML = gpus
      .map((gpu) => `<label><input type="checkbox" value="${gpu.id}"> ${gpu.name} (#${gpu.id})</label>`)
      .join('');

    // A path the app owner bundled into this build (vendor/bitcrack/ at
    // build time) means GPU mode works with zero setup - fill it in and
    // hide the field entirely so a recipient never sees anything to type.
    // It only reappears (as a manual override) when nothing was bundled,
    // e.g. for the owner's own dev-mode testing.
    const bundledPath = await window.bitcrack.getBitcrackPath();
    if (bundledPath) {
      bitcrackPathInput.value = bundledPath;
      bitcrackPathField.hidden = true;
    } else {
      bitcrackPathField.hidden = false;
      // No bundled binary - remembered per-viewer only (this machine), not
      // synced anywhere, just saves retyping the same local file path.
      try {
        const savedPath = localStorage.getItem('bitcrackPath');
        if (savedPath) bitcrackPathInput.value = savedPath;
      } catch (_) { /* private-browsing-style storage block - fine, just skip */ }
    }
  }

  setRunning(await window.bitcrack.isRunning());
}

startBtn.addEventListener('click', async () => {
  logEl.textContent = '';
  resetStats();
  const gpuDeviceIds = selectedGpuIds();
  if (gpuDeviceIds.length > 0) {
    try { localStorage.setItem('bitcrackPath', bitcrackPathInput.value); } catch (_) { /* ignore */ }
  }
  try {
    await window.bitcrack.startSearch({
      puzzle: selectedPuzzle,
      workers: useCpuCheckbox.checked ? Number(workersInput.value) : 0,
      gpuDeviceIds,
      bitcrackPath: bitcrackPathInput.value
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
