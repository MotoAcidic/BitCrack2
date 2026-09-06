'use strict';

const fs = require('fs');
const path = require('path');

const CANDIDATE_NAMES = process.platform === 'win32'
  ? ['cuBitCrack.exe', 'clBitCrack.exe']
  : ['cuBitCrack', 'clBitCrack'];

// Looks for a BitCrack binary the app owner bundled at build time, so a
// recipient of the packaged .exe never has to build or locate one
// themselves. Checked in two places: inside a packaged Electron app's
// resources (see package.json's "extraResources", populated from
// vendor/bitcrack/ at build time), and directly in vendor/bitcrack/ when
// running from source (dev mode, or the plain CLI outside Electron).
function findBundledBitcrack() {
  const dirs = [];
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'bitcrack'));
  dirs.push(path.join(__dirname, '..', 'vendor', 'bitcrack'));

  for (const dir of dirs) {
    for (const name of CANDIDATE_NAMES) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

module.exports = { findBundledBitcrack };
