'use strict';

const crypto = require('crypto');
const secp256k1 = require('secp256k1');
const bs58check = require('bs58check');

const MAINNET_P2PKH_VERSION = 0x00;
const MAINNET_WIF_VERSION = 0x80;

// The secp256k1 group order, n. Valid private keys are in [1, N-1].
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function bigIntToPrivKeyBuffer(privKey) {
  let hex = privKey.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  hex = hex.padStart(64, '0');
  return Buffer.from(hex, 'hex');
}

function privKeyBufferToBigInt(buf) {
  return BigInt('0x' + buf.toString('hex'));
}

// The generator point G, i.e. the public key for private key 1.
const G_COMPRESSED = secp256k1.publicKeyCreate(bigIntToPrivKeyBuffer(1n), true);

function pubKeyFromPrivKey(privKeyBuf, compressed) {
  return secp256k1.publicKeyCreate(privKeyBuf, compressed);
}

// EC point addition: pubKey + G, i.e. the public key one step ahead in the
// sequence. Used to walk a range without a full scalar multiplication per step.
function nextPubKey(pubKeyCompressed) {
  return secp256k1.publicKeyCombine([pubKeyCompressed, G_COMPRESSED], true);
}

function hash160(buf) {
  const sha = crypto.createHash('sha256').update(buf).digest();
  return crypto.createHash('ripemd160').update(sha).digest();
}

function pubKeyToHash160(pubKeyCompressed) {
  const uncompressed = secp256k1.publicKeyConvert(pubKeyCompressed, false);
  return {
    compressed: hash160(Buffer.from(pubKeyCompressed)),
    uncompressed: hash160(Buffer.from(uncompressed))
  };
}

function hash160ToAddress(hash160Buf) {
  return bs58check.encode(Buffer.concat([Buffer.from([MAINNET_P2PKH_VERSION]), hash160Buf]));
}

function addressToHash160(address) {
  const decoded = bs58check.decode(address);
  if (decoded[0] !== MAINNET_P2PKH_VERSION) {
    throw new Error(`Unsupported address version byte 0x${decoded[0].toString(16)} (expected P2PKH 0x00) for address ${address}`);
  }
  return Buffer.from(decoded.subarray(1));
}

function privKeyToWIF(privKeyBuf, compressed) {
  const payload = compressed
    ? Buffer.concat([Buffer.from([MAINNET_WIF_VERSION]), privKeyBuf, Buffer.from([0x01])])
    : Buffer.concat([Buffer.from([MAINNET_WIF_VERSION]), privKeyBuf]);
  return bs58check.encode(payload);
}

// Full derivation from a private key (as BigInt) to every representation
// someone would want when a match is found.
function derive(privKeyBigInt) {
  const privKeyBuf = bigIntToPrivKeyBuffer(privKeyBigInt);
  const pubCompressed = pubKeyFromPrivKey(privKeyBuf, true);
  const pubUncompressed = secp256k1.publicKeyConvert(pubCompressed, false);
  const hashes = pubKeyToHash160(pubCompressed);
  return {
    privateKeyDecimal: privKeyBigInt.toString(),
    privateKeyHex: privKeyBuf.toString('hex'),
    privateKeyHexPlain: privKeyBigInt.toString(16),
    wifCompressed: privKeyToWIF(privKeyBuf, true),
    wifUncompressed: privKeyToWIF(privKeyBuf, false),
    publicKeyCompressedHex: Buffer.from(pubCompressed).toString('hex'),
    publicKeyUncompressedHex: Buffer.from(pubUncompressed).toString('hex'),
    addressCompressed: hash160ToAddress(hashes.compressed),
    addressUncompressed: hash160ToAddress(hashes.uncompressed)
  };
}

module.exports = {
  N,
  bigIntToPrivKeyBuffer,
  privKeyBufferToBigInt,
  pubKeyFromPrivKey,
  nextPubKey,
  hash160,
  pubKeyToHash160,
  hash160ToAddress,
  addressToHash160,
  privKeyToWIF,
  derive
};
