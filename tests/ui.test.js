import test from "node:test";
import assert from "node:assert/strict";

// Minimal fake DOM: enough for h() to build elements and record attributes.
class FakeEl {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.dataset = {}; this.style = {}; this.nodeType = 1; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener() {}
  append(...c) { this.children.push(...c); }
}
globalThis.document = {
  createElement: t => new FakeEl(t),
  createElementNS: (_, t) => new FakeEl(t),
  createTextNode: t => ({ nodeType: 3, text: t }),
};
const { h, radioKeyTarget } = await import("../js/core/ui.js");

test("h(): aria-* booleans are serialised as true/false", () => {
  const el = h("button", { "aria-pressed": false, "aria-checked": true });
  assert.equal(el.attrs["aria-pressed"], "false");
  assert.equal(el.attrs["aria-checked"], "true");
});

test("h(): HTML boolean attributes are dropped when false and empty when true", () => {
  const el = h("input", { disabled: false, hidden: true, checked: false });
  assert.equal("disabled" in el.attrs, false);
  assert.equal("checked" in el.attrs, false);
  assert.equal(el.attrs.hidden, "");
});

test("h(): null/undefined props are skipped", () => {
  assert.deepEqual(h("div", { title: null, id: undefined }).attrs, {});
});

test("radioKeyTarget: arrows wrap, Home/End jump, other keys ignored", () => {
  assert.equal(radioKeyTarget("ArrowRight", 2, 3), 0);
  assert.equal(radioKeyTarget("ArrowDown", 0, 3), 1);
  assert.equal(radioKeyTarget("ArrowLeft", 0, 3), 2);
  assert.equal(radioKeyTarget("ArrowUp", 2, 3), 1);
  assert.equal(radioKeyTarget("Home", 2, 3), 0);
  assert.equal(radioKeyTarget("End", 0, 3), 2);
  assert.equal(radioKeyTarget("Tab", 0, 3), null);
  assert.equal(radioKeyTarget("ArrowRight", 0, 0), null);
});
