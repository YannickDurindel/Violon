// Persistence: user settings + practice progress, in localStorage.
// Versioned and defensive: private mode, a full quota, or corrupted JSON must never
// break the app — we fall back to in-memory defaults. Stats are pure functions of the
// stored data so they are unit-tested (tests/store.test.js).

const KEY = "violon.data";
const VERSION = 1;
const MAX_SESSIONS = 500;

export const DEFAULT_SETTINGS = {
  a4: 440,               // concert pitch reference (Hz)
  tolerance: "standard", // 'debutant' | 'standard' | 'exigeant'
  gate: 0.01,            // microphone noise gate (RMS)
  latencyMs: 120,        // compensation between sound and detection
  metronome: true,
  showNames: true,
  showFingers: true,
};

export function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: k => void m.delete(k) };
}

function safeLocalStorage() {
  try {
    const s = globalThis.localStorage;
    const probe = "__violon_probe__";
    s.setItem(probe, "1"); s.removeItem(probe);
    return s;
  } catch { return memoryStorage(); }
}

const emptyProgress = () => ({ sessions: [], songs: {}, favorites: [], seenWelcome: false });

function load(storage) {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    return data;
  } catch { return null; }
}

const dayKey = ms => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Pure: derive the numbers shown on the progress screen. */
export function computeStats(progress, nowMs = Date.now()) {
  const sessions = progress.sessions || [];
  const byDay = new Map();
  let totalSec = 0;
  for (const s of sessions) {
    totalSec += s.durationSec || 0;
    const k = dayKey(s.ts);
    byDay.set(k, (byDay.get(k) || 0) + (s.durationSec || 0));
  }
  // streak: consecutive practice days ending today (or yesterday: today may not have happened yet)
  let streak = 0;
  const DAY = 86400000;
  let cursor = nowMs;
  if (!byDay.has(dayKey(cursor))) cursor -= DAY;
  while (byDay.has(dayKey(cursor))) { streak++; cursor -= DAY; }

  const week = [];
  for (let i = 6; i >= 0; i--) {
    const ms = nowMs - i * DAY;
    week.push({ day: dayKey(ms), weekday: new Date(ms).getDay(), minutes: Math.round((byDay.get(dayKey(ms)) || 0) / 60) });
  }
  const best = Object.entries(progress.songs || {})
    .map(([id, r]) => ({ id, ...r }))
    .sort((a, b) => b.ts - a.ts);
  return {
    totalMinutes: Math.round(totalSec / 60),
    sessionCount: sessions.length,
    streak,
    practicedToday: byDay.has(dayKey(nowMs)),
    week,
    weekMinutes: week.reduce((s, d) => s + d.minutes, 0),
    songs: best,
    stars: best.reduce((s, r) => s + (r.stars || 0), 0),
  };
}

export function createStore({ storage = safeLocalStorage(), now = () => Date.now() } = {}) {
  const saved = load(storage);
  let state = {
    v: VERSION,
    settings: { ...DEFAULT_SETTINGS, ...(saved?.settings || {}) },
    progress: { ...emptyProgress(), ...(saved?.progress || {}) },
  };
  const listeners = new Set();
  let persistFailed = false;

  function persist() {
    try { storage.setItem(KEY, JSON.stringify(state)); persistFailed = false; }
    catch { persistFailed = true; }
    listeners.forEach(fn => fn(state));
  }

  return {
    get settings() { return state.settings; },
    get progress() { return state.progress; },
    get persistFailed() { return persistFailed; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    updateSettings(patch) {
      state = { ...state, settings: { ...state.settings, ...patch } };
      persist();
    },

    /** Log a practice session. Returns whether it set a new personal best (for songs). */
    recordSession(entry) {
      const ts = now();
      const session = {
        ts, kind: entry.kind, songId: entry.songId ?? null, mode: entry.mode ?? null,
        durationSec: Math.max(0, Math.round(entry.durationSec || 0)),
        accuracy: entry.accuracy ?? null, stars: entry.stars ?? null, notes: entry.notes ?? null,
      };
      if (session.durationSec < 5 && session.accuracy == null) return { newBest: false }; // ignore accidental taps
      const sessions = [...state.progress.sessions, session].slice(-MAX_SESSIONS);
      const songs = { ...state.progress.songs };
      let newBest = false;
      if (entry.kind === "play" && entry.songId && entry.accuracy != null && entry.mode === "tempo" && !entry.loop) {
        const prev = songs[entry.songId];
        const rec = { accuracy: entry.accuracy, stars: entry.stars ?? 0, speed: entry.speed ?? 1, ts, plays: (prev?.plays || 0) + 1 };
        if (!prev || entry.accuracy > prev.accuracy) { songs[entry.songId] = rec; newBest = !!prev; }
        else songs[entry.songId] = { ...prev, plays: rec.plays };
      } else if (entry.kind === "play" && entry.songId) {
        const prev = songs[entry.songId];
        songs[entry.songId] = prev ? { ...prev, plays: (prev.plays || 0) + 1 } : { accuracy: 0, stars: 0, speed: 1, ts, plays: 1 };
      }
      state = { ...state, progress: { ...state.progress, sessions, songs } };
      persist();
      return { newBest };
    },

    isFavorite(id) { return state.progress.favorites.includes(id); },
    toggleFavorite(id) {
      const fav = new Set(state.progress.favorites);
      fav.has(id) ? fav.delete(id) : fav.add(id);
      state = { ...state, progress: { ...state.progress, favorites: [...fav] } };
      persist();
      return fav.has(id);
    },

    markWelcomeSeen() {
      state = { ...state, progress: { ...state.progress, seenWelcome: true } };
      persist();
    },

    stats() { return computeStats(state.progress, now()); },

    exportJson() { return JSON.stringify(state, null, 2); },

    /** Replace the data with a previously exported file. Throws on invalid input. */
    importJson(text) {
      const data = JSON.parse(text);
      if (!data || typeof data !== "object" || !data.progress || !Array.isArray(data.progress.sessions)) throw new Error("Fichier de sauvegarde invalide.");
      state = {
        v: VERSION,
        settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
        progress: { ...emptyProgress(), ...data.progress },
      };
      persist();
    },

    reset() {
      state = { v: VERSION, settings: { ...DEFAULT_SETTINGS }, progress: emptyProgress() };
      persist();
    },
  };
}
