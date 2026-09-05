'use strict';

const keys = require('./keys');

// Build the set of target hash160s (lowercase hex) to compare candidates
// against. Accepts P2PKH addresses and/or raw hash160 hex directly.
function buildTargetSet({ addresses = [], hash160s = [] }) {
  const set = new Set();
  for (const address of addresses) {
    set.add(keys.addressToHash160(address).toString('hex'));
  }
  for (const h of hash160s) {
    const cleaned = h.startsWith('0x') ? h.slice(2) : h;
    if (!/^[0-9a-fA-F]{40}$/.test(cleaned)) {
      throw new Error(`Invalid hash160 "${h}": expected 40 hex characters`);
    }
    set.add(cleaned.toLowerCase());
  }
  if (set.size === 0) {
    throw new Error('No target address or hash160 provided');
  }
  return set;
}

module.exports = { buildTargetSet };
