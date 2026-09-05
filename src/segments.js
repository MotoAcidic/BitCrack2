'use strict';

// A "segment" is a real, inclusive BigInt range {from, to} (from <= to).
// These helpers treat an ordered list of segments as one virtual
// concatenation and split that concatenation into `count` contiguous
// virtual chunks - each returned as the list of real segment pieces
// (usually 1, more only where a chunk boundary lands inside a gap between
// segments) it's made of, covering every key in every input segment exactly
// once. This is the one place that has to get exhaustiveness/no-duplication
// right, since a bug here is the worst failure mode for this tool: silently
// skipping the actual key.

function segmentLength(seg) {
  return seg.to - seg.from + 1n;
}

function totalLength(segments) {
  return segments.reduce((sum, s) => sum + segmentLength(s), 0n);
}

// Returns up to `count` chunks (fewer if there aren't enough keys to give
// every chunk at least 1), each an array of {from, to} real sub-ranges in
// order. A single-segment input degenerates to exactly what range.js's
// splitRange used to do directly (each chunk has exactly one part).
function splitSegments(segments, count) {
  const total = totalLength(segments);
  const base = total / BigInt(count);
  const remainder = total % BigInt(count);

  let segIdx = 0;
  let cursor = segments.length ? segments[0].from : 0n;
  const chunks = [];

  for (let i = 0; i < count; i++) {
    const size = base + (BigInt(i) < remainder ? 1n : 0n);
    if (size <= 0n) continue;

    let remaining = size;
    const parts = [];
    while (remaining > 0n) {
      const seg = segments[segIdx];
      const availableInSeg = seg.to - cursor + 1n;
      const take = remaining < availableInSeg ? remaining : availableInSeg;
      parts.push({ from: cursor, to: cursor + take - 1n });
      cursor += take;
      remaining -= take;
      if (cursor > seg.to) {
        segIdx++;
        if (segIdx < segments.length) cursor = segments[segIdx].from;
      }
    }
    chunks.push(parts);
  }
  return chunks;
}

module.exports = { segmentLength, totalLength, splitSegments };
