import test from "node:test";
import assert from "node:assert/strict";
import { describeMicError, Mic } from "../js/core/audio.js";

test("mic errors are explained in French, with a next step", () => {
  assert.match(describeMicError({ name: "NotAllowedError" }), /refusé/);
  assert.match(describeMicError({ name: "NotFoundError" }), /Aucun micro/);
  assert.match(describeMicError({ name: "NotReadableError" }), /autre application/);
  assert.match(describeMicError({ name: "unsupported" }), /HTTPS/);
  assert.match(describeMicError(new Error("boom")), /boom/);
});

// ---------- Mic lifecycle, with a fake navigator.mediaDevices / AudioContext ----------

function makeEnv() {
  const streams = [], pending = [];
  const rafs = new Map(); let rafId = 0;
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const ctx = Object.assign(new EventTarget(), {
    state: "running", sampleRate: 48000, resumed: 0,
    async resume() { this.resumed++; if (this.refuse) throw new Error("no"); this.state = "running"; },
    createMediaStreamSource() { return { connect() {}, disconnect() { this.gone = true; } }; },
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData(b) { b.fill(0); } }; },
  });
  function makeStream() {
    const track = Object.assign(new EventTarget(), { readyState: "live", stop() { this.readyState = "ended"; } });
    return { track, getTracks: () => [track], getAudioTracks: () => [track] };
  }
  const mediaDevices = Object.assign(new EventTarget(), {
    calls: [],
    getUserMedia(c) {
      this.calls.push(c);
      return new Promise((res, rej) => {
        const done = { res: () => { const s = makeStream(); streams.push(s); res(s); return s; }, rej };
        if (env.autoResolve) done.res(); else pending.push(done);
      });
    },
    async enumerateDevices() { return [{ kind: "audioinput", deviceId: "a", label: "" }, { kind: "videoinput", deviceId: "v" }, { kind: "audioinput", deviceId: "b", label: "USB" }]; },
  });
  const env = {
    autoResolve: true, streams, pending, doc, ctx, mediaDevices, rafs,
    getContext: () => ctx,
    raf: fn => { rafs.set(++rafId, fn); return rafId; },
    caf: id => rafs.delete(id),
    now: () => 0,
    step() { const [id, fn] = [...rafs][0] ?? []; if (fn) { rafs.delete(id); fn(); } return !!fn; },
  };
  return env;
}
const mk = env => new Mic(() => ({ gate: 0.01 }), env);
const open = env => env.streams.filter(s => s.track.readyState === "live").length;
const tick = () => new Promise(r => setTimeout(r, 5));

test("mic: acquire → live, release → every track stopped and no rAF left", async () => {
  const env = makeEnv(), mic = mk(env);
  assert.equal(await mic.acquire("tuner"), true);
  assert.equal(mic.status, "live"); assert.equal(open(env), 1);
  assert.equal(env.rafs.size, 1);
  mic.release("tuner");
  assert.equal(mic.status, "idle"); assert.equal(open(env), 0);
  assert.equal(env.rafs.size, 0);
});

test("mic: reference-counted between owners", async () => {
  const env = makeEnv(), mic = mk(env);
  await mic.acquire("a"); await mic.acquire("b");
  assert.equal(env.streams.length, 1);
  mic.release("a"); assert.equal(mic.status, "live");
  mic.release("b"); assert.equal(open(env), 0);
});

test("mic: release during 'starting' stops the stream when it arrives (no ownerless live mic)", async () => {
  const env = makeEnv(); env.autoResolve = false;
  const mic = mk(env);
  const p = mic.acquire("tuner");
  await Promise.resolve();
  mic.release("tuner");
  const s = env.pending[0].res();
  assert.equal(await p, false);
  assert.equal(s.track.readyState, "ended");
  assert.equal(mic.status, "idle"); assert.equal(env.rafs.size, 0);
});

