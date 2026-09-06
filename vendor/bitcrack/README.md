# vendor/bitcrack/

Drop your own compiled [BitCrack](https://github.com/brichard19/BitCrack)
build here before running `npm run gui:build`:

- `cuBitCrack.exe` (CUDA build) and/or `clBitCrack.exe` (OpenCL build)
- any DLLs it depends on at runtime (e.g. `cudart64_*.dll` if your build
  links CUDA dynamically rather than statically) - copy them into this same
  folder alongside the .exe

Everything in this folder (except this README) gets bundled straight into
the packaged .exe's resources, so anyone you hand the built app to gets GPU
support with **zero setup on their end** beyond having an NVIDIA GPU and a
normal driver installed - no CUDA Toolkit, no compiler, no manual path
entry in the GUI. If this folder is empty, the app still works fine; it
just falls back to CPU-only search and hides the GPU picker for anyone
without a GPU, or requires manually setting `--bitcrack-path` for anyone
who wants to point at their own build instead.

This folder's actual binaries are gitignored (see `.gitignore`) - only this
README is tracked, so the folder always exists for `npm run gui:build`'s
`extraResources` step even before you've built anything.
