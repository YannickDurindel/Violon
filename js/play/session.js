// PlaySession: the game logic of the "Jouer" mode, with NO dependency on the DOM,
// canvas or Web Audio. It is driven by two calls from the outside:
//   session.tick(now)        every animation frame
//   session.pushFrame({...}) every pitch frame (from the microphone or a virtual player)
// which makes it fully testable with a fake clock (tests/session.test.js).
//
// Two modes:
//   'tempo'  the song scrolls at the chosen tempo; notes are judged on pitch AND timing
//   'wait'   the song stops at each note until it is played (pitch only, no pressure)

import { midiToFreq, centsFromMidi, A4_DEFAULT } from "../core/music.js";
import { secondsPerBeat } from "./song.js";
import { judgeNote, summarize, TOLERANCES } from "./judge.js";

const BEAT_LOOKAHEAD = 0.12;   // seconds: metronome clicks are announced slightly ahead
const WAIT_EARLY_BEATS = 0.25; // wait mode: a note may be played a little before it reaches the line
const WAIT_HOLD = 0.1;         // seconds of steady, correct pitch needed to validate a note
const FRAME_KEEP = 4;          // seconds of frames kept for judging

const median = arr => { const s = arr.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

export class PlaySession {
  /**
   * @param {object} o
   * @param {object} o.song normalised song
   * @param {'tempo'|'wait'} [o.mode]
   * @param {number} [o.speed]      1 = song tempo
   * @param {object} [o.tolerance]  one of TOLERANCES
   * @param {number} [o.a4]
   * @param {number} [o.latency]    seconds between sound and detection (compensated)
   * @param {number} [o.countInBeats]
   * @param {{fromBar:number,toBar:number,repeat?:boolean}|null} [o.section] play only these bars
   *        (0-based, inclusive); with `repeat` the section loops until stopped
   * @param {(ev:object)=>void} [o.onEvent]
   */
  constructor({ song, mode = "tempo", speed = 1, tolerance = TOLERANCES.standard, a4 = A4_DEFAULT, latency = 0,
                countInBeats = null, section = null, loop = null, onEvent = () => {} }) {
    this.song = song;
    this.mode = mode;
    this.speed = speed;
    this.tol = tolerance;
    this.a4 = a4;
    this.latency = latency;
    this.onEvent = onEvent;
    this.spb = secondsPerBeat(song.bpm, speed);
    this.countIn = mode === "wait" ? 0 : (countInBeats ?? song.beatsPerBar);

    const sec = section ?? (loop ? { ...loop, repeat: true } : null);
    if (sec) {
      const bars = Math.ceil(song.totalBeats / song.beatsPerBar);
      const from = Math.max(0, Math.min(sec.fromBar, bars - 1));
      const to = Math.max(from, Math.min(sec.toBar, bars - 1));
      this.loop = { fromBeat: from * song.beatsPerBar, toBeat: (to + 1) * song.beatsPerBar };
      this.repeat = !!sec.repeat;
    } else { this.loop = null; this.repeat = false; }

    this.items = song.notes.map((note, i) => ({
      index: i, note,
      s: note.start * this.spb, e: (note.start + note.dur) * this.spb,
      status: "pending", verdict: null,
    }));
    this.range = this.loop
      ? this.items.filter(it => it.note.start >= this.loop.fromBeat - 1e-9 && it.note.start < this.loop.toBeat - 1e-9)
      : this.items;
    this.endBeat = this.loop ? this.loop.toBeat : song.totalBeats;

    this.state = "idle";   // idle | countin | playing | waiting | paused | finished
    this.segments = [];    // piecewise-linear map real time -> beat position
    this.frames = [];
    this.lap = 0;
    this.laps = [];
    this.nextBeatToAnnounce = null;
    this.cursor = 0;       // wait mode: index in this.range of the next note to play
    this.matcher = { held: 0, cents: [], armed: true, lastFreq: null, lastT: null };
    this.pausedState = null;
    this._summary = null;
    this.liveFreq = null;
  }

  // ---- timeline -----------------------------------------------------------

  get rate() { return 1 / this.spb; }

  _seg() { return this.segments[this.segments.length - 1]; }

  _push(tStart, beatStart, rate) { this.segments.push({ tStart, beatStart, rate }); }

  /** Beat position at real time t (t may be in the past; used for latency-compensated frames). */
  beatAt(t) {
    if (!this.segments.length) return -this.countIn;
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const s = this.segments[i];
      if (t >= s.tStart || i === 0) return s.beatStart + (t - s.tStart) * s.rate;
    }
    return 0;
  }

  /** Current beat position (negative during the count-in). */
  position(now) { return this.beatAt(now); }

  // ---- lifecycle ----------------------------------------------------------

  start(now) {
    const first = this.range[0];
    const startBeat = this.loop ? this.loop.fromBeat : 0;
    this.segments = [];
    this._push(now, startBeat - this.countIn, this.rate);
    this.state = this.countIn > 0 ? "countin" : "playing";
    this.nextBeatToAnnounce = Math.ceil(startBeat - this.countIn - 1e-9);
    this.cursor = 0;
    this.frames = [];
    this.onEvent({ type: "start", mode: this.mode, first: first?.index ?? 0 });
  }

  pause(now) {
    if (this.state === "idle" || this.state === "finished" || this.state === "paused") return;
    const pos = this.beatAt(now);
    this.pausedState = this.state;
    this._push(now, pos, 0);
    this.state = "paused";
    this.onEvent({ type: "pause" });
  }

  resume(now) {
    if (this.state !== "paused") return;
    const pos = this.beatAt(now);
    this.state = this.pausedState === "waiting" ? "waiting" : this.pausedState;
    this._push(now, pos, this.state === "waiting" ? 0 : this.rate);
    this.matcher.held = 0; this.matcher.cents = [];
    this.onEvent({ type: "resume" });
  }

  /** Stop early. Only the notes already played through are scored (the rest are left out). */
  stop(now) {
    if (this.state === "idle") return this.result();
    if (this.state !== "finished" && this.mode === "tempo" && now != null) {
      const compBeat = this.beatAt(now - this.latency);
      this.range.forEach(it => { if (it.status === "pending" && compBeat >= it.note.start + it.note.dur) this._judgeItem(it); });
    }
    if (this.state !== "finished") { this.state = "finished"; this._summary = this._lapSummary(true); }
    return this.result();
  }

  // ---- input ----------------------------------------------------------------

  /** One pitch frame. `t` is the real capture time (the latency is removed here). */
  pushFrame({ t, freq, voiced = freq != null }) {
    if (this.state === "idle" || this.state === "finished") return;
    this.liveFreq = freq;
    const tc = t - this.latency;
    if (this.mode === "wait") { this._waitFrame(tc, freq, voiced); return; }
    if (this.state === "paused") return;
    const beat = this.beatAt(tc);
    this.frames.push({ ts: beat * this.spb, freq, voiced });
    const cutoff = beat * this.spb - FRAME_KEEP;
    while (this.frames.length > 1 && this.frames[0].ts < cutoff) this.frames.shift();
  }

  // ---- per-animation-frame update -------------------------------------------

  tick(now) {
    if (this.state === "idle" || this.state === "finished" || this.state === "paused") return;
    const pos = this.beatAt(now);

    // metronome announcements (tempo mode): schedule slightly ahead of time
    if (this.mode === "tempo" && this.nextBeatToAnnounce != null) {
      const seg = this._seg();
      while (true) {
        const b = this.nextBeatToAnnounce;
        const at = seg.tStart + (b - seg.beatStart) / seg.rate;
        if (at - now > BEAT_LOOKAHEAD || b >= this.endBeat) break;
        const inBar = ((b % this.song.beatsPerBar) + this.song.beatsPerBar) % this.song.beatsPerBar;
        this.onEvent({ type: "beat", beat: b, at, accent: inBar === 0, countIn: b < (this.loop ? this.loop.fromBeat : 0) });
        this.nextBeatToAnnounce = b + 1;
      }
    }

    if (this.state === "countin" && pos >= (this.loop ? this.loop.fromBeat : 0)) {
      this.state = "playing";
      this.onEvent({ type: "go" });
    }

    if (this.mode === "wait") { this._waitTick(now, pos); return; }
    this._tempoTick(now);
  }

  // ---- tempo mode -----------------------------------------------------------

  _tempoTick(now) {
    const compBeat = this.beatAt(now - this.latency);
    const trailBeats = (0.1 + 0.03) / this.spb;
    for (const it of this.range) {
      if (it.status !== "pending") continue;
      if (compBeat < it.note.start + it.note.dur + trailBeats) break; // ordered: later ones are even later
      this._judgeItem(it);
    }
    if (compBeat >= this.endBeat + trailBeats) {
      if (this.repeat) this._completeLap(now);
      else if (this.state !== "finished") this._finish();
    }
  }

  _judgeItem(it) {
    const prevItem = it.index > 0 ? this.items[it.index - 1] : null;
    const v = judgeNote(this.frames, { midi: it.note.midi, s: it.s, e: it.e }, {
      tol: this.tol, a4: this.a4,
      prev: prevItem ? { midi: prevItem.note.midi, s: prevItem.s, e: prevItem.e } : null,
    });
    it.verdict = v;
    it.status = v.result;
    this.onEvent({ type: "note", index: it.index, verdict: v });
  }

  _completeLap(now) {
    this.lap++;
    this.laps.push(this._lapSummary());
    this.onEvent({ type: "lap", lap: this.lap, summary: this.laps[this.laps.length - 1] });
    this.range.forEach(it => { it.status = "pending"; it.verdict = null; });
    this.frames = [];
    const preRoll = Math.min(this.song.beatsPerBar, 2);
    this._push(now, this.loop.fromBeat - preRoll, this.rate);
    this.countIn = preRoll;
    this.state = "countin";
    this.nextBeatToAnnounce = Math.ceil(this.loop.fromBeat - preRoll - 1e-9);
  }

  _lapSummary(onlyJudged = false) {
    const items = onlyJudged ? this.range.filter(it => it.verdict) : this.range;
    const results = items.map(it => it.verdict ?? { result: "miss", cents: null, timing: null });
    return summarize(results, items.map(it => it.note), { beatsPerBar: this.song.beatsPerBar });
  }

  _finish() {
    this.state = "finished";
    this._summary = this._lapSummary();
    this.onEvent({ type: "finish", summary: this._summary });
  }

  // ---- wait mode ------------------------------------------------------------

  _waitTick(now, pos) {
    if (this.cursor >= this.range.length) { if (this.state !== "finished") this._finishWait(now); return; }
    const target = this.range[this.cursor];
    if (this.state === "playing" && pos >= target.note.start) {
      // reached the note: hold the scroll here until it is played
      this._push(now, target.note.start, 0);
      this.state = "waiting";
      this.onEvent({ type: "wait", index: target.index });
    }
  }

  _waitFrame(t, freq, voiced) {
    if (this.state !== "playing" && this.state !== "waiting") return;
    if (this.cursor >= this.range.length) return;
    const target = this.range[this.cursor];
    const pos = this.state === "waiting" ? target.note.start : this.beatAt(t);
    const m = this.matcher;
    const dt = m.lastT == null ? 0.017 : Math.min(t - m.lastT, 0.05);
    m.lastT = t;

    if (!voiced || freq == null) { m.armed = true; m.held = 0; m.cents = []; return; }
    if (m.lastFreq != null && Math.abs(1200 * Math.log2(freq / m.lastFreq)) > this.tol.near) m.armed = true;
    if (pos < target.note.start - WAIT_EARLY_BEATS) { m.held = 0; m.cents = []; return; }

    const cents = centsFromMidi(freq, target.note.midi, this.a4);
    const sameAsLast = m.lastFreq != null && Math.abs(1200 * Math.log2(midiToFreq(target.note.midi, this.a4) / m.lastFreq)) <= this.tol.near;
    const canMatch = m.armed || !sameAsLast;
    if (Math.abs(cents) <= this.tol.near && canMatch) {
      m.held += dt; m.cents.push(cents);
      if (m.held >= WAIT_HOLD) {
        const c = median(m.cents), a = Math.abs(c);
        const result = a <= this.tol.pass * 0.5 ? "perfect" : a <= this.tol.pass ? "good" : "off";
        this._waitAdvance(t, target, { result, cents: c, timing: null, playedMidi: target.note.midi, coverage: 1 });
        m.armed = false; m.lastFreq = freq;
      }
    } else { m.held = 0; m.cents = []; }
  }

  /** Wait mode: give up on the current note (counts as a miss) and move on. */
  skip(now) {
    if (this.mode !== "wait" || this.cursor >= this.range.length || this.state === "finished") return;
    this._waitAdvance(now, this.range[this.cursor], { result: "miss", cents: null, timing: null, playedMidi: null, coverage: 0, skipped: true });
  }

  _waitAdvance(t, target, verdict) {
    target.verdict = verdict; target.status = verdict.result;
    this.matcher.held = 0; this.matcher.cents = [];
    this.onEvent({ type: "note", index: target.index, verdict });
    this.cursor++;
    if (this.cursor >= this.range.length) { this._finishWait(t); return; }
    if (this.state === "waiting") { const seg = this._seg(); this._push(Math.max(t, seg.tStart), seg.beatStart, this.rate); this.state = "playing"; }
  }

  _finishWait() {
    if (this.state === "finished") return;
    this.state = "finished";
    this._summary = this._lapSummary();
    this.onEvent({ type: "finish", summary: this._summary });
  }

  // ---- results ----------------------------------------------------------------

  /** Summary of the (latest) run; for loops, the most recent complete lap plus lap count. */
  result() {
    if (this._summary) return { ...this._summary, laps: this.laps.length || 1, mode: this.mode };
    if (this.laps.length) return { ...this.laps[this.laps.length - 1], laps: this.laps.length, mode: this.mode };
    return { ...this._lapSummary(true), laps: 1, mode: this.mode, partial: true };
  }

  /** Per-note verdicts for the recap table. */
  notesReport() {
    return this.range.map(it => ({ index: it.index, midi: it.note.midi, start: it.note.start, dur: it.note.dur, status: it.status, verdict: it.verdict }));
  }
}
