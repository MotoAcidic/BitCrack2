#!/bin/bash
# Installs the standalone bitcrack2 Linux binary as a systemd daemon.
# Usage: sudo ./install.sh [path-to-bitcrack2-binary]
# (default path-to-bitcrack2-binary: ./bitcrack2, next to this script)
set -e

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this as root: sudo ./install.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BINARY_SRC="${1:-$SCRIPT_DIR/bitcrack2}"

if [ ! -f "$BINARY_SRC" ]; then
  echo "Can't find a bitcrack2 binary at $BINARY_SRC" >&2
  echo "Build one first (npm run cli:build:linux in the source repo) or pass its path as an argument." >&2
  exit 1
fi

if ! id -u bitcrack2 &>/dev/null; then
  useradd --system --no-create-home --shell /usr/sbin/nologin bitcrack2
  echo "Created system user 'bitcrack2' (no login, no home directory - it only ever runs this one binary)."
fi

install -Dm755 "$BINARY_SRC" /opt/bitcrack2/bitcrack2
mkdir -p /var/lib/bitcrack2
chown bitcrack2:bitcrack2 /var/lib/bitcrack2

mkdir -p /etc/bitcrack2
if [ ! -f /etc/bitcrack2/bitcrack2.env ]; then
  cp "$SCRIPT_DIR/bitcrack2.env.example" /etc/bitcrack2/bitcrack2.env
  echo "Wrote /etc/bitcrack2/bitcrack2.env (default: --puzzle 71 --workers 8) - edit this to pick your own puzzle/workers."
else
  echo "/etc/bitcrack2/bitcrack2.env already exists - left as-is (edit it directly to change puzzle/workers)."
fi

cp "$SCRIPT_DIR/bitcrack2.service" /etc/systemd/system/bitcrack2.service
systemctl daemon-reload
systemctl enable bitcrack2

echo ""
echo "Installed. Next steps:"
echo "  1. Edit /etc/bitcrack2/bitcrack2.env to choose your puzzle/workers (or GPU - see the comments in that file)."
echo "  2. sudo systemctl start bitcrack2"
echo "  3. journalctl -u bitcrack2 -f     # watch it run"
echo ""
echo "found.txt and checkpoints live in /var/lib/bitcrack2 (owned by the 'bitcrack2' system user)."
