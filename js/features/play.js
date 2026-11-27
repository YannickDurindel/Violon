// "Jouer": pick a song, then play along while the notes scroll toward the now-line.
// This file is the screen (UI + wiring). The rules live in play/session.js and
// play/judge.js, the drawing in play/renderer.js — all independently tested/replaceable.

import { h, icon, pills, toggle, stars, toast, announce, clear, fmtCents } from "../core/ui.js";
import { PlaySession } from "../play/session.js";
import { RollRenderer } from "../play/renderer.js";
import { loadCatalog, loadSong, songFromMidiFile, CATEGORIES } from "../play/library.js";
import { TOLERANCES } from "../play/judge.js";
import { createVirtualPlayer } from "../play/virtual.js";
import { barCount, unplayableNotes, suggestOctaveShift, transposeSong, foldIntoRange } from "../play/song.js";
import { resumeAudio, getAudioContext } from "../core/audio.js";
import { midiToName, freqToMidi, centsFromMidi, suggestFingering } from "../core/music.js";
import { classifyCents } from "../core/detect.js";

const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const fetchJson = p => fetch(p).then(r => { if (!r.ok) throw new Error(p); return r.json(); });
const fetchBytes = p => fetch(p).then(r => { if (!r.ok) throw new Error(p); return r.arrayBuffer(); }).then(b => new Uint8Array(b));
const TRAIL_SECONDS = 4;

