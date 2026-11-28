// Music engraving logic: turns a Song (monophonic melody in beats) into a notation
// model (key, time signature, bars, notes and rests with their notatable values,
// accidentals, ties, beams, stems). PURE: no canvas, no DOM, fully unit-tested.
// The drawing lives in staff.js.
//
//   engraveSong(song) -> {
//     key:     { fifths, mode:"major"|"minor", tonic:{letter,alter}, name, signature:[{letter,alter,step}] },
//     timeSig: { num, den, beatsPerBar, beatUnit, compound, symbol },
//     bars:    [{ index, start, end, events:[Event] }],       // start/end in beats
//     events:  [Event]  (flat, in time order),
//     beams:   [{ events:[Event], dir:+1|-1, levels }],
//     range:   { minStep, maxStep },                          // staff steps, 0 = bottom line (E4)
//     spell(midi) -> { letter, alter, octave, step }          // used for the live-pitch marker
//   }
//
// Event (note):  { type:"note", noteIndex, midi, letter, alter, octave, step, accidental,
//                  start, dur, value, dots, tuplet, tieNext, tiePrev, barIndex, beam, stemDir, stemTip, flags }
// Event (rest):  { type:"rest", start, dur, value, dots, tuplet, wholeBar, barIndex }
// `start`/`dur` are in quarter-note beats on the display grid (1/4 beat, plus 1/3 for triplets).
// `step` is the diatonic position: 0 = bottom line of the treble staff (E4), +1 per line/space.

const TPB = 24;                                   // ticks per beat: 1/4 = 6 ticks, 1/3 = 8, dotted 16th = 9
const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
const LETTER_FIFTHS = [0, 2, 4, -1, 1, 3, 5];     // position of each natural on the line of fifths
const FR = ["Do", "Ré", "Mi", "Fa", "Sol", "La", "Si"];
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6];        // F C G D A E B (indexes into LETTERS)
const SHARP_STEPS = [8, 5, 9, 6, 3, 7, 4];        // where they sit on the treble staff
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];         // B E A D G C F
const FLAT_STEPS = [4, 7, 3, 6, 2, 5, 1];
const MIDDLE_STEP = 4;                            // middle line (B4)
const E4_DIATONIC = 4 * 7 + 2;                    // diatonic index of E4: step 0

const mod = (a, n) => ((a % n) + n) % n;

// ------------------------------------------------------------------ spelling & key

/** Letter / alteration for a position on the line of fifths (F♭ = -8 … B♯ = 12). */
function fromFifths(p) {
  const li = LETTER_FIFTHS.findIndex(f => mod(f, 7) === mod(p, 7));
  return { letter: li, alter: (p - LETTER_FIFTHS[li]) / 7 };
}

const pcFifths = pc => mod(pc * 7 + 5, 12) - 5;   // -5 (D♭) … 6 (F♯)

/** The major-scale pitch classes of a key given by its number of sharps (+) / flats (-). */
function scalePcs(fifths) {
  const out = new Set();
  for (let p = fifths - 1; p <= fifths + 5; p++) out.add(mod(p * 7, 12));
  return out;
}

/**
 * Choose the major/minor key that fits the melody best: fewest notes outside the
 * scale, then the key whose tonic the melody ends on, then fewest accidentals (≤ 4).
 */
export function detectKey(song) {
  const w = new Array(12).fill(0);
  const notes = song.notes;
  for (const n of notes) w[mod(Math.round(n.midi), 12)] += Math.min(Math.max(n.dur, 0.25), 4);
  const lastPc = notes.length ? mod(Math.round(notes[notes.length - 1].midi), 12) : 0;
  const firstPc = notes.length ? mod(Math.round(notes[0].midi), 12) : 0;
  let best = null;
  for (let f = -4; f <= 4; f++) {
    const set = scalePcs(f);
    let out = 0;
    for (let pc = 0; pc < 12; pc++) if (!set.has(pc)) out += w[pc];
    const major = mod(f * 7, 12), minor = mod(major + 9, 12);
    const end = lastPc === major || lastPc === minor ? 2 : firstPc === major || firstPc === minor ? 1 : 0;
    const tonicWeight = w[major] + w[minor];
    const cand = { f, out, end, tonicWeight, major, minor };
    if (!best || cand.out < best.out - 1e-9
      || (Math.abs(cand.out - best.out) < 1e-9 && (cand.end > best.end
        || (cand.end === best.end && (cand.tonicWeight > best.tonicWeight + 1e-9
          || (Math.abs(cand.tonicWeight - best.tonicWeight) < 1e-9 && Math.abs(cand.f) < Math.abs(best.f))))))) best = cand;
  }
  // major or minor? ends on the minor tonic, or the minor tonic outweighs the major one
  let mode = "major";
  if (lastPc === best.minor) mode = "minor";
  else if (lastPc !== best.major && w[best.minor] > w[best.major]) mode = "minor";
  return { fifths: best.f, mode };
}

