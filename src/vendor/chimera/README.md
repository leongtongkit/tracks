# CHIMERA voice engine (vendored)

The singing voice engine from https://github.com/jamesondh/chimera-vocal-synth (MIT, Jameson Hodge),
built from a pinned commit so the site build needs no Rust toolchain.

| | |
|---|---|
| Upstream commit | `30f0e9377bfe58ef5c90a3efe5e08bbfd3eb04ef` |
| Rust toolchain | 1.100.1, target `wasm32-unknown-unknown` |
| `chimera.wasm` | 1,306,807 bytes, sha256 `7051fbebf2f932f99ff98f62320070575b9901a36ab62acefac336ec248fe2e9` |
| `cmudict.txt.gz` | 868,793 bytes, sha256 `336293a10a93c3ba183483308a22eab8e2b6a5e1ac91262dd0d3d4b85da285b5` |
| `mandarin.txt.gz` | 207,607 bytes, sha256 `15529cebf851d13def12c14eb94bbc0f088f324c497a120db5cbe0dd0137853d` |

Files: `chimera.wasm` (the engine), `chimera.ts`, `wire.ts` and `types.ts` (its JavaScript interface),
`creature-visuals.ts` (how the site draws its four creatures in 2D: outlines, airways and sound sources, used by the
creature panel, which loads only when a creature clip opens),
`cmudict.txt.gz` (the CMU Pronouncing Dictionary), `mandarin.txt.gz` (the Mandarin pinyin word list,
loaded only for Chinese lyrics), `LICENSE`, `CMUDICT-LICENSE.txt` and `MANDARIN-PINYIN-LICENSE.txt`.

## Rebuilding

```
scripts/build-voice-engine.sh
```

The script clones the upstream repository, checks out the pinned commit, builds the engine with the
pinned toolchain (paths are remapped, so the output does not depend on where it was built) and
copies the files here. Two edits are made to the interface so it type-checks inside this project:
`wire.ts` imports `./types` without the `.ts` extension, and the one UI-only type in `types.ts`
(`CreatureVisual`) becomes `unknown`. A rebuild from the same commit gives the same `chimera.wasm`.

To move to a newer upstream commit, change `COMMIT` in the script, rebuild, run `npm test` (the voice
tests render real singing with this engine), and update the table above, `ENGINE_BUILD` in
`src/daw/voice/renderer.ts` (so saved songs re-render) and `THIRD_PARTY_NOTICES.md`.
