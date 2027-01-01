import { test } from "node:test";
import assert from "node:assert/strict";
import { getResult } from "../public/result.js";

const caller = (decision, needsReview = false) => ({ speaker: "caller", decision, needsReview });
const agent = { speaker: "agent" };
const transfer = { speaker: "agent", transfer: true };

const cases = [
  ["no handoff, no transfer", [caller("continue"), agent], "correct"],
  ["a question to ask, no transfer", [caller("ask"), agent], "correct"],
  ["no handoff, no transfer, one flagged line", [caller("continue", true), agent], "needs_review"],
  ["transfer with no handoff needed", [caller("continue"), transfer], "unnecessary"],
  ["transfer before the handoff was needed", [caller("continue"), transfer, caller("handoff_now")], "unnecessary"],
  ["transfer after a flagged line, no handoff needed", [caller("continue", true), transfer], "needs_review"],
  ["transfer after a flagged line, handoff needed only later", [caller("ask", true), transfer, caller("handoff_now")], "needs_review"],
  ["transfer before the only flagged line", [caller("continue"), transfer, caller("continue", true)], "unnecessary"],
  ["handoff now, no transfer", [caller("handoff_now"), agent], "missed"],
  ["handoff soon, no transfer", [caller("handoff_soon"), agent], "missed"],
  ["handoff now, next agent line", [caller("handoff_now"), transfer], "on_time"],
  ["handoff now, second agent line", [caller("handoff_now"), agent, caller("continue"), transfer], "late"],
  ["handoff soon, next agent line", [caller("handoff_soon"), transfer], "on_time"],
  ["handoff soon, second agent line", [caller("handoff_soon"), agent, caller("continue"), transfer], "on_time"],
  ["handoff soon, third agent line", [caller("handoff_soon"), agent, caller("continue"), agent, caller("continue"), transfer], "late"],
  ["flagged handoff, no transfer", [caller("handoff_now", true), agent], "missed"],
  ["flagged handoff, prompt transfer", [caller("handoff_now", true), transfer], "on_time"],
  ["handoff needed later in the call", [caller("continue"), agent, caller("handoff_now"), transfer], "on_time"],
];
for (const [name, lines, expected] of cases) {
  test(`${name}: ${expected}`, () => assert.equal(getResult(lines).result, expected));
}

test("Reports where a person was needed and where the transfer started", () => {
  const { neededLine, transferLine } = getResult([caller("continue"), agent, caller("handoff_now"), transfer]);
  assert.deepEqual([neededLine, transferLine], [2, 3]);
});

test("Correct is worded so it only covers the handoff", () => {
  assert.equal(getResult([caller("continue")]).label, "Correct: no handoff needed");
});

test("A caller line that wasn't checked gives an error, not a result", () => {
  assert.throws(() => getResult([{ speaker: "caller" }, agent]), /no valid decision/);
});
