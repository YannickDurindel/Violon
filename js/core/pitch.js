// Monophonic pitch detection tuned for the violin (G3 ≈ 196 Hz up to E7 ≈ 2637 Hz).
//
// `detectPitch` is a YIN implementation (de Cheveigné & Kawahara, 2002) with
// parabolic interpolation: far fewer octave errors than plain autocorrelation,
// which matters on a violin because the 2nd harmonic is often louder than the
// fundamental. `PitchTracker` adds the temporal logic (voicing, glitch
// rejection, smoothing) that raw frame-by-frame detection lacks.
//
// Pure functions + a small class: no DOM, no Web Audio. Tested in tests/pitch.test.js.

export const MIN_HZ = 180;   // a little under G3
export const MAX_HZ = 3000;  // a little over E7

export function rms(buffer) {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
  return Math.sqrt(sum / buffer.length);
}

// Scratch buffers, reused across frames so the detector allocates nothing per call.
let scratchDec = new Float64Array(0), scratchCm = new Float64Array(0);
const grow = (arr, n) => (arr.length >= n ? arr : new Float64Array(n));

/**
 * Cost control (budget: < 4 ms/frame on a low-end phone, 48 kHz, 2048 samples):
 *  - the signal is decimated by 2 (mean removed on the way, which also kills DC offset),
 *    the YIN search runs on that half-rate signal and stops at the first dip;
 *  - the result is then refined on the full-rate signal around the coarse lag, so
 *    accuracy stays within a few cents.
 *
 * @param {Float32Array|number[]} buffer  time-domain samples
 * @param {number} sampleRate
 * @param {{threshold?:number, minHz?:number, maxHz?:number}} [opts]
 * @returns {{freq:number, clarity:number}|null}  clarity ∈ [0,1], 1 = perfectly periodic
 */
export function detectPitch(buffer, sampleRate, opts = {}) {
  const res = detectCore(buffer, sampleRate, opts, sampleRate >= 32000 ? 2 : 1);
  // Half-rate analysis aliases the upper harmonics of very high notes, which can show up as an
  // octave-down error. High results are cheap to confirm at full rate (the search stops early).
  if (res && res.freq > 600) {
    const full = detectCore(buffer, sampleRate, { ...opts, minHz: Math.max(opts.minHz ?? MIN_HZ, 500) }, 1);
    if (full && full.clarity >= res.clarity - 0.05) return full;
  }
  return res;
}

function detectCore(buffer, sampleRate, opts, D) {
  const threshold = opts.threshold ?? 0.15;
  const minHz = opts.minHz ?? MIN_HZ;
  const maxHz = opts.maxHz ?? MAX_HZ;
  const n = buffer.length;
  if (!(sampleRate > 0) || n < 64) return null;

  let mean = 0;
  for (let i = 0; i < n; i++) mean += buffer[i];
  mean /= n;
  if (!Number.isFinite(mean)) return null; // NaN/Infinity from a broken source

  const M = Math.floor(n / D);
  scratchDec = grow(scratchDec, M);
  const x = scratchDec;
  let energy = 0;
  for (let i = 0; i < M; i++) {
    let v = 0;
    for (let k = 0; k < D; k++) v += buffer[i * D + k] - mean;
    v /= D;
    x[i] = v; energy += v * v;
  }
  if (energy / M < 1e-10) return null; // digital silence / inaudible hiss

  const sr = sampleRate / D;
  const tauMin = Math.max(2, Math.floor(sr / maxHz));
  const tauMax = Math.min(Math.floor(M / 2) - 1, Math.ceil(sr / minHz));
  if (tauMax <= tauMin + 2) return null;
  const W = Math.floor(M / 2);

  scratchCm = grow(scratchCm, tauMax + 2);
  const cm = scratchCm;
  cm[0] = 1;

  // YIN steps 1-3, computed lazily so a high note stops long before tauMax:
  // difference function, cumulative mean normalisation, first dip under the threshold.
  let running = 0, tau = -1, best = -1, bestVal = Infinity, found = false, last = 0;
  for (let t = 1; t <= tauMax; t++) {
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, i = 0;
    for (; i + 3 < W; i += 4) { // unrolled x4: this is the hot loop
      const a = x[i] - x[i + t], b = x[i + 1] - x[i + t + 1], c2 = x[i + 2] - x[i + t + 2], d2 = x[i + 3] - x[i + t + 3];
      s0 += a * a; s1 += b * b; s2 += c2 * c2; s3 += d2 * d2;
    }
    for (; i < W; i++) { const a = x[i] - x[i + t]; s0 += a * a; }
    const sum = s0 + s1 + s2 + s3;
    running += sum;
    const c = running === 0 ? 1 : (sum * t) / running;
    cm[t] = c; last = t;
    if (t < tauMin) continue;
    if (c < bestVal) { bestVal = c; best = t; }
    if (!found) { if (c < threshold) found = true; }
    else if (c >= cm[t - 1]) { tau = t - 1; break; }
  }
  if (tau === -1) {
    if (found) tau = last;                      // still descending at the end of the range
    else if (bestVal <= 0.35) tau = best;       // no clean dip: global minimum, if plausible
    else return null;
  }

  // Guard against octave-down errors: a clearly periodic sub-multiple of the lag wins.
  for (let k = 4; k >= 2; k--) {
    const s = Math.round(tau / k);
    if (s - 1 < tauMin) continue;
    let m = s;
    for (let t = s - 1; t <= s + 1; t++) if (cm[t] < cm[m]) m = t;
    if (cm[m] < threshold * 2 && cm[m] <= cm[tau] + 0.1) { tau = m; break; }
  }
  const clarity = Math.max(0, Math.min(1, 1 - cm[tau]));

  // Refinement. Half-rate: look at the full-rate difference function around the coarse lag.
  let lag;
  if (D === 1) {
    lag = tau;
    if (tau > 1 && tau < last) {
      const s0 = cm[tau - 1], s1 = cm[tau], s2 = cm[tau + 1];
      const denom = s0 + s2 - 2 * s1;
      if (denom !== 0) lag = tau + (s0 - s2) / (2 * denom);
    }
  } else {
    const fullW = Math.floor(n / 2), centre = tau * D;
    const lo = Math.max(2, centre - 3), hi = Math.min(n - fullW - 1, centre + 3);
    const dv = [];
    let bi = -1;
    for (let t = lo; t <= hi; t++) {
      let sum = 0;
      for (let i = 0; i < fullW; i++) {
        const diff = (buffer[i] - mean) - (buffer[i + t] - mean);
        sum += diff * diff;
      }
      dv.push(sum);
      if (bi === -1 || sum < dv[bi - lo]) bi = t;
    }
    if (bi === -1) return null;
    lag = bi;
    if (bi > lo && bi < hi) {
      const s0 = dv[bi - 1 - lo], s1 = dv[bi - lo], s2 = dv[bi + 1 - lo];
      const denom = s0 + s2 - 2 * s1;
      if (denom > 0) lag = bi + (s0 - s2) / (2 * denom);
    }
  }
  const freq = (D === 1 ? sr : sampleRate) / lag;
  if (!(freq >= minHz && freq <= maxHz)) return null;
  return { freq, clarity };
}

