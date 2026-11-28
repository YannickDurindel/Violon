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
  if (name === "NotSupportedError") return "Le micro n'est pas disponible sur cet appareil ou dans ce navigateur.";
  if (name === "NotReadableError" || name === "AbortError") return "Le micro est utilisé par une autre application. Fermez-la puis réessayez.";
  return "Impossible d'accéder au micro" + (err?.message ? " : " + err.message : ".");
}

let ctx = null;
export function getAudioContext() {
  if (!ctx || ctx.state === "closed") {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) { const e = new Error("no AudioContext"); e.name = "unsupported"; throw e; }
    ctx = new AC({ latencyHint: "interactive" });
  }
  return ctx;
}
export async function resumeAudio() {
  const c = getAudioContext();
  if (c.state !== "running") { try { await c.resume(); } catch { /* needs a user gesture */ } }
  return c;
}

const FFT = 2048;

const MSG_LOST = "Le micro a été déconnecté. Rebranchez-le ou touchez « Réessayer ».";
const MSG_SUSPENDED = "L'audio a été mis en pause par le système (appel, verrouillage…). Touchez « Réessayer » pour reprendre.";

/**
 * Microphone as a shared "frame source". Several features may hold it open at once
 * (reference-counted by owner name); it is released only when nobody needs it.
 * Frame: { t, freq, voiced, rms, clarity } with t in seconds (performance.now()/1000).
 *
 * Status contract (for screens, via `onStatus((status, message) => …)`):
 *   idle      nobody holds the mic
 *   starting  waiting for permission / device
 *   live      frames are flowing
 *   lost      it WAS live and went away (unplugged, permission revoked, iOS interruption).
 *             `message` is a French sentence to show. Owners are kept: call `recover()`
 *             (from a user gesture) to reopen; the mic also retries by itself when the
 *             page becomes visible again or a device is plugged in.
 *   error     it could not be opened at all (`message` explains why); owners are dropped.
 *
 * Race-free: every open is stamped with a generation. A `release()` that happens while
 * getUserMedia is pending bumps it, so the stream that arrives late is stopped on the
 * spot and never goes live.
 *
 * `env` lets tests inject fakes: { mediaDevices, getContext, raf, caf, doc, now }.
 */
export class Mic {
  constructor(getSettings, env = {}) {
    this.getSettings = getSettings;
    this.env = env;
    this.status = "idle";
    this.error = null;
    this.level = 0;
    this.deviceId = null;          // chosen input (null = system default)
    this.owners = new Set();
    this.subs = new Set();
    this.statusSubs = new Set();
    this.tracker = new PitchTracker();
    this.buf = new Float32Array(FFT);
    this._starting = null;
    this._gen = 0;
    this._raf = 0;
    this._ctx = null;
    this._listening = false;
    this._onVisibility = () => this._visibility();
    this._onDeviceChange = () => this._deviceChange();
    this._onCtxState = () => this._ctxState();
  }

  get _md() { return this.env.mediaDevices ?? globalThis.navigator?.mediaDevices; }
  get _doc() { return this.env.doc ?? globalThis.document; }
  _requestFrame(fn) { return (this.env.raf ?? globalThis.requestAnimationFrame)(fn); }
  _cancelFrame(id) { (this.env.caf ?? globalThis.cancelAnimationFrame)?.(id); }

  get sampleRate() { return this._ctx?.sampleRate ?? ctx?.sampleRate ?? 44100; }
  get live() { return this.status === "live"; }

  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  onStatus(fn) { this.statusSubs.add(fn); return () => this.statusSubs.delete(fn); }
  _setStatus(status, error = null) {
    this.status = status; this.error = error;
    for (const fn of [...this.statusSubs]) { try { fn(status, error); } catch (e) { console.error(e); } }
  }

