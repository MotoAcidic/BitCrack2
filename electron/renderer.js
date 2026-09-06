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

const modeTabs = document.getElementById('modeTabs');
const puzzleModeControls = document.getElementById('puzzleModeControls');
const puzzleModeSection = document.getElementById('puzzleModeSection');
const customModeSection = document.getElementById('customModeSection');
const puzzleDetailCard = document.getElementById('puzzleDetailCard');
const customDetailCard = document.getElementById('customDetailCard');
const customAddressesInput = document.getElementById('customAddresses');
const customStartInput = document.getElementById('customStart');
const customEndInput = document.getElementById('customEnd');
const customSummary = document.getElementById('customSummary');
const customDetailCount = document.getElementById('customDetailCount');
const customDetailRange = document.getElementById('customDetailRange');
const customDetailWarning = document.getElementById('customDetailWarning');
const loadAddressFileBtn = document.getElementById('loadAddressFileBtn');
const loadedFileSummary = document.getElementById('loadedFileSummary');

const useCpuCheckbox = document.getElementById('useCpu');
const workersInput = document.getElementById('workers');
const workersLabel = document.getElementById('workersLabel');
const gpuField = document.getElementById('gpuField');
const gpuChecks = document.getElementById('gpuChecks');
const bitcrackPathField = document.getElementById('bitcrackPathField');
const bitcrackPathInput = document.getElementById('bitcrackPath');
const payoutAddressInput = document.getElementById('payoutAddress');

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
let searchMode = 'puzzle'; // 'puzzle' | 'custom'
let loadedFile = null; // { filePath, count, skipped } | null - a bulk address list, never rendered into the DOM
let isRunning = false;

function formatCommas(n) {
  return n.toLocaleString('en-US');
}

