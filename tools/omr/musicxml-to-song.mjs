#!/usr/bin/env node
// MusicXML (.xml / .mxl) -> Violon song JSON. Pure Node ESM, no dependencies.
//
//   node tools/omr/musicxml-to-song.mjs file.mxl [more.mxl ...]   (several files = successive movements/pages)
//
// Exports: parseXml, readMxl, convertMusicXml, convertFiles.
// A song is { title, composer, bpm, beatsPerBar, totalBeats, notes:[[midi,start,dur]...], meta }.
// `start`/`dur` are in quarter-note beats, notes are monophonic and sorted (skyline of the violin staff).

import { inflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { foldIntoRange } from "../../js/play/song.js";

/* ------------------------------------------------------------------ XML */

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = s => s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m));

/** Tiny non-validating XML parser -> { name, attrs, children, text }. */
export function parseXml(xml) {
  const root = { name: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>|<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) { top.text += m[1]; continue; }
    if (m[6] !== undefined) { top.text += decode(m[6]); continue; }
    if (m[3] === undefined) continue; // comment / PI / doctype
    if (m[2] === "/") { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    for (const a of m[4].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3]);
    const el = { name: m[3], attrs, children: [], text: "" };
    top.children.push(el);
    if (m[5] === "/") continue; // self closed
    stack.push(el);
  }
  return root.children[0];
}

const kids = (el, name) => (el ? el.children.filter(c => c.name === name) : []);
const kid = (el, name) => (el ? el.children.find(c => c.name === name) : undefined);
const txt = (el, name) => { const k = kid(el, name); return k ? k.text.trim() : undefined; };
const num = (el, name) => { const t = txt(el, name); return t === undefined || t === "" ? undefined : Number(t); };

/* ------------------------------------------------------------------ ZIP (.mxl) */

/** Returns the main MusicXML document of a .mxl (zip) buffer as a string. */
export function readMxl(buf) {
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) return buf.toString("utf8"); // plain xml
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("mxl: fin d'archive introuvable");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    files.set(name, { method, csize, lho });
    p += 46 + nlen + elen + clen;
  }
  const get = name => {
    const f = files.get(name);
    if (!f) return null;
    const dataStart = f.lho + 30 + buf.readUInt16LE(f.lho + 26) + buf.readUInt16LE(f.lho + 28);
    const raw = buf.subarray(dataStart, dataStart + f.csize);
    return (f.method === 8 ? inflateRawSync(raw) : raw).toString("utf8");
  };
  let main = null;
  const container = get("META-INF/container.xml");
  if (container) { const m = /full-path="([^"]+)"/.exec(container); if (m) main = m[1]; }
  if (!main || !files.has(main)) main = [...files.keys()].find(n => /\.(xml|musicxml)$/i.test(n) && !n.startsWith("META-INF"));
  if (!main) throw new Error("mxl: aucun document MusicXML");
  return get(main);
}

/* ------------------------------------------------------------------ helpers */

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const TYPE_Q = { maxima: 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25, "32nd": 0.125, "64th": 0.0625, "128th": 0.03125 };
const TEMPO_WORDS = [[/\b(grave|lento|largo)\b/i, 50], [/\b(larghetto|adagio)\b/i, 66], [/\bandantino\b/i, 84], [/\b(andante)\b/i, 78],
  [/\b(moderato)\b/i, 100], [/\b(allegretto)\b/i, 112], [/\b(allegro|animato)\b/i, 132], [/\b(vivace|vivo)\b/i, 150], [/\b(presto)\b/i, 176]];
const ACC_NAME = /piano|klavier|keyboard|organ|harp|guitar|guitare|bass|basse|cello|violoncelle|continuo|accomp/i;
const VIOLIN_NAME = /\bviolin(?!cel)|\bviolon(?!cel)|\bvln\b|\bvl\.?\s*\d?\b|violin\s*[12i]/i;

