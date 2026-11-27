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

/**
 * @param {Float32Array|number[]} buffer  time-domain samples
 * @param {number} sampleRate
 * @param {{threshold?:number, minHz?:number, maxHz?:number}} [opts]
 * @returns {{freq:number, clarity:number}|null}  clarity ∈ [0,1], 1 = perfectly periodic
 */
export function detectPitch(buffer, sampleRate, opts = {}) {
  const threshold = opts.threshold ?? 0.15;
  const minHz = opts.minHz ?? MIN_HZ;
  const maxHz = opts.maxHz ?? MAX_HZ;

  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  const tauMax = Math.min(Math.floor(buffer.length / 2) - 1, Math.ceil(sampleRate / minHz));
  if (tauMax <= tauMin + 2) return null;
  const W = Math.floor(buffer.length / 2); // integration window

  // 1. difference function d(tau)
  const d = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let i = 0; i < W; i++) {
      const diff = buffer[i] - buffer[i + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }

  // 2. cumulative mean normalised difference function
  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau];
    cmnd[tau] = running === 0 ? 1 : (d[tau] * tau) / running;
  }

  // 3. absolute threshold: first dip below it (then walk to the local minimum)
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cmnd[t] < threshold) {
      while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau === -1) {
    // no dip under the threshold: take the global minimum, but only if it is plausible
    let best = tauMin;
    for (let t = tauMin + 1; t <= tauMax; t++) if (cmnd[t] < cmnd[best]) best = t;
    if (cmnd[best] > 0.35) return null;
    tau = best;
  }

  // 4. parabolic interpolation around the minimum
  let refined = tau;
  if (tau > 1 && tau < tauMax) {
    const s0 = cmnd[tau - 1], s1 = cmnd[tau], s2 = cmnd[tau + 1];
    const denom = s0 + s2 - 2 * s1;
    if (denom !== 0) refined = tau + (s0 - s2) / (2 * denom);
  }
  const freq = sampleRate / refined;
  if (!(freq >= minHz && freq <= maxHz)) return null;
  return { freq, clarity: Math.max(0, Math.min(1, 1 - cmnd[tau])) };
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
    this.pendingJump = 0;   // consecutive frames suggesting an octave jump
    this.misses = 0;
  }

  /**
   * @param {{freq:number|null, clarity?:number, rms:number}} frame raw detection
   * @returns {number|null} stable frequency in Hz, or null when nothing is being played
   */
  update(frame) {
    const voiced = frame.freq != null && frame.rms >= this.gate && (frame.clarity ?? 1) >= this.minClarity;
    if (!voiced) {
      this.misses++;
      if (this.misses > 1) { this.history = []; this.last = null; this.pendingJump = 0; return null; }
      return this.last; // bridge a single dropped frame
    }
    this.misses = 0;
    let f = frame.freq;

    if (this.last != null) {
      const ratio = f / this.last;
      const octave = Math.abs(Math.log2(ratio));
      const nearOctave = Math.abs(octave - 1) < 0.06 || Math.abs(octave - 0.5849625) < 0.06 /* fifth: harmonic 3 */;
      if (nearOctave && octave > 0.4) {
        this.pendingJump++;
        if (this.pendingJump < this.octaveGuardFrames) return this.last; // ignore a likely glitch
        // persisted for several frames: the player really jumped
        this.history = [];
      } else {
        this.pendingJump = 0;
      }
    }

    this.history.push(Math.log2(f));
    if (this.history.length > this.smoothing) this.history.shift();
    f = Math.pow(2, median(this.history));
    this.last = f;
    return f;
  }
}
