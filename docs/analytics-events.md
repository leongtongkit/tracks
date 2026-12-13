# Analytics events

| GA4 event name | Where it fires | Properties |
| --- | --- | --- |
| abc_export | Studio sheet export | notes, chords, top_note |
| abc_import | Studio imports ABC | notes, chords, skipped, lyrics |
| backup_nudge_shown | Studio backup reminder | — |
| begin_checkout **NEW** | Coffee link clicked in studio, sheet editor, site or feedback thanks | value, currency, where, products |
| drum_pattern_fill **NEW** | Step grid: Fill makes an even rhythm on a drum row | hits, steps, turn |
| embed_play | Embedded player plays | — |
| export_audio | Studio audio, MIDI, stems or CHIMERA export | format (wav, mp3, m4a, opus, midi, stems, chimera) |
| feature_use **NEW** | A feature is used in the studio or sheet editor (see below) | feature, action, method, control (some), count (live_keys) |
| feedback_opened | Feedback form opens | where |
| feedback_sent | Feedback form or leaving card submitted | source, where, rating, topic, comment (leaving card) |
| help_video_play **NEW** | A how-to video starts playing inside a studio panel (once per opening) | video (controls, sound_design, mixing, sheet, export, clips, saving, drums, recording, singing), from (`panel`) |
| first_note | First note entered in studio | — |
| leave_prompt_shown | Leaving card shown | where |
| new_song | Studio creates a song | template |
| perf_report | Studio playback after 20 seconds, when the page is hidden or after 5 minutes | dropouts, slow_frames, device_class, play_s |
| phone_next_step | Studio phone page action | choice |
| project_open | Studio opens a file | file |
| project_save | Studio saves a project | — |
| purchase **NEW** | Coffee order confirmed on thank-you page | transaction_id, value, currency, products |
| remix | Shared song opened for remixing | tracks |
| resume_project | Studio opens a saved song in progress | — |
| share_link | Studio creates a share link | tracks, left_out, from |
| shared_open | Shared player opens | device |
| sheet_download | Studio sheet dialog downloads .abc | from |
| sheet_edit | Sheet editor edited | — |
| sheet_open | Sheet editor opens | from, phone |
| sheet_print | Sheet printed or saved as PDF | from |
| sheet_scan **NEW** | Sheet editor reads a photo of a page | notes |
| sheet_scan_fail **NEW** | Sheet editor could not read a photo | kind (`multi_staff`, `unreadable`, `download`, `other`) |
| sheet_save | Sheet editor saves | problems, bars |
| sheet_to_studio | Sheet sent to studio | notes, chords, sings |
| sheet_view | Studio sheet viewed | notes, chords, clef |
| step_chance_set **NEW** | Step grid: a lit step's chance changes | chance |
| studio_open | Studio opens | — |
| template_open | Studio opens a template | template, from (`studio`, `guide`, `first-visit`) |
| ui_cap_reached **NEW** | A visit reached 300 ui_click and feature_use events; nothing more is sent that visit | cap |
| ui_click **NEW** | A button, tab, menu item or option is clicked in the studio, sheet editor or phone page | control, area, method |

39 distinct names (Google Analytics allows up to 500). Four NEW live-room events below (go-live rooms). `coffee_click` is retired, replaced by begin_checkout and purchase. Ecommerce sends Checkout Started and Order Completed to Zaraz; purchase also supplies order_id, revenue and total to Zaraz for mapping.

## Usage events: ui_click and feature_use

These count which controls and features are used, never what was typed or made.

- Every control carries a fixed id in `data-track`: `<area>.<name>`, 2 to 4 parts, lowercase letters, digits and `_`, at most 60 characters. The id names what the control does, not its label, so it stays the same in every language.
- `area` is the first part of the id: toolbar, track, mixer, clip, instrument, voice, sheet, help, phone, feedback, settings or menu.
- `method` is how it was used: click, key (keyboard), menu, drag, touch, wheel or midi.
- One listener on the page sends `ui_click` for a click on any tagged control. Knobs, faders, dials and sliders send one `feature_use` at the end of each turn, never one per step.
- The same event within 1 second is sent once. A visit sends at most 300 of these events, then one `ui_cap_reached`, then nothing more.
- Only fixed words are sent. An id is never built from anything a visitor typed or named (song, track, file or preset names, lyrics, feedback), and any value that is not a fixed word is dropped before sending.
- They go through the same consent check as every other event: nothing is sent unless analytics is allowed.
- Ids made from a fixed list add the list key: `help.panel_video.<name>`, `clip.panel.<tab>`, `track.add.<kind>`, `clip.drum_view.<view>`, `feedback.face_<rating>`, `feedback.topic_<topic>`, `menu.lyric_<action>`, `settings.<setting>`, `voice.control_page.<page>`, `voice.control.<control>`, `instrument.sound.<sound>`, `instrument.sound_knob.<knob>`, and `instrument.<parameter>` for every knob (the parameter path, lowercase, with `_` between words).
- A new control needs an id: `npm test` fails while any button, link, field, menu item or slider in the studio, sheet editor or phone page has none, and the browser test in `e2e/ui-tracking.e2e.ts` checks the same on the running pages.

## Control ids

