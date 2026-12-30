#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

NODE_BIN=""
for candidate in \
  "${SCRIPT_DIR}/runtime/linux-x64/bin/node" \
  "${SCRIPT_DIR}/runtime/darwin-arm64/bin/node" \
  "${SCRIPT_DIR}/runtime/darwin-x64/bin/node"; do
  if [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node)"
fi

"$NODE_BIN" "${SCRIPT_DIR}/app/launcher.mjs" stop
