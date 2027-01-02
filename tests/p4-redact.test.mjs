import { test } from "node:test";
import assert from "node:assert/strict";
import { createStreamRedactor } from "../server/redact.mjs";

const KEY = "canary-split-" + "Q".repeat(20);
const TOKEN = "dash-" + "token-" + "ABCDEFGHIJKLMNOP";

function joined(parts) {
  return parts.join("");
}

for (const secret of [KEY, TOKEN]) {
  for (const channel of ["text", "reasoning", "tool"]) {
    test("P4-S01 split redaction holds " + channel + " for every split of " + (secret === KEY ? "api key" : "dashboard token"), () => {
      for (let split = 1; split < secret.length; split++) {
        const redactor = createStreamRedactor([KEY, TOKEN]);
        const left = "before " + secret.slice(0, split);
        const right = secret.slice(split) + " after";
        const a = redactor.push(channel, left);
        const b = redactor.push(channel, right);
        const c = redactor.flush(channel);
        const out = joined([a, b, c]);
        assert.equal(out.includes(secret), false, "secret leaked at split " + split);
        assert.equal(out.includes(secret.slice(0, split)) && out.includes(secret.slice(split)) && !out.includes("[redacted]"), false);
        assert.match(out, /before /);
        assert.match(out, / after/);
        assert.match(out, /\[redacted\]/);
      }
    });
  }
}

test("P4-S01 flush emits a trailing partial that never completed the secret", () => {
  const redactor = createStreamRedactor([KEY]);
  const partial = KEY.slice(0, 6);
  const a = redactor.push("text", "hello " + partial);
  const b = redactor.flush("text");
  assert.equal(a + b, "hello " + partial);
});

test("P4-S01 channels do not share held tails", () => {
  const redactor = createStreamRedactor([KEY]);
  const a = redactor.push("text", KEY.slice(0, 8));
  const b = redactor.push("reasoning", "plain reasoning");
  assert.equal(b, "plain reasoning");
  assert.equal(a.includes(KEY), false);
});
