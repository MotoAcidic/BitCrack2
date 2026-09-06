'use strict';

const { execFile } = require('child_process');

// Lists installed NVIDIA GPUs via `nvidia-smi -L` - this only needs the
// NVIDIA driver (not the CUDA Toolkit or a built BitCrack binary), so it
// works for populating a device picker even before BitCrack itself exists
// on this machine. Output looks like:
//   GPU 0: NVIDIA GeForce RTX 4070 Super (UUID: GPU-xxxxxxxx-...)
// Returns [] (not an error) if nvidia-smi isn't found/fails - no NVIDIA GPU,
// or drivers not installed, is a normal outcome here, not a crash.
function listNvidiaGpus() {
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['-L'], { timeout: 10000 }, (err, stdout) => {
      if (err) {
        resolve([]);
        return;
      }
      const gpus = [];
      for (const line of stdout.split('\n')) {
        const match = line.match(/^GPU (\d+): (.+?) \(UUID: (.+)\)/);
        if (match) {
          gpus.push({ id: Number(match[1]), name: match[2], uuid: match[3] });
        }
      }
      resolve(gpus);
    });
  });
}

module.exports = { listNvidiaGpus };