function metronomeToBpm(metro) {
  const unit = txt(metro, "beat-unit");
  const m = /^\s*(?:ca\.?\s*|c\.\s*)?(\d{2,3})\s*$/.exec(txt(metro, "per-minute") || ""); // OCR garbage like "9e>" is rejected
  const pm = m ? Number(m[1]) : NaN;
  if (!unit || !(pm >= 20 && pm <= 300)) return undefined;
  let q = TYPE_Q[unit] ?? 1;
  const dots = kids(metro, "beat-unit-dot").length;
  if (dots) q *= 2 - Math.pow(0.5, dots);
  return pm * q;
}

/** Duration of a note in quarter beats when <duration> is missing. */
function typeDuration(note) {
  const type = txt(note, "type");
  if (!type || !(type in TYPE_Q)) return undefined;
  let q = TYPE_Q[type];
  const dots = kids(note, "dot").length;
  if (dots) q *= 2 - Math.pow(0.5, dots);
  const tm = kid(note, "time-modification");
  if (tm) { const a = num(tm, "actual-notes"), n = num(tm, "normal-notes"); if (a > 0 && n > 0) q = (q * n) / a; }
  return q;
}

/* ------------------------------------------------------------------ part reading */

function readPart(partEl, partName, init = {}) {
  const st = { divisions: 1, beats: 4, beatType: 4, fifths: 0, mode: "major", transpose: 0, hasTime: false, ...init };
  const measures = [];
  const warnings = new Set();
  let tempo, tempoFromSound = false, tempoWord;
  let staffCount = 1;
  // OCR often misreads the number of a "♩ = 96" mark (Audiveris then writes tempo="9"): implausible values are ignored
  const setSoundTempo = v => {
    const t = Number(v);
    if (t >= 30 && t <= 300) { tempo = t; tempoFromSound = true; } else warnings.add(`tempo illisible (${v}) ignoré`);
  };

  for (const mEl of kids(partEl, "measure")) {
    for (const att of kids(mEl, "attributes")) {
      const d = num(att, "divisions"); if (d > 0) st.divisions = d;
      const key = kid(att, "key");
      if (key) { const f = num(key, "fifths"); if (Number.isFinite(f)) st.fifths = f; const md = txt(key, "mode"); if (md) st.mode = md; }
      const time = kid(att, "time");
      if (time) {
        const b = txt(time, "beats"), bt = num(time, "beat-type");
        if (b && bt > 0) {
          // "3+2" style sums, "6" plain
          const beats = b.split("+").reduce((s, x) => s + (parseFloat(x) || 0), 0);
          if (beats > 0) { st.beats = beats; st.beatType = bt; st.hasTime = true; }
        }
      }
      const sc = num(att, "staves"); if (sc > 0) staffCount = Math.max(staffCount, sc);
      const tr = kid(att, "transpose");
      if (tr) st.transpose = (num(tr, "chromatic") || 0) + 12 * (num(tr, "octave-change") || 0);
      for (const clef of kids(att, "clef")) {
        const oc = num(clef, "clef-octave-change");
        if (oc) warnings.add(`clef-octave-change ${oc > 0 ? "+" : ""}${oc} (hauteurs MusicXML prises telles quelles)`);
      }
    }

    // tempo, repeats, endings, jumps
    let fwd = false, bwd = false, times = 1, endStart, endStop;
    for (const dir of kids(mEl, "direction")) {
      const snd = kid(dir, "sound");
      if (snd?.attrs.tempo && tempo === undefined) setSoundTempo(snd.attrs.tempo);
      const dt = kid(dir, "direction-type");
      const metro = kid(dt, "metronome");
      if (metro && tempo === undefined) { tempo = metronomeToBpm(metro); if (tempo === undefined) warnings.add("métronome illisible (OCR)"); }
      for (const w of kids(dt, "words")) {
        const t = w.text.trim();
        if (!tempoWord) for (const [re, v] of TEMPO_WORDS) if (re.test(t) && t.length < 30) { tempoWord = { bpm: v, word: t }; break; }
        if (/d\.?\s*c\.?|da capo/i.test(t) && t.length < 25) warnings.add("D.C. ignoré");
        else if (/d\.?\s*s\.?\b|dal segno/i.test(t) && t.length < 25) warnings.add("D.S. ignoré");
        else if (/\bcoda\b|\bfine\b/i.test(t) && t.length < 12) warnings.add(`« ${t} » ignoré`);
      }
      if (snd?.attrs.dacapo || snd?.attrs.dalsegno) warnings.add("D.C./D.S. ignoré");
    }
    for (const s of kids(mEl, "sound")) if (s.attrs.tempo && tempo === undefined) setSoundTempo(s.attrs.tempo);
    for (const bl of kids(mEl, "barline")) {
      const rep = kid(bl, "repeat");
      if (rep) { if (rep.attrs.direction === "forward") fwd = true; else if (rep.attrs.direction === "backward") { bwd = true; times = Number(rep.attrs.times) || 1; } }
      const en = kid(bl, "ending");
      if (en) {
        const nums = (en.attrs.number || "").split(/[,\s]+/).map(Number).filter(n => n > 0);
        if (en.attrs.type === "start") endStart = nums; else endStop = true;
      }
    }

    const expected = st.beats * 4 / st.beatType;
    const m = {
      number: mEl.attrs.number, implicit: mEl.attrs.implicit === "yes", expected,
      fifths: st.fifths, mode: st.mode,
      beats: st.beats, beatType: st.beatType, hasTime: st.hasTime,
      events: [], filled: 0, fwd, bwd, times, endStart, endStop, hasNotes: false,
    };

    // notes
    let pos = 0, lastStart = 0;
    const voiceSum = new Map();
    for (const el of mEl.children) {
      if (el.name === "backup") { pos -= (num(el, "duration") || 0) / st.divisions; continue; }
      if (el.name === "forward") { pos += (num(el, "duration") || 0) / st.divisions; continue; }
      if (el.name !== "note") continue;
      if (kid(el, "grace")) continue;
      const isChord = !!kid(el, "chord");
      let dur = num(el, "duration");
      dur = dur > 0 ? dur / st.divisions : typeDuration(el);
      if (!(dur >= 0)) dur = 0;
      const staff = num(el, "staff") || 1;
      const voice = `${staff}-${txt(el, "voice") || "1"}`;
      const start = isChord ? lastStart : pos;
      if (!isChord) { lastStart = pos; pos += dur; }
      if (staff !== 1) continue;
      if (!isChord) voiceSum.set(voice, (voiceSum.get(voice) || 0) + dur);
      const pitch = kid(el, "pitch");
      if (!pitch || kid(el, "rest")) continue;
      const step = STEP[txt(pitch, "step")];
      const oct = num(pitch, "octave");
      if (step === undefined || !Number.isFinite(oct)) continue;
      const midi = (oct + 1) * 12 + step + (num(pitch, "alter") || 0) + st.transpose;
      const ties = kids(el, "tie").map(t => t.attrs.type);
      const tied = kids(kid(el, "notations"), "tied").map(t => t.attrs.type);
      const all = ties.concat(tied);
      m.events.push({ midi: Math.round(midi), start, dur, voice, tieStart: all.includes("start"), tieStop: all.includes("stop") });
      m.hasNotes = true;
    }
    m.filled = Math.max(0, ...voiceSum.values());
    measures.push(m);
  }

  // propagate endings: a measure belongs to the ending that started at/before it, up to endStop
  let cur = null;
  for (const m of measures) {
    if (m.endStart) cur = m.endStart;
    m.endingNums = cur;
    if (m.endStop) cur = null;
  }
  return { measures, tempo, tempoWord, tempoFromSound, staffCount, warnings, partName, state: st };
}

