// Browser audio: one shared AudioContext, a microphone that emits pitch frames,
// and a small synthesizer (reference tones, metronome clicks, song preview).
// Nothing here is uploaded anywhere: audio is analysed locally, in the page.

import { detectPitch, PitchTracker, rms } from "./pitch.js";
import { midiToFreq } from "./music.js";

/** Human-readable (French) explanation for a getUserMedia failure. Pure: unit-tested. */
export function describeMicError(err) {
  const name = err?.name || "";
  if (name === "unsupported") return "Votre navigateur ne permet pas d'utiliser le micro (ou la page n'est pas servie en HTTPS).";
  if (name === "NotAllowedError" || name === "SecurityError") return "Accès au micro refusé. Autorisez-le dans la barre d'adresse du navigateur, puis réessayez.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Aucun micro détecté. Branchez un micro ou un casque, puis réessayez.";
  if (name === "NotReadableError" || name === "AbortError") return "Le micro est utilisé par une autre application. Fermez-la puis réessayez.";
  return "Impossible d'accéder au micro" + (err?.message ? " : " + err.message : ".");
}

let ctx = null;
export function getAudioContext() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) { const e = new Error("no AudioContext"); e.name = "unsupported"; throw e; }
    ctx = new AC({ latencyHint: "interactive" });
  }
  return ctx;
}
export async function resumeAudio() {
  const c = getAudioContext();
  if (c.state === "suspended") { try { await c.resume(); } catch { /* needs a user gesture */ } }
  return c;
}

const FFT = 2048;

/**
 * Microphone as a shared "frame source". Several features may hold it open at once
 * (reference-counted by owner name); it is released only when nobody needs it.
 * Frame: { t, freq, voiced, rms, clarity } with t in seconds (performance.now()/1000).
 */
export class Mic {
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.status = "idle"; // idle | starting | live | error
    this.error = null;
    this.level = 0;
    this.owners = new Set();
    this.subs = new Set();
    this.statusSubs = new Set();
    this.tracker = new PitchTracker();
    this.buf = new Float32Array(FFT);
    this._starting = null;
    this._raf = 0;
  }

  get sampleRate() { return ctx?.sampleRate ?? 44100; }
  get live() { return this.status === "live"; }

  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  onStatus(fn) { this.statusSubs.add(fn); return () => this.statusSubs.delete(fn); }
  _setStatus(status, error = null) {
    this.status = status; this.error = error;
    this.statusSubs.forEach(fn => fn(status, error));
  }

  /** Ask for the mic on behalf of `owner`. Resolves true when live. Call from a user gesture. */
  async acquire(owner) {
    this.owners.add(owner);
    if (this.status === "live") return true;
    if (this._starting) return this._starting;
    this._starting = this._open().finally(() => { this._starting = null; });
    const ok = await this._starting;
    if (!ok) this.owners.delete(owner);
    return ok;
  }

  release(owner) {
    this.owners.delete(owner);
    if (this.owners.size === 0) this._close();
  }

  async _open() {
    this._setStatus("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia) { const e = new Error("unsupported"); e.name = "unsupported"; throw e; }
      const audioCtx = getAudioContext();          // created inside the user gesture (iOS Safari)
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      await resumeAudio();
      this.stream = stream;
      this.source = audioCtx.createMediaStreamSource(stream);
      this.analyser = audioCtx.createAnalyser();
      this.analyser.fftSize = FFT;
      this.analyser.smoothingTimeConstant = 0;
      this.source.connect(this.analyser);
      stream.getAudioTracks().forEach(t => t.addEventListener("ended", () => this._lost()));
      this.tracker.reset();
      this._setStatus("live");
      this._raf = requestAnimationFrame(() => this._loop());
      return true;
    } catch (err) {
      this._setStatus("error", describeMicError(err));
      return false;
    }
  }

  _lost() {
    if (this.status !== "live") return;
    this._teardown();
    this._setStatus("error", "Le micro a été déconnecté.");
  }

  _close() {
    if (this.status === "idle") return;
    this._teardown();
    this._setStatus("idle");
  }

  _teardown() {
    cancelAnimationFrame(this._raf);
    this.stream?.getTracks().forEach(t => t.stop());
    try { this.source?.disconnect(); } catch { /* already gone */ }
    this.stream = this.source = this.analyser = null;
    this.level = 0;
  }

  _loop() {
    if (this.status !== "live") return;
    this.analyser.getFloatTimeDomainData(this.buf);
    const { gate } = this.getSettings();
    this.tracker.gate = gate;
    const level = rms(this.buf);
    this.level = this.level * 0.7 + level * 0.3;
    const det = level >= gate * 0.6 ? detectPitch(this.buf, this.sampleRate) : null;
    const voiced = !!det && level >= gate && det.clarity >= this.tracker.minClarity;
    const freq = this.tracker.update({ freq: det?.freq ?? null, clarity: det?.clarity, rms: level });
    const frame = { t: performance.now() / 1000, freq, voiced, rms: level, clarity: det?.clarity ?? 0 };
    for (const fn of this.subs) { try { fn(frame); } catch (e) { console.error(e); } }
    this._raf = requestAnimationFrame(() => this._loop());
  }
}

