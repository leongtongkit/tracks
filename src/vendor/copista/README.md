# copista-2m music-symbol detector (vendored, converted to ONNX)

The sheet-music symbol detector `copista-2m` by KobiMusic (https://kobi.music), Apache License 2.0.
Tracks' "Scan a page" runs it in the browser, in its own worker, only when the button is pressed.

| | |
|---|---|
| Code | https://github.com/kobimusic/copisteria at commit `9d7583ff83e365b189eca52ba8d162a53f3ed848` |
| Weights | https://huggingface.co/kobimusic/copista-2m at revision `c37d89e1e52edc95c1a73bda0aea5f2f71a9c763`, file `small/v7_obj-recall_best.pt`, sha256 `b6dd1d9e0431e267f088ab5a2201c102920cd3da806f77950c9df6217aeb76e4` |
| `copista2m_trunk.onnx` | 6,707,366 bytes, sha256 `0944b64e8020e344abf551255364ef44fb90c73cf18897f690c5846956558c5b` |
| `copista2m_verifier.onnx` | 992,318 bytes, sha256 `48f2a35b4be00b7fcf00918ce44f2e3a96a7b8b07724acf46d0c0883d1ad5301` |
| `classes.json` | the 270 class names in the model's order, sha256 `8cb0ba6557e828e817a68b64f23e73464f669ef5a41c69c008c5ecee36ae85de` |
| Licence | Apache License 2.0 (`LICENSE`, copied from the weights repository). The weights' `NOTICE` says: "Credit KobiMusic and link the repository above in any work that uses or is derived from these weights, and keep this NOTICE file with it, as section 4(d) of the Apache License 2.0 asks." The repository is https://huggingface.co/kobimusic/copista-2m. |

Files: the two ONNX models, `classes.json`, `LICENSE`, `NOTICE` (both verbatim), `convert.py` (how the ONNX
files were made, and the reference decode).

## Changes (Apache-2.0 section 4b)

The weights are unchanged. The model was converted to ONNX and split into two files: a convolutional trunk and a
small transformer verifier. Peak picking, the sampling of region features, and non-maximum suppression, which sit
between the two halves in the original code, run in the site's own code instead. The verifier's attention is
written with plain matrix operations so the number of candidates can vary.

## How the ONNX files were made

`convert.py` loads the checkpoint with `torch.load(weights_only=True)`, which works for this file (a dict of
tensors, the class list and the architecture name; no code), builds upstream's `obj-recall` model
(`PeakRelational`, 1.92 million weights) from it, and exports with opset 17, fp32.

- `copista2m_trunk.onnx`: input `image` [1,1,H,W] (grayscale 0..1, white = 1, H and W multiples of 32) gives
  `f` [1,64,H/4,W/4], `obj` [1,1,H/4,W/4] (logits) and `reg` [1,4,H/4,W/4].
- `copista2m_verifier.onnx`: inputs `feats` [1,n,640] (the 3x3 RoI features, 576 values in torch's channel-major
  order, then the 64-value centre feature) and `cells` [1,n,2] (cy, cx) give `cls` [1,n,271] (270 classes plus
  background), `refine` [1,n,4] and `attr` [1,n,71].

The page is prepared as upstream does: staff space from the ink, scaled so the long side is
`clamp(640, 4096, round(long_side * 10.6 / staff_space / 32) * 32)` pixels (Lanczos), padded with white to a
multiple of 32. `decode_reference()` in `convert.py` is the whole decode in numpy: 3x3 max-pool peaks of
sigmoid(`obj`) above 0.025 (top 4000), `roi_align` 3x3 (aligned, sampling ratio 2, scale 1/4) on the dense box
from `reg`, the verifier, score = peak x best class probability, box refined, keep score above 0.05,
per-class NMS at IoU 0.7.

`convert.py` checks the ONNX files against PyTorch (max difference below 1e-3; measured under 3e-5) and the numpy
decode against upstream's `Detector` on real pages (same detections, boxes within 1 px, same attributes). The test
pages were rendered from a public-domain score PDF from the Mutopia Project (not stored here).

    uv run --python 3.12 --with torch==2.5.1 --with torchvision==0.20.1 --with onnx --with onnxruntime \
      --with numpy --with pillow --with scipy --with opencv-python-headless \
      python3 -I convert.py <copisteria checkout at the commit above> small/v7_obj-recall_best.pt out/ page1.png page2.png

The ONNX files run on onnxruntime-web (MIT, see `../onnxruntime-web/`).