/** Expand repeats / voltas into the played order of measure indices. */
export function playOrder(measures, warnings = new Set()) {
  const order = [];
  const jumps = new Map();
  let start = 0, pass = 1, i = 0, guard = 0;
  while (i < measures.length && guard++ < 20000) {
    const m = measures[i];
    if (m.endingNums && !m.endingNums.includes(pass)) {
      // skipped volta; if the pass has no matching ending anywhere later, fall through
      i++;
      continue;
    }
    if (m.fwd && order[order.length - 1] !== i) start = i;
    order.push(i);
    if (m.bwd) {
      const done = jumps.get(i) || 0;
      if (done < m.times) { jumps.set(i, done + 1); pass = done + 2; i = start; continue; }
      pass = 1; start = i + 1;
    }
    i++;
  }
  if (guard >= 20000) warnings.add("répétitions : boucle interrompue");
  if (measures.some(m => m.bwd || m.fwd)) warnings.add("reprises développées");
  return order;
}

/* ------------------------------------------------------------------ song assembly */

function pickPart(root) {
  const list = kids(kid(root, "part-list"), "score-part").map(sp => ({ id: sp.attrs.id, name: txt(sp, "part-name") || txt(sp, "instrument-name") || "" }));
  const parts = kids(root, "part");
  const named = id => list.find(p => p.id === id)?.name ?? "";
  let chosen = parts.find(p => VIOLIN_NAME.test(named(p.attrs.id)) && !ACC_NAME.test(named(p.attrs.id)));
  if (!chosen) chosen = parts.find(p => VIOLIN_NAME.test(named(p.attrs.id)));
  let skipped = false;
  if (!chosen) {
    const nonAcc = parts.filter(p => !ACC_NAME.test(named(p.attrs.id)));
    chosen = nonAcc[0];
    if (!chosen) { chosen = parts[0]; skipped = true; }
  }
  return { part: chosen, name: chosen ? named(chosen.attrs.id) : "", accompanimentOnly: skipped, partCount: parts.length };
}

