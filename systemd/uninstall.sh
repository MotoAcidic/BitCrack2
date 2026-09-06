#!/bin/bash
# Removes the bitcrack2 systemd daemon. Leaves /var/lib/bitcrack2 (your
# found.txt and checkpoints) and /etc/bitcrack2/bitcrack2.env (your config)
# in place unless you pass --purge, since those are exactly the things you'd
# hate to lose by accident.
set -e

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this as root: sudo ./uninstall.sh" >&2
  exit 1
fi

systemctl stop bitcrack2 2>/dev/null || true
systemctl disable bitcrack2 2>/dev/null || true
rm -f /etc/systemd/system/bitcrack2.service
systemctl daemon-reload

rm -f /opt/bitcrack2/bitcrack2
rmdir /opt/bitcrack2 2>/dev/null || true

if [ "$1" = "--purge" ]; then
  rm -rf /var/lib/bitcrack2 /etc/bitcrack2
  userdel bitcrack2 2>/dev/null || true
  echo "Purged: also removed found.txt/checkpoints, config, and the bitcrack2 system user."
else
  echo "Service removed. Your data (/var/lib/bitcrack2) and config (/etc/bitcrack2) were kept - re-run with --purge to remove those too."
fi
