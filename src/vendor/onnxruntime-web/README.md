# ONNX Runtime Web: licence files

The runtime itself comes from npm (`onnxruntime-web`, pinned to 1.31.1 in package.json, MIT,
Copyright (c) Microsoft Corporation). Tracks uses its single-threaded WebAssembly build
(`onnxruntime-web/wasm` and `ort-wasm-simd-threaded.wasm`) to run the Basic Pitch and Beat This! models, loaded only
when "Turn into notes" or "Line up bars" is pressed.

The npm package does not carry the licence texts, so they are kept here: `LICENSE` (MIT) and
`ThirdPartyNotices.txt` (the notices for the code built into the runtime), both copied unchanged from
the onnxruntime 1.31.1 release.
