'use strict';
const fs = require('fs');
const crypto = require('crypto');
const bs58check = require('bs58check');

const COUNT = Number(process.argv[2] || 10_000_000);
const OUT = process.argv[3] || 'big-addrlist.txt';

const out = fs.createWriteStream(OUT);
for (let i = 0; i < COUNT; i++) {
  const hash160 = crypto.randomBytes(20);
  const versioned = Buffer.concat([Buffer.from([0x00]), hash160]);
  const address = bs58check.encode(versioned);
  out.write(address + '\n');
  if (i % 5_000_000 === 0) console.log(`${i.toLocaleString()} / ${COUNT.toLocaleString()}`);
}
out.end(() => {
  const stats = fs.statSync(OUT);
  console.log(`Done: ${OUT} (${(stats.size / 1e9).toFixed(2)} GB, ${COUNT.toLocaleString()} lines)`);
});