function keyInfo(fifths, mode) {
  const sharps = fifths > 0, n = Math.abs(fifths);
  const signature = [];
  const order = sharps ? SHARP_ORDER : FLAT_ORDER, steps = sharps ? SHARP_STEPS : FLAT_STEPS;
  for (let i = 0; i < n; i++) signature.push({ letter: order[i], alter: sharps ? 1 : -1, step: steps[i] });
  const tonicPos = mode === "minor" ? fifths + 3 : fifths;
  const t = fromFifths(tonicPos);
  const acc = t.alter > 0 ? "♯" : t.alter < 0 ? "♭" : "";
  return {
    fifths, mode, signature,
    tonic: t,
    name: `${FR[t.letter]}${acc} ${mode === "minor" ? "mineur" : "majeur"}`,
  };
}

/** Per-letter alteration implied by the key signature. */
function signatureAlters(fifths) {
  const a = new Array(7).fill(0);
  const sharps = fifths > 0, order = sharps ? SHARP_ORDER : FLAT_ORDER;
  for (let i = 0; i < Math.abs(fifths); i++) a[order[i]] = sharps ? 1 : -1;
  return a;
}

/** Spell a MIDI pitch for a key (sharps in sharp keys, flats in flat keys, raised 7th in minor). */
export function spellMidi(midi, fifths, mode = "major") {
  midi = Math.round(midi);
  const pc = mod(midi, 12);
  const base = pcFifths(pc);
  const centre = fifths + (mode === "minor" ? 3.5 : 2.5);
  let best = null;
  for (const p of [base - 12, base, base + 12]) {
    if (p < -8 || p > 12) continue;                       // at most one sharp / flat
    const d = Math.abs(p - centre);
    if (!best || d < best.d) best = { p, d };
  }
  const { letter, alter } = fromFifths(best.p);
  const octave = Math.floor((midi - alter) / 12) - 1;
  return { letter, alter, octave, step: octave * 7 + letter - E4_DIATONIC };
}

// ------------------------------------------------------------------ time signature

/** Guess 6/8 vs 3/4 (resp. 12/8 vs 6/4) from the rhythm: both are 3 or 6 quarter-note beats. */
function looksCompound(song) {
  const bpb = song.beatsPerBar;
  let pulse = 0, simple = 0;
  for (const n of song.notes) {
    const off = mod(n.start, bpb);
    const onPulse = Math.abs(mod(off, 1.5)) < 0.06 || Math.abs(mod(off, 1.5) - 1.5) < 0.06;
    if (Math.abs(n.dur - 1.5) < 0.08 && onPulse) pulse += 2;
    else if (n.dur >= 0.95 && onPulse && Math.abs(mod(off, 1) - 0) > 0.06) pulse += 1;     // quarter on the 2nd eighth
    else if (n.dur >= 0.95 && Math.abs(mod(off, 1)) < 0.06 && !onPulse) simple += 2;     // quarter/half off the 1.5 pulse
    else if (Math.abs(n.dur - 1) < 0.08 && onPulse && Math.abs(mod(off, 1.5)) < 0.06 && off > 0.06 && Math.abs(off - 1) > 0.06) simple += 1;
  }
  return pulse >= 4 && pulse > simple * 1.5;
}

export function timeSignatureOf(song) {
  const ts = song.timeSig;
  let num, den;
  if (ts && ts.num > 0 && ts.den > 0) { num = ts.num; den = ts.den; }
  else {
    const bpb = song.beatsPerBar > 0 ? song.beatsPerBar : 4;
    den = 4; num = Math.round(bpb);
    for (const d of [4, 8, 16]) { const nn = (bpb * d) / 4; if (Math.abs(nn - Math.round(nn)) < 1e-6) { den = d; num = Math.round(nn); break; } }
    if (den === 4 && (num === 3 || num === 6) && looksCompound(song)) { den = 8; num = num * 2; }
  }
  const beatsPerBar = (num * 4) / den;
  const compound = den >= 8 && num > 3 && num % 3 === 0;
  const beatUnit = compound ? 1.5 : den === 2 ? 2 : den === 8 ? 0.5 : den === 16 ? 0.25 : 1;
  const symbol = null;
  return { num, den, beatsPerBar, beatUnit, compound, symbol: song.timeSig?.symbol ?? symbol };
}

