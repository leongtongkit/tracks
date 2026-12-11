# LV-Chordia chord-recognition model (vendored)

Serves chord detection for "Show chords" from this site's own files — nothing
is fetched from Hugging Face or any third party at runtime.

- `lv_chordia.onnx` — the five-model ensemble ONNX export (9.6 MB)
- `chords.json` — the 301-state submission chord dictionary
- `dsp/` — `manifest.json` plus 100 tuning plans (`plan-NN.json` + `plan-NN.bin`, 3.9 MB)

Source: https://huggingface.co/openmirlab/lv-chordia-onnx at revision
`30ca3b290eeed981539a6c8a757da18613972b21` (every file's SHA-256 is checked by
the runtime in `src/daw/chords/` before use).

Licences: the model and its JavaScript runtime are MIT (`LICENSE`, Copyright
(c) 2019 Junyan Jiang, Ke Chen, Wei Li, Gus Xia; Package Maintainers 2025);
the DSP tables derive from librosa (`LICENSE.librosa`, ISC); see
`THIRD_PARTY_NOTICES.md`. The upstream runtime's optional Soxr WASM boundary
(LGPL) is NOT shipped: the app passes its own soxr-port resampler instead.
