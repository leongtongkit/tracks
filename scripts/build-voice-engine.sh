#!/usr/bin/env bash
# Rebuild the singing voice engine from its pinned upstream commit and copy the files Tracks uses
# into src/vendor/chimera.
#
# The engine is CHIMERA by Jameson Hodge (MIT): https://github.com/jamesondh/chimera-vocal-synth
# Its built WebAssembly is checked in, so the site build and CI never need Rust. Run this only to
# check that build or to move to another upstream commit (change COMMIT, then run it).
#
# Needs git and rustup. Usage: scripts/build-voice-engine.sh [work-dir]
set -euo pipefail

REPO=https://github.com/jamesondh/chimera-vocal-synth.git
COMMIT=9ce7771455630d616f29a4aa5cf1e152643ddb75
TOOLCHAIN=1.100.1
TARGET=wasm32-unknown-unknown

OUT="$(cd "$(dirname "$0")/.." && pwd)/src/vendor/chimera"
WORK="${1:-$(mktemp -d)}"
SRC="$WORK/chimera-vocal-synth"

if [ ! -d "$SRC/.git" ]; then
  git clone --quiet "$REPO" "$SRC"
fi
git -C "$SRC" fetch --quiet origin "$COMMIT" 2>/dev/null || true
git -C "$SRC" checkout --quiet --detach "$COMMIT"

rustup toolchain install "$TOOLCHAIN" --profile minimal --target "$TARGET" >/dev/null
CARGO_DIR="${CARGO_HOME:-$HOME/.cargo}"
# map local paths out of the binary, so the build is the same on every machine
(
  cd "$SRC"
  RUSTFLAGS="--remap-path-prefix=$SRC=/chimera --remap-path-prefix=$CARGO_DIR=/cargo" \
    cargo "+$TOOLCHAIN" build --locked -p chimera-wasm --release --target "$TARGET"
)

mkdir -p "$OUT"
cp "$SRC/target/$TARGET/release/chimera_wasm.wasm" "$OUT/chimera.wasm"
cp "$SRC/src/wasm/chimera.ts" "$OUT/"
# two one-line changes to the upstream glue: Tracks imports TypeScript files without their
# extension, and does not have upstream's creature drawings (a type the voice never uses)
sed 's#from "./types.ts"#from "./types"#' "$SRC/src/wasm/wire.ts" > "$OUT/wire.ts"
sed 's#import("../ui/creatureVisuals.ts").CreatureVisual#unknown#' "$SRC/src/wasm/types.ts" > "$OUT/types.ts"
cp "$SRC/public/data/cmudict.txt.gz" "$OUT/cmudict.txt.gz"
cp "$SRC/src/ui/creatureVisuals.ts" "$OUT/creature-visuals.ts"
cp "$SRC/LICENSE" "$OUT/LICENSE"
cp "$SRC/public/data/CMUDICT-LICENSE.txt" "$OUT/CMUDICT-LICENSE.txt"

echo "commit $COMMIT"
shasum -a 256 "$OUT/chimera.wasm" "$OUT/cmudict.txt.gz"
