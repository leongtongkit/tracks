"""Convert the Beat This! small0 model (CPJKU/beat_this, MIT) to ONNX for the browser.
usage: python3 -I convert.py <beat_this source at the pinned commit> <small0.ckpt> <out.onnx>
The checkpoint is read with torch.load(weights_only=True): tensors and plain values only, no code.
Checks the ONNX model against the PyTorch model on spectrogram lengths from 1 s to the 30 s chunk,
and prints the sha256 of the checkpoint and of the ONNX file."""
import hashlib, inspect, json, subprocess, sys
src, ckpt, out = sys.argv[1:4]
sys.path.insert(0, src)
import numpy as np, onnxruntime as ort, torch
from beat_this.model.beat_tracker import BeatThis
from beat_this.utils import replace_state_dict_key

sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
commit = subprocess.run(['git', '-C', src, 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
d = torch.load(ckpt, map_location='cpu', weights_only=True)
hp = {k: v for k, v in d['hyper_parameters'].items() if k in inspect.signature(BeatThis).parameters}
model = BeatThis(**hp)
model.load_state_dict(replace_state_dict_key(d['state_dict'], 'model.', ''))
model.eval()

class Logits(torch.nn.Module):
    """The model with its two outputs as a tuple: beat and downbeat logits per 20 ms frame."""
    def __init__(self, m):
        super().__init__()
        self.m = m
    def forward(self, spect):
        o = self.m(spect)
        return o['beat'], o['downbeat']

wrapped = Logits(model).eval()
with torch.no_grad():
    torch.onnx.export(wrapped, (torch.randn(1, 1500, 128),), out, input_names=['spect'], output_names=['beat', 'downbeat'],
                      dynamic_axes={'spect': {1: 'frames'}, 'beat': {1: 'frames'}, 'downbeat': {1: 'frames'}},
                      opset_version=17, do_constant_folding=True)

sess = ort.InferenceSession(out, providers=['CPUExecutionProvider'])
rng = np.random.default_rng(0)
checks = []
for frames in (50, 300, 777, 1234, 1500):
    x = (rng.random((1, frames, 128), dtype=np.float32) * 6).astype(np.float32)
    with torch.no_grad():
        tb, td = (t.numpy() for t in wrapped(torch.from_numpy(x)))
    ob, od = sess.run(None, {'spect': x})
    checks.append({'frames': frames, 'max_abs_diff_beat': float(np.abs(tb - ob).max()), 'max_abs_diff_downbeat': float(np.abs(td - od).max())})
ok = all(c['max_abs_diff_beat'] < 1e-3 and c['max_abs_diff_downbeat'] < 1e-3 for c in checks)
print(json.dumps({'upstream_commit': commit, 'checkpoint_sha256': sha(ckpt), 'onnx_sha256': sha(out), 'onnx_bytes': len(open(out, 'rb').read()),
                  'params': sum(v.numel() for v in model.parameters()), 'hyper_parameters': hp, 'torch': torch.__version__, 'onnxruntime': ort.__version__,
                  'opset': 17, 'checks': checks, 'ok': ok}, indent=1))
sys.exit(0 if ok else 1)
