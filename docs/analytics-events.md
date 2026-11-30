# Analytics events

| GA4 event name | Where it fires | Properties |
| --- | --- | --- |
| abc_export | Studio sheet export | notes, chords, top_note |
| abc_import | Studio imports ABC | notes, chords, skipped, lyrics |
| backup_nudge_shown | Studio backup reminder | — |
| begin_checkout **NEW** | Coffee link clicked in studio, sheet editor, site or feedback thanks | value, currency, where, products |
| embed_play | Embedded player plays | — |
| export_audio | Studio audio, MIDI or stems export | format |
| feedback_opened | Feedback form opens | where |
| feedback_sent | Feedback form or leaving card submitted | source, where, rating, topic, comment (leaving card) |
| first_note | First note entered in studio | — |
| leave_prompt_shown | Leaving card shown | where |
| new_song | Studio creates a song | template |
| phone_next_step | Studio phone page action | choice |
| project_open | Studio opens a file | file |
| project_save | Studio saves a project | — |
| purchase **NEW** | Coffee order confirmed on thank-you page | transaction_id, value, currency, products |
| remix | Shared song opened for remixing | tracks |
| resume_project | Studio opens a saved song in progress | — |
| share_link | Studio creates a share link | tracks, left_out, from |
| shared_open | Shared player opens | device |
| sheet_edit | Sheet editor edited | — |
| sheet_open | Sheet editor opens | from |
| sheet_save | Sheet editor saves | problems, bars |
| sheet_to_studio | Sheet sent to studio | notes, chords, sings |
| sheet_view | Studio sheet viewed | notes, chords, clef |
| studio_open | Studio opens | — |
| template_open | Studio opens a template | template, from |

26 distinct names; cap: 30 names. `coffee_click` is retired, replaced by begin_checkout and purchase. Ecommerce sends Checkout Started and Order Completed to Zaraz; purchase also supplies order_id, revenue and total to Zaraz for mapping.