test("mic: two concurrent acquires that fail leave no owner; a later acquire/release closes it", async () => {
  const env = makeEnv(); env.autoResolve = false;
  const mic = mk(env);
  const p1 = mic.acquire("a"), p2 = mic.acquire("b");
  await Promise.resolve();
  env.pending[0].rej(Object.assign(new Error("x"), { name: "NotAllowedError" }));
  assert.deepEqual(await Promise.all([p1, p2]), [false, false]);
  assert.equal(mic.owners.size, 0);
  assert.equal(mic.status, "error"); assert.match(mic.error, /refusé/);
  env.autoResolve = true;
  assert.equal(await mic.acquire("c"), true);
  mic.release("c");
  assert.equal(open(env), 0); assert.equal(mic.status, "idle");
});

test("mic: if the graph setup throws after getUserMedia, the stream is still stopped", async () => {
  const env = makeEnv(); env.ctx.createMediaStreamSource = () => { throw new Error("boom"); };
  const mic = mk(env);
  assert.equal(await mic.acquire("t"), false);
  assert.equal(open(env), 0); assert.equal(mic.status, "error"); assert.equal(mic.owners.size, 0);
});

test("mic: unsupported browser and permission denied give French messages", async () => {
  const env = makeEnv(); env.mediaDevices = {};
  const mic = mk(env);
  assert.equal(await mic.acquire("t"), false);
  assert.match(mic.error, /HTTPS/);
  const env2 = makeEnv(); env2.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error(), { name: "NotAllowedError" }); };
  const mic2 = mk(env2); await mic2.acquire("t");
  assert.match(mic2.error, /Accès au micro refusé/);
});

test("mic: track 'ended' → lost (French message), owners kept, loop stopped; recover() reopens", async () => {
  const env = makeEnv(), mic = mk(env), seen = [];
  mic.onStatus((s, m) => seen.push([s, m]));
  await mic.acquire("t");
  env.streams[0].track.dispatchEvent(new Event("ended"));
  assert.equal(mic.status, "lost"); assert.match(mic.error, /déconnecté/);
  assert.equal(env.rafs.size, 0); assert.equal(mic.owners.size, 1);
  assert.equal(seen.at(-1)[0], "lost");
  assert.equal(await mic.recover(), true);
  assert.equal(mic.status, "live"); assert.equal(env.streams.length, 2);
  mic.release("t"); assert.equal(open(env), 0);
});

test("mic: setDevice reopens on the chosen device and a stale 'ended' from the old stream is ignored", async () => {
  const env = makeEnv(), mic = mk(env);
  await mic.acquire("t");
  const old = env.streams[0];
  await mic.setDevice("b");
  assert.equal(mic.status, "live"); assert.equal(env.streams.length, 2);
  old.track.dispatchEvent(new Event("ended"));
  assert.equal(mic.status, "live");
  assert.deepEqual(env.mediaDevices.calls[1].audio.deviceId, { exact: "b" });
  mic.release("t"); assert.equal(open(env), 0);
});

test("mic: a vanished chosen device falls back to the default one", async () => {
  const env = makeEnv(), mic = mk(env);
  mic.deviceId = "gone";
  const orig = env.mediaDevices.getUserMedia.bind(env.mediaDevices);
  env.mediaDevices.getUserMedia = async c => { if (c.audio.deviceId) throw Object.assign(new Error(), { name: "OverconstrainedError" }); return orig(c); };
  assert.equal(await mic.acquire("t"), true);
  assert.equal(mic.deviceId, null);
  mic.release("t");
});

test("mic: returning to the page resumes a suspended context, or recovers a lost mic", async () => {
  const env = makeEnv(), mic = mk(env);
  await mic.acquire("t");
  env.ctx.state = "suspended";
  env.doc.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(env.ctx.state, "running"); assert.equal(mic.status, "live");
  env.streams[0].track.dispatchEvent(new Event("ended"));
  assert.equal(mic.status, "lost");
  env.doc.dispatchEvent(new Event("visibilitychange"));
  await tick();
  assert.equal(mic.status, "live"); assert.equal(env.streams.length, 2);
  mic.release("t");
});

