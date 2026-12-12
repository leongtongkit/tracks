"""Convert the copista-2m music-symbol detector (KobiMusic, Apache-2.0) to two ONNX files for the browser.
usage: python3 -I convert.py <copisteria checkout at the pinned commit> <checkpoint.pt> <outdir> [<page image> ...]
Writes copista2m_trunk.onnx, copista2m_verifier.onnx and classes.json to <outdir>.
The checkpoint is read with torch.load(weights_only=True) when that works, else weights_only=False (README says which).

The model is split in two because the work between its halves (picking peaks, sampling a 3x3 grid of features
under each candidate box, non-maximum suppression) is data-dependent and runs in the site's own code:
  trunk     image [1,1,H,W] (H, W multiples of 32) -> f [1,64,H/4,W/4], obj [1,1,H/4,W/4] logits, reg [1,4,H/4,W/4]
  verifier  feats [1,n,640] (3x3 roi_align features, 576 values in torch's channel-major order, then the 64-value
            centre feature) + cells [1,n,2] (cy, cx) -> cls [1,n,271] logits, refine [1,n,4], attr [1,n,71]
decode_reference() below is a plain-numpy version of the model's decode (arch2.PeakRelational.decode_out); it is the
written-down spec for the TypeScript port. The checks compare the ONNX files with torch, and the numpy decode with
copisteria.detect.Detector on real page images. Prints a JSON summary; exits 1 if a check fails."""
import hashlib, json, math, os, subprocess, sys
import numpy as np

TARGET_SP = 10.6   # staff space (px) a page is scaled to at the model input
PEAK_MIN = 0.025   # sigmoid(obj) must exceed this to be a candidate (conf 0.05 * 0.5)
K_PEAKS = 4000     # candidates carried to the verifier
CONF = 0.05        # final score threshold
NMS_IOU = 0.7      # per class
STRIDE = 4


# ---------------------------------------------------------------------------------------------------------------
# The reference decode (numpy + onnxruntime). Input: the page as float32 [h,w] in 0..1 (white = 1) at the model's scale.

def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def pad_page(arr):
    """Pad with white (1.0) at the bottom and right to multiples of 32 -> float32 [1,1,H,W]."""
    h, w = arr.shape
    H, W = math.ceil(h / 32) * 32, math.ceil(w / 32) * 32
    x = np.ones((1, 1, H, W), np.float32)
    x[0, 0, :h, :w] = arr
    return x


def pick_peaks(obj_logit, k=K_PEAKS, thresh=PEAK_MIN):
    """obj_logit [H,W] -> (cy, cx, s) of the cells that are the maximum of their 3x3 neighbourhood (ties count as
    maxima) with sigmoid > thresh, strongest k first. Borders: the pool sees only cells inside the map."""
    p = sigmoid(obj_logit.astype(np.float32))
    H, W = p.shape
    q = np.pad(p, 1, constant_values=-np.inf)
    pooled = np.max([q[dy:dy + H, dx:dx + W] for dy in range(3) for dx in range(3)], axis=0)
    hm = np.where(p == pooled, p, 0.0).reshape(-1)
    idx = np.argsort(-hm, kind="stable")[:k]
    idx = idx[hm[idx] > thresh]
    return idx // W, idx % W, hm[idx]


def roi_align_3x3(f, boxes):
    """torchvision.ops.roi_align(f, boxes, (3,3), spatial_scale=1/4, sampling_ratio=2, aligned=True) in numpy.
    f [C,H,W]; boxes [n,4] x1,y1,x2,y2 in model-input pixels -> [n, C*9] (channel-major, then row, then column)."""
    C, H, W = f.shape
    n = len(boxes)
    b = boxes.astype(np.float64) / STRIDE - 0.5            # aligned=True: shift half a cell
    x1, y1 = b[:, 0], b[:, 1]
    bw, bh = (b[:, 2] - b[:, 0]) / 3, (b[:, 3] - b[:, 1]) / 3   # one bin (no min size of 1 when aligned)
    # sample positions: bin p, sample i (of 2) -> start + p*bin + (i + 0.5) * bin / 2
    pos = (np.arange(3)[:, None] + (np.arange(2)[None] + 0.5) / 2).reshape(-1)    # [6] in bin units
    ys = y1[:, None] + pos[None] * bh[:, None]              # [n,6]
    xs = x1[:, None] + pos[None] * bw[:, None]

    def axis(v, size):
        """Per sample: low index, high index, weight of the high one, validity (outside [-1, size] samples count 0)."""
        ok = (v >= -1) & (v <= size)
        v = np.maximum(v, 0)
        lo = np.floor(v).astype(np.int64)
        top = lo >= size - 1
        lo = np.where(top, size - 1, lo)
        v = np.where(top, lo.astype(np.float64), v)
        hi = np.minimum(lo + 1, size - 1)
        return lo, hi, v - lo, ok

    yl, yh, ly, oky = axis(ys, H)
    xl, xh, lx, okx = axis(xs, W)
    out = np.zeros((n, C, 6, 6), np.float64)
    ar = np.arange(n)[:, None, None]
    for ya, wy in ((yl, 1 - ly), (yh, ly)):
        for xa, wx in ((xl, 1 - lx), (xh, lx)):
            v = f[:, ya[:, :, None], xa[:, None, :]]                # [C,n,6,6]
            out += np.moveaxis(v, 0, 1) * (wy[:, :, None] * wx[:, None, :])[:, None]
    out *= (oky[:, :, None] & okx[:, None, :])[:, None]
    out = out.reshape(n, C, 3, 2, 3, 2).mean(axis=(3, 5))           # average the 2x2 samples of each bin
    return out.reshape(n, C * 9).astype(np.float32)


