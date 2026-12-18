#!/usr/bin/env bash
# One-time set-up after cloning: turns on the commit guard and installs the studio's packages.
#   scripts/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
git config core.hooksPath hooks
chmod +x hooks/* scripts/*.sh bin/* 2>/dev/null || true
if [ ! -s .git/info/forbidden ]; then
  echo "Add private words the guard must block to .git/info/forbidden (one per line):"
  echo "  the server address, account and workspace names, email addresses, your home folder path."
  echo "That file stays on this computer and is never committed."
fi
if [ -f package.json ]; then pnpm install --frozen-lockfile 2>/dev/null || pnpm install; fi
echo "set-up done"
