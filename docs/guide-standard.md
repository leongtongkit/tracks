# Guide standard

Every guide under `/blog/` teaches one thing, with material that exists nowhere else: a studio
screenshot and, where sound is the point, a short example made in Tracks that the reader can play
and open in the studio. This page is the bar for new guides and for rewrites.

## What every guide carries

1. **Its own example song**, made in Tracks for this guide. It lives at
   `examples/guides/<slug>.json` (a Tracks song, the same format the studio saves). It is short
   (4 to 16 bars) and shows exactly what the guide teaches: a ska guide gets an offbeat skank
   and a walking bass, not the house demo with a new name. Its tempo, key, instruments and notes
   are chosen for this guide.
2. **At least one studio screenshot** of that song, made by the example tool (below), with alt
   text that says what the picture shows ("The piano roll with the offbeat guitar chops on beats
   2 and 4"), not "screenshot".
3. **Where sound is the point, a playable example**: the song rendered by Tracks to MP3 and
   placed with `<audio controls preload="none">`, with a link under it:
   "Open this example in the studio" (`/studio#s=…`, the share link the tool prints).
   Sound is the point for genres, instruments, effects, mixing, rhythm, chords and melody. It is
   not for, say, a comparison of two apps: those get screenshots only.

No stock photos, no third-party audio, no images from image generators: every picture and sound is made
in Tracks or by us.

## Making the example files

```
npx wrangler dev --port 8787          # the local site, in another terminal
node scripts/guide-example.mjs <slug> --write # reads examples/guides/<slug>.json
```

The tool opens the song in the local studio the way a visitor's share link does, saves
`public/media/guides/<slug>.jpg` (the studio with the song, 1280 by 720) and
`public/media/guides/<slug>.mp3` (Tracks' own MP3 export at 128 kbps), and prints the share link
for "Open this example in the studio". `--no-audio` skips the MP3 for screenshot-only guides;
`--focus "<track name>"` opens that track's notes under the arrangement, in the drum grid for drums and the piano roll otherwise (best
for a part within about an octave, since the piano roll shows about 11 rows).
`--panel instrument|sounds|mixer` then switches the bottom panel to that tab (Instrument and Sounds
show the first track), and `--show "<label>"` scrolls it until the control with that label sits in
the middle, so a guide about a knob shows that knob: `--panel instrument --show Detune`. `--click "<button>"` presses a button first, by the name it shows (`--panel mixer --click edit` opens the first track's EQ editor).
Look at the picture before you keep it, and write the alt text and caption from what it shows.

Presets play at their own octave: Sub Sine sounds two octaves below the note you write, and Fat Saw,
Acid Line, Square Growl, FM Knock and Upright Bass one octave below. Write a Sub Sine bass around C3 to
C4 to hear it around C1 to C2, and listen to the MP3 before you keep it. The checker refuses a part
that sounds below C1, and a studio link whose notes differ from the example file.

Write the link as `href="/studio#example"`; `--write` replaces it with the real share link.

A guide that is already long and correct keeps its text: give it its example and fix only what the
studio contradicts (check the code, not memory). Shortening a good guide to fit an example makes it
worth less, not more.

Markup, inside the article where the example belongs (not stuck at the top or bottom):

```html
<figure class="guide-example">
  <img src="/media/guides/<slug>.jpg" width="1280" height="720" loading="lazy" alt="…" />
  <figcaption>…what to listen or look for…</figcaption>
  <audio controls preload="none" src="/media/guides/<slug>.mp3"></audio>
  <a href="/studio#example">Open this example in the studio</a>
</figure>
```

## Structure and writing

- **Headings follow the subject.** Write the headings this topic needs, in the order a reader
  needs them. Do not reuse a skeleton from another guide. "Step 1: Set your tempo" and
  "Mix and export" under every genre is exactly what this standard exists to stop. Across the
  genre guides (`make-…` and `how-to-make-…`), no heading text other than
  "Frequently asked questions" may appear in more than 3 guides. The checker enforces this.
- **No padding.** No intro that restates the title, no closing summary of what was just said,
  no filler sentences to reach a length. A guide is as long as its subject.
- **Only true statements about Tracks.** Name controls the way the studio names them, and check
  them in the studio. Never promise a feature Tracks does not have.
- **Frequently asked questions** only for questions people actually ask (Search Console
  queries are a good source), each answered in two to four sentences.
- **URLs never change.** Rewriting a guide keeps its slug. Never remove, rename, redirect or
  noindex a guide URL.

### Voice

These rules cover every public text page: the guides, the home page, About, Contact, Terms and
Privacy, and the guide titles and summaries in `posts.json`.

- **A person explaining to a friend.** Plain words, "you", and the reason behind each step.
- **Vary the sentences.** Mix short sentences with longer ones. Do not open three sentences in a
  row the same way.
- **Concrete over general.** Real numbers (BPM, bars, steps, dB, Hz) and the studio's real control
  names, not "adjust the settings until it sounds right".
- **No throat-clearing and no recap.** Start with the useful part and stop when it is said.
- **At most 3 em dashes in a page's article text.** Use a comma, a colon, a full stop or brackets.
- **No stock phrases:** delve, unlock, unleash, elevate, seamless, game-changer, embark, tapestry,
  plethora, myriad, ever-evolving, "a testament to", "in today's", "whether you're a beginner or",
  "look no further", "dive into", "it's worth noting", "in conclusion", "in summary", "without
  further ado".
- **No invented experience.** Never write an anecdote, a personal history or a credential for the
  author ("when I was touring…", "after 15 years of producing…"). Never state a fact about the
  author that the author has not given.
- **Clean text and files.** No zero-width, no-break, soft-hyphen, bidi or other invisible
  characters, and no EXIF, XMP, C2PA or ID3 metadata in the guide pictures and sounds.
- **Legal pages** (Terms, Privacy) may change style only: their meaning stays exactly the same.

## The checker

`npx vitest run tests/site/guide-standard.test.js` runs on every deploy. For every guide it
checks that the article has at least one image or audio file from `/media/guides/` that exists
on disk, that every image has alt text, width and height, that every example audio has an
"Open this example in the studio" share link that opens a song, and that the genre-guide heading
rule holds. Guides written before this standard are listed in the test as not yet rebuilt; that
list only shrinks.

`npx vitest run tests/site/voice.test.js` checks the voice rules: no invisible characters in any
public page or `posts.json`, no stock phrase on any text page or in any guide title or summary, at
most 3 em dashes in each text page's article text, and no metadata in `public/media/guides/`. Pages
written before these rules are listed in `tests/site/voice-pending.json`; that list only shrinks,
and the test refuses a listed page that already passes.