export function create(ctx) {
  const { store, mic, synth } = ctx;

  let catalog = [], catalogReady = false, catFilter = "Tout", query = "";
  let entry = null, song = null, opts = null;
  let session = null, raf = 0, offMic = null, vp = null, renderer = null, ro = null;
  let trail = [], startedAt = 0, running = false, previewing = null, lastRecap = null;

  const settings = () => store.settings;
  const tol = () => TOLERANCES[settings().tolerance] ?? TOLERANCES.standard;

  // =============================================================== library UI
  const search = h("input", { type: "search", placeholder: "Rechercher un morceau…", "aria-label": "Rechercher un morceau", autocomplete: "off",
    oninput: () => { query = norm(search.value.trim()); renderLibrary(); } });
  const chipRow = h("div", { class: "chips", role: "group", "aria-label": "Catégories" });
  const songList = h("div", { class: "song-list" });
  const midiInput = h("input", { type: "file", accept: ".mid,.midi,audio/midi", hidden: true, onchange: onImport });
  const libraryCard = h("div", { class: "card" }, h("div", { class: "card-inner" },
    h("p", { class: "eyebrow" }, "Jouer"),
    h("h1", { class: "title" }, "Choisissez un morceau"),
    h("p", { class: "subtitle" }, "Les notes défilent : jouez-les au bon moment et en justesse."),
    search, h("div", { style: { height: "10px" } }), chipRow, songList,
    h("div", { class: "btn-row", style: { marginTop: "16px" } },
      h("button", { class: "btn secondary small", type: "button", onclick: () => midiInput.click() }, icon("upload", 16), "Importer un fichier MIDI"), midiInput),
    h("p", { class: "sources" }, "Astuce : n'importe quel fichier MIDI fonctionne (par exemple depuis ", h("a", { href: "https://www.mutopiaproject.org/", target: "_blank", rel: "noopener" }, "Mutopia Project"), " ou MuseScore). Le fichier reste sur votre appareil.")));

  function renderLibrary() {
    const cats = ["Tout", ...CATEGORIES.filter(c => catalog.some(e => e.category === c))];
    chipRow.replaceChildren(...cats.map(c => h("button", { type: "button", class: "chip-btn" + (c === catFilter ? " active" : ""), "aria-pressed": c === catFilter,
      onclick: () => { catFilter = c; renderLibrary(); } }, c)));
    const items = catalog.filter(e => (catFilter === "Tout" || e.category === catFilter) && (!query || norm(e.title + " " + (e.composer || "")).includes(query)));
    clear(songList);
    if (!catalogReady) { songList.append(h("p", { class: "empty" }, "Chargement…")); return; }
    if (!items.length) { songList.append(h("p", { class: "empty" }, "Aucun morceau trouvé.")); return; }
    const prog = store.progress.songs;
    for (const e of items) {
      const best = prog[e.id];
      songList.append(h("a", { class: "song-card", href: "#jouer/" + e.id },
        h("span", { class: "meta" }, h("b", {}, e.title), h("small", {}, [e.composer, e.category].filter(Boolean).join(" · "))),
        levelDots(e.level),
        best?.stars ? stars(best.stars) : null));
    }
  }

  const levelDots = n => h("span", { class: "level", role: "img", "aria-label": `Niveau ${n} sur 5`, title: `Niveau ${n}/5` },
    [1, 2, 3, 4, 5].map(i => h("i", { class: i <= n ? "on" : "" })));

  async function onImport() {
    const f = midiInput.files[0]; midiInput.value = "";
    if (!f) return;
    try {
      if (f.size > 2_000_000) throw new Error("Fichier trop volumineux (2 Mo maximum).");
      const s = songFromMidiFile(new Uint8Array(await f.arrayBuffer()), f.name);
      entry = { id: s.id, title: s.title, composer: "", category: "Mes fichiers", level: 3, license: "—", source: "Fichier importé" };
      await openSong(entry, s);
      history.replaceState(null, "", "#jouer/" + s.id);
    } catch (e) { toast(e.message || "Ce fichier MIDI n'a pas pu être lu.", { kind: "error" }); }
  }

  // ================================================================= player UI
  const backLink = h("a", { class: "btn ghost small", href: "#jouer" }, icon("back", 16), "Morceaux");
  const titleEl = h("h1", { class: "title", style: { marginBottom: "2px" } });
  const metaEl = h("p", { class: "subtitle", style: { marginBottom: "10px" } });
  const noticeBox = h("div");

  // options
  const modePills = pills({ label: "Mode", value: "tempo", options: [
    { value: "tempo", label: "Tempo", detail: "le morceau avance" }, { value: "wait", label: "Attente", detail: "il vous attend" }],
    onChange: v => { opts.mode = v; prepare(); } });
  const speedVal = h("span", { class: "val" }, "100 %");
  const speed = h("input", { type: "range", min: 30, max: 120, step: 5, value: 100, "aria-label": "Vitesse",
    oninput: () => { opts.speed = Number(speed.value) / 100; speedVal.textContent = speed.value + " %"; prepare(); } });
  const speedPresets = [50, 70, 85, 100].map(v => h("button", { type: "button", class: "chip-btn", onclick: () => { speed.value = v; speed.dispatchEvent(new Event("input")); } }, v + " %"));
  const fromInput = h("input", { type: "number", min: 1, value: 1, "aria-label": "Première mesure", oninput: onSection });
  const toInput = h("input", { type: "number", min: 1, value: 1, "aria-label": "Dernière mesure", oninput: onSection });
  const barsOf = h("span", { class: "small muted" });
  const repeatT = toggle({ label: "Répéter en boucle", hint: "pour travailler un passage", onChange: v => { opts.repeat = v; prepare(); } });
  const metroT = toggle({ label: "Métronome", hint: "tic pendant le morceau (le décompte reste)", checked: settings().metronome, onChange: v => store.updateSettings({ metronome: v }) });
  const namesT = toggle({ label: "Noms des notes", checked: settings().showNames, onChange: v => { store.updateSettings({ showNames: v }); drawIdleOrNothing(); } });
  const fingersT = toggle({ label: "Doigtés", hint: "1ʳᵉ position, indicatif", checked: settings().showFingers, onChange: v => { store.updateSettings({ showFingers: v }); drawIdleOrNothing(); } });
  const demoT = toggle({ label: "Violoniste virtuel", hint: "voir le résultat sans jouer (démo)", onChange: v => { opts.demo = v; prepare(); } });
  const tolPills = pills({ label: "Exigence", value: settings().tolerance, onChange: v => { store.updateSettings({ tolerance: v }); prepare(); },
    options: Object.values(TOLERANCES).map(t => ({ value: t.id, label: t.label, detail: `±${t.pass}¢` })) });

  const options = h("details", { class: "options", open: true, style: { marginBottom: "14px" } },
    h("summary", { class: "small muted", style: { cursor: "pointer", marginBottom: "10px" } }, "Réglages de la séance"),
    h("div", { class: "controls-grid" },
      h("div", {}, h("fieldset", {}, h("legend", {}, "Mode"), modePills.el),
        h("div", { class: "field" }, h("label", {}, "Vitesse", speedVal), speed, h("div", { class: "chips", style: { margin: "4px 0 0" } }, speedPresets))),
      h("div", {}, h("fieldset", {}, h("legend", {}, "Exigence de justesse"), tolPills.el),
        h("div", { class: "field" }, h("label", {}, "Mesures à jouer", barsOf),
          h("div", { class: "field-row" }, fromInput, toInput)))),
    h("div", { style: { marginTop: "10px" } }, repeatT.el, metroT.el, namesT.el, fingersT.el, demoT.el));

  // stage
  const canvas = h("canvas", { role: "img", "aria-label": "Notes à jouer, défilant de droite à gauche vers la ligne de lecture" });
  const overlay = h("div", { class: "stage-overlay" });
  const stage = h("div", { class: "stage-box" }, canvas, overlay);
  const barEl = h("div", { class: "small muted" }), targetEl = h("div", { class: "now", "aria-live": "off" }, "–"), liveEl = h("div", { class: "small", style: { fontVariantNumeric: "tabular-nums" } }, " ");
  const hud = h("div", { class: "hud" }, h("div", { class: "left" }, barEl), targetEl, h("div", { class: "right" }, liveEl));
  const progressBar = h("i"); const progress = h("div", { class: "progress" }, progressBar);
  const micBar = h("i"); const micMeter = h("span", { class: "mic-meter", hidden: true }, icon("mic", 14), h("span", { class: "bar" }, micBar));
  const startBtn = h("button", { class: "btn big", type: "button", onclick: () => (running ? togglePause() : start()) }, icon("play", 20), "Démarrer");
  const stopBtn = h("button", { class: "btn secondary", type: "button", hidden: true, onclick: () => stop(true) }, icon("stop", 18), "Arrêter");
  const skipBtn = h("button", { class: "btn secondary", type: "button", hidden: true, onclick: () => session?.skip(performance.now() / 1000) }, icon("skip", 18), "Passer la note");
  const listenBtn = h("button", { class: "btn secondary", type: "button", onclick: togglePreview }, icon("speaker", 18), "Écouter");
  const statusEl = h("div", { class: "status", role: "status" }, " ");
  const legend = h("div", { class: "legend", "aria-hidden": "true" },
    ...[["#d4915a", "Sol"], ["#6aa5c8", "Ré"], ["#a98fd0", "La"], ["#d4799a", "Mi"]].map(([c, n]) => h("span", {}, h("i", { style: { background: c } }), n)),
    h("span", {}, h("i", { style: { background: "#6fae7f" } }), "juste"), h("span", {}, h("i", { style: { background: "#c98a3f" } }), "approximatif"), h("span", {}, h("i", { style: { background: "#c15c53" } }), "manqué"));
  const recapBox = h("div", { hidden: true });

  const playerCard = h("div", { class: "card", hidden: true }, h("div", { class: "card-inner" },
    h("div", { style: { marginBottom: "8px" } }, backLink),
    titleEl, metaEl, noticeBox, options, hud, stage, progress,
    h("div", { class: "btn-row" }, startBtn, stopBtn, skipBtn, listenBtn),
    h("div", { class: "center", style: { marginTop: "10px" } }, micMeter),
    statusEl, legend, recapBox));

  const root = h("div", {}, libraryCard, playerCard);

  // ============================================================== song handling
  async function selectById(id, demo) {
    if (!catalogReady) await loadLibrary();
    const e = catalog.find(x => x.id === id);
    if (!e) { toast("Morceau introuvable.", { kind: "error" }); ctx.navigate("jouer"); return; }
    try { await openSong(e, null, demo); } catch (err) { console.error(err); toast("Impossible de charger ce morceau.", { kind: "error" }); ctx.navigate("jouer"); }
  }

  async function openSong(e, preloaded, demo = false) {
    haltAll();
    entry = e;
    song = preloaded ?? await loadSong(e, { fetchBytes });
    const bars = barCount(song);
    opts = { mode: "tempo", speed: song.level >= 4 ? 0.7 : 1, repeat: false, from: 1, to: bars, demo };
    modePills.set("tempo"); speed.value = Math.round(opts.speed * 100); speedVal.textContent = speed.value + " %";
    repeatT.set(false); demoT.set(demo);
    fromInput.max = toInput.max = bars; fromInput.value = 1; toInput.value = bars; barsOf.textContent = `sur ${bars}`;
    titleEl.textContent = song.title;
    metaEl.replaceChildren(...[song.composer, song.category, song.license && song.license !== "—" ? song.license : null].filter(Boolean).flatMap((t, i) => [i ? " · " : "", t]),
      " ", levelDots(entry.level ?? 3));
    renderNotices();
    libraryCard.hidden = true; playerCard.hidden = false;
    recapBox.hidden = true; lastRecap = null;
    setIdleUI();
    requestAnimationFrame(() => { renderer ??= new RollRenderer(canvas); renderer.resize(); renderer.yMin = renderer.yMax = null; prepare(); });
    window.scrollTo(0, 0);
  }

  function renderNotices() {
    clear(noticeBox);
    const bad = unplayableNotes(song);
    if (bad) {
      const shift = suggestOctaveShift(song);
      noticeBox.append(h("div", { class: "notice" }, icon("info"), h("div", {},
        `${bad} note${bad > 1 ? "s" : ""} sous la corde de Sol : impossible${bad > 1 ? "s" : ""} à jouer sur un violon. `,
        shift ? h("button", { class: "btn small secondary", type: "button", style: { marginTop: "6px" }, onclick: () => { song = transposeSong(song, shift); renderNotices(); prepare(); } }, `Transposer d'${shift / 12} octave`) : null)));
    }
    const folded = song.folded;
    if (folded) noticeBox.append(h("div", { class: "notice" }, icon("info"), `${folded} note${folded > 1 ? "s ont été ramenées" : " a été ramenée"} dans l'étendue du violon.`));
  }

  function onSection() {
    const bars = barCount(song);
    let a = Math.round(Number(fromInput.value)) || 1, b = Math.round(Number(toInput.value)) || bars;
    a = Math.min(Math.max(1, a), bars); b = Math.min(Math.max(a, b), bars);
    opts.from = a; opts.to = b;
    prepare();
  }

  /** (Re)build an idle session from the current options and draw the first screen. */
  function prepare() {
    if (!song || running) return;
    const bars = barCount(song);
    const full = opts.from === 1 && opts.to === bars;
    session = new PlaySession({
      song, mode: opts.mode, speed: opts.speed, tolerance: tol(), a4: settings().a4,
      latency: opts.demo ? 0 : settings().latencyMs / 1000,
      section: full && !opts.repeat ? null : { fromBar: opts.from - 1, toBar: opts.to - 1, repeat: opts.repeat },
    });
    trail = [];
    skipBtn.hidden = true;
    drawIdle();
  }

  function drawIdle() {
    if (!renderer || !session || running) return;
    const from = session.loop ? session.loop.fromBeat : 0;
    renderer.draw(snapshot(from - 0.3, performance.now() / 1000));
    setOverlay(h("div", { class: "msg" }, previewing ? "Lecture du morceau…" : "Appuyez sur « Démarrer » : un décompte d'une mesure précède le morceau."));
    updateHud(from);
  }
  const drawIdleOrNothing = () => { if (!running) drawIdle(); };

  function snapshot(pos, now) {
    return {
      song, items: session.items, pos, spb: session.spb, now, trail, mode: opts.mode,
      waiting: session.state === "waiting", activeIndex: session.range[session.cursor]?.index ?? -1,
      showNames: settings().showNames, showFingers: settings().showFingers, section: session.loop,
    };
  }

  const setOverlay = node => { clear(overlay); if (node) overlay.append(node); };

  // ================================================================ running
  async function start() {
    if (running || !song) return;
    stopPreview();
    startBtn.disabled = true;
    await resumeAudio().catch(() => {});
    if (!opts.demo) {
      statusEl.textContent = "Activation du micro…";
      const ok = await mic.acquire("play");
      if (!ok) {
        startBtn.disabled = false;
        statusEl.textContent = mic.error; statusEl.classList.add("error");
        setOverlay(h("div", { class: "msg" }, mic.error, h("div", { style: { marginTop: "8px", pointerEvents: "auto" } },
          h("button", { class: "btn small secondary", type: "button", onclick: () => { demoT.set(true); opts.demo = true; statusEl.classList.remove("error"); prepare(); } }, "Essayer en mode démo"))));
        return;
      }
    }
    statusEl.classList.remove("error");
    startBtn.disabled = false;
    recapBox.hidden = true;
    prepare();            // fresh session
    running = true;
    session.onEvent = onEvent;
    vp = opts.demo ? createVirtualPlayer(song, { seed: Date.now() % 100000, centsSigma: 9, timingSigma: 0.04, missRate: 0.05, wrongRate: 0.03, vibrato: 12 }) : null;
    const now = performance.now() / 1000;
    startedAt = now;
    session.start(now);
    if (!opts.demo) offMic = mic.subscribe(f => handleFrame(f));
    setRunningUI(true);
    micMeter.hidden = opts.demo;
    options.open = false;
    announce("C'est parti.");
    raf = requestAnimationFrame(frame);
  }

  function handleFrame(f) {
    if (!running || !session) return;
    session.pushFrame({ t: f.t, freq: f.freq, voiced: f.voiced });
    const tc = f.t - session.latency;
    const beat = session.beatAt(tc);
    let midi = null, cls = "textStrong";
    if (f.freq != null) {
      midi = freqToMidi(f.freq, settings().a4);
      const target = currentTarget(beat);
      if (target) cls = classifyCents(centsFromMidi(f.freq, target.note.midi, settings().a4), tol().pass, tol().near);
    }
    trail.push({ t: f.t, b: beat, midi, cls });
    const cutoff = f.t - TRAIL_SECONDS;
    while (trail.length && trail[0].t < cutoff) trail.shift();
  }

  function currentTarget(beat) {
    if (opts.mode === "wait") return session.range[session.cursor] ?? null;
    return session.range.find(it => beat >= it.note.start - 0.15 && beat < it.note.start + it.note.dur) ?? null;
  }

  function frame() {
    if (!running) return;
    const now = performance.now() / 1000;
    if (opts.demo && session.state !== "paused") {
      const f = vp.frameAt(session.beatAt(now), session.spb);
      handleFrame({ t: now, freq: f.freq, voiced: f.voiced });
    }
    session.tick(now);
    if (!running) return;     // a 'finish' event may have ended the run
    const pos = session.position(now);
    renderer.draw(snapshot(pos, now));
    updateHud(pos);
    if (!opts.demo) micBar.style.width = Math.min(100, mic.level * 700) + "%";
    raf = requestAnimationFrame(frame);
  }

  function updateHud(pos) {
    const bpb = song.beatsPerBar;
    const end = session.endBeat, startBeat = session.loop ? session.loop.fromBeat : 0;
    const bar = Math.min(barCount(song), Math.max(1, Math.floor(Math.max(pos, 0) / bpb) + 1));
    barEl.textContent = `Mesure ${bar} / ${barCount(song)}`;
    progressBar.style.width = Math.max(0, Math.min(100, ((pos - startBeat) / Math.max(1, end - startBeat)) * 100)) + "%";

    if (running && session.state === "countin") {
      const n = Math.ceil(-pos + 1e-6);
      setOverlay(h("div", { class: "big" }, String(Math.max(1, Math.min(n, Math.ceil(session.countIn))))));
    } else if (running && session.state === "waiting") {
      setOverlay(null);
    } else if (running) setOverlay(null);

    const t = running ? currentTarget(pos) ?? session.range.find(it => it.note.start > pos) : session.range[0];
    if (t) {
      const nm = midiToName(t.note.midi), fing = suggestFingering(t.note.midi);
      targetEl.replaceChildren(nm.short, h("small", {}, fing ? `corde de ${fing.string} · ${fing.finger === 0 ? "à vide" : "doigt " + fing.finger}` : nm.display));
    } else targetEl.textContent = "–";

    const f = session.liveFreq, tg = running ? currentTarget(pos) : null;
    if (running && f != null && tg) {
      const c = centsFromMidi(f, tg.note.midi, settings().a4);
      const cls = classifyCents(c, tol().pass, tol().near);
      liveEl.replaceChildren(h("span", { class: "cents " + cls }, fmtCents(c)), " ", h("span", { class: "muted" }, Math.abs(c) <= tol().pass ? "juste" : c > 0 ? "trop haut" : "trop bas"));
    } else liveEl.textContent = " ";
  }

  function onEvent(ev) {
    switch (ev.type) {
      case "beat": {
        if (!ev.countIn && !settings().metronome) break;
        const c = getAudioContext();
        const at = c.currentTime + (ev.at - performance.now() / 1000) + synth.outputLatency;
        synth.click({ at: Math.max(c.currentTime, at), accent: ev.accent });
        break;
      }
      case "go": statusEl.textContent = opts.mode === "wait" ? "À vous !" : "Jouez !"; break;
      case "wait": statusEl.textContent = "Jouez la note pour continuer."; break;
      case "lap": toast(`Tour ${ev.lap} : ${ev.summary.accuracy} %`, { ms: 2500 }); break;
      case "finish": finishRun(ev.summary); break;
      default: break;
    }
  }

  function togglePause() {
    if (!running) return;
    const now = performance.now() / 1000;
    if (session.state === "paused") { session.resume(now); setRunningUI(true); statusEl.textContent = "Reprise."; }
    else { session.pause(now); setRunningUI(true); statusEl.textContent = "En pause."; }
  }

  function haltAll() {
    cancelAnimationFrame(raf);
    offMic?.(); offMic = null;
    if (running) mic.release("play");
    running = false;
    stopPreview();
    synth.stopAll();
  }

  /** User pressed "Arrêter" (or left the screen). */
  function stop(showRecap) {
    if (!running) return;
    const now = performance.now() / 1000;
    const r = session.stop(now);
    endRun(r, showRecap && r.total >= 3, now);
  }

  function finishRun(summary) { endRun({ ...summary, laps: session.laps.length || 1, mode: opts.mode }, true, performance.now() / 1000); }

  function endRun(result, showRecap, now) {
    cancelAnimationFrame(raf);
    offMic?.(); offMic = null;
    if (!opts.demo) mic.release("play");
    running = false;
    renderer.draw(snapshot(session.position(now), now));
    setRunningUI(false); setOverlay(null); micMeter.hidden = true;
    options.open = true;
    let newBest = false;
    if (result.total >= 3 && !opts.demo) {
      ({ newBest } = store.recordSession({
        kind: "play", songId: song.id, mode: opts.mode, speed: opts.speed, loop: opts.repeat,
        durationSec: now - startedAt, accuracy: result.accuracy, stars: result.stars, notes: result.total,
      }));
    }
    if (showRecap) renderRecap(result, newBest);
    else statusEl.textContent = "Séance arrêtée.";
  }

  // ================================================================= recap
  function renderRecap(r, newBest) {
    const words = r.stars === 3 ? "Superbe !" : r.stars === 2 ? "Très bien !" : r.stars === 1 ? "Bien joué, continuez !" : "Pas de souci, on recommence ?";
    const weak = r.weakBars.slice(0, 5);
    const timing = r.mode === "tempo" && Math.abs(r.avgTimingMs) > 40
      ? `Vous jouez en moyenne ${Math.abs(Math.round(r.avgTimingMs))} ms ${r.avgTimingMs < 0 ? "en avance" : "en retard"}.`
      : (r.mode === "tempo" ? "Votre rythme est régulier." : null);
    const latHint = r.mode === "tempo" && !opts.demo && r.avgTimingMs > 110
      ? " Si vous étiez bien en rythme, augmentez le « décalage du micro » dans les réglages." : "";
    const notes = session.notesReport();

    recapBox.replaceChildren(h("div", { class: "results" },
      h("div", { class: "recap-stars" }, stars(r.stars)),
      h("div", { class: "score-line" }, `${r.accuracy} %`, opts.demo ? h("small", { class: "muted" }, "  (démo)") : null),
      h("div", { class: "score-sub" }, words, newBest ? "  🏆 Nouveau record !" : ""),
      h("div", { class: "stat-row", style: { margin: "16px 0" } },
        recapStat(r.perfect, "parfaites"), recapStat(r.good, "justes"), recapStat(r.off, "approx."), recapStat(r.miss, "manquées")),
      h("p", { class: "small muted center" }, `Écart moyen de justesse : ${r.avgAbsCents.toFixed(0)}¢. `, timing ?? "", latHint),
      weak.length ? h("p", { class: "small center", style: { marginTop: "8px" } }, `Mesures à retravailler : ${weak.map(b => b + 1).join(", ")}.`) : null,
      h("div", { class: "btn-row", style: { marginTop: "14px" } },
        h("button", { class: "btn", type: "button", onclick: () => { recapBox.hidden = true; start(); } }, icon("play", 18), "Rejouer"),
        weak.length ? h("button", { class: "btn secondary", type: "button", onclick: () => workOnBar(r.weakBars[0]) }, icon("loop", 18), `Travailler la mesure ${r.weakBars[0] + 1}`) : null,
        h("a", { class: "btn ghost", href: "#jouer" }, "Autre morceau")),
      h("details", { style: { marginTop: "14px" } }, h("summary", { class: "small muted", style: { cursor: "pointer" } }, "Détail note par note"),
        h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, ["#", "Note", "Résultat", "Écart", r.mode === "tempo" ? "Rythme" : null].filter(Boolean).map(t => h("th", {}, t)))),
          h("tbody", {}, notes.map((n, i) => {
            const v = n.verdict; const res = v?.result ?? "—";
            const cls = res === "perfect" || res === "good" ? "pass" : res === "off" ? "near" : "fail";
            const label = { perfect: "parfaite", good: "juste", off: "approx.", miss: v?.playedMidi != null ? `joué ${midiToName(v.playedMidi).display}` : "manquée" }[res] ?? "—";
            return h("tr", {}, h("td", {}, String(i + 1)), h("td", {}, midiToName(n.midi).display),
              h("td", {}, h("span", { class: "chip " + cls }, label)),
              h("td", {}, v?.cents != null ? fmtCents(v.cents) : "–"),
              r.mode === "tempo" ? h("td", {}, v?.timing != null ? `${v.timing > 0 ? "+" : ""}${Math.round(v.timing * 1000)} ms` : "–") : null);
          })))))));
    recapBox.hidden = false;
    statusEl.textContent = "Séance terminée.";
    announce(`Séance terminée : ${r.accuracy} pour cent, ${r.stars} étoile${r.stars > 1 ? "s" : ""}.`);
    recapBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  const recapStat = (v, l) => h("div", { class: "stat" }, h("b", {}, String(v)), h("span", {}, l));

  function workOnBar(bar) {
    const bars = barCount(song);
    opts.from = Math.max(1, bar + 1); opts.to = Math.min(bars, bar + 1); opts.repeat = true; opts.speed = Math.min(opts.speed, 0.8);
    fromInput.value = opts.from; toInput.value = opts.to; repeatT.set(true);
    speed.value = Math.round(opts.speed * 100); speedVal.textContent = speed.value + " %";
    recapBox.hidden = true;
    prepare();
    start();
  }

  // ============================================================ UI state helpers
  function setIdleUI() { setRunningUI(false); statusEl.textContent = " "; micMeter.hidden = true; }

  function setRunningUI(on) {
    const paused = on && session?.state === "paused";
    startBtn.replaceChildren(icon(on && !paused ? "pause" : "play", 20), on ? (paused ? "Reprendre" : "Pause") : "Démarrer");
    startBtn.classList.remove("stop");
    stopBtn.hidden = !on; skipBtn.hidden = !(on && opts.mode === "wait");
    listenBtn.disabled = on;
    [modePills, tolPills].forEach(p => p.setDisabled(on));
    [speed, fromInput, toInput].forEach(el => (el.disabled = on));
    [repeatT, demoT].forEach(t => t.setDisabled(on));
  }

  // ================================================================ preview
  function togglePreview() { previewing ? stopPreview() : startPreview(); }

  function startPreview() {
    if (!song || running) return;
    resumeAudio();
    const fromBeat = session.loop ? session.loop.fromBeat : 0, toBeat = session.endBeat;
    const t0 = performance.now() / 1000 + 0.12;
    previewing = { handle: synth.playSong(song, { speed: opts.speed, fromBeat, toBeat, a4: settings().a4, onEnd: stopPreview }), t0, fromBeat, toBeat };
    listenBtn.replaceChildren(icon("stop", 18), "Arrêter l'écoute");
    startBtn.disabled = true;
    const loop = () => {
      if (!previewing) return;
      const now = performance.now() / 1000;
      const pos = previewing.fromBeat + Math.max(0, now - previewing.t0) / session.spb;
      renderer.draw(snapshot(pos, now)); updateHud(pos);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }

  function stopPreview() {
    if (!previewing) return;
    previewing.handle.stop(); previewing = null;
    cancelAnimationFrame(raf);
    listenBtn.replaceChildren(icon("speaker", 18), "Écouter");
    startBtn.disabled = false;
    drawIdle();
  }

  // ================================================================ lifecycle
  async function loadLibrary() {
    try { catalog = await loadCatalog({ fetchJson }); catalogReady = true; }
    catch { catalog = []; songList.replaceChildren(h("p", { class: "empty" }, "Impossible de charger les morceaux. Vérifiez votre connexion.")); return; }
    renderLibrary();
  }

  function onKey(e) {
    if (!running) return;
    const tag = e.target?.tagName;
    if (e.key === "Escape") { e.preventDefault(); stop(true); }
    else if (e.key === " " && !["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A"].includes(tag)) { e.preventDefault(); togglePause(); }
  }

  return {
    wide: true,
    mount(el, route) {
      if (!el.firstChild) {
        el.append(root);
        ro = new ResizeObserver(() => { if (renderer && !playerCard.hidden) { renderer.resize(); if (!running) drawIdle(); } });
        ro.observe(stage);
        document.addEventListener("keydown", onKey);
        document.addEventListener("visibilitychange", () => { if (document.hidden && running && session.state !== "paused") togglePause(); });
        renderLibrary(); loadLibrary();
      }
      const id = route?.arg;
      if (id) {
        const demo = route.query?.has("demo");
        if (entry?.id === id && song && !demo) { libraryCard.hidden = true; playerCard.hidden = false; prepare(); }
        else selectById(id, demo);
      } else { haltAll(); libraryCard.hidden = false; playerCard.hidden = true; renderLibrary(); }
    },
    unmount() { if (running) stop(false); haltAll(); },
  };
}