const median = arr => {
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Turns noisy per-frame detections into a stable pitch signal.
 *  - gates on loudness and clarity (rejects room noise, bow noise, clicks)
 *  - rejects one-frame octave jumps (a classic YIN/ACF failure on violin)
 *  - median-smooths over a few frames
 *  - bridges a single dropped frame so vibrato/bow changes don't flicker
 */
export class PitchTracker {
  constructor({ gate = 0.01, minClarity = 0.8, smoothing = 3, octaveGuardFrames = 3 } = {}) {
    this.gate = gate;
    this.minClarity = minClarity;
    this.smoothing = smoothing;
    this.octaveGuardFrames = octaveGuardFrames;
    this.reset();
  }

  reset() {
    this.history = [];      // recent accepted log2-frequencies
    this.last = null;       // last accepted freq
    this.pendingJump = 0;   // consecutive frames agreeing on a suspicious leap
    this.candidate = null;  // the frequency of that leap
    this.misses = 0;
  }

  /**
   * @param {{freq:number|null, clarity?:number, rms:number}} frame raw detection
   * @returns {number|null} stable frequency in Hz, or null when nothing is being played
   */
  update(frame) {
    const voiced = Number.isFinite(frame.freq) && frame.rms >= this.gate && (frame.clarity ?? 1) >= this.minClarity;
    if (!voiced) {
      this.misses++;
      if (this.misses > 1) { this.history = []; this.last = null; this.pendingJump = 0; this.candidate = null; return null; }
      return this.last; // bridge a single dropped frame
    }
    this.misses = 0;
    let f = frame.freq;

    if (this.last != null) {
      const octave = Math.abs(Math.log2(f / this.last));
      if (octave > 0.4) { // more than ~5 semitones in one frame: suspicious
        const harmonic = Math.abs(octave - 1) < 0.06 || Math.abs(octave - 0.5849625) < 0.06 /* fifth: harmonic 3 */;
        const need = harmonic ? this.octaveGuardFrames : 2; // a real leap persists; a glitch does not
        const same = this.candidate != null && Math.abs(Math.log2(f / this.candidate)) < 0.04;
        this.pendingJump = same ? this.pendingJump + 1 : 1;
        this.candidate = f;
        if (this.pendingJump < need) return this.last; // ignore a likely glitch
        this.history = []; // persisted: the player really jumped
      } else {
        this.pendingJump = 0; this.candidate = null;
      }
    }

    this.history.push(Math.log2(f));
    if (this.history.length > this.smoothing) this.history.shift();
    f = Math.pow(2, median(this.history));
    this.last = f;
    return f;
  }
}
