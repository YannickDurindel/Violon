// Persistence: user settings + practice progress, in localStorage.
// Versioned and defensive: private mode, a full quota, corrupted or hostile JSON must never
// break the app — everything read from storage or from an imported file goes through
// `migrate()` / `sanitize*()`, which clamp every field. Stats are pure functions of the
// stored data so they are unit-tested (tests/store.test.js).

const KEY = "violon.data";
export const VERSION = 2;
export const MAX_SESSIONS = 500;
export const MAX_IMPORT_BYTES = 2_000_000;
const MAX_FAVORITES = 1000;
const MAX_SONGS = 1000;
const MAX_ID = 120;

export const TOLERANCE_IDS = ["debutant", "standard", "exigeant"];
export const PERSIST_MESSAGE = "Sauvegarde impossible sur cet appareil (navigation privée ou espace plein) : votre progression sera perdue à la fermeture.";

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

const emptyProgress = () => ({ sessions: [], songs: {}, favorites: [], seenWelcome: false, totals: { seconds: 0, sessions: 0 } });

// ---- validation -------------------------------------------------------------

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v, fallback, lo, hi) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const bool = (v, fallback) => (typeof v === "boolean" ? v : fallback);
const id = v => (typeof v === "string" && v.length > 0 && v.length <= MAX_ID && v !== "__proto__" ? v : null);

export function sanitizeSettings(raw) {
  const r = isObj(raw) ? raw : {};
  const d = DEFAULT_SETTINGS;
  return {
    a4: Math.round(num(r.a4, d.a4, 415, 466)),
    tolerance: TOLERANCE_IDS.includes(r.tolerance) ? r.tolerance : d.tolerance,
    gate: num(r.gate, d.gate, 0.001, 0.2),
    latencyMs: Math.round(num(r.latencyMs, d.latencyMs, 0, 500)),
    metronome: bool(r.metronome, d.metronome),
    showNames: bool(r.showNames, d.showNames),
    showFingers: bool(r.showFingers, d.showFingers),
  };
}

function sanitizeSession(r) {
  if (!isObj(r)) return null;
  const ts = num(r.ts, NaN, 0, 8.64e15);
  if (!Number.isFinite(ts)) return null;
  return {
    ts,
    kind: typeof r.kind === "string" ? r.kind.slice(0, 24) : "play",
    songId: id(r.songId),
    mode: typeof r.mode === "string" ? r.mode.slice(0, 16) : null,
    durationSec: Math.round(num(r.durationSec, 0, 0, 86400)),
    accuracy: r.accuracy == null ? null : num(r.accuracy, null, 0, 100),
    stars: r.stars == null ? null : Math.round(num(r.stars, null, 0, 3)),
    notes: r.notes == null ? null : Math.round(num(r.notes, null, 0, 100000)),
  };
}

function sanitizeSongs(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  let n = 0;
  for (const [k, r] of Object.entries(raw)) {
    if (!id(k) || !isObj(r) || n >= MAX_SONGS) continue;
    out[k] = {
      accuracy: num(r.accuracy, 0, 0, 100),
      stars: Math.round(num(r.stars, 0, 0, 3)),
      speed: num(r.speed, 1, 0.25, 2),
      ts: num(r.ts, 0, 0, 8.64e15),
      plays: Math.round(num(r.plays, 0, 0, 1e6)),
    };
    n++;
  }
  return out;
}

export function sanitizeProgress(raw) {
  const r = isObj(raw) ? raw : {};
  const all = (Array.isArray(r.sessions) ? r.sessions : []).map(sanitizeSession).filter(Boolean);
  const sessions = all.slice(-MAX_SESSIONS);
  const favorites = [...new Set((Array.isArray(r.favorites) ? r.favorites : []).map(id).filter(Boolean))].slice(0, MAX_FAVORITES);
  // Running totals survive the 500-session cap; never smaller than what the kept sessions add up to.
  const t = isObj(r.totals) ? r.totals : {};
  const sumSec = sessions.reduce((s, x) => s + x.durationSec, 0);
  const totals = {
    seconds: Math.round(Math.max(sumSec, num(t.seconds, 0, 0, 1e10))),
    sessions: Math.round(Math.max(sessions.length, num(t.sessions, 0, 0, 1e9))),
  };
  return { sessions, songs: sanitizeSongs(r.songs), favorites, seenWelcome: bool(r.seenWelcome, false), totals };
}

