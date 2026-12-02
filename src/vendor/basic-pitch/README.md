# Basic Pitch model (vendored)

Spotify's audio-to-notes model, from https://github.com/spotify/basic-pitch (Apache-2.0,
Copyright 2022 Spotify AB). Tracks' "Turn into notes" runs it in the browser, in its own worker,
only when the button is pressed.

| | |
|---|---|
| Upstream commit | `fa5997af0a8210982619003269994a1be25eddf3` (2025-11-13, v0.4.0) |
| Upstream path | `basic_pitch/saved_models/icassp_2022/nmp.onnx` |
| `nmp.onnx` | 230,444 bytes, sha256 `2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec` |

Files: `nmp.onnx` (the model, unchanged), `LICENSE` and `NOTICE` (copied from the same commit).

The model runs on onnxruntime-web (MIT, see `../onnxruntime-web/`), the same ONNX file Basic Pitch's
own Python package uses with its ONNX back end. The steps around the model (cutting the audio into
windows, joining the outputs, and turning the note and onset grids into notes) are ported from
`basic_pitch/inference.py` and `basic_pitch/note_creation.py` at the same commit into
`src/daw/pitch/basic-pitch.ts`, with the defaults of its `predict()`: onset threshold 0.5, frame
threshold 0.3, shortest note 127.7 ms, the melodia step on, no pitch bends.

Why onnxruntime-web and not Spotify's JavaScript package (`@spotify/basic-pitch`): that package
runs a TensorFlow.js copy of the model and depends on `@tensorflow/tfjs` 3.x and `@tonejs/midi`;
onnxruntime-web runs the very ONNX file the Python reference uses, so the two can be compared
note for note.