def iou_one(b, rest):
    iw = np.minimum(b[2], rest[:, 2]) - np.maximum(b[0], rest[:, 0])
    ih = np.minimum(b[3], rest[:, 3]) - np.maximum(b[1], rest[:, 1])
    inter = np.clip(iw, 0, None) * np.clip(ih, 0, None)
    return inter / ((b[2] - b[0]) * (b[3] - b[1]) + (rest[:, 2] - rest[:, 0]) * (rest[:, 3] - rest[:, 1]) - inter)


def nms_per_class(boxes, scores, cls, iou=NMS_IOU):
    """Greedy NMS inside each class: strongest first, drop boxes with IoU > iou to a kept one. Returns kept indices."""
    keep = []
    for c in np.unique(cls):
        ids = np.where(cls == c)[0]
        ids = ids[np.argsort(-scores[ids], kind="stable")]
        while len(ids):
            i = ids[0]
            keep.append(i)
            ids = ids[1:]
            if len(ids):
                ids = ids[iou_one(boxes[i], boxes[ids]) <= iou]
    return np.array(sorted(keep, key=lambda i: -scores[i]), dtype=np.int64)


def decode_reference(trunk, verifier, arr, n_cls=270, conf=CONF):
    """arr: float32 [h,w] page at the model's scale -> dict of boxes [m,4] (x1,y1,x2,y2 model px), score, cls, attr logits
    [m,71]. trunk / verifier are onnxruntime sessions."""
    f, obj, reg = trunk.run(None, {"image": pad_page(arr)})
    f, obj, reg = f[0], obj[0, 0], reg[0]                                    # [64,h,w], [h,w], [4,h,w]
    cy, cx, s = pick_peaks(obj)
    if len(s) == 0:
        return {"boxes": np.zeros((0, 4)), "score": np.zeros(0), "cls": np.zeros(0, np.int64), "attr": np.zeros((0, 71))}
    r = reg[:, cy, cx].T.astype(np.float64)                                  # [n,4] = log w, log h (cells), dx, dy (cells)
    # the dense box the RoI grid is laid over: log sizes clamped at 6 (only here, not in the final box)
    w = np.exp(np.minimum(r[:, 0], 6)) * STRIDE
    h = np.exp(np.minimum(r[:, 1], 6)) * STRIDE
    px, py = (cx + r[:, 2]) * STRIDE, (cy + r[:, 3]) * STRIDE
    dense = np.stack([px - w / 2, py - h / 2, px + w / 2, py + h / 2], 1)
    roi = roi_align_3x3(f, dense)                                            # [n,576]
    feats = np.concatenate([roi, f[:, cy, cx].T], 1)[None].astype(np.float32)   # [1,n,640]
    cells = np.stack([cy, cx], 1)[None].astype(np.float32)
    cls_logit, refine, attr = (v[0] for v in verifier.run(None, {"feats": feats, "cells": cells}))
    e = np.exp(cls_logit - cls_logit.max(-1, keepdims=True))
    p = (e / e.sum(-1, keepdims=True))[:, :n_cls]                            # softmax over 271, background dropped
    cls = p.argmax(-1)
    score = s * p.max(-1)
    r = r + refine.astype(np.float64)[:, [2, 3, 0, 1]]                       # refine is (dx, dy, dlogw, dlogh); reg is (logw, logh, dx, dy)
    w, h = np.exp(r[:, 0]) * STRIDE, np.exp(r[:, 1]) * STRIDE                # no clamp here
    x, y = (cx + r[:, 2]) * STRIDE, (cy + r[:, 3]) * STRIDE
    boxes = np.stack([x - w / 2, y - h / 2, x + w / 2, y + h / 2], 1)
    k = score > conf
    boxes, score, cls, attr = boxes[k], score[k], cls[k], attr[k]
    k = nms_per_class(boxes, score, cls)
    return {"boxes": boxes[k], "score": score[k], "cls": cls[k], "attr": attr[k]}