// ------------------------------------------------------------------ rhythm

// nominal values in ticks → [name, dots]
const PLAIN = [
  [96, "whole", 0], [72, "half", 1], [48, "half", 0], [36, "quarter", 1], [24, "quarter", 0],
  [18, "eighth", 1], [12, "eighth", 0], [9, "16th", 1], [6, "16th", 0],
];
// the same durations inside a triplet (×2/3)
const TUPLET = [[32, "half", 0], [16, "quarter", 0], [8, "eighth", 0], [4, "16th", 0]];

const BASE_TICKS = { whole: 96, half: 48, quarter: 24, eighth: 12, "16th": 6 };

function snapTick(beats) {
  const t = beats * TPB;
  const q4 = Math.round(t / 6) * 6, q3 = Math.round(t / 8) * 8;
  const e4 = Math.abs(t - q4), e3 = Math.abs(t - q3);
  if (e4 <= 1.0 || e4 <= e3) return q4;                    // 1.0 tick = 1/24 beat tolerance for the plain grid
  if (e3 <= 1.2 && q3 % 6 !== 0) return q3;                // clearly a triplet position
  return q4;
}

/** Break `len` ticks (starting at `start` inside a bar) into notatable values. */
function decompose(start, len, meter, tuplet) {
  const out = [];
  const table = tuplet ? TUPLET : PLAIN;
  let pos = start, rem = len;
  const U = meter.beatUnit * TPB;
  while (rem >= (tuplet ? 4 : 6)) {
    let pick = null;
    for (const row of table) {
      const [v, name, dots] = row;
      if (v > rem) continue;
      if (!tuplet) {
        const base = BASE_TICKS[name];
        const grid = base >= 48 ? 24 : base >= 24 ? 12 : base;
        if (pos % grid !== 0) continue;
        if (v === 96 && pos % 96 !== 0) continue;
        if (v < 24 && pos % U !== 0 && (pos % U) + v > U) continue;   // do not straddle a beat with a short value
      }
      pick = row; break;
    }
    if (!pick) pick = table[table.length - 1];
    out.push({ start: pos, ticks: pick[0], value: pick[1], dots: pick[2] });
    pos += pick[0]; rem -= pick[0];
  }
  if (rem > 0 && out.length) out[out.length - 1].ticks += rem;      // never lose time: the bar must stay full
  return out;
}

/** Quantise the notes on the display grid; returns [{ noteIndex, midi, s, e }] in ticks. */
function quantise(song) {
  const q = [];
  let prevEnd = 0;
  song.notes.forEach((n, i) => {
    let s = snapTick(n.start), e = snapTick(n.start + n.dur);
    if (s < prevEnd) s = prevEnd;
    const tri = s % 6 !== 0 || e % 6 !== 0;
    const minLen = tri ? 4 : 6;
    if (e - s < minLen) e = s + (tri ? 8 : 6);
    // never run into the next note's onset
    const next = song.notes[i + 1];
    if (next) { const ns = snapTick(next.start); if (e > ns && ns - s >= minLen) e = ns; }
    q.push({ noteIndex: i, midi: Math.round(n.midi), s, e });
    prevEnd = e;
  });
  return q;
}

// ------------------------------------------------------------------ main

/**
 * Engrave a song. `song` is the app's Song ({ notes:[{midi,start,dur}], beatsPerBar, totalBeats, key?, timeSig? }).
 * `song.key = { fifths, mode? }` overrides the detected key.
 */
