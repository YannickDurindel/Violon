// Note-level detection built on the stable pitch signal. These are the two ways
// the practice modes decide "the player has played a note":
//   - captureMedian: "Capturer" button → median of a short listening window
//   - StableNoteDetector: "écoute continue" → fires once a pitch is held steady
// Both are pure and unit-tested (tests/detect.test.js).

import { centsBetween } from "./music.js";

export const PASS_CENTS = 12;      // a note counts as "juste" within ±12¢
export const ADVANCE_CENTS = 45;   // close enough to be recognised as the target note

/** Median of the readings, or null when there are too few to trust. */
export function captureMedian(readings, minReadings = 6) {
  if (readings.length < minReadings) return null;
  const s = readings.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export class StableNoteDetector {
  constructor({ window = 8, stableCents = 6, escapeCents = 30, advanceCents = ADVANCE_CENTS } = {}) {
    Object.assign(this, { windowSize: window, stableCents, escapeCents, advanceCents });
    this.reset();
  }

  reset() {
    this.window = [];
    this.cooling = false;
    this.lastFreq = null;
  }

  /**
   * Feed one frame. Returns the mean frequency of a newly detected note, else null.
   * @param {number|null} freq        stable pitch (null = silence)
   * @param {number} targetFreq       the note we are currently waiting for
   */
  push(freq, targetFreq) {
    if (freq == null) {
      // Silence (a bow change) must NOT clear the cooldown, otherwise the tail of
      // the previous note is re-captured the instant the next target appears.
      this.window = [];
      return null;
    }
    if (this.cooling) {
      const escaped = this.lastFreq == null || Math.abs(centsBetween(freq, this.lastFreq)) > this.escapeCents;
      if (escaped) { this.cooling = false; this.window = []; }
      return null;
    }
    this.window.push(freq);
    if (this.window.length > this.windowSize) this.window.shift();
    if (this.window.length < this.windowSize) return null;

    const spread = centsBetween(Math.max(...this.window), Math.min(...this.window));
    if (spread > this.stableCents) return null;

    const mean = this.window.reduce((a, b) => a + b, 0) / this.window.length;
    // Only fire when the held pitch matches the CURRENT target: a steady wrong
    // note just keeps the window sliding instead of being recorded.
    if (Math.abs(centsBetween(mean, targetFreq)) > this.advanceCents) return null;
    this.lastFreq = mean;
    this.cooling = true;
    this.window = [];
    return mean;
  }
}

/** Classify a deviation: 'good' | 'near' | 'bad'. */
export function classifyCents(cents, pass = PASS_CENTS, near = ADVANCE_CENTS) {
  const a = Math.abs(cents);
  return a <= pass ? "good" : a <= near ? "near" : "bad";
}

/** Summary statistics for a list of {pass, cents} entries. */
export function computeStats(list) {
  const total = list.length;
  const passCount = list.filter(e => e.pass).length;
  return {
    total,
    passCount,
    pct: total ? Math.round((passCount / total) * 100) : 0,
    avgAbsCents: total ? list.reduce((s, e) => s + Math.abs(e.cents), 0) / total : 0,
  };
}