/** Bring any stored/imported shape up to the current schema. Throws on a hopeless file. */
export function migrate(data) {
  if (!isObj(data)) throw new Error("Fichier de sauvegarde invalide.");
  const v = Number.isFinite(data.v) ? data.v : 1;
  if (v > VERSION) throw new Error("Cette sauvegarde vient d'une version plus récente de l'application.");
  // v1 -> v2: running totals were introduced; sanitizeProgress derives them from the sessions.
  return { v: VERSION, settings: sanitizeSettings(data.settings), progress: sanitizeProgress(data.progress) };
}

function load(storage) {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (isObj(data) && data.v > VERSION) {
      // Written by a newer build: keep a copy so an older build never destroys it.
      try { storage.setItem(KEY + ".newer", raw); } catch { /* best effort */ }
    }
    return migrate(data);
  } catch { return null; }
}

// ---- stats -------------------------------------------------------------------

const pad = n => String(n).padStart(2, "0");
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Calendar date `back` days before `ms`, at noon (immune to DST: we step by date, not by 24 h). */
const dayBack = (ms, back) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12); };

/** Pure: derive the numbers shown on the progress screen. */
export function computeStats(progress, nowMs = Date.now()) {
  const sessions = progress.sessions || [];
  const byDay = new Map();
  let sumSec = 0;
  for (const s of sessions) {
    sumSec += s.durationSec || 0;
    const k = dayKey(new Date(s.ts));
    byDay.set(k, (byDay.get(k) || 0) + (s.durationSec || 0));
  }
  const totalSec = Math.max(sumSec, progress.totals?.seconds || 0);
  const sessionCount = Math.max(sessions.length, progress.totals?.sessions || 0);

  // streak: consecutive practice days ending today (or yesterday: today may not have happened yet)
  let streak = 0, back = byDay.has(dayKey(new Date(nowMs))) ? 0 : 1;
  while (byDay.has(dayKey(dayBack(nowMs, back)))) { streak++; back++; }

  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = dayBack(nowMs, i);
    week.push({ day: dayKey(d), weekday: d.getDay(), minutes: Math.round((byDay.get(dayKey(d)) || 0) / 60) });
  }
  const best = Object.entries(progress.songs || {})
    .map(([sid, r]) => ({ id: sid, ...r }))
    .sort((a, b) => b.ts - a.ts);
  return {
    totalMinutes: Math.round(totalSec / 60),
    totalSeconds: totalSec,
    sessionCount,
    streak,
    practicedToday: byDay.has(dayKey(new Date(nowMs))),
    week,
    weekMinutes: week.reduce((s, d) => s + d.minutes, 0),
    songs: best,
    stars: best.reduce((s, r) => s + (r.stars || 0), 0),
    recent: sessions.slice(-20).reverse(),
  };
}

// ---- store -------------------------------------------------------------------