export function engraveSong(song) {
  const meter = timeSignatureOf(song);
  const kd = song.key && Number.isFinite(song.key.fifths)
    ? { fifths: Math.max(-7, Math.min(7, song.key.fifths | 0)), mode: song.key.mode === "minor" ? "minor" : "major" }
    : detectKey(song);
  const key = keyInfo(kd.fifths, kd.mode);
  const sigAlter = signatureAlters(kd.fifths);
  const barTicks = Math.round(meter.beatsPerBar * TPB);

  const q = quantise(song);
  const lastEnd = q.length ? q[q.length - 1].e : 0;
  const total = Math.max(lastEnd, Math.round((song.totalBeats || 0) * TPB / 6) * 6);
  const barCount = Math.max(1, Math.ceil(total / barTicks - 1e-9));

  // 1. cut the timeline into notes/rests per bar
  const bars = [];
  for (let b = 0; b < barCount; b++) bars.push({ index: b, start: (b * barTicks) / TPB, end: ((b + 1) * barTicks) / TPB, events: [] });
  const perBar = bars.map(() => []);
  const pushRange = (b, from, to, extra) => perBar[b].push({ from, to, ...extra });
  let cursor = 0;
  const addGap = (from, to) => {
    for (let b = Math.floor(from / barTicks); b < barCount && b * barTicks < to; b++) {
      const lo = Math.max(from, b * barTicks), hi = Math.min(to, (b + 1) * barTicks);
      if (hi > lo) pushRange(b, lo, hi, { type: "rest" });
    }
  };
  for (const n of q) {
    if (n.s > cursor) addGap(cursor, n.s);
    for (let b = Math.floor(n.s / barTicks); b < barCount && b * barTicks < n.e; b++) {
      const lo = Math.max(n.s, b * barTicks), hi = Math.min(n.e, (b + 1) * barTicks);
      if (hi > lo) pushRange(b, lo, hi, { type: "note", n, cutStart: lo > n.s, cutEnd: hi < n.e });
    }
    cursor = n.e;
  }
  if (cursor < barCount * barTicks) addGap(cursor, barCount * barTicks);

  // 2. split into notatable values, spell, accidentals
  const events = [];
  for (let b = 0; b < barCount; b++) {
    const base = b * barTicks;
    const accState = new Map();             // "letter,octave" -> current alter within this bar
    const list = perBar[b];
    if (list.length === 1 && list[0].type === "rest" && list[0].to - list[0].from === barTicks) {
      const ev = { type: "rest", start: base / TPB, dur: barTicks / TPB, value: "whole", dots: 0, tuplet: null, wholeBar: true, barIndex: b };
      bars[b].events.push(ev); events.push(ev); continue;
    }
    for (const seg of list) {
      const tuplet = seg.from % 6 !== 0 || seg.to % 6 !== 0;
      const pieces = decompose(seg.from - base, seg.to - seg.from, meter, tuplet);
      if (!pieces.length) continue;
      let sp = null;
      if (seg.type === "note") sp = spellMidi(seg.n.midi, kd.fifths, kd.mode);
      pieces.forEach((p, k) => {
        const ev = {
          type: seg.type, start: (base + p.start) / TPB, dur: p.ticks / TPB, value: p.value, dots: p.dots,
          tuplet: tuplet ? { num: 3, den: 2 } : null, barIndex: b, wholeBar: false,
        };
        if (tuplet) ev.dur = p.ticks / TPB;
        if (seg.type === "note") {
          const first = k === 0 && !seg.cutStart;
          Object.assign(ev, {
            noteIndex: seg.n.noteIndex, midi: seg.n.midi, letter: sp.letter, alter: sp.alter, octave: sp.octave, step: sp.step,
            accidental: null, tieNext: k < pieces.length - 1 || seg.cutEnd, tiePrev: k > 0 || seg.cutStart,
            beam: null, stemDir: null, stemTip: 0, flags: 0,
          });
          if (first || !ev.tiePrev) {
            const keyStr = sp.letter + "," + sp.octave;
            const cur = accState.has(keyStr) ? accState.get(keyStr) : sigAlter[sp.letter];
            if (sp.alter !== cur) ev.accidental = sp.alter > 0 ? "sharp" : sp.alter < 0 ? "flat" : "natural";
            accState.set(keyStr, sp.alter);
          }
        }
        bars[b].events.push(ev); events.push(ev);
      });
    }
  }
  // a bar's first event after a barline-tie never repeats the accidental (handled by tiePrev)

  // 3. stems and beams
  const beams = assignBeams(bars, meter);

  let minStep = 0, maxStep = 8;
  for (const e of events) if (e.type === "note") { minStep = Math.min(minStep, e.step); maxStep = Math.max(maxStep, e.step); }

  return {
    key, timeSig: meter, bars, events, beams, range: { minStep, maxStep }, totalBeats: barCount * meter.beatsPerBar,
    spell: midi => spellMidi(midi, kd.fifths, kd.mode),
  };
}

// ------------------------------------------------------------------ stems & beams

const flagsOf = e => (e.value === "eighth" ? 1 : e.value === "16th" ? 2 : 0);