/**
 * Convert one or several MusicXML documents (strings) into a song.
 * Several documents are concatenated in order (Audiveris splits a score into "movements").
 */
export function convertMusicXml(docs, opts = {}) {
  docs = Array.isArray(docs) ? docs : [docs];
  const warnings = new Set();
  let all = []; // measures in played order, with absolute offset
  let offset = 0;
  let tempo, tempoWord, tempoFromSound = false, partName = "", fifths, mode = "major";
  let staffCount = 1, parsedDocs = 0;
  const playedMeasures = [];
  const readParts = [];
  let timeCorrected = false, suspectParts = false;
  let carry = {}; // attributes (time, key, divisions) persist from one movement to the next

  for (const xml of docs) {
    const root = parseXml(xml);
    if (!root || root.name !== "score-partwise") { warnings.add("document non partwise ignoré"); continue; }
    const pick = pickPart(root);
    if (!pick.part) { warnings.add("aucune partie"); continue; }
    if (pick.accompanimentOnly) { return { unsupported: "partie d'accompagnement / piano seul (« " + pick.name + " »)", warnings: [...warnings] }; }
    const part = readPart(pick.part, pick.name, carry);
    carry = part.state;
    parsedDocs++;
    if (!partName) partName = pick.name;
    if (pick.partCount > 1) {
      warnings.add(`${pick.partCount} parties, retenue : « ${pick.name || "1re"} »`);
      const names = kids(kid(root, "part-list"), "score-part").map(sp => txt(sp, "part-name") || "");
      if (names.every(nm => !VIOLIN_NAME.test(nm) && !ACC_NAME.test(nm))) { suspectParts = true; warnings.add("parties multiples sans nom d'instrument (étiquettes de systèmes lues par l'OCR ?) : relancer avec --no-ocr"); }
    }
    if (!tempoWord && part.tempoWord) tempoWord = part.tempoWord;
    if (tempo === undefined && part.tempo > 0) { tempo = part.tempo; tempoFromSound = part.tempoFromSound; }
    part.warnings.forEach(w => warnings.add(w));
    staffCount = Math.max(staffCount, part.staffCount);
    if (part.measures.length) readParts.push(part);
  }

  // The time signature is the most frequent OMR slip (9/8 read as 6/8, ...). When most non-empty
  // measures agree on another length than the printed signature, trust the notes and say so.
  const fills = new Map();
  for (const part of readParts) for (const m of part.measures) if (m.filled > 0) fills.set(m.filled, (fills.get(m.filled) || 0) + 1);
  const totalFilled = [...fills.values()].reduce((a, b) => a + b, 0);
  let modal = 0, modalN = 0;
  for (const [L, n] of fills) if (n > modalN) { modal = L; modalN = n; }
  if (totalFilled >= 6 && modalN / totalFilled >= 0.5) {
    const sigCount = new Map();
    for (const part of readParts) for (const m of part.measures) sigCount.set(m.expected, (sigCount.get(m.expected) || 0) + 1);
    const [dominantSig] = [...sigCount.entries()].sort((a, b) => b[1] - a[1])[0];
    if (Math.abs(modal - dominantSig) > 1e-3 && modal >= 1 && modal <= 8 && Math.abs(modal * 2 - Math.round(modal * 2)) < 1e-6) {
      for (const part of readParts) for (const m of part.measures) m.expected = modal;
      warnings.add(`métrique corrigée d'après les notes : ${dominantSig} -> ${modal} temps par mesure`);
      timeCorrected = true;
    }
  }

  for (const part of readParts) {
    const order = playOrder(part.measures, warnings);
    for (const idx of order) {
      const m = part.measures[idx];
      const first = playedMeasures.length === 0;
      let len;
      if (first && m.filled > 0 && m.filled < m.expected - 1e-6) len = m.filled; // pickup
      else len = Math.max(m.expected, m.filled);
      playedMeasures.push({ m, start: offset, len });
      for (const ev of m.events) all.push({ ...ev, start: offset + ev.start });
      offset += len;
      fifths = m.fifths; mode = m.mode;
    }
  }
  if (!parsedDocs || !playedMeasures.length) return { unsupported: "aucune mesure exploitable", warnings: [...warnings] };

  // beats per bar: from the first full measure's time signature
  const timeM = playedMeasures.find(p => p.m.hasTime)?.m ?? playedMeasures[0].m;
  const beatsPerBar = timeM.expected;
  if (!playedMeasures.some(p => p.m.hasTime)) warnings.add("aucune métrique lue (4/4 supposé)");
  const timeSigs = new Set(playedMeasures.map(p => `${p.m.beats}/${p.m.beatType}`));
  if (timeSigs.size > 1) warnings.add(`métriques multiples : ${[...timeSigs].join(", ")}`);

  // ---- merge ties (before skyline, per pitch)
  const open = new Map();
  const merged = [];
  all = all.sort((a, b) => a.start - b.start); // stable: keeps voice order for equal starts
  for (const ev of all) {
    const prev = open.get(ev.midi + "|" + ev.voice) ?? open.get(ev.midi);
    if (ev.tieStop && prev && Math.abs(prev.start + prev.dur - ev.start) < 1e-3) {
      prev.dur += ev.dur;
      if (!ev.tieStart) { open.delete(ev.midi); open.delete(ev.midi + "|" + ev.voice); }
      continue;
    }
    const e = { ...ev };
    merged.push(e);
    if (e.tieStart) { open.set(e.midi, e); open.set(e.midi + "|" + e.voice, e); }
  }

  // ---- skyline: one line from all voices / chord notes. At every instant the highest sounding
  // note wins; a note masked at its onset by a higher one is dropped (never re-attacked mid-way).
  const evs = merged.filter(e => e.dur > 1e-6).map(e => ({ ...e, end: e.start + e.dur }));
  const times = [];
  for (const t of evs.flatMap(e => [e.start, e.end]).sort((x, y) => x - y)) if (!times.length || t - times[times.length - 1] > 1e-4) times.push(t);
  const line = [];
  let active = [], ei = 0, seg = null;
  evs.sort((x, y) => x.start - y.start);
  for (let ti = 0; ti < times.length - 1; ti++) {
    const a = times[ti], b = times[ti + 1];
    while (ei < evs.length && evs[ei].start <= a + 1e-4) active.push(evs[ei++]);
    active = active.filter(e => e.end > a + 1e-4);
    let top = null;
    for (const e of active) if (!top || e.midi > top.midi || (e.midi === top.midi && e.start < top.start)) top = e;
    if (!top) { seg = null; continue; }
    if (seg && seg.ev === top) { seg.note.dur = b - seg.note.start; continue; }
    if (top.start < a - 1e-4) { seg = null; continue; } // masked at onset: no re-attack
    const note = { midi: top.midi, start: a, dur: b - a, voice: top.voice };
    line.push(note);
    seg = { ev: top, note };
  }

  // ---- stats
  const bars = playedMeasures.length;
  let barsOk = 0, barsChecked = 0;
  for (let i = 0; i < bars; i++) {
    const { m } = playedMeasures[i];
    const lenOk = Math.abs(m.filled - m.expected) < 1e-3;
    const shortEdge = (i === 0 || i === bars - 1) && m.filled > 0 && m.filled < m.expected;
    barsChecked++;
    if (lenOk || shortEdge) barsOk++;
  }
  const pickup = playedMeasures[0].len < playedMeasures[0].m.expected - 1e-6 ? playedMeasures[0].len : 0;
  // the piece must end on a complete bar (or on the bar that completes the opening pickup)
  const lastM = playedMeasures[bars - 1].m;
  const wholeBars = Math.abs(lastM.filled - lastM.expected) < 1e-3 || (pickup > 0 && Math.abs(lastM.filled + pickup - lastM.expected) < 1e-3);

  let bpm = opts.defaultBpm ?? 90, tempoDefaulted = true;
  if (tempo > 0) { bpm = tempo; tempoDefaulted = false; }
  else if (tempoWord) { bpm = tempoWord.bpm; tempoDefaulted = false; warnings.add(`tempo estimé d'après « ${tempoWord.word.trim()} » : ${bpm}`); }
  if (tempoDefaulted) warnings.add("tempo absent : 90 par défaut");

  const r = x => Math.round(x * 1e4) / 1e4;
  const raw = { notes: line.map(n => ({ midi: n.midi, start: n.start, dur: n.dur })) };
  const rawMin = raw.notes.length ? Math.min(...raw.notes.map(n => n.midi)) : 0;
  const rawMax = raw.notes.length ? Math.max(...raw.notes.map(n => n.midi)) : 0;
  const fold = foldIntoRange({ notes: raw.notes });
  const notes = fold.song.notes.map(n => [n.midi, r(n.start), r(n.dur)]);
  const lastNote = notes[notes.length - 1];

  return {
    title: opts.title ?? "", composer: opts.composer ?? "",
    bpm: Math.min(300, Math.max(20, Math.round(bpm * 100) / 100)), beatsPerBar,
    totalBeats: r(offset), notes,
    meta: {
      partName, staves: staffCount, tempoDefaulted, timeSignature: timeCorrected ? `${beatsPerBar} temps (corrigé)` : `${timeM.beats}/${timeM.beatType}`,
      keyFifths: fifths ?? 0, mode, bars, rawBars: readParts.reduce((a, p) => a + p.measures.length, 0), barsOk, barsChecked, wholeBars, pickup: r(pickup),
      folded: fold.folded, rawMin, rawMax, lastMidi: lastNote ? lastNote[0] : null,
      movements: parsedDocs, suspectParts, timeSigCount: timeSigs.size,
    },
    warnings: [...warnings],
  };
}

/** Convert one or several .mxl/.xml files (ordered movements of the same piece). */
export function convertFiles(paths, opts = {}) {
  const docs = paths.map(p => readMxl(readFileSync(p)));
  return convertMusicXml(docs, opts);
}

/* ------------------------------------------------------------------ CLI */

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = process.argv.slice(2).filter(a => !a.startsWith("--"));
  if (!files.length) { console.error("usage: musicxml-to-song.mjs a.mxl [b.mxl ...]"); process.exit(2); }
  const res = convertFiles(files);
  console.log(JSON.stringify(res, null, process.argv.includes("--pretty") ? 1 : 0));
}