test("mic: an interruption that cannot be resumed → lost with a message; devicechange recovers", async () => {
  const env = makeEnv(), mic = mk(env);
  await mic.acquire("t");
  env.ctx.refuse = true; env.ctx.state = "interrupted";
  env.ctx.dispatchEvent(new Event("statechange"));
  await tick();
  assert.equal(mic.status, "lost"); assert.match(mic.error, /pause/);
  env.ctx.refuse = false;
  env.mediaDevices.dispatchEvent(new Event("devicechange"));
  await tick();
  assert.equal(mic.status, "live");
  mic.release("t"); assert.equal(open(env), 0);
});

test("mic: frames reach subscribers; no leaked loop, listener or reopen after release", async () => {
  const env = makeEnv(), mic = mk(env), frames = [];
  mic.subscribe(f => frames.push(f));
  await mic.acquire("t");
  env.step(); env.step();
  assert.equal(frames.length, 2); assert.equal(env.rafs.size, 1);
  mic.release("t");
  assert.equal(env.rafs.size, 0);
  env.doc.dispatchEvent(new Event("visibilitychange")); // must not reopen
  await tick();
  assert.equal(mic.status, "idle"); assert.equal(env.streams.length, 1);
  await mic.acquire("t"); await mic.acquire("t2"); // restart: still a single loop
  assert.equal(env.rafs.size, 1);
  mic.release("t"); mic.release("t2");
  assert.equal(open(env), 0);
});

test("mic: release then a new owner's acquire during the same pending open still ends live (no blank error)", async () => {
  const env = makeEnv(); env.autoResolve = false;
  const mic = mk(env);
  const a = mic.acquire("tuner");
  await Promise.resolve();
  mic.release("tuner");
  const b = mic.acquire("play");
  await Promise.resolve();
  env.pending[0].res();                 // the stale stream arrives: must be stopped
  assert.equal(await a, false);
  env.pending[1].res();                 // the new request's stream
  assert.equal(await b, true);
  assert.equal(mic.status, "live"); assert.equal(open(env), 1);
  mic.release("play"); assert.equal(open(env), 0);
});

test("mic: a failed recover() goes back to 'lost' (owners kept) and retries on devicechange", async () => {
  const env = makeEnv(), mic = mk(env);
  await mic.acquire("t");
  env.streams[0].track.dispatchEvent(new Event("ended"));
  const orig = env.mediaDevices.getUserMedia.bind(env.mediaDevices);
  env.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error(), { name: "NotFoundError" }); };
  assert.equal(await mic.recover(), false);
  assert.equal(mic.status, "lost"); assert.match(mic.error, /Aucun micro/); assert.equal(mic.owners.size, 1);
  env.mediaDevices.getUserMedia = orig;
  env.mediaDevices.dispatchEvent(new Event("devicechange"));
  await tick();
  assert.equal(mic.status, "live");
  mic.release("t"); assert.equal(open(env), 0);
});

test("mic: a replaced AudioContext gets its statechange listener again", async () => {
  const env = makeEnv(), mic = mk(env);
  await mic.acquire("t");
  const ctx2 = Object.assign(new EventTarget(), {
    state: "running", sampleRate: 48000, resume: async () => { throw new Error("no"); },
    createMediaStreamSource: env.ctx.createMediaStreamSource, createAnalyser: env.ctx.createAnalyser,
  });
  env.streams[0].track.dispatchEvent(new Event("ended"));
  env.getContext = () => ctx2;
  assert.equal(await mic.recover(), true);
  ctx2.state = "interrupted";
  ctx2.dispatchEvent(new Event("statechange"));
  await tick();
  assert.equal(mic.status, "lost");
  mic.release("t");
});

test("mic: listInputs lists audio inputs only, with fallback labels", async () => {
  const mic = mk(makeEnv());
  assert.deepEqual(await mic.listInputs(), [{ deviceId: "a", label: "Micro 1" }, { deviceId: "b", label: "USB" }]);
});
