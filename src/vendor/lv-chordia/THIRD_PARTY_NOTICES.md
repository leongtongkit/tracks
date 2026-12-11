# Third-party notices

## LV-Chordia model and dictionary — MIT

The five pretrained state dictionaries, model architecture and chord dictionary
come from Music X Lab's official ISMIR 2019 research repository:
https://github.com/music-x-lab/ISMIR2019-Large-Vocabulary-Chord-Recognition/tree/481f4ce703f8822b99f4037e9104ba1760e21ea3

Copyright (c) 2023 Music X Lab. The complete MIT grant and disclaimer are in
LICENSE. Each of the five checkpoint bytes matches its upstream Git blob.
No alternative label-reweighted checkpoint set or training recordings are included.

## Generated hybrid-CQT tables — librosa 0.11.0, ISC

The universal DSP tables are algorithmic coefficients generated with librosa's
native hybrid-CQT helpers. They are independent of the selected music fixtures
and are not learned model weights. The generating implementation is:
https://github.com/librosa/librosa/blob/0.11.0/librosa/core/constantq.py
https://github.com/librosa/librosa/blob/0.11.0/librosa/filters.py

Copyright (c) 2013--2023, librosa development team.
The complete ISC grant and disclaimer are preserved in LICENSE.librosa.

## JavaScript companions, not included in this HF repository

The source JS entry additionally uses an MIT FFT implementation attributed to
Copyright (c) 2026 audiorective; its complete notice travels with the source JS
entry. It uses Guillaume Besson's MIT wasm-audio-resampler wrapper and compiled
libsoxr (LGPL-2.1-or-later) installed separately by the consumer. Those loader/WASM
binaries are not hosted in this HF payload. Retain their notices and applicable
source/relinking obligations when redistributing the dependencies in an app.
This does not relicense the model under LGPL.

Primary companion sources:
https://github.com/rytho-ai/audiorective/tree/399872077ae2800f98a53885e8662cb24c38da12/packages/analysis/src
https://github.com/geekuillaume/wasm-audio-resampler
https://github.com/chirlu/soxr/blob/master/LICENCE
