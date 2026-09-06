'use strict';

// Minimal BIP173 bech32 decoder, just enough to extract the hash160 from a
// native SegWit v0 P2WPKH address ("bc1q...") - the same hash160-of-pubkey
// relationship as a classic P2PKH address, just a different text encoding,
// so it plugs into the exact same match-against-candidate-pubkey logic.
// Deliberately doesn't support bech32m (taproot/v1+, no single-pubkey
// hash160 to match against) or P2SH ("3..." addresses) - P2SH's hash160 is
// of a script, not a pubkey, so it can never be reached by this tool's
// search model except for the specific P2SH-wrapped-SegWit template, which
// isn't implemented here. Reference implementation: BIP173's own published
// algorithm (Pieter Wuille/Sipa) - self-tested against its official test
// vectors in test/keys.selftest.js.

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >>> i) & 1) chk ^= GEN[i];
    }
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const result = [];
  for (let i = 0; i < hrp.length; i++) result.push(hrp.charCodeAt(i) >>> 5);
  result.push(0);
  for (let i = 0; i < hrp.length; i++) result.push(hrp.charCodeAt(i) & 31);
  return result;
}

function verifyChecksum(hrp, data) {
  return polymod(hrpExpand(hrp).concat(data)) === 1;
}

function decode(address) {
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) return null;
  const str = address.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1 || pos + 7 > str.length || str.length > 90) return null;
  const hrp = str.slice(0, pos);
  const data = [];
  for (const c of str.slice(pos + 1)) {
    const v = CHARSET.indexOf(c);
    if (v === -1) return null;
    data.push(v);
  }
  if (!verifyChecksum(hrp, data)) return null;
  return { hrp, data: data.slice(0, -6) };
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || value >> fromBits !== 0) return null;
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) ret.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || (acc << (toBits - bits)) & maxv) {
    return null;
  }
  return ret;
}

// Returns a 20-byte hash160 Buffer for a mainnet native-SegWit-v0 P2WPKH
// address, or null if the address isn't one (wrong network, wrong witness
// version, wrong program length, or just not bech32 at all).
function segwitV0P2WPKHToHash160(address) {
  const decoded = decode(address);
  if (!decoded || decoded.hrp !== 'bc') return null;
  const [version, ...rest] = decoded.data;
  if (version !== 0) return null;
  const program = convertBits(rest, 5, 8, false);
  if (!program || program.length !== 20) return null;
  return Buffer.from(program);
}

module.exports = { segwitV0P2WPKHToHash160 };
