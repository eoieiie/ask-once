#!/bin/bash
# Starts local Meko, runs one command against it, and stops Meko when the command ends.
# Usage: bash scripts/with_meko.sh <command...>
# Meko is MEKO_BIN if set, else .meko-bin/ in this repo (bash scripts/get_meko.sh puts it there), else `meko` on PATH.
# Its data goes to MEKO_DATA (default .meko-data/ in this repo), made on the first start. Meko's sockets live in the
# data folder and macOS allows 103 bytes for a socket path, so a repo in a deep folder keeps its data in /tmp instead.
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${MEKO_VERSION:-1.20261215.0}"
BIN="${MEKO_BIN:-}"
if [ -z "$BIN" ]; then
  for c in "$REPO/.meko-bin/meko-$VERSION/bin/meko" "$(command -v meko 2>/dev/null || true)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then BIN="$c"; break; fi
  done
fi
if [ -z "$BIN" ] || [ ! -x "$BIN" ]; then echo "Meko is not installed. Run: bash scripts/get_meko.sh (or set MEKO_BIN)" >&2; exit 2; fi
DATA="${MEKO_DATA:-$REPO/.meko-data}"
MPORT="${MEKO_PORT:-7791}"
start_meko() {
  mkdir -p "$DATA"
  MEKO_SECRETS=file MEKO_CALL_HOME=false MEKO_MODELS_OFFLINE=1 "$BIN" serve --data-dir "$DATA" --port "$MPORT" > "$DATA/serve.log" 2>&1 &
  MPID=$!
}
MPID=""
trap 'if [ -n "$MPID" ]; then kill $MPID 2>/dev/null; sleep 1; kill -9 $MPID 2>/dev/null; fi' EXIT
start_meko
for i in 1 2 3 4 5 6; do kill -0 "$MPID" 2>/dev/null || break; grep -q "too deep" "$DATA/serve.log" 2>/dev/null && break; sleep 0.5; done
if [ -z "${MEKO_DATA:-}" ] && grep -q "too deep" "$DATA/serve.log" 2>/dev/null; then
  kill $MPID 2>/dev/null; wait $MPID 2>/dev/null
  DATA="${MEKO_SHORT_ROOT:-/tmp}/meko-ask-once-$(printf %s "$REPO" | cksum | cut -d' ' -f1)"
  echo "This folder is too deep for Meko's sockets, so Meko keeps its data in $DATA" >&2
  start_meko
fi
ready=""
for i in $(seq 1 120); do
  kill -0 "$MPID" 2>/dev/null || break
  if [ -s "$DATA/client.token" ] && curl -s -o /dev/null "http://127.0.0.1:$MPORT/"; then ready=1; break; fi
  sleep 1
done
if [ -z "$ready" ]; then echo "Meko did not start on port $MPORT. Last lines of $DATA/serve.log:" >&2; tail -n 20 "$DATA/serve.log" >&2; exit 3; fi
export MEKO_URL="http://127.0.0.1:$MPORT/mcp" MEKO_TOKEN_FILE="$DATA/client.token" MEKO_VERSION="$VERSION"
cd "$REPO" && "$@"