557 ids. Every one is sent as `control` on `ui_click` (a select adds `.<option>` only for fixed options).
Repeated controls share one id (every track's mute button is `track.mute`).

| control | what it is |
| --- | --- |
| `menu.open_show` | Songs: open a duet show folder |
| `clip.panel.show` | Bottom panel: show the duet |
| `toolbar.automation_write` | Arrangement or transport: automation write |
| `toolbar.backup` | Toolbar: backup |
| `toolbar.backup_reminder_close` | Toolbar: backup reminder close |
| `toolbar.export_m4a` | Toolbar: export m4a (the browser's own AAC encoder; shown only where it exists) |
| `toolbar.export_midi` | Toolbar: export midi |
| `toolbar.export_mp3` | Toolbar: export mp3 |
| `toolbar.export_opus` | Toolbar: export opus (the browser's own Opus encoder; shown only where it exists) |
| `toolbar.opus_note` | Toolbar: the note shown in Opus's place on Apple browsers (Opus withheld there); a click shows why |
| `toolbar.export_stems` | Toolbar: export stems |
| `toolbar.export_wav` | Toolbar: export wav |
| `toolbar.feedback` | Toolbar: feedback |
| `toolbar.help` | Toolbar: help |
| `toolbar.key_root` | Arrangement or transport: key root |
| `toolbar.loop` | Arrangement or transport: loop |
| `toolbar.metronome` | Arrangement or transport: metronome |
| `toolbar.open` | Toolbar: open |
| `toolbar.play` | Arrangement or transport: play |
| `toolbar.record` | Arrangement or transport: record |
| `toolbar.rewind` | Arrangement or transport: rewind |
| `toolbar.save` | Toolbar: save |
| `toolbar.scale` | Arrangement or transport: scale |
| `toolbar.session` | Arrangement or transport: session |
| `toolbar.settings` | Toolbar: settings |
| `toolbar.share` | Toolbar: share |
| `toolbar.share_offer` | Toolbar: share offer |
| `toolbar.share_offer_close` | Toolbar: share offer close |
| `toolbar.sheet` | Toolbar: sheet |
| `toolbar.songs` | Toolbar: songs |
| `toolbar.tempo` | Arrangement or transport: tempo |
| `toolbar.time_signature` | Arrangement or transport: time signature |
| `toolbar.zoom_in` | Arrangement or transport: zoom in |
| `toolbar.zoom_out` | Arrangement or transport: zoom out |
| `track.add.audio` | Arrangement or transport: add audio |
| `track.add.beatbox` | Arrangement or transport: add beatbox |
| `track.add.bus` | Arrangement or transport: add bus |
| `track.add.drums` | Arrangement or transport: add drums |
| `track.add.pads` | Arrangement or transport: add pads |
| `track.add.sampler` | Arrangement or transport: add sampler |
| `track.add.soundfont` | Arrangement or transport: add soundfont |
| `track.add.synth` | Arrangement or transport: add synth |
| `track.add.voice` | Arrangement or transport: add voice |
| `track.arm` | Arrangement or transport: arm |
| `track.automation` | Arrangement or transport: automation |
| `track.automation_target` | Arrangement or transport: automation target |
| `track.delete` | Arrangement or transport: delete |
| `track.freeze` | Arrangement or transport: freeze |
| `track.mute` | Arrangement or transport: mute |
| `track.pan` | Arrangement or transport: pan |
| `track.pane_resize` | Arrangement or transport: pane resize |
| `track.solo` | Arrangement or transport: solo |
| `track.volume` | Arrangement or transport: volume |
| `mixer.compressor_attack` | Mixer: compressor attack |
| `mixer.compressor_makeup` | Mixer: compressor makeup |
| `mixer.compressor_ratio` | Mixer: compressor ratio |
| `mixer.compressor_release` | Mixer: compressor release |
| `mixer.compressor_threshold` | Mixer: compressor threshold |
| `mixer.compressor_toggle` | Mixer: compressor toggle |
| `mixer.deesser_amount` | Mixer: deesser amount |
| `mixer.deesser_frequency` | Mixer: deesser frequency |
| `mixer.deesser_toggle` | Mixer: deesser toggle |
| `mixer.eq_high` | Mixer: eq high |
| `mixer.eq_low` | Mixer: eq low |
| `mixer.eq_mid` | Mixer: eq mid |
| `mixer.eq_open` | Mixer: eq open |
| `mixer.gate_floor` | Mixer: gate floor |
| `mixer.gate_threshold` | Mixer: gate threshold |
| `mixer.gate_toggle` | Mixer: gate toggle |
| `mixer.mute` | Mixer: mute |
| `mixer.output` | Mixer: output |
| `mixer.pan` | Mixer: pan |
| `mixer.send_delay` | Mixer: send delay |
| `mixer.send_reverb` | Mixer: send reverb |
| `mixer.sidechain_amount` | Mixer: sidechain amount |
| `mixer.sidechain_source` | Mixer: sidechain source |
| `mixer.solo` | Mixer: solo |
| `mixer.track_select` | Mixer: track select |
| `mixer.volume` | Mixer: volume |
| `clip.audio_gain` | Audio clip editor: audio gain |
| `clip.audio_import` | Audio clip editor: audio import |
| `clip.autotune_amount` | Audio clip editor: autotune amount |
| `clip.autotune_apply` | Audio clip editor: autotune apply |
| `clip.autotune_speed` | Audio clip editor: autotune speed |
| `clip.comp_clear` | Audio clip editor: comp clear |
| `clip.drum_view.grid` | Clip: drum view grid |
| `clip.drum_view.roll` | Clip: drum view roll |
| `clip.fade_in` | Audio clip editor: fade in |
| `clip.fade_out` | Audio clip editor: fade out |
| `clip.humanize` | Piano roll: humanize |
| `clip.normalize` | Audio clip editor: normalize |
| `clip.note_grid` | Piano roll: note grid |
| `clip.original_bpm` | Audio clip editor: original bpm |
| `clip.panel.clip` | Clip: panel clip |
| `clip.panel.instrument` | Clip: panel instrument |
| `clip.panel.mixer` | Clip: panel mixer |
| `clip.panel.sounds` | Clip: panel sounds (the one-tap Sounds tab) |
| `clip.panel.show` | Clip: panel show (the duet view) |
| `clip.show_record` | Show panel: record a 9:16 video of the heads |
| `clip.show_cancel` | Show panel: throw the recording away |
| `clip.show_save` | Show panel: save the recording as a file |
| `clip.quantize` | Piano roll: quantize |
| `clip.quantize_swing` | Piano roll: quantize swing |
| `clip.repeat` | Piano roll: repeat |
| `clip.reverse` | Audio clip editor: reverse |
| `clip.scene_add` | Session grid: scene add |
| `clip.scene_launch` | Session grid: scene launch |
| `clip.sequencer_clear` | sequencer clear (src/ui/sequencer-grid.ts) |
| `clip.sequencer_play` | sequencer play (src/ui/sequencer-grid.ts) |
| `clip.sequencer_step` | sequencer step (src/ui/sequencer-grid.ts) |
| `clip.session_add` | Session grid: session add |
| `clip.session_clear` | Session grid: session clear |
| `clip.session_close` | Session grid: session close |
| `clip.session_edit` | Session grid: session edit |
| `clip.session_stop_all` | Session grid: session stop all |
| `clip.session_toggle` | Session grid: session toggle |
| `clip.slice_to_pads` | Audio clip editor: slice to pads |
| `clip.stems_extract` | Audio clip editor: stems extract |
| `clip.to_notes` | Audio clip editor: turn the clip into notes on a new instrument track (Basic Pitch) |
| `clip.match_tempo` | Audio clip editor: Match tempo, find the clip's tempo and set the song to it |
| `clip.notes_show` | Audio clip editor, Pitch: Show notes, the clip's sung notes as blocks on a pitch grid |
| `clip.note_move` | Audio clip editor, Pitch: a note block dragged up or down, or moved with the arrow keys (sent as `feature_use` `note_pitch`, never as a click) |
| `clip.notes_reset` | Audio clip editor, Pitch: Reset notes, every note back where it was sung |
| `clip.tempo_half` | Audio clip editor: after Match tempo, set the song to half the tempo found |
| `clip.tempo_double` | Audio clip editor: after Match tempo, set the song to double the tempo found |
| `clip.line_up_bars` | Audio clip editor: after Match tempo, Line up bars: find the clip's downbeats (Beat This!) and move the clip so the first sits on a bar line |
| `clip.step_audition` | Step grid: step audition |
| `clip.step_bar` | Step grid: step bar |
| `clip.step_chance_mode` | Step grid: Chance mode on or off |
| `clip.step_pattern` | Step grid: open a row's Pattern popover |
| `clip.step_pattern_fill` | Step grid: Fill the row with the pattern |
| `clip.step_pattern_hits` | Step grid: Pattern hits field |
| `clip.step_pattern_steps` | Step grid: Pattern steps field |
| `clip.step_pattern_turn` | Step grid: Pattern turn field |
| `clip.step_toggle` | Step grid: step toggle |
| `clip.take_delete` | Audio clip editor: take delete |
| `clip.take_select` | Audio clip editor: take select |
| `clip.transpose` | Piano roll: transpose |
| `clip.warp_mode` | Audio clip editor: warp mode |
| `instrument.connect_midi` | connect midi (src/ui/record-midi.ts) |
| `instrument.drum_audition` | Drum editor: drum audition |
| `instrument.drum_kit` | Drum editor: drum kit |
| `instrument.drum_level` | Drum editor: drum level |
| `instrument.drum_parameter` | Drum editor: drum parameter |
| `instrument.env_amp_a` | Knob: env amp a |
| `instrument.env_amp_d` | Knob: env amp d |
| `instrument.env_amp_r` | Knob: env amp r |
| `instrument.env_amp_s` | Knob: env amp s |
| `instrument.env_filter_a` | Knob: env filter a |
| `instrument.env_filter_d` | Knob: env filter d |
| `instrument.env_filter_r` | Knob: env filter r |
| `instrument.env_filter_s` | Knob: env filter s |
| `instrument.eq_band_add` | EQ editor: eq band add |
| `instrument.eq_band_delete` | EQ editor: eq band delete |
| `instrument.eq_band_toggle` | EQ editor: eq band toggle |
| `instrument.eq_band_type` | EQ editor: eq band type |
| `instrument.eq_band_value` | EQ editor: eq band value |
| `instrument.eq_close` | EQ editor: eq close |
| `instrument.filter_cutoff` | Knob: filter cutoff |
| `instrument.filter_envamount` | Knob: filter envAmount |
| `instrument.filter_keytrack` | Knob: filter keyTrack |
| `instrument.filter_resonance` | Knob: filter resonance |
| `instrument.filter_type.bandpass` | option for filter.type |
| `instrument.filter_type.highpass` | option for filter.type |
| `instrument.filter_type.lowpass` | option for filter.type |
| `instrument.fm_depth` | Knob: fm depth |
| `instrument.fm_enabled_power` | power for fm.enabled |
| `instrument.fm_ratio` | Knob: fm ratio |
| `instrument.fx_bitcrusher_bits` | Knob: fx bitcrusher bits |
| `instrument.fx_bitcrusher_downsample` | Knob: fx bitcrusher downsample |
| `instrument.fx_bitcrusher_mix` | Knob: fx bitcrusher mix |
| `instrument.fx_bitcrusher_on_power` | power for fx.bitcrusher.on |
| `instrument.fx_chorus_depth` | Knob: fx chorus depth |
| `instrument.fx_chorus_mix` | Knob: fx chorus mix |
| `instrument.fx_chorus_on_power` | power for fx.chorus.on |
| `instrument.fx_chorus_rate` | Knob: fx chorus rate |
| `instrument.fx_delay_feedback` | Knob: fx delay feedback |
| `instrument.fx_delay_mix` | Knob: fx delay mix |
| `instrument.fx_delay_on_power` | power for fx.delay.on |
| `instrument.fx_delay_time` | Knob: fx delay time |
| `instrument.fx_distortion_drive` | Knob: fx distortion drive |
| `instrument.fx_distortion_mix` | Knob: fx distortion mix |
| `instrument.fx_distortion_on_power` | power for fx.distortion.on |
| `instrument.fx_distortion_tone` | Knob: fx distortion tone |
| `instrument.fx_phaser_depth` | Knob: fx phaser depth |
| `instrument.fx_phaser_mix` | Knob: fx phaser mix |
| `instrument.fx_phaser_on_power` | power for fx.phaser.on |
| `instrument.fx_phaser_rate` | Knob: fx phaser rate |
| `instrument.fx_reverb_decay` | Knob: fx reverb decay |
| `instrument.fx_reverb_mix` | Knob: fx reverb mix |
| `instrument.fx_reverb_on_power` | power for fx.reverb.on |
| `instrument.fx_reverb_size` | Knob: fx reverb size |
| `instrument.keyboard_toggle` | Instrument: keyboard toggle |
| `instrument.lfo_0_rate` | Knob: lfo 0 rate |
| `instrument.lfo_0_targets_amp` | Knob: lfo 0 targets amp |
| `instrument.lfo_0_targets_filter` | Knob: lfo 0 targets filter |
| `instrument.lfo_0_targets_pitch` | Knob: lfo 0 targets pitch |
| `instrument.lfo_0_wave.sawtooth` | option for lfo.0.wave |
| `instrument.lfo_0_wave.sine` | option for lfo.0.wave |
| `instrument.lfo_0_wave.square` | option for lfo.0.wave |
| `instrument.lfo_0_wave.triangle` | option for lfo.0.wave |
| `instrument.lfo_1_rate` | Knob: lfo 1 rate |
| `instrument.lfo_1_targets_amp` | Knob: lfo 1 targets amp |
| `instrument.lfo_1_targets_filter` | Knob: lfo 1 targets filter |
| `instrument.lfo_1_targets_pitch` | Knob: lfo 1 targets pitch |
| `instrument.lfo_1_wave.sawtooth` | option for lfo.1.wave |
| `instrument.lfo_1_wave.sine` | option for lfo.1.wave |
| `instrument.lfo_1_wave.square` | option for lfo.1.wave |
| `instrument.lfo_1_wave.triangle` | option for lfo.1.wave |
| `instrument.master_bpm` | Knob: master bpm |
| `instrument.master_gain` | Knob: master gain |
| `instrument.octave_down` | octave down (src/ui/panels.ts) |
| `instrument.octave_up` | octave up (src/ui/panels.ts) |
| `instrument.osc_0_enabled_power` | power for osc.0.enabled |
| `instrument.osc_0_fine` | Knob: osc 0 fine |
| `instrument.osc_0_level` | Knob: osc 0 level |
| `instrument.osc_0_octave` | Knob: osc 0 octave |
| `instrument.osc_0_semi` | Knob: osc 0 semi |
| `instrument.osc_0_unison_count.1` | option for osc.0.unison.count |
| `instrument.osc_0_unison_count.3` | option for osc.0.unison.count |
| `instrument.osc_0_unison_count.5` | option for osc.0.unison.count |
| `instrument.osc_0_unison_count.7` | option for osc.0.unison.count |
| `instrument.osc_0_unison_detune` | Knob: osc 0 unison detune |
| `instrument.osc_0_unison_spread` | Knob: osc 0 unison spread |
| `instrument.osc_0_wave.noise` | option for osc.0.wave |
| `instrument.osc_0_wave.saw` | option for osc.0.wave |
| `instrument.osc_0_wave.sine` | option for osc.0.wave |
| `instrument.osc_0_wave.square` | option for osc.0.wave |
| `instrument.osc_0_wave.triangle` | option for osc.0.wave |
| `instrument.osc_1_enabled_power` | power for osc.1.enabled |
| `instrument.osc_1_fine` | Knob: osc 1 fine |
| `instrument.osc_1_level` | Knob: osc 1 level |
| `instrument.osc_1_octave` | Knob: osc 1 octave |
| `instrument.osc_1_semi` | Knob: osc 1 semi |
| `instrument.osc_1_unison_count.1` | option for osc.1.unison.count |
| `instrument.osc_1_unison_count.3` | option for osc.1.unison.count |
| `instrument.osc_1_unison_count.5` | option for osc.1.unison.count |
| `instrument.osc_1_unison_count.7` | option for osc.1.unison.count |
| `instrument.osc_1_unison_detune` | Knob: osc 1 unison detune |
| `instrument.osc_1_unison_spread` | Knob: osc 1 unison spread |
| `instrument.osc_1_wave.noise` | option for osc.1.wave |
| `instrument.osc_1_wave.saw` | option for osc.1.wave |
| `instrument.osc_1_wave.sine` | option for osc.1.wave |
| `instrument.osc_1_wave.square` | option for osc.1.wave |
| `instrument.osc_1_wave.triangle` | option for osc.1.wave |
| `instrument.osc_2_enabled_power` | power for osc.2.enabled |
| `instrument.osc_2_fine` | Knob: osc 2 fine |
| `instrument.osc_2_level` | Knob: osc 2 level |
| `instrument.osc_2_octave` | Knob: osc 2 octave |
| `instrument.osc_2_semi` | Knob: osc 2 semi |
| `instrument.osc_2_unison_count.1` | option for osc.2.unison.count |
| `instrument.osc_2_unison_count.3` | option for osc.2.unison.count |
| `instrument.osc_2_unison_count.5` | option for osc.2.unison.count |
| `instrument.osc_2_unison_count.7` | option for osc.2.unison.count |
| `instrument.osc_2_unison_detune` | Knob: osc 2 unison detune |
| `instrument.osc_2_unison_spread` | Knob: osc 2 unison spread |
| `instrument.osc_2_wave.noise` | option for osc.2.wave |
| `instrument.osc_2_wave.saw` | option for osc.2.wave |
| `instrument.osc_2_wave.sine` | option for osc.2.wave |
| `instrument.osc_2_wave.square` | option for osc.2.wave |
| `instrument.osc_2_wave.triangle` | option for osc.2.wave |
| `instrument.pad_audition` | Pads editor: pad audition |
| `instrument.pad_clear` | Pads editor: pad clear |
| `instrument.pad_gain` | Pads editor: pad gain |
| `instrument.pad_load` | Pads editor: pad load |
| `instrument.pad_mode` | Pads editor: pad mode |
| `instrument.pad_tune` | Pads editor: pad tune |
| `instrument.piano_key` | piano key (src/ui/piano.ts) |
| `instrument.preset_delete` | preset delete (src/ui/preset-browser.ts) |
| `instrument.preset_load` | preset load (src/ui/preset-browser.ts) |
| `instrument.sound.tight_808_kick` | Sounds tab: put the sound tight 808 kick on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.punchy_909` | Sounds tab: put the sound punchy 909 on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.dusty_lofi_beat` | Sounds tab: put the sound dusty lofi beat on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.deep_sub_bass` | Sounds tab: put the sound deep sub bass on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.gritty_saw_bass` | Sounds tab: put the sound gritty saw bass on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.acid_squelch` | Sounds tab: put the sound acid squelch on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.warm_electric_piano` | Sounds tab: put the sound warm electric piano on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.bright_house_keys` | Sounds tab: put the sound bright house keys on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.lush_pad` | Sounds tab: put the sound lush pad on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.dark_drift_pad` | Sounds tab: put the sound dark drift pad on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.bright_lead` | Sounds tab: put the sound bright lead on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.soft_pluck` | Sounds tab: put the sound soft pluck on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.warm_vocal` | Sounds tab: put the sound warm vocal on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.bright_pop_vocal` | Sounds tab: put the sound bright pop vocal on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound.telephone_voice` | Sounds tab: put the sound telephone voice on the track (src/daw/ui/sounds-panel.ts) |
| `instrument.sound_knob.tone` | Sounds tab: the tone knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.bite` | Sounds tab: the bite knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.attack` | Sounds tab: the attack knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.release` | Sounds tab: the release knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.drive` | Sounds tab: the drive knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.width` | Sounds tab: the width knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.space` | Sounds tab: the space knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.echo` | Sounds tab: the echo knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.punch` | Sounds tab: the punch knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.low_end` | Sounds tab: the low end knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.kick_pitch` | Sounds tab: the kick pitch knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.kick_length` | Sounds tab: the kick length knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.snap` | Sounds tab: the snap knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.grit` | Sounds tab: the grit knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.room` | Sounds tab: the room knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.warmth` | Sounds tab: the warmth knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.clarity` | Sounds tab: the clarity knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.air` | Sounds tab: the air knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.squash` | Sounds tab: the squash knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.sound_knob.de_ess` | Sounds tab: the de ess knob of the sound on the track (a dial: `feature_use` dial change) |
| `instrument.preset_menu` | preset menu (src/ui/preset-browser.ts) |
| `instrument.preset_navigation` | preset navigation (src/ui/preset-browser.ts) |
| `instrument.preset_next` | preset next (src/ui/preset-browser.ts) |
| `instrument.preset_previous` | preset previous (src/ui/preset-browser.ts) |
| `instrument.record` | record (src/ui/record-midi.ts) |
| `instrument.sample_attack` | Sampler editor: sample attack |
| `instrument.sample_audition` | Sampler editor: sample audition |
| `instrument.sample_gain` | Sampler editor: sample gain |
| `instrument.sample_load` | Sampler editor: sample load |
| `instrument.sample_loop` | Sampler editor: sample loop |
| `instrument.sample_release` | Sampler editor: sample release |
| `instrument.sample_root` | Sampler editor: sample root |
| `instrument.save` | save (src/ui/save-share.ts) |
| `instrument.save_confirm` | save confirm (src/ui/save-share.ts) |
| `instrument.save_name` | save name (src/ui/save-share.ts) |
| `instrument.save_share` | save share (src/ui/save-share.ts) |
| `instrument.share` | share (src/ui/save-share.ts) |
| `instrument.soundfont_load` | SoundFont editor: soundfont load |
| `instrument.soundfont_preset` | SoundFont editor: soundfont preset |
| `instrument.voice_glide` | Knob: voice glide |
| `instrument.voice_mode.legato` | option for voice.mode |
| `instrument.voice_mode.mono` | option for voice.mode |
| `instrument.voice_mode.poly` | option for voice.mode |
| `voice.plugin_export` | Voice: CHIMERA plugin export |
| `voice.plugin_link` | Voice: CHIMERA plugin link |
| `voice.plugin_lyrics` | Voice: CHIMERA plugin lyrics |
| `voice.plugin_copy` | Voice: CHIMERA plugin copy |
| `voice.plugin_download` | Voice: CHIMERA plugin download |
| `voice.plugin_close` | Voice: CHIMERA plugin close |
| `voice.plugin_settings` | Voice: CHIMERA plugin settings |
| `voice.body` | Voice editor: body |
| `voice.blend` | Voice editor: body blend |
| `voice.credit` | Voice editor: credit |
| `voice.lyrics` | Voice editor: lyrics |
| `voice.tune` | Voice editor: tune selection |
| `voice.tune_key` | Voice editor: tune key |
| `voice.tune_fit` | Voice editor: fit tune |
| `voice.tune_tempo` | Voice editor: set tune tempo |
| `voice.lyrics_to_notes` | Voice editor: lyrics to notes |
| `voice.parameter` | Voice editor: parameter |
| `voice.vibrato_rate` | Voice editor: vibrato rate |
| `voice.ring` | Voice editor: ring |
| `voice.bright` | Voice editor: brightness |
| `voice.syllable_chip` | Voice editor: seek to syllable |
| `voice.from_start` | Voice editor: sing from the first syllable |
| `voice.lang_en` | Voice editor: read Latin-script words as English |
| `voice.lang_tr` | Voice editor: read Latin-script words as Turkish |
| `voice.lang_fi` | Voice editor: read Latin-script words as Finnish |
| `voice.syllable` | Piano roll: syllable |
| `voice.video_close` | Voice editor: video close |
| `voice.video_open` | Voice editor: video open |
| `voice.more_controls` | Voice editor: show or hide the rest of the voice controls (the CHIMERA site's Play controls) |
| `voice.control_page.voice` | Voice controls: the Voice page |
| `voice.control_page.tone` | Voice controls: the Tone page |
| `voice.control_page.pitch` | Voice controls: the Pitch page |
| `voice.control_page.mouth` | Voice controls: the Mouth page |
| `voice.control_page.tongue` | Voice controls: the Tongue page |
| `voice.control_page.throat` | Voice controls: the Throat page |
| `voice.control_page.head` | Voice controls: the Head page |
| `voice.control_page.vowels` | Voice controls: the Vowels page (the vowel map) |
| `voice.breathe` | Voice controls: Breathe, or Stop breathing (the voice sounds with no key down) |
| `voice.whisper` | Voice controls: Whisper on or off (Play keys and Breathe go voiceless) |
| `voice.head` | Head cutaway: drag an articulator |
| `voice.head_view.pressure` | Head cutaway: toggle sound pressure |
| `voice.head_view.airflow` | Head cutaway: toggle airflow |
| `voice.head_view.measurements` | Head cutaway: toggle measurements |
| `voice.head_view.grid` | Head cutaway: toggle grid |
| `voice.vowel_map` | Vowel map: a press or drag on the map moves the voice between vowels |
| `voice.control.pitch` | Voice controls: Pitch |
| `voice.control.breath` | Voice controls: Breath (lung pressure) |
| `voice.control.pressed` | Voice controls: Pressed |
| `voice.control.vibrato` | Voice controls: Vibrato depth |
| `voice.control.bright` | Voice controls: Bright |
| `voice.control.breathy` | Voice controls: Breathy |
| `voice.control.rough` | Voice controls: Rough |
| `voice.control.fry` | Voice controls: Fry |
| `voice.control.glide` | Voice controls: Glide |
| `voice.control.rounding` | Voice controls: Lip rounding |
| `voice.control.lips_open` | Voice controls: Lips open |
| `voice.control.protrude` | Voice controls: Lip protrusion |
| `voice.control.jaw` | Voice controls: Jaw |
| `voice.control.root` | Voice controls: Tongue root |
| `voice.control.tip_curl` | Voice controls: Tongue tip curl |
| `voice.control.soft_palate` | Voice controls: Soft palate |
| `voice.control.larynx` | Voice controls: Larynx height |
| `voice.control.twang` | Voice controls: Twang |
| `voice.control.false_folds` | Voice controls: False folds |
| `voice.clip_sing` | Voice clip: sing the words |
| `voice.clip_speak` | Voice clip: speak a text |
| `voice.clip_play` | Voice clip: play (notes hold the voice at their pitch) |
| `voice.clip_beat` | Voice clip: beatbox a pattern |
| `voice.beat_preset` | Beatbox clip: preset pattern menu |
| `voice.beat_tempo` | Beatbox clip: tempo (the song's tempo) |
| `voice.beat_swing` | Beatbox clip: swing |
| `voice.beat_mic` | Beatbox clip: Mic FX on or off |
| `voice.beat_length` | Beatbox clip: pattern length |
| `voice.beat_pad` | Beatbox clip: a sound pad |
| `voice.beat_bar` | Beatbox clip: a page of 16 steps in the grid |
| `voice.beat_audition` | Beatbox clip: hear a sound from the grid |
| `voice.beat_step` | Beatbox clip: a grid square |
| `voice.beat_text` | Beatbox clip: the beat as text |
| `voice.creature_pick` | Creature clip: choose the songbird, seal, alligator or elephant |
| `voice.creature_call` | Creature clip: play a call, or stop the one sounding |
| `voice.creature_breathe` | Creature clip: Breathe on or off (the breath stays on with no key down) |
| `voice.creature_keys` | Creature clip: what the keys play (the held voice or one call) |
| `voice.creature_page` | Creature clip: a page of four controls |
| `voice.creature_control` | Creature clip: a control |
| `voice.creature_labels` | Creature clip: Labels on or off in the drawing |
| `voice.creature_pressure` | Creature clip: Sound pressure on or off in the drawing |
| `voice.speech_say` | Speech clip: say the words, or stop |
| `voice.speech_example` | Speech clip: examples menu |
| `voice.speech_rate` | Speech clip: rate |
| `voice.speech_text` | Speech clip: the words |
| `voice.speech_lang_en` | Speech clip: read as English |
| `voice.speech_lang_tr` | Speech clip: read as Turkish |
| `voice.speech_lang_fi` | Speech clip: read as Finnish |
| `voice.speech_ipa` | Speech clip: Text is IPA on or off |
| `voice.speech_line` | Speech clip: start from this line |
| `voice.speech_from_start` | Speech clip: start from the first line |
| `voice.speech_pad` | Speech clip: say a consonant between two vowels (consonant chart) |
| `voice.speech_pad_vowel` | Speech clip: the vowel around the consonant chart's consonants |
| `scrim.start_beat` | Start screen: start with a beat |
| `scrim.start_empty` | Start screen: start empty |
| `sheet.abc_text` | abc text (sheet-music.html) |
| `sheet.chord_input` | chord input (sheet-music.html) |
| `sheet.chords_track` | Sheet: chords track |
| `sheet.close` | Sheet: close |
| `sheet.download` | Sheet: download |
| `sheet.edit` | Sheet: edit |
| `sheet.file_feedback` | file feedback (sheet-music.html) |
| `sheet.file_lyrics` | file lyrics (sheet-music.html) |
| `sheet.file_new` | file new (sheet-music.html) |
| `sheet.file_open` | file open (sheet-music.html) |
| `sheet.file_play` | file play (sheet-music.html) |
| `sheet.file_print` | file print (sheet-music.html) |
| `sheet.file_scan` | file scan (sheet-music.html) |
| `sheet.file_save` | file save (sheet-music.html) |
| `sheet.file_studio` | file studio (sheet-music.html) |
| `sheet.guide` | Sheet: guide |
| `sheet.import` | Sheet: import |
| `sheet.length_1` | length 1 (sheet-music.html) |
| `sheet.length_16` | length 16 (sheet-music.html) |
| `sheet.length_2` | length 2 (sheet-music.html) |
| `sheet.length_4` | length 4 (sheet-music.html) |
| `sheet.length_8` | length 8 (sheet-music.html) |
| `sheet.lyrics_text` | lyrics text (sheet-music.html) |
| `sheet.melody_track` | Sheet: melody track |
| `sheet.nav_about` | nav about (sheet-music.html) |
| `sheet.nav_community` | nav community (sheet-music.html) |
| `sheet.nav_contact` | nav contact (sheet-music.html) |
| `sheet.nav_cookie_settings` | nav cookie settings (sheet-music.html) |
| `sheet.nav_feedback` | nav feedback (sheet-music.html) |
| `sheet.nav_guides` | nav guides (sheet-music.html) |
| `sheet.nav_help` | nav help (sheet-music.html) |
| `sheet.nav_home` | nav home (sheet-music.html) |
| `sheet.nav_privacy` | nav privacy (sheet-music.html) |
| `sheet.nav_studio` | nav studio (sheet-music.html) |
| `sheet.nav_terms` | nav terms (sheet-music.html) |
| `sheet.nav_yue_guide` | nav yue guide (sheet-music.html) |
| `sheet.new_bars` | new bars (sheet-music.html) |
| `sheet.new_bpm` | new bpm (sheet-music.html) |
| `sheet.new_cancel` | new cancel (sheet-music.html) |
| `sheet.new_create` | new create (sheet-music.html) |
| `sheet.new_key` | new key (sheet-music.html) |
| `sheet.new_meter` | new meter (sheet-music.html) |
| `sheet.note_bar` | note bar (sheet-music.html) |
| `sheet.note_chord` | note chord (sheet-music.html) |
| `sheet.note_delete` | note delete (sheet-music.html) |
| `sheet.note_dot` | note dot (sheet-music.html) |
| `sheet.note_flat` | note flat (sheet-music.html) |
| `sheet.note_insert` | note insert (sheet-music.html) |
| `sheet.note_next` | note next (sheet-music.html) |
| `sheet.note_oct_down` | note oct down (sheet-music.html) |
| `sheet.note_oct_up` | note oct up (sheet-music.html) |
| `sheet.note_prev` | note prev (sheet-music.html) |
| `sheet.note_redo` | note redo (sheet-music.html) |
| `sheet.note_rest` | note rest (sheet-music.html) |
| `sheet.note_sharp` | note sharp (sheet-music.html) |
| `sheet.note_step_down` | note step down (sheet-music.html) |
| `sheet.note_step_up` | note step up (sheet-music.html) |
| `sheet.note_undo` | note undo (sheet-music.html) |
| `sheet.play_stop` | Sheet: play stop |
| `sheet.print` | Sheet: print |
| `sheet.show_problem` | show problem (src/sheet/main.ts) |
| `sheet.sing_lyrics` | sing lyrics (sheet-music.html) |
| `help.close` | Help: close |
| `help.guide_close` | Help: guide close |
| `help.guide_open` | Help: guide open |
| `help.tip_open` | Help: open or fold the first-visit tip |
| `help.open_guide` | Help: open guide |
| `help.open_controls` | Help: open the basic controls video on the help page |
| `help.video.controls` | Help page: the basic controls video starts playing (once per viewing) |
| `help.open_sheet` | Help: open the sheet music editor video on the help page |
| `help.video.sheet` | Help page: the sheet music editor video starts playing (once per viewing) |
| `help.video.singing` | Help page: the singing how-to video starts playing (once per viewing) |
| `help.open_export` | Help: open the exporting and sharing video on the help page |
| `help.video.export` | Help page: the exporting and sharing video starts playing (once per viewing) |
| `help.open_clips` | Help: open the editing clips video on the help page |
| `help.video.clips` | Help page: the editing clips video starts playing (once per viewing) |
| `help.open_saving` | Help: open the saving and backups video on the help page |
| `help.video.saving` | Help page: the saving and backups video starts playing (once per viewing) |
| `help.open_drums` | Help: open the drums and patterns video on the help page |
| `help.video.drums` | Help page: the drums and patterns video starts playing (once per viewing) |
| `help.open_recording` | Help: open the recording and audio clips video on the help page |
| `help.open_sound_design` | Help: open the sound design and knobs video on the help page |
| `help.video.sound_design` | Help page: the sound design and knobs video starts playing (once per viewing) |
| `help.video.recording` | Help page: the recording and audio clips video starts playing (once per viewing) |
| `help.open_mixing` | Help: open the mixing and effects video on the help page |
| `help.video.mixing` | Help page: the mixing and effects video starts playing (once per viewing) |
| `help.panel_video.<name>` | Studio panel: the small "Watch how" link that opens that panel's how-to video (name: sound_design, mixing, sheet, export, clips, saving, drums, recording) |
| `help.video_close` | Studio: close the how-to video player |
| `phone.demo` | Phone: demo |
| `phone.navigation` | Phone: navigation |
| `phone.open_file` | Phone: open a song file from the person's own Drive |
| `phone.open_studio` | Phone: open studio |
| `phone.play_stop` | Phone: play stop |
| `phone.remix` | Phone: remix |
| `phone.send_link` | Phone: send link |
| `phone.share_link` | Phone: share link |
| `phone.sheet` | Phone: sheet |
| `feedback.close` | close (src/feedback/form.ts) |
| `feedback.coffee` | coffee (src/feedback/coffee.ts) |
| `feedback.email` | email (src/feedback/form.ts) |
| `feedback.face_bad` | face bad (feedback rating) |
| `feedback.face_good` | face good (feedback rating) |
| `feedback.face_ok` | face ok (feedback rating) |
| `feedback.leave_close` | leave close (src/feedback/prompt.ts) |
| `feedback.leave_message` | leave message (src/feedback/prompt.ts) |
| `feedback.leave_send` | leave send (src/feedback/prompt.ts) |
| `feedback.message` | message (src/feedback/form.ts) |
| `feedback.send` | send (src/feedback/form.ts) |
| `feedback.topic_broken` | topic broken (feedback topic) |
| `feedback.topic_easier` | topic easier (feedback topic) |
| `feedback.topic_feature` | topic feature (feedback topic) |
| `feedback.topic_other` | topic other (feedback topic) |
| `feedback.website` | website (src/feedback/prompt.ts) |
| `feedback.welcome_close` | welcome close (src/feedback/welcome.ts) |
| `feedback.welcome_dismiss` | welcome dismiss (src/feedback/welcome.ts) |
| `feedback.welcome_feedback` | welcome feedback (src/feedback/welcome.ts) |
| `settings.arrange_snap` | Settings: arrange snap |
| `settings.autosave` | Settings: autosave |
| `settings.click_volume` | Settings: click volume |
| `settings.close` | Settings: close |
| `settings.cookie_settings` | Settings: cookie settings |
| `settings.count_in_bars` | Settings: count in bars |
| `settings.export_rate` | Settings: export rate |
| `settings.mic_processing` | Settings: mic processing |
| `settings.midi_input` | Settings: midi input |
| `settings.mp3_kbps` | Settings: mp3 kbps |
| `settings.output_volume` | Settings: output volume |
| `settings.privacy` | Settings: privacy |
| `menu.confirm_action` | Menu: confirm action |
| `menu.copy_embed` | Menu: copy embed |
| `menu.copy_link` | Menu: copy link |
| `menu.lyric_hold` | Piano roll: lyric hold |
| `menu.lyric_unhold` | Piano roll: lyric unhold |
| `menu.replace_action` | Menu: replace action |
| `menu.share_close` | Menu: share close |
| `menu.share_embed` | Menu: share embed |
| `menu.share_link` | Menu: share link |
| `menu.song_delete` | Menu: song delete |
| `menu.song_open` | Menu: song open |
| `menu.song_rename` | Menu: song rename |
| `menu.song_start` | Menu: song start |
| `menu.songs_close` | Menu: songs close |

## feature_use

Sent as `feature_use` with `feature`, `action` and `method`, plus `control` and `count` where noted.

| feature | actions | methods | where it fires |
| --- | --- | --- | --- |
| `clip` | draw, move, resize, copy, delete | click, key, drag, touch | Arrangement: double-click a lane to draw a clip, drag to move or resize it. Session grid: draw, copy or clear a slot |
| `dial` | change | drag, touch, key, wheel | Small dials (pan, EQ, sends, settings volumes), once at the end of each turn. `control` = the dial id. `key` also counts a BPM typed into its chip |
| `fader` | change | drag, touch, key, wheel | Mixer volume faders, once at the end of each move. `control` = the fader id |
| `history` | undo, redo | key | Studio undo and redo from the keyboard |
| `knob` | change | drag, touch, key, wheel | Instrument and effect knobs, once at the end of each turn, never per step. `control` = the knob id |
| `live_keys` | play | key, midi | Playing the armed instrument from the computer keys or a MIDI keyboard: one event after 20 s without a note, or when the page is closed or hidden. `count` = notes played |
| `loop` | toggle, set | click, key, drag, touch | Loop button on or off; a loop range dragged on the ruler |
| `midi` | connect | midi | A MIDI keyboard is available when the studio opens, or is plugged in |
| `note` | draw, move, resize, velocity, delete, copy, paste, duplicate | click, drag, touch, key | Piano roll note edits, once at the end of each gesture; copy, paste and duplicate are Cmd/Ctrl+C, V and D with the roll focused |
| `pane` | resize | drag, key | The splitter between the track list and the arrangement |
| `sample_loop` | toggle | click, key | Sampler editor: the sample loop on or off |
| `selection` | set, clear | drag, click, touch, key | Piano roll: a box dragged to select notes, or a plain click that picks one note; Escape clears it |
| `shortcut` | play_stop, rewind, undo, redo, copy, paste, duplicate, split, delete, help | key | Studio keyboard shortcuts |
| `shortcut` | undo, redo, prev, next, step_up, step_down, sharp, flat, oct_up, oct_down, dot, rest, delete, insert, bar, set_length, focus_chord, set_chord | key | Sheet editor keyboard shortcuts |
| `slider` | change | click, touch, key | Range sliders (singing voice vibrato and breathiness, the voice controls, speech rate), once per change. `control` = the slider id |
| `speech` | say, stop, empty, unreadable | click, key | Speech clip panel: Say or Cmd/Ctrl+Enter says the words, Say again stops; empty = no words to say, unreadable = words the voice cannot read (a plain message shows) |
| `text` | edit | key | A text field was edited. `control` = the field id; the text itself is never sent |
| `to_notes` | made, none, silent, too_long, load_failed, failed | click | Audio clip editor, "Turn into notes": the outcome once it finishes. `count` = notes made (on made and none) |
| `note_pitch` | shown, none, change | click, drag, touch, key | Audio clip editor, Pitch. shown and none: Show notes found the take's notes, or none (`count` = notes found), once per take. change: a note block dragged up or down, or moved with the arrow keys (`control` = `clip.note_move`) |
| `tempo` | match, none, silent, too_short, too_long, load_failed, failed, half, double | click | Audio clip editor, "Match tempo": the outcome once it finishes (match = the song tempo was set); half and double = one of the two tempos it offers after a match was chosen |
| `bars` | lined_up, none, off_tempo, silent, load_failed, failed | click | Audio clip editor, "Line up bars": the outcome once it finishes (lined_up = the clip moved onto the bar lines, and the time signature changed if its bars hold another number of beats; off_tempo = its bars are not a whole number of the song's beats) |
| `zoom` | in, out | click, key | Arrangement zoom buttons |
| `phone_open_file` | 1, 0 | click | Phone page, "Open a song file": the outcome of opening a picked `.tracks.json`. `ok` = 1 with `mb` (file size) when the song loads and plays; `ok` = 0 with `reason` (`big`, `shape`, or a short error text) when it does not |
| `save_to_same_file` | 1 | click | Desktop Save through the file picker (Chrome and Edge): the song was written to the file the person chose, which stays current across saves |
| `live_start` |  | click | NEW Go-live: the performer starts a live room from the looper |
| `live_join` | late | click | NEW A listener opens the live page and joins; late = the set had already started |
| `live_listeners` | max | auto | NEW The listener count reached a new max for this listener's view |
| `live_end` | reason | click, auto | NEW The live session ended (performer ended, performer disconnected, room expired, or the listener's side saw it end) |