  /** Input devices (labels are only filled in once permission has been granted). */
  async listInputs() {
    try {
      const all = await this._md?.enumerateDevices?.();
      return (all || []).filter(d => d.kind === "audioinput")
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Micro ${i + 1}` }));
    } catch { return []; }
  }

  /** Choose an input device (null = default). Reopens the stream if the mic is held. */
  async setDevice(deviceId) {
    this.deviceId = deviceId || null;
    if (this._starting) { await this._starting.catch(() => {}); }
    if (this.owners.size && (this.status === "live" || this.status === "lost")) return this.recover();
    return true;
  }

  /** Ask for the mic on behalf of `owner`. Resolves true when live. Call from a user gesture. */
  async acquire(owner) {
    this.owners.add(owner);
    if (this.status === "live") return true;
    const ok = await this._ensureOpen();
    if (!ok || !this.owners.has(owner)) {   // failed, or released while we were waiting
      this.owners.delete(owner);
      if (this.owners.size === 0 && this.status !== "error") this._close(); // keep the error + message for the caller
      return false;
    }
    return true;
  }

  release(owner) {
    this.owners.delete(owner);
    if (this.owners.size === 0) this._close();
  }

  /** Reopen after `lost` (owners are kept meanwhile). Resolves true when live. */
  async recover() {
    if (this.owners.size === 0) return false;
    if (this._starting) return this._starting;
    this._teardown();
    return this._ensureOpen(true);
  }

  _ensureOpen(recovering = false) {
    if (!this._starting) {
      const p = this._open(recovering).finally(() => { if (this._starting === p) this._starting = null; });
      this._starting = p;
    }
    return this._starting;
  }

  async _open(recovering = false) {
    const gen = ++this._gen;
    this._setStatus("starting");
    let stream = null, source = null;
    const stale = () => gen !== this._gen || this.owners.size === 0;
    const abandon = () => {
      stream?.getTracks().forEach(t => t.stop());
      stream = null;
      if (gen === this._gen && this.status === "starting") this._setStatus("idle");
      return false;
    };
    try {
      const md = this._md;
      if (!md?.getUserMedia) { const e = new Error("unsupported"); e.name = "unsupported"; throw e; }
      const audioCtx = this.env.getContext ? this.env.getContext() : getAudioContext(); // inside the user gesture (iOS Safari)
      if (this._ctx !== audioCtx) this._unlisten(); // a fresh AudioContext needs fresh listeners
      this._ctx = audioCtx;
      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      if (this.deviceId) audio.deviceId = { exact: this.deviceId };
      try {
        stream = await md.getUserMedia({ audio });
      } catch (err) {
        if (this.deviceId && err?.name === "OverconstrainedError") { // the chosen device vanished
          this.deviceId = null; delete audio.deviceId;
          stream = await md.getUserMedia({ audio });
        } else throw err;
      }
      if (stale()) return abandon();            // released while the permission prompt was open
      if (audioCtx.state !== "running") { try { await audioCtx.resume(); } catch { /* keep going */ } }
      if (stale()) return abandon();
      source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = FFT;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      this.stream = stream; this.source = source; this.analyser = analyser;
      const mine = stream;
      stream.getAudioTracks().forEach(t => t.addEventListener("ended", () => { if (this.stream === mine) this._lost(MSG_LOST); }));
      this._listen();
      this.tracker.reset();
      this._setStatus("live");
      this._startLoop();
      return true;
    } catch (err) {
      // Never leave a stream open after a failed start.
      try { source?.disconnect(); } catch { /* ignore */ }
      stream?.getTracks().forEach(t => t.stop());
      if (gen === this._gen) {
        this._teardown();
        // A failed re-open keeps the owners (and listeners) so a later event can retry.
        if (recovering && this.owners.size) this._setStatus("lost", describeMicError(err));
        else this._setStatus("error", describeMicError(err));
      }
      return false;
    }
  }

  _lost(message) {
    if (this.status !== "live") return;
    this._teardown();
    this._setStatus("lost", message);
  }

  _close() {
    this._gen++;                       // invalidates any open still waiting on getUserMedia
    this._starting = null;             // a later acquire() must start its own open
    const was = this.status;
    this._teardown();
    this._unlisten();
    if (was !== "idle") this._setStatus("idle");
  }

  _teardown() {
    if (this._raf) this._cancelFrame(this._raf);
    this._raf = 0;
    this.stream?.getTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
    try { this.source?.disconnect(); } catch { /* already gone */ }
    this.stream = this.source = this.analyser = null;
    this.level = 0;
  }

  // ---- system events: backgrounding, device changes, AudioContext interruptions ----

  _listen() {
    if (this._listening) return;
    this._listening = true;
    this._doc?.addEventListener?.("visibilitychange", this._onVisibility);
    this._md?.addEventListener?.("devicechange", this._onDeviceChange);
    this._ctx?.addEventListener?.("statechange", this._onCtxState);
  }
  _unlisten() {
    if (!this._listening) return;
    this._listening = false;
    this._doc?.removeEventListener?.("visibilitychange", this._onVisibility);
    this._md?.removeEventListener?.("devicechange", this._onDeviceChange);
    this._ctx?.removeEventListener?.("statechange", this._onCtxState);
  }

  async _visibility() {
    if (this._doc?.hidden || this.owners.size === 0) return;
    if (this.status === "live") {
      const c = this._ctx;
      if (c && c.state !== "running") { try { await c.resume(); } catch { /* ignore */ } }
      if (this.status === "live" && this.stream?.getAudioTracks().every(t => t.readyState === "ended")) this._lost(MSG_LOST);
      else if (this.status === "live" && c && c.state !== "running") this._lost(MSG_SUSPENDED);
    }
    if (this.status === "lost") this.recover();
  }

  _deviceChange() {
    if (this.owners.size && this.status === "lost") this.recover(); // something was plugged in
  }

  async _ctxState() {
    const c = this._ctx;
    if (!c || this.status !== "live" || c.state === "running") return;
    if (c.state === "closed") return this._lost(MSG_SUSPENDED);
    if (this._doc?.hidden) return;             // resumes when the page is visible again
    try { await c.resume(); } catch { /* handled below */ }
    if (this.status === "live" && c.state !== "running") this._lost(MSG_SUSPENDED);
  }

  _startLoop() {
    if (this._raf) return;
    const gen = this._gen;
    const tick = () => {
      this._raf = 0;
      if (this.status !== "live" || gen !== this._gen) return;
      this._frame();
      if (this.status === "live" && gen === this._gen && !this._raf) this._raf = this._requestFrame(tick);
    };
    this._raf = this._requestFrame(tick);
  }

  _frame() {
    this.analyser.getFloatTimeDomainData(this.buf);
    const { gate } = this.getSettings();
    this.tracker.gate = gate;
    const level = rms(this.buf);
    this.level = this.level * 0.7 + level * 0.3;
    const det = level >= gate * 0.6 ? detectPitch(this.buf, this.sampleRate) : null;
    const voiced = !!det && level >= gate && det.clarity >= this.tracker.minClarity;
    const freq = this.tracker.update({ freq: det?.freq ?? null, clarity: det?.clarity, rms: level });
    const frame = { t: (this.env.now ?? (() => performance.now()))() / 1000, freq, voiced, rms: level, clarity: det?.clarity ?? 0 };
    for (const fn of [...this.subs]) { try { fn(frame); } catch (e) { console.error(e); } }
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
