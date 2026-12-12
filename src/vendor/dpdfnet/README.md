# DPDFNet noise-suppression model (vendored)

Serves "Clean up voice" from this site's own files — nothing is fetched from
Hugging Face or any third party at runtime, and the model is downloaded only
when a visitor presses the switch.

- `dpdfnet2_48khz_hr.onnx` — DPDFNet2, full-band 48 kHz (10.5 MB), the
  streaming ONNX export with its metadata-carried state layout

Source: https://huggingface.co/Ceva-IP/DPDFNet (`onnx/dpdfnet2_48khz_hr.onnx`,
repository card licence Apache-2.0; the same file is served by
https://github.com/ceva-ip/DPDFNet). SHA-256, checked by the runtime in
`src/daw/voice/` before use:

    7f0575a5cec0ba4ffd8f8bd657e06d007e4ccdd955d76faab922b9d3291dc14b

Licence: Apache License 2.0 (`LICENSE`, as published by the DPDFNet authors).
Measured on the probe harness in the work record (2026-12-12): noise-only
stretches drop 32-57 dB while a sung note keeps its level within 2.1 dB and
its pitch within 1.2 cents, on synthetic voices and a real a cappella take.
