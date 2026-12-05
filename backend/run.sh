#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# On NixOS, pip wheels like duckdb need libstdc++.so.6 in LD_LIBRARY_PATH
if [[ -d /nix/store ]]; then
  GCC_LIB_DIR=$(ls -d /nix/store/*-gcc-*-lib/lib 2>/dev/null | head -n 1 || true)
  if [[ -n "${GCC_LIB_DIR}" ]]; then
    export LD_LIBRARY_PATH="${GCC_LIB_DIR}:${LD_LIBRARY_PATH:-}"
  fi
fi

cd "${SCRIPT_DIR}"
exec "${SCRIPT_DIR}/.venv/bin/uvicorn" app.main:app \
  --app-dir "${SCRIPT_DIR}" \
  --reload-dir "${SCRIPT_DIR}/app" \
  --host 127.0.0.1 \
  --port 8000 \
  --reload