function assignBeams(bars, meter) {
  const beams = [];
  const U = meter.compound ? 1.5 : meter.den === 2 ? 2 : meter.den === 8 ? meter.beatsPerBar : 1;
  for (const bar of bars) {
    let groups = [], cur = null, curKey = null;
    for (const e of bar.events) {
      const beamable = e.type === "note" && (e.value === "eighth" || e.value === "16th");
      if (!beamable) { cur = null; curKey = null; continue; }
      let key;
      if (e.tuplet) { const span = (BASE_TICKS[e.value] * 2) / TPB; key = "t" + e.value + ":" + Math.floor((e.start - bar.start) / span + 1e-6); }
      else key = "p" + Math.floor((e.start - bar.start) / U + 1e-6);
      if (cur && key === curKey) cur.push(e);
      else { cur = [e]; curKey = key; groups.push(cur); }
    }
    // 4/4-like bars: four plain eighths in a half bar are beamed together
    if (!meter.compound && meter.beatUnit === 1 && meter.beatsPerBar % 2 === 0) {
      const merged = [];
      for (let i = 0; i < groups.length; i++) {
        const a = groups[i], b2 = groups[i + 1];
        const plain = g => g.length === 2 && g.every(e => e.value === "eighth" && !e.dots && !e.tuplet);
        if (b2 && plain(a) && plain(b2) && Math.floor((a[0].start - bar.start) / 2 + 1e-6) === Math.floor((b2[0].start - bar.start) / 2 + 1e-6)
          && Math.abs(a[0].start - Math.floor((a[0].start - bar.start) / 2 + 1e-6) * 2 - bar.start) < 1e-6 && Math.abs(b2[0].start - a[0].start - 1) < 1e-6) { merged.push([...a, ...b2]); i++; }
        else merged.push(a);
      }
      groups = merged;
    }
    for (const g of groups) {
      if (g.length < 2) continue;
      const dir = groupDir(g);
      const beam = { events: g, dir, levels: Math.max(...g.map(flagsOf)) };
      fitBeam(beam);
      g.forEach(e => { e.beam = beam; e.stemDir = dir; e.flags = flagsOf(e); });
      beams.push(beam);
    }
    for (const e of bar.events) {
      if (e.type !== "note") continue;
      if (e.stemDir == null && e.value !== "whole") {
        e.stemDir = e.step >= MIDDLE_STEP ? -1 : 1;
        e.stemTip = e.stemDir > 0 ? Math.max(e.step + 7, MIDDLE_STEP) : Math.min(e.step - 7, MIDDLE_STEP);
        e.flags = flagsOf(e);
      }
    }
  }
  return beams;
}

/** Stem direction of a beamed group: the note farthest from the middle line decides. */
function groupDir(g) {
  let far = g[0], best = -1;
  for (const e of g) { const d = Math.abs(e.step - MIDDLE_STEP); if (d > best) { best = d; far = e; } }
  return far.step >= MIDDLE_STEP ? -1 : 1;
}

/** Straight beam through the group: gentle slope, every stem at least 3 spaces long. */
function fitBeam(beam) {
  const g = beam.events, d = beam.dir;
  const x0 = g[0].start, xl = g[g.length - 1].start, span = Math.max(1e-6, xl - x0);
  const ideal = e => e.step + d * 7;
  let delta = ideal(g[g.length - 1]) - ideal(g[0]);
  delta = Math.max(-2, Math.min(2, delta)) * (Math.abs(delta) < 1 ? 0 : 1);       // flat beam for near-flat groups
  const frac = e => (e.start - x0) / span;
  let a0 = d > 0 ? -Infinity : Infinity;
  for (const e of g) {
    const need = e.step + d * 6 - delta * frac(e);                                 // min stem length: 3 spaces
    a0 = d > 0 ? Math.max(a0, need) : Math.min(a0, need);
  }
  // reach at least the middle line
  for (const e of g) {
    const need = MIDDLE_STEP - delta * frac(e);
    a0 = d > 0 ? Math.max(a0, need) : Math.min(a0, need);
  }
  beam.slope = delta;                                  // total rise (in steps) from first to last stem tip
  beam.tip0 = a0;
  for (const e of g) e.stemTip = a0 + delta * frac(e);
}

/** Helpers for the renderer / tests. */
export const staffStep = (letter, octave) => octave * 7 + letter - E4_DIATONIC;
export { LETTERS, LETTER_PC, TPB };
