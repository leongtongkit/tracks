# Beat This! model (vendored, converted to ONNX)

The beat and downbeat tracker of the Institute of Computational Perception, JKU Linz, from
https://github.com/CPJKU/beat_this (MIT, Copyright (c) 2024 Institute of Computational Perception,
JKU Linz, Austria). Tracks' "Line up bars" runs its `small0` model in the browser, in its own worker,
only when the button is pressed.

| | |
|---|---|
| Upstream commit | `b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c` (2026-05-28) |
| Checkpoint | `small0.ckpt` from upstream's checkpoint host (`CHECKPOINT_URL` in `beat_this/inference.py`), sha256 `6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b` |
| `beat_this_small0.onnx` | 9,274,703 bytes, sha256 `c28522084179eab9c4cd6f420f1abe4f101eb884ba500ad65ceb6733a93b8747` |
| Licence | upstream's README, section "License": "The code and the published model weights are released under the MIT license." It adds that some training files are copyrighted or under limited Creative Commons licences, and that users should assess whether this matters for their use. |

Files: `beat_this_small0.onnx` (the model), `LICENSE` (copied from the same commit), `convert.py`
(how the ONNX file was made).

## How the ONNX file was made

`convert.py` loads the checkpoint with `torch.load(weights_only=True)`, builds upstream's `BeatThis`
model from the checkpoint's own hyper-parameters (transformer width 128, 6 layers, 2.1 million
weights), and exports it with `torch.onnx.export` (opset 17, the frame count left free). Input
`spect` is the log-mel spectrogram, shape (1, frames, 128); outputs `beat` and `downbeat` are the
logits per 20 ms frame, shape (1, frames). The weights are not changed. It then runs the ONNX file
and the PyTorch model on the same inputs of 50 to 1,500 frames: they agree within 1e-5.

    uv run --python 3.12 --with torch==2.5.1 --with torchaudio==2.5.1 --with einops \
      --with rotary-embedding-torch==0.6.4 --with onnx --with onnxruntime \
      python3 -I convert.py <beat_this checkout at the commit above> small0.ckpt beat_this_small0.onnx

The steps around the model (the spectrogram, the 30 s chunks and joining them, picking the beats)
are ported from `beat_this/preprocessing.py`, `beat_this/inference.py` and
`beat_this/model/postprocessor.py` at the same commit into `src/daw/tempo/beat-this.ts`, with
upstream's defaults (the "minimal" post-processing, no DBN). The audio is resampled to 22,050 Hz with
a filter shaped like soxr's "HQ" one, which upstream uses (`SOXR_HQ` in `src/daw/pitch/resample.ts`).
It runs on onnxruntime-web (MIT, see `../onnxruntime-web/`).
