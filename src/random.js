'use strict';

const crypto = require('crypto');

// Uniform random BigInt in [min, max] via rejection sampling (no modulo bias).
function randomBigIntInRange(min, max) {
  const span = max - min + 1n;
  const byteLength = Math.max(1, Math.ceil(span.toString(2).length / 8));
  const maxValidMultiple = (2n ** BigInt(byteLength * 8) / span) * span;
  while (true) {
    const bytes = crypto.randomBytes(byteLength);
    const candidate = BigInt('0x' + bytes.toString('hex'));
    if (candidate < maxValidMultiple) {
      return min + (candidate % span);
    }
  }
}

module.exports = { randomBigIntInRange };
