import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { convertMusicXml, parseXml, readMxl, playOrder } from "../tools/omr/musicxml-to-song.mjs";
import { validateSong } from "../tools/omr/validate-songs.mjs";

const n = (step, octave, dur, extra = "") => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration>${extra}</note>`;
const rest = dur => `<note><rest/><duration>${dur}</duration></note>`;
const attrs = (extra = "", beats = 4, beatType = 4, div = 1) =>
  `<attributes><divisions>${div}</divisions><key><fifths>0</fifths></key><time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>${extra}</attributes>`;
const measure = (no, body, extra = "") => `<measure number="${no}"${extra}>${body}</measure>`;
const score = (measures, { partName = "Violin", partList = null, parts = null } = {}) => `<?xml version="1.0"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
<part-list>${partList ?? `<score-part id="P1"><part-name>${partName}</part-name></score-part>`}</part-list>
${parts ?? `<part id="P1">${measures}</part>`}
</score-partwise>`;

test("parseXml handles attributes, entities, comments, CDATA, self-closing tags", () => {
  const r = parseXml(`<?xml version="1.0"?><!-- c --><a x="1" y='2'><b/><c>a &amp; b</c><d><![CDATA[<z>]]></d></a>`);
  assert.equal(r.name, "a");
  assert.equal(r.attrs.y, "2");
  assert.equal(r.children.length, 3);
  assert.equal(r.children[1].text, "a & b");
  assert.equal(r.children[2].text, "<z>");
});

test("basic melody: pitches, durations in quarter beats, divisions", () => {
  const xml = score(measure(1, attrs("", 4, 4, 2) + n("C", 5, 2) + n("D", 5, 2) + n("E", 5, 4)));
  const s = convertMusicXml(xml);
  assert.deepEqual(s.notes, [[72, 0, 1], [74, 1, 1], [76, 2, 2]]);
  assert.equal(s.beatsPerBar, 4);
  assert.equal(s.totalBeats, 4);
  assert.equal(s.bpm, 90);
  assert.ok(s.meta.tempoDefaulted);
  assert.ok(s.warnings.some(w => /tempo/.test(w)));
});

test("tempo from <sound> and from metronome (dotted unit)", () => {
  const a = convertMusicXml(score(measure(1, attrs() + `<direction><direction-type><words>Allegro</words></direction-type><sound tempo="132"/></direction>` + n("C", 5, 4))));
  assert.equal(a.bpm, 132);
  assert.ok(!a.meta.tempoDefaulted);
  const b = convertMusicXml(score(measure(1, attrs() + `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>60</per-minute></metronome></direction-type></direction>` + n("C", 5, 4))));
  assert.equal(b.bpm, 90); // dotted quarter = 60 -> 90 quarter notes per minute
});

test("compound meters: 6/8 -> 3 quarter beats per bar, 3/4 -> 3, 2/2 -> 4", () => {
  const six8 = convertMusicXml(score(measure(1, attrs("", 6, 8, 2) + n("C", 5, 1) + n("D", 5, 1) + n("E", 5, 1) + n("F", 5, 1) + n("G", 5, 2))));
  assert.equal(six8.beatsPerBar, 3);
  assert.equal(six8.totalBeats, 3);
  assert.equal(convertMusicXml(score(measure(1, attrs("", 3, 4) + n("C", 5, 3)))).beatsPerBar, 3);
  assert.equal(convertMusicXml(score(measure(1, attrs("", 2, 2) + n("C", 5, 4)))).beatsPerBar, 4);
});

test("pickup (anacrusis) bar keeps its own length", () => {
  const xml = score(
    measure(0, attrs() + n("G", 4, 1), ' implicit="yes"') + measure(1, n("C", 5, 4)) + measure(2, n("D", 5, 3) + rest(1)),
  );
  const s = convertMusicXml(xml);
  assert.equal(s.meta.pickup, 1);
  assert.deepEqual(s.notes[1], [72, 1, 4]);
  assert.equal(s.meta.bars, 3);
  assert.equal(s.meta.barsOk, 3);
  assert.ok(s.meta.wholeBars);
});

test("ties merge, also across barlines; rests leave gaps", () => {
  const tie = (a, b) => `<tie type="${a}"/>${b ? `<tie type="${b}"/>` : ""}`;
  const xml = score(
    measure(1, attrs() + rest(1) + n("C", 5, 3, tie("start")) ) + measure(2, n("C", 5, 2, tie("stop", "start")) + n("C", 5, 1, tie("stop")) + rest(1)),
  );
  const s = convertMusicXml(xml);
  assert.deepEqual(s.notes, [[72, 1, 6]]);
});

test("grace notes dropped; chords keep the top note", () => {
  const grace = `<note><grace/><pitch><step>B</step><octave>4</octave></pitch><type>eighth</type></note>`;
  const chord = `<note><chord/><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration></note>`;
  const chord2 = `<note><chord/><pitch><step>G</step><octave>5</octave></pitch><duration>2</duration></note>`;
  const xml = score(measure(1, attrs() + grace + n("C", 5, 2) + chord + chord2 + n("A", 4, 2)));
  const s = convertMusicXml(xml);
  assert.deepEqual(s.notes, [[79, 0, 2], [69, 2, 2]]);
});

test("tuplets: duration taken from <duration>, or from type + time-modification when missing", () => {
  const tm = `<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>`;
  const t = p => `<note><pitch><step>${p}</step><octave>5</octave></pitch><type>eighth</type>${tm}</note>`;
  const s = convertMusicXml(score(measure(1, attrs() + t("C") + t("D") + t("E") + n("F", 5, 3))));
  assert.equal(s.notes.length, 4);
  assert.ok(Math.abs(s.notes[0][2] - 1 / 3) < 1e-3);
  assert.ok(Math.abs(s.notes[3][1] - 1) < 1e-3);
  const d = convertMusicXml(score(measure(1, attrs("", 4, 4, 3) + n("C", 5, 1, "<type>eighth</type>" + tm) + n("D", 5, 1) + n("E", 5, 1) + n("F", 5, 9))));
  assert.ok(Math.abs(d.notes[0][2] - 1 / 3) < 1e-3);
});

test("simple repeat is expanded; first/second endings are played once each", () => {
  const rep = `<barline location="right"><repeat direction="backward"/></barline>`;
  const fwd = `<barline location="left"><repeat direction="forward"/></barline>`;
  const simple = convertMusicXml(score(measure(1, attrs() + fwd + n("C", 5, 4)) + measure(2, n("D", 5, 4) + rep) + measure(3, n("E", 5, 4))));
  assert.deepEqual(simple.notes.map(x => x[0]), [72, 74, 72, 74, 76]);
  assert.equal(simple.meta.bars, 5);

  const end1 = `<barline location="left"><ending number="1" type="start"/></barline>`;
  const end1stop = `<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline>`;
  const end2 = `<barline location="left"><ending number="2" type="start"/></barline>`;
  const end2stop = `<barline location="right"><ending number="2" type="discontinue"/></barline>`;
  const volta = convertMusicXml(score(
    measure(1, attrs() + n("C", 5, 4)) + measure(2, end1 + n("D", 5, 4) + end1stop) + measure(3, end2 + n("E", 5, 4) + end2stop) + measure(4, n("F", 5, 4)),
  ));
  // |C |1. D :|2. E |F  with implicit backward start at bar 1
  assert.deepEqual(volta.notes.map(x => x[0]), [72, 74, 72, 76, 77]);
  assert.deepEqual(playOrder([{ bwd: false }, { bwd: false }]), [0, 1]);
});

test("D.C. / D.S. are ignored but flagged", () => {
  const dir = `<direction><direction-type><words>D.C. al Fine</words></direction-type></direction>`;
  const s = convertMusicXml(score(measure(1, attrs() + n("C", 5, 4) + dir)));
  assert.ok(s.warnings.some(w => /D\.C\./.test(w)));
  assert.equal(s.notes.length, 1);
});

test("multi-voice staff is merged into one line (skyline, backup)", () => {
  const body = attrs() + n("E", 5, 4, "<voice>1</voice>") + `<backup><duration>4</duration></backup>` + n("C", 4, 2, "<voice>2</voice>") + n("D", 4, 2, "<voice>2</voice>");
  const s = convertMusicXml(score(measure(1, body)));
  // lower voice under a held higher note is dropped
  assert.deepEqual(s.notes, [[76, 0, 4]]);
  const body2 = attrs() + n("C", 5, 2, "<voice>1</voice>") + n("D", 5, 2, "<voice>1</voice>") + `<backup><duration>4</duration></backup>` + n("E", 5, 1, "<voice>2</voice>") + n("G", 3, 3, "<voice>2</voice>");
  const t = convertMusicXml(score(measure(1, body2)));
  assert.deepEqual(t.notes.map(x => x[0]), [76, 74]); // E5 > C5 at beat 0 (shortened), D5 at 2 > G3
  assert.deepEqual(t.notes[0], [76, 0, 1]);
});

test("only the top staff of a part is used", () => {
  const two = `<note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><staff>2</staff></note>`;
  const body = attrs("<staves>2</staves>") + n("A", 4, 4, "<staff>1</staff>") + `<backup><duration>4</duration></backup>` + two;
  const s = convertMusicXml(score(measure(1, body)));
  assert.deepEqual(s.notes, [[69, 0, 4]]);
});

test("part choice: violin part by name, accompaniment skipped, piano-only unsupported", () => {
  const list = `<score-part id="P1"><part-name>Piano</part-name></score-part><score-part id="P2"><part-name>Violon</part-name></score-part>`;
  const parts = `<part id="P1">${measure(1, attrs() + n("C", 3, 4))}</part><part id="P2">${measure(1, attrs() + n("A", 4, 4))}</part>`;
  const s = convertMusicXml(score("", { partList: list, parts }));
  assert.deepEqual(s.notes, [[69, 0, 4]]);
  assert.ok(s.warnings.some(w => /2 parties/.test(w)));

  const list2 = `<score-part id="P1"><part-name>Part 1</part-name></score-part><score-part id="P2"><part-name>Piano</part-name></score-part>`;
  const parts2 = `<part id="P1">${measure(1, attrs() + n("B", 4, 4))}</part><part id="P2">${measure(1, attrs() + n("C", 3, 4))}</part>`;
  assert.deepEqual(convertMusicXml(score("", { partList: list2, parts: parts2 })).notes, [[71, 0, 4]]);

  const only = convertMusicXml(score(measure(1, attrs() + n("C", 4, 4)), { partName: "Piano" }));
  assert.ok(only.unsupported);
});

test("transposing part sounds at concert pitch; octave clefs are noted, pitches taken as written", () => {
  const tr = `<transpose><chromatic>-2</chromatic></transpose>`;
  assert.equal(convertMusicXml(score(measure(1, attrs(tr) + n("D", 5, 4)))).notes[0][0], 72);
  const oc = `<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>`;
  const s = convertMusicXml(score(measure(1, attrs(oc) + n("D", 4, 4))));
  assert.equal(s.notes[0][0], 62);
  assert.ok(s.warnings.some(w => /clef-octave-change/.test(w)));
});

test("stray out-of-range notes are folded into G3-E7; alter is applied", () => {
  const sharp = `<note><pitch><step>F</step><alter>1</alter><octave>5</octave></pitch><duration>2</duration></note>`;
  const s = convertMusicXml(score(measure(1, attrs() + n("C", 2, 1) + n("C", 8, 1) + sharp)));
  assert.deepEqual(s.notes.map(x => x[0]), [60, 96, 78]);
  assert.equal(s.meta.folded, 2);
  assert.equal(s.meta.rawMin, 36);
});

test("a wrong time signature is corrected from the notes (9/8 read as 6/8)", () => {
  const bars = Array.from({ length: 8 }, (_, i) => measure(i + 1, (i === 0 ? attrs("", 6, 8, 2) : "") + n("C", 5, 3) + n("D", 5, 3) + n("E", 5, 3))).join("");
  const s = convertMusicXml(score(bars));
  assert.equal(s.beatsPerBar, 4.5);
  assert.ok(s.warnings.some(w => /métrique corrigée/.test(w)));
  assert.equal(s.meta.barsOk, 8);
});

test("movements (several documents) are concatenated and inherit the time signature", () => {
  const a = score(measure(1, attrs("", 3, 4) + n("C", 5, 3)));
  const b = score(measure(1, n("D", 5, 3)));
  const s = convertMusicXml([a, b]);
  assert.deepEqual(s.notes, [[72, 0, 3], [74, 3, 3]]);
  assert.equal(s.beatsPerBar, 3);
});

test("readMxl extracts the main document of a zip (deflate)", () => {
  const xml = score(measure(1, attrs() + n("C", 5, 4)));
  const container = `<container><rootfiles><rootfile full-path="s.xml"/></rootfiles></container>`;
  const entries = [["META-INF/container.xml", container], ["s.xml", xml]].map(([name, text]) => {
    const raw = Buffer.from(text), comp = deflateRawSync(raw), nm = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    return { name: nm, comp, raw, lh };
  });
  let off = 0; const local = [], central = [];
  for (const e of entries) {
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(e.comp.length, 20); ch.writeUInt32LE(e.raw.length, 24); ch.writeUInt16LE(e.name.length, 28); ch.writeUInt32LE(off, 42);
    local.push(e.lh, e.name, e.comp); central.push(ch, e.name);
    off += 30 + e.name.length + e.comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  const zip = Buffer.concat([...local, cd, eocd]);
  assert.equal(readMxl(zip), xml);
  assert.equal(convertMusicXml(readMxl(zip)).notes.length, 1);
});

test("OCR-garbled tempo marks are ignored; an Italian tempo word gives an estimate", () => {
  const dir = `<direction><direction-type><words>Moderato </words></direction-type><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>9e&gt;</per-minute></metronome></direction-type><sound tempo="9"/></direction>`;
  const s = convertMusicXml(score(measure(1, attrs() + dir + n("C", 5, 4))));
  assert.equal(s.bpm, 100);
  assert.ok(!s.meta.tempoDefaulted);
  assert.ok(s.warnings.some(w => /illisible/.test(w)));
  assert.ok(s.warnings.some(w => /Moderato/.test(w)));
});

test("validateSong: a clean piece passes every check; bad pieces list failing checks", () => {
  const notes = [];
  for (let i = 0; i < 16; i++) notes.push([62 + (i % 4), i, 1]);
  notes.push([62, 16, 4]);
  const good = { bpm: 90, beatsPerBar: 4, notes, meta: { bars: 5, barsOk: 5, barsChecked: 5, wholeBars: true, folded: 0, keyFifths: 2, rawMin: 62, rawMax: 65 } };
  const v = validateSong(good, { pages: 1, totalPages: 1 });
  assert.equal(v.confidence, "auto", JSON.stringify(v.failing));
  const bad = { ...good, bpm: 500, notes: notes.slice(0, 4), meta: { ...good.meta, barsOk: 2, wholeBars: false, folded: 3 } };
  const w = validateSong(bad, { pages: 1, totalPages: 3 });
  assert.equal(w.confidence, "failed");
  for (const k of ["notes", "wholeBars", "barFill", "tempo", "complete"]) assert.ok(w.failing.includes(k), k);
  const leap = validateSong({ ...good, notes: [...notes.slice(0, 8), [55, 8, 1], [99, 9, 1], [55, 10, 1], [99, 11, 1], [60, 12, 1]] }, { pages: 1, totalPages: 1 });
  assert.ok(leap.failing.includes("leaps"));
  assert.ok(leap.failing.includes("finalNote"));
});

test("validateSong: bars read must reach the bar numbers printed on the page; bogus parts fail", () => {
  const notes = [];
  for (let i = 0; i < 16; i++) notes.push([62 + (i % 4), i, 1]);
  notes.push([62, 16, 4]);
  const song = { bpm: 90, beatsPerBar: 4, notes, meta: { bars: 5, rawBars: 5, barsOk: 5, barsChecked: 5, wholeBars: true, folded: 0, keyFifths: 2 } };
  assert.equal(validateSong(song, { pages: 1, totalPages: 1, barMax: 5 }).confidence, "auto");
  assert.ok(validateSong(song, { pages: 1, totalPages: 1, barMax: 27 }).failing.includes("barNumbers"));
  assert.ok(validateSong({ ...song, meta: { ...song.meta, suspectParts: true } }, { pages: 1, totalPages: 1 }).failing.includes("parts"));
});