/** Violin-ish synthesizer + metronome, on the shared AudioContext. */
export class Synth {
  constructor() { this.master = null; this.active = new Set(); }

  _out() {
    const c = getAudioContext();
    if (!this.master) {
      this.master = c.createGain();
      this.master.gain.value = 0.9;
      const comp = c.createDynamicsCompressor();
      this.master.connect(comp); comp.connect(c.destination);
    }
    return { c, out: this.master };
  }

  /** Output latency (s), to line the visuals up with what is heard. */
  get outputLatency() { return (ctx?.outputLatency ?? ctx?.baseLatency ?? 0) || 0; }

  /** One violin-like note. `at` is an AudioContext time. Returns { stop }. */
  note(freq, { at, dur = 1, gain = 0.2 } = {}) {
    const { c, out } = this._out();
    const t0 = at ?? c.currentTime;
    const osc = c.createOscillator(), osc2 = c.createOscillator();
    osc.type = osc2.type = "sawtooth";
    osc.frequency.value = freq; osc2.frequency.value = freq; osc2.detune.value = 7;
    const lp = c.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = Math.min(5000, freq * 5); lp.Q.value = 0.7;
    const env = c.createGain();
    const attack = Math.min(0.05, dur * 0.3), release = Math.min(0.12, dur * 0.4);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gain, t0 + attack);
    env.gain.setValueAtTime(gain, Math.max(t0 + attack, t0 + dur - release));
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    const lfo = c.createOscillator(), lfoGain = c.createGain();
    lfo.frequency.value = 5.4; lfoGain.gain.setValueAtTime(0, t0); lfoGain.gain.linearRampToValueAtTime(7, t0 + 0.35);
    lfo.connect(lfoGain); lfoGain.connect(osc.detune); lfoGain.connect(osc2.detune);
    osc.connect(lp); osc2.connect(lp); lp.connect(env); env.connect(out);
    [osc, osc2, lfo].forEach(o => { o.start(t0); o.stop(t0 + dur + 0.05); });
    const handle = { stop: () => { try { env.gain.cancelScheduledValues(c.currentTime); env.gain.setTargetAtTime(0.0001, c.currentTime, 0.03); osc.stop(c.currentTime + 0.15); osc2.stop(c.currentTime + 0.15); lfo.stop(c.currentTime + 0.15); } catch { /* ended */ } } };
    this.active.add(handle);
    osc.onended = () => this.active.delete(handle);
    return handle;
  }

  /** A held reference tone (tuner: tap a string to hear it). */
  reference(midi, a4 = 440, dur = 2.2) { return this.note(midiToFreq(midi, a4), { dur, gain: 0.22 }); }

  /** Metronome tick at AudioContext time `at` (or now). */
  click({ at, accent = false } = {}) {
    const { c, out } = this._out();
    const t0 = at ?? c.currentTime;
    const osc = c.createOscillator(), g = c.createGain();
    osc.type = "square"; osc.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(accent ? 0.22 : 0.14, t0 + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.05);
    osc.connect(g); g.connect(out);
    osc.start(t0); osc.stop(t0 + 0.06);
  }

  /** Play a song (or a section of it) so the player can hear what to expect. */
  playSong(song, { speed = 1, fromBeat = 0, toBeat = Infinity, a4 = 440, onEnd } = {}) {
    const { c } = this._out();
    const spb = 60 / (song.bpm * speed);
    const start = c.currentTime + 0.12;
    const handles = [];
    let lastEnd = start;
    for (const n of song.notes) {
      if (n.start < fromBeat - 1e-9 || n.start >= toBeat - 1e-9) continue;
      const at = start + (n.start - fromBeat) * spb;
      const dur = Math.max(0.08, n.dur * spb * 0.96);
      handles.push(this.note(midiToFreq(n.midi, a4), { at, dur, gain: 0.18 }));
      lastEnd = Math.max(lastEnd, at + dur);
    }
    const timer = setTimeout(() => onEnd?.(), (lastEnd - c.currentTime) * 1000 + 100);
    return { stop: () => { clearTimeout(timer); handles.forEach(h => h.stop()); } };
  }

  stopAll() { [...this.active].forEach(h => h.stop()); this.active.clear(); }
}
