#!/bin/bash
# Builds a standalone Linux CLI executable (no Node.js needed at runtime -
# it bundles a Node binary and this project's own JS/native addon together).
# Run this ON Linux itself (a real machine, or WSL2 on Windows) - not cross-
# compiled from Windows, since the native secp256k1 addon is platform-
# specific and needs node_modules actually installed on this OS to pick up
# the right prebuild. Verified end-to-end on Ubuntu 24.04 (WSL2): a real
# search finds a known key correctly, SIGTERM triggers a clean checkpoint
# save/exit (same as Ctrl+C), --list-gpus detects a real NVIDIA GPU.
set -e
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ ! -d node_modules ] || [ ! -d node_modules/@yao-pkg ]; then
  echo "Installing dependencies (including @yao-pkg/pkg, the packager)..."
  npm install
fi

npm run cli:build:linux

echo ""
echo "Built: dist-linux/bitcrack2 ($(du -h dist-linux/bitcrack2 | cut -f1))"
echo "Test it:"
echo "  ./dist-linux/bitcrack2 --list-puzzles --unsolved-only"
echo "  ./dist-linux/bitcrack2 --puzzle-info 71"
echo ""
echo "To run it as a systemd daemon instead of a one-off command, see systemd/install.sh."