export function createStore({ storage = safeLocalStorage(), now = () => Date.now(), target = globalThis } = {}) {
  let state = load(storage) ?? { v: VERSION, settings: { ...DEFAULT_SETTINGS }, progress: emptyProgress() };
  const listeners = new Set();
  let persistFailed = false, persistAnnounced = false;

  const notify = () => listeners.forEach(fn => { try { fn(state); } catch (e) { console.error(e); } });
  function persist() {
    try { storage.setItem(KEY, JSON.stringify(state)); persistFailed = false; }
    catch { persistFailed = true; }
    notify();
  }

  /** Another tab wrote to storage: adopt its data so both tabs stay consistent. */
  function syncFromStorage() {
    const fresh = load(storage);
    if (!fresh) return false;
    state = fresh;
    notify();
    return true;
  }
  target?.addEventListener?.("storage", e => { if (e.key === KEY || e.key === null) syncFromStorage(); });

  return {
    get settings() { return state.settings; },
    get progress() { return state.progress; },
    get persistFailed() { return persistFailed; },
    /** True exactly once after saving first fails, so the UI can warn without nagging. */
    consumePersistWarning() { if (persistFailed && !persistAnnounced) { persistAnnounced = true; return true; } return false; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    syncFromStorage,

    updateSettings(patch) {
      state = { ...state, settings: sanitizeSettings({ ...state.settings, ...patch }) };
      persist();
    },

    /** Log a practice session. Returns whether it set a new personal best (for songs). */
    recordSession(entry) {
      const ts = now();
      const session = sanitizeSession({
        ts, kind: entry.kind, songId: entry.songId ?? null, mode: entry.mode ?? null,
        durationSec: entry.durationSec || 0,
        accuracy: entry.accuracy ?? null, stars: entry.stars ?? null, notes: entry.notes ?? null,
      });
      if (!session || (session.durationSec < 5 && session.accuracy == null)) return { newBest: false }; // ignore accidental taps
      const p = state.progress;
      const sessions = [...p.sessions, session].slice(-MAX_SESSIONS);
      const totals = { seconds: p.totals.seconds + session.durationSec, sessions: p.totals.sessions + 1 };
      const songs = { ...p.songs };
      let newBest = false;
      const sid = id(entry.songId);
      if (entry.kind === "play" && sid && session.accuracy != null && entry.mode === "tempo" && !entry.loop) {
        const prev = songs[sid];
        const rec = { accuracy: session.accuracy, stars: session.stars ?? 0, speed: num(entry.speed, 1, 0.25, 2), ts, plays: (prev?.plays || 0) + 1 };
        if (!prev || session.accuracy > prev.accuracy) { songs[sid] = rec; newBest = !!prev; }
        else songs[sid] = { ...prev, plays: rec.plays };
      } else if (entry.kind === "play" && sid) {
        const prev = songs[sid];
        songs[sid] = prev ? { ...prev, plays: (prev.plays || 0) + 1 } : { accuracy: 0, stars: 0, speed: 1, ts, plays: 1 };
      }
      state = { ...state, progress: { ...p, sessions, songs, totals } };
      persist();
      return { newBest };
    },

    isFavorite(fid) { return state.progress.favorites.includes(fid); },
    toggleFavorite(fid) {
      if (!id(fid)) return false;
      const fav = new Set(state.progress.favorites);
      if (!fav.has(fid) && fav.size >= MAX_FAVORITES) return false;
      fav.has(fid) ? fav.delete(fid) : fav.add(fid);
      state = { ...state, progress: { ...state.progress, favorites: [...fav].slice(0, MAX_FAVORITES) } };
      persist();
      return fav.has(fid);
    },

    markWelcomeSeen() {
      state = { ...state, progress: { ...state.progress, seenWelcome: true } };
      persist();
    },

    stats() { return computeStats(state.progress, now()); },

    exportJson() { return JSON.stringify(state, null, 2); },

    /** Replace the data with a previously exported file. Throws (French message) on invalid input. */
    importJson(text) {
      if (typeof text !== "string" || text.length > MAX_IMPORT_BYTES) throw new Error("Fichier de sauvegarde trop volumineux ou invalide.");
      let data;
      try { data = JSON.parse(text); } catch { throw new Error("Fichier de sauvegarde invalide."); }
      if (!isObj(data) || !isObj(data.progress)) throw new Error("Fichier de sauvegarde invalide.");
      state = migrate(data);
      persist();
    },

    reset() {
      state = { v: VERSION, settings: { ...DEFAULT_SETTINGS }, progress: emptyProgress() };
      persist();
    },
  };
}
