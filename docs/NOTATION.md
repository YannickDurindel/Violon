# Partition (notation view)

`js/play/engrave.js` (pure logic, unit-tested) turns a song into a notation model; `js/play/staff.js`
(`StaffRenderer`) draws it on a canvas with the same `constructor / resize() / draw(snapshot)` contract as
`RollRenderer`.

## Supported
- Treble clef, key signature (detected from the pitch histogram, at most 4 sharps/flats, or `song.key = {fifths, mode}`),
  time signature (`song.timeSig = {num, den}`, else inferred from `beatsPerBar`; 6/8 vs 3/4 guessed from the rhythm).
- Whole/half/quarter/eighth/sixteenth notes and rests, dots, ties across barlines, triplets, beams by beat (or half bar in 4/4),
  stems, flags, ledger lines (whole violin range G3-E7), accidentals once per bar, whole-bar rests, bar numbers.
- Verdict colours, active-note glow, pulsing awaited note (wait mode), live-pitch marker, finger numbers, note names.
- Display grid: 1/4 beat plus triplets; MIDI timing is rounded for display only (judging is unaffected).
- If the font cannot load, simple shapes are drawn so the melody stays readable.

## Not supported
Double stops/chords, grace notes, tuplets other than triplets, 32nd notes, dynamics, slurs, clef changes, 8va signs,
key/time changes inside a piece. Note: `normalizeSong` drops unknown fields, so `song.key` / `song.timeSig` must be
carried through by the loader to take effect.

## Integration in `js/features/play.js`
See the header comment of `js/play/staff.js` (about 10 lines): create `new StaffRenderer(canvas)` instead of
`RollRenderer` (toggle "Partition / Rouleau"), call `resize()` and `draw(snapshot)` as today.
The font loads itself (`loadStaffFont()`); the renderer redraws the last snapshot when it arrives.

## Glyph licence
Music glyphs come from **Bravura** (c) 2015 Steinberg Media Technologies GmbH, SIL Open Font License 1.1,
subset to the glyphs used: `assets/fonts/Bravura-subset.woff2`, licence in `assets/fonts/Bravura-OFL.txt`.
Credit it on the credits page.
