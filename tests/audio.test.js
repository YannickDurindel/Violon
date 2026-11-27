import test from "node:test";
import assert from "node:assert/strict";
import { describeMicError } from "../js/core/audio.js";

test("mic errors are explained in French, with a next step", () => {
  assert.match(describeMicError({ name: "NotAllowedError" }), /refusé/);
  assert.match(describeMicError({ name: "NotFoundError" }), /Aucun micro/);
  assert.match(describeMicError({ name: "NotReadableError" }), /autre application/);
  assert.match(describeMicError({ name: "unsupported" }), /HTTPS/);
  assert.match(describeMicError(new Error("boom")), /boom/);
});
