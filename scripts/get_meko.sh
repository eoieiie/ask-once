#!/bin/bash
# Downloads the Meko release this repo is tested with, checks it against the release's SHA256SUMS
# and unpacks it into .meko-bin/ in this repo (ignored by git).
# Meko local runs on Apple Silicon macOS 14+ and on Linux x64 or arm64, and needs about 600 MB of disk.
# Usage: bash scripts/get_meko.sh        (MEKO_VERSION picks another release)
# Exits 2 when this computer cannot run Meko, 3 when a file does not match its checksum, 4 when the release could not be downloaded.
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${MEKO_VERSION:-1.20261215.0}"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) PLATFORM=darwin-arm64 ;;
  Linux-x86_64) PLATFORM=linux-x64 ;;
  Linux-aarch64|Linux-arm64) PLATFORM=linux-arm64 ;;
  *) echo "Meko local needs Apple Silicon macOS or Linux x64/arm64. Use Meko Cloud here: see README, Run it." >&2; exit 2 ;;
esac
URL="https://github.com/yugabyte/meko/releases/download/meko-v$VERSION"
FILE="meko-$VERSION-$PLATFORM.tar.gz"
DEST="$REPO/.meko-bin"
mkdir -p "$DEST"
if [ ! -x "$DEST/meko-$VERSION/bin/meko" ]; then
  if ! curl -fsSL -o "$DEST/SHA256SUMS" "$URL/SHA256SUMS" || ! curl -fsSL -o "$DEST/$FILE" "$URL/$FILE"; then
    echo "Could not download Meko $VERSION from $URL" >&2
    echo "The guided demo runs without it: ASK_ONCE_DEMO=1 ASK_ONCE_STORE=double PORT=7811 node src/server.ts" >&2
    exit 4
  fi
  want="$(awk -v f="$FILE" '$2 == f { print $1 }' "$DEST/SHA256SUMS")"
  got="$( (shasum -a 256 "$DEST/$FILE" 2>/dev/null || sha256sum "$DEST/$FILE") | cut -d' ' -f1)"
  if [ -z "$want" ] || [ "$want" != "$got" ]; then echo "SHA-256 of $FILE does not match the release's SHA256SUMS" >&2; exit 3; fi
  tar -xzf "$DEST/$FILE" -C "$DEST"
  rm -f "$DEST/$FILE"
fi
echo "Meko $VERSION is ready: $DEST/meko-$VERSION/bin/meko"
