#!/bin/bash
# What the container runs: the desk, on the Meko inside the image. If Meko's release page did not answer while the image
# was built, the guided demo still runs, with its memory in the program, and the foot of each page says "Memory: this demo".
cd "$(dirname "$0")/.."
if [ -n "${ASK_ONCE_DEMO:-}" ] && [ -z "${MEKO_BIN:-}" ] && ! ls .meko-bin/*/bin/meko > /dev/null 2>&1; then
  echo "No Meko in this image, so the guided demo keeps its memory in the program" >&2
  ASK_ONCE_STORE=double exec node src/server.ts
fi
exec bash scripts/with_meko.sh node src/server.ts
