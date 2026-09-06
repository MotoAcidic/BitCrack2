'use strict';

// Regenerates data/puzzles.json from btcpuzzle.info's own embedded page data
// (the __NEXT_DATA__ script tag on https://btcpuzzle.info/puzzle) - a real
// dataset covering all 160 puzzles, not just a hand-picked few. Two sources
// on that one page, cross-used here because they disagree in practice:
//   - pageProps.puzzles[]  - per-puzzle metadata (address, solved flag, the
//     private key once solved) - but its own "reward" field is unreliable:
//     several currently-unsolved puzzles (74, 76, 77 as of this writing)
//     show reward 0 there even though real BTC sits at the address, almost
//     certainly a site-side display bug, not reality.
//   - pageProps.balances{}  - real on-chain balance per address (looked up
//     from the blockchain itself), keyed by address, complete for all 160.
// So: address/solved/privateKey come from `puzzles[]`, but reward (BTC) is
// computed from `balances[address].final_balance` (satoshis), not from
// puzzles[].reward. Every address/range pair is cross-checked against this
// project's own rangeForPuzzle() formula - if a mismatch is found, IT bails
// rather than silently writing a wrong entry.
//
// Usage: node scripts/generate-puzzles.js [path-to-saved-page.html]
// With no argument, fetches https://btcpuzzle.info/puzzle live.

const fs = require('fs');
const path = require('path');
const https = require('https');
const { rangeForPuzzle } = require('../src/range');

const OUTPUT_PATH = path.join(__dirname, '..', 'data', 'puzzles.json');

function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchHtml(res.headers.location).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`GET ${url} failed: HTTP ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

function extractNextData(html) {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
  if (!match) throw new Error('Could not find __NEXT_DATA__ on the page - the site\'s markup may have changed.');
  return JSON.parse(match[1]);
}

async function main() {
  const htmlPath = process.argv[2];
  const html = htmlPath
    ? fs.readFileSync(htmlPath, 'utf8')
    : await fetchHtml('https://btcpuzzle.info/puzzle');

  const nextData = extractNextData(html);
  const { puzzles, balances } = nextData.props.pageProps;
  if (!Array.isArray(puzzles) || puzzles.length === 0) {
    throw new Error('Page data had no puzzles array - format may have changed.');
  }

  const result = [];
  const mismatches = [];
  const seenAddresses = new Set();

  for (const p of puzzles) {
    const id = p.id;
    const address = p.targetWalletAddress;
    const solved = !!p.isCompleted;

    const { start, end } = rangeForPuzzle(id);
    const expectedStart = start.toString(16);
    const expectedEnd = end.toString(16);
    if (p.hexStart.toString().toLowerCase() !== expectedStart || p.hexEnd.toString().toLowerCase() !== expectedEnd) {
      mismatches.push(`puzzle ${id}: site range [${p.hexStart}, ${p.hexEnd}] != computed [${expectedStart}, ${expectedEnd}]`);
    }
    if (seenAddresses.has(address)) mismatches.push(`puzzle ${id}: duplicate address ${address}`);
    seenAddresses.add(address);

    const bal = balances[address];
    const rewardBtc = bal ? Math.round((bal.final_balance / 1e8) * 1e8) / 1e8 : 0;

    const entry = { id, address, solved, reward: rewardBtc };
    if (solved && p.privateKey) entry.privateKeyHex = p.privateKey;
    result.push(entry);
  }

  if (mismatches.length > 0) {
    console.error(`Refusing to write - ${mismatches.length} inconsistency(ies) found:`);
    for (const m of mismatches.slice(0, 20)) console.error(`  ${m}`);
    process.exit(1);
  }

  result.sort((a, b) => a.id - b.id);
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(result, null, 2) + '\n');
  console.log(`Wrote ${result.length} puzzles to ${OUTPUT_PATH}`);
  console.log(`Solved: ${result.filter((p) => p.solved).length}, unsolved: ${result.filter((p) => !p.solved).length}`);
  console.log(`Unsolved with a real on-chain balance: ${result.filter((p) => !p.solved && p.reward > 0).length}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