# ---------------------------------------------------------------------------------------------------------------
# Export and checks

def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


def main():
    src, ckpt, outdir = sys.argv[1:4]
    pages = sys.argv[4:]
    sys.path.insert(0, os.path.join(src, "src"))
    import onnxruntime as ort, torch
    import torch.nn.functional as F
    from copisteria.detector.small import models as M
    from copisteria.detector.small.arch2 import _sincos_pos
    from copisteria.detector.small.data import ATTR_OFFSETS, ATTR_SIZES
    from copisteria.detector.small.export import ATTR_VOCAB, ATTRS

    os.makedirs(outdir, exist_ok=True)
    commit = subprocess.run(["git", "-C", src, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    try:
        ck = torch.load(ckpt, map_location="cpu", weights_only=True)
        weights_only = True
    except Exception as e:
        print("weights_only=True failed:", repr(e)[:300], file=sys.stderr)
        ck = torch.load(ckpt, map_location="cpu", weights_only=False)
        weights_only = False
    classes = ck["classes"]
    model = M.build(ck["arch"], classes)
    model.load_state_dict(ck["ema"])
    model.eval()
    n_cls = len(classes)

    class Trunk(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m
        def forward(self, image):
            o = self.m(image)
            return o["f"], o["obj"], o["reg"]

    class Verifier(torch.nn.Module):
        """proj + position code + relational decoder (no padding mask) + the three heads, on a list of candidates."""
        def __init__(self, m):
            super().__init__()
            self.m = m
        @staticmethod
        def attend(L, x):
            """The layer's self-attention written out in plain ops (nn.MultiheadAttention bakes the candidate count
            into the exported graph): 4 heads, scaled dot product, no mask."""
            a = L.self_attn
            q, k, v = F.linear(x, a.in_proj_weight, a.in_proj_bias).chunk(3, -1)
            heads = lambda t: t.reshape(1, -1, a.num_heads, a.head_dim).transpose(1, 2)
            q, k, v = heads(q), heads(k), heads(v)
            att = torch.softmax(q @ k.transpose(-1, -2) / math.sqrt(a.head_dim), -1)
            return a.out_proj((att @ v).transpose(1, 2).reshape(1, -1, a.embed_dim))

        def forward(self, feats, cells):
            m = self.m
            pos = _sincos_pos(cells[0, :, 0], cells[0, :, 1], m.d)[None]
            h = m.proj(feats) + pos
            for L in m.dec.enc.layers:
                h = h + self.attend(L, L.norm1(h))                     # norm_first: x + SA(norm1(x)), then x + FF(norm2(x))
                h = h + L.linear2(F.gelu(L.linear1(L.norm2(h))))
            return m.cls(h), m.refine(h), m.attr(h)

    trunk_p, ver_p = (os.path.join(outdir, n) for n in ("copista2m_trunk.onnx", "copista2m_verifier.onnx"))
    trunk, ver = Trunk(model).eval(), Verifier(model).eval()
    with torch.no_grad():
        torch.onnx.export(trunk, (torch.randn(1, 1, 256, 320),), trunk_p, input_names=["image"],
                          output_names=["f", "obj", "reg"], opset_version=17, do_constant_folding=True,
                          dynamic_axes={"image": {2: "H", 3: "W"}, "f": {2: "h", 3: "w"}, "obj": {2: "h", 3: "w"}, "reg": {2: "h", 3: "w"}})
        torch.onnx.export(ver, (torch.randn(1, 50, 640), torch.rand(1, 50, 2) * 100), ver_p, input_names=["feats", "cells"],
                          output_names=["cls", "refine", "attr"], opset_version=17, do_constant_folding=True,
                          dynamic_axes={"feats": {1: "n"}, "cells": {1: "n"}, "cls": {1: "n"}, "refine": {1: "n"}, "attr": {1: "n"}})
    json.dump(classes, open(os.path.join(outdir, "classes.json"), "w"), ensure_ascii=False)

    so = ort.SessionOptions()
    ts, vs = (ort.InferenceSession(p, so, providers=["CPUExecutionProvider"]) for p in (trunk_p, ver_p))
    rng = np.random.default_rng(0)
    trunk_checks, ver_checks = [], []
    for H, W in ((128, 192), (320, 256), (512, 800)):
        x = rng.random((1, 1, H, W), dtype=np.float32)
        with torch.no_grad():
            t = [v.numpy() for v in trunk(torch.from_numpy(x))]
        o = ts.run(None, {"image": x})
        trunk_checks.append({"H": H, "W": W, "max_abs_diff": {k: float(np.abs(a - b).max()) for k, a, b in zip(("f", "obj", "reg"), t, o)}})
    for n in (1, 7, 300, 4000):
        fe = rng.standard_normal((1, n, 640)).astype(np.float32)
        ce = np.stack([rng.integers(0, 400, n), rng.integers(0, 600, n)], 1)[None].astype(np.float32)
        with torch.no_grad():
            t = [v.numpy() for v in ver(torch.from_numpy(fe), torch.from_numpy(ce))]
        o = vs.run(None, {"feats": fe, "cells": ce})
        ver_checks.append({"n": n, "max_abs_diff": {k: float(np.abs(a - b).max()) for k, a, b in zip(("cls", "refine", "attr"), t, o)}})
    ok = all(v < 1e-3 for c in trunk_checks + ver_checks for v in c["max_abs_diff"].values())

    # the numpy decode against the upstream Detector
    from PIL import Image
    from copisteria.detect import Detector, imgsz_for
    from copisteria.vision.page.staves import find_staves
    det = Detector(ckpt, device="cpu")
    slices = {a: (ATTR_OFFSETS[a], ATTR_SIZES[a]) for a in ATTRS}
    attr_cls = np.array(det.attr_cls)
    page_stats = []
    for pg in pages:
        im = Image.open(pg)
        sp = find_staves(im).spacing
        imgsz = imgsz_for(sp, max(im.width, im.height))
        arr, s = Detector.prepare(im, imgsz)
        up = det.run_array(arr, s, CONF)
        mine = decode_reference(ts, vs, arr)
        mb = mine["boxes"] / s
        used = np.zeros(len(mb), bool)
        matched = bad_box = bad_cls = bad_attr = attr_n = 0
        max_box = 0.0
        for d in up:
            ub = np.array(d["xyxy"])
            c = classes.index(d["cls"])
            cand = np.where((mine["cls"] == c) & ~used)[0]
            if not len(cand):
                continue
            diff = np.abs(mb[cand] - ub).max(1)
            j = cand[diff.argmin()]
            if diff.min() > 1.0:
                bad_box += 1
                continue
            used[j] = True
            matched += 1
            max_box = max(max_box, float(diff.min()))
            if d.get("attrs"):
                attr_n += 1
                for a, (off, n) in slices.items():
                    if ATTR_VOCAB[a][int(np.argmax(mine["attr"][j][off:off + n]))] != d["attrs"][a]:
                        bad_attr += 1
                        break
        count_ok = abs(len(mb) - len(up)) <= max(1, 0.01 * len(up))
        pok = count_ok and matched >= len(up) - max(1, 0.01 * len(up)) and bad_attr <= max(1, 0.01 * attr_n)
        ok = ok and pok
        page_stats.append({"page": os.path.basename(pg), "staff_space": round(float(sp), 2), "imgsz": imgsz, "scale": round(s, 5),
                           "model_input": list(arr.shape), "upstream_dets": len(up), "reference_dets": len(mb), "matched_within_1px": matched,
                           "unmatched_upstream": len(up) - matched, "extra_reference": int((~used).sum()), "max_box_diff_px": round(max_box, 3),
                           "attr_dets": attr_n, "attr_argmax_mismatch": bad_attr, "ok": bool(pok)})
    if not pages:
        ok = False
    print(json.dumps({"upstream_commit": commit, "checkpoint_sha256": sha(ckpt), "weights_only": weights_only,
                      "arch": ck["arch"], "n_classes": n_cls, "params": sum(v.numel() for v in model.parameters()),
                      "files": {os.path.basename(p): {"bytes": os.path.getsize(p), "sha256": sha(p)} for p in (trunk_p, ver_p, os.path.join(outdir, "classes.json"))},
                      "torch": torch.__version__, "onnxruntime": ort.__version__, "opset": 17,
                      "trunk_checks": trunk_checks, "verifier_checks": ver_checks, "pages": page_stats, "ok": bool(ok)}, indent=1))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