// A full comma-separated number (e.g. "11,498,541,285,376") overflows the
// fixed-width stat tiles once a session runs long enough - abbreviate for
// display, but keep the exact value in a title tooltip for anyone who
// actually wants it.
const ABBREV_UNITS = [
  [1e15, 'Q'], [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']
];
function formatAbbrev(n) {
  for (const [threshold, suffix] of ABBREV_UNITS) {
    if (n >= threshold) return `${(n / threshold).toFixed(2)}${suffix}`;
  }
  return formatCommas(n);
}
function setStatValue(el, n) {
  el.textContent = formatAbbrev(n);
  el.title = formatCommas(n);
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
  updateStartButtonState();
}

// ---------- Custom address list mode ----------
function parseCustomAddresses() {
  return customAddressesInput.value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
}

function updateCustomSummary() {
  const addrs = parseCustomAddresses();
  const totalCount = addrs.length + (loadedFile ? loadedFile.count : 0);
  const label = `${totalCount} address${totalCount === 1 ? '' : 'es'}`;
  const rangeText = customStartInput.value.trim() && customEndInput.value.trim()
    ? `${customStartInput.value.trim()} - ${customEndInput.value.trim()}`
    : '-';
  customSummary.textContent = label;
  customDetailCount.textContent = label;
  customDetailRange.textContent = rangeText;
  try {
    localStorage.setItem('customAddresses', customAddressesInput.value);
    localStorage.setItem('customStart', customStartInput.value);
    localStorage.setItem('customEnd', customEndInput.value);
  } catch (_) { /* ignore */ }
  updateStartButtonState();
}

loadAddressFileBtn.addEventListener('click', async () => {
  const result = await window.bitcrack.pickAddressFile();
  if (!result) return; // cancelled
  loadedFile = result;
  loadedFileSummary.hidden = false;
  const fileName = result.filePath.split(/[\\/]/).pop();
  loadedFileSummary.innerHTML =
    `Loaded <strong>${result.count}</strong> target${result.count === 1 ? '' : 's'} from <em>${fileName}</em>` +
    (result.skipped > 0 ? ` (${result.skipped} line(s) skipped - blank or an unsupported address type)` : '') +
    ` &nbsp;<a href="#" id="clearLoadedFile" style="color:var(--accent);">Clear</a>`;
  document.getElementById('clearLoadedFile').addEventListener('click', (e) => {
    e.preventDefault();
    loadedFile = null;
    loadedFileSummary.hidden = true;
    updateCustomSummary();
  });
  updateCustomSummary();
});

function switchMode(mode) {
  searchMode = mode;
  for (const tab of modeTabs.querySelectorAll('.modeTab')) {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  }
  const isPuzzle = mode === 'puzzle';
  puzzleModeControls.hidden = !isPuzzle;
  puzzleModeSection.hidden = !isPuzzle;
  customModeSection.hidden = isPuzzle;
  puzzleDetailCard.hidden = !isPuzzle;
  customDetailCard.hidden = isPuzzle;
  updateStartButtonState();
}

modeTabs.addEventListener('click', (e) => {
  const tab = e.target.closest('.modeTab');
  if (tab) switchMode(tab.dataset.mode);
});
customAddressesInput.addEventListener('input', updateCustomSummary);
customStartInput.addEventListener('input', updateCustomSummary);
customEndInput.addEventListener('input', updateCustomSummary);
gpuChecks.addEventListener('change', () => updateStartButtonState());

// One place deciding whether Start is clickable, since three different
// things can block it depending on mode: already running, an already-
// solved puzzle selected, or (custom mode) GPU selected alongside more
// than one target address - BitCrack's own CLI only takes one address at
// a time, so that combination would silently only ever search the first
// one if left unchecked here.
function updateStartButtonState() {
  if (isRunning) {
    startBtn.disabled = true;
    return;
  }
  if (searchMode === 'puzzle') {
    startBtn.disabled = selectedPuzzleSolved;
    return;
  }
  const addrs = parseCustomAddresses();
  const totalCount = addrs.length + (loadedFile ? loadedFile.count : 0);
  const gpuSelected = selectedGpuIds().length > 0;
  // BitCrack (GPU) takes exactly one target address per run - a loaded
  // file is disallowed for GPU entirely, regardless of its size.
  const blockedForGpu = gpuSelected && (loadedFile !== null || addrs.length > 1);
  customDetailWarning.hidden = !blockedForGpu;
  if (blockedForGpu) {
    customDetailWarning.textContent = loadedFile
      ? 'GPU search doesn\'t support a loaded address file - clear it above, or uncheck the GPU(s) to search it via CPU instead.'
      : 'GPU search only checks one target address at a time - remove the extra addresses above, or uncheck the GPU(s) to search all of them via CPU instead.';
  }
  startBtn.disabled = totalCount === 0 || !customStartInput.value.trim() || !customEndInput.value.trim() || blockedForGpu;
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
    setStatValue(statChecked, Number(progress[4].replace(/,/g, '')));
    setStatValue(statRate, Number(progress[5].replace(/,/g, '')));
    statRate.textContent += '/s';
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
  stopBtn.disabled = !running;
  useCpuCheckbox.disabled = running;
  workersInput.disabled = running || !useCpuCheckbox.checked;
  bitcrackPathInput.disabled = running;
  payoutAddressInput.disabled = running;
  customAddressesInput.disabled = running;
  customStartInput.disabled = running;
  customEndInput.disabled = running;
  puzzleSearch.disabled = false; // browsing puzzles while running is fine, just doesn't change the active run
  for (const checkbox of gpuChecks.querySelectorAll('input[type="checkbox"]')) {
    checkbox.disabled = running;
  }
  statusEl.textContent = running ? 'running' : 'idle';
  statusEl.className = running ? 'running' : '';
  updateStartButtonState();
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

  // Remembered per-viewer only (this machine), not synced anywhere - saves
  // retyping it every launch, same as the BitCrack path above.
  try {
    const savedPayoutAddress = localStorage.getItem('payoutAddress');
    if (savedPayoutAddress) payoutAddressInput.value = savedPayoutAddress;
    const savedAddresses = localStorage.getItem('customAddresses');
    if (savedAddresses) customAddressesInput.value = savedAddresses;
    const savedStart = localStorage.getItem('customStart');
    if (savedStart) customStartInput.value = savedStart;
    const savedEnd = localStorage.getItem('customEnd');
    if (savedEnd) customEndInput.value = savedEnd;
  } catch (_) { /* ignore */ }
  updateCustomSummary();

  setRunning(await window.bitcrack.isRunning());
}

startBtn.addEventListener('click', async () => {
  logEl.textContent = '';
  resetStats();
  const gpuDeviceIds = selectedGpuIds();
  if (gpuDeviceIds.length > 0) {
    try { localStorage.setItem('bitcrackPath', bitcrackPathInput.value); } catch (_) { /* ignore */ }
  }
  try { localStorage.setItem('payoutAddress', payoutAddressInput.value); } catch (_) { /* ignore */ }
  const rangeOptions = searchMode === 'puzzle'
    ? { puzzle: selectedPuzzle }
    : {
        start: customStartInput.value.trim(),
        end: customEndInput.value.trim(),
        addresses: parseCustomAddresses(),
        addressFilePath: loadedFile ? loadedFile.filePath : undefined
      };
  try {
    await window.bitcrack.startSearch({
      ...rangeOptions,
      workers: useCpuCheckbox.checked ? Number(workersInput.value) : 0,
      gpuDeviceIds,
      bitcrackPath: bitcrackPathInput.value,
      payoutAddress: payoutAddressInput.value.trim()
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
