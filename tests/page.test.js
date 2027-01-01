import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { decideCall, explainResult, explainReview } from "../public/logic.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const files = (folder, types) => readdirSync(new URL(folder, import.meta.url)).filter((f) => types.test(f));
const caller = (decision) => ({ speaker: "caller", check: { decision } });
const agent = { speaker: "agent" };
const sample = (id) => {
  const { lines, checks } = JSON.parse(read(`../public/samples/${id}.json`));
  return decideCall({ lines: lines.map((l, i) => ({ speaker: l.who, text: l.text, ...(l.transfer && { transfer: true }), ...(checks[i] && { check: checks[i] }) })) });
};

test("Each sample call gets the result the page shows", () => {
  assert.deepEqual(["ac", "gas", "tune-up"].map((id) => sample(id).outcome.label), ["Correct: no handoff needed", "Late", "Correct: no handoff needed"]);
  assert.equal(explainResult(sample("gas")), "The agent should have started the transfer on its first reply. It waited until its second.");
});

test("Each highlight in a sample is the caller's exact words", () => {
  for (const id of ["ac", "gas", "tune-up"]) {
    for (const { text, check } of sample(id).lines.filter((l) => l.check)) for (const phrase of check.evidence) assert.ok(text.includes(phrase), phrase);
  }
});

test("Every result has a plain sentence", () => {
  const soon = [caller("handoff_soon"), agent, caller("continue"), agent, caller("continue"), agent];
  assert.equal(explainResult({ lines: soon, outcome: { result: "late", neededLine: 0, transferLine: 5 } }), "The agent should have started the transfer by its second reply. It waited until its third.");
  assert.match(explainResult({ lines: [], outcome: { result: "unnecessary", neededLine: 2, transferLine: 1 } }), /before a person was needed/);
  for (const result of ["on_time", "missed", "correct", "needs_review"]) assert.match(explainResult({ lines: [], outcome: { result } }), /\.$/);
});

test("Flags read plainly", () => {
  assert.match(explainReview({ evidenceFound: true }), /wasn't sure/);
  assert.match(explainReview({ evidenceFound: false }), /didn't match/);
});

test("No key is ever in a page file", () => {
  for (const file of files("../public/", /\.(js|html)$/)) assert.doesNotMatch(read(`../public/${file}`), /API_KEY|sk-/, file);
});

test("Every element on the page has its own id, and every icon exists", () => {
  const ids = [...read("../public/index.html").matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, name] of read("../public/page.js").matchAll(/icon\("([a-z-]+)"/g)) assert.ok(ids.includes(name), name);
});

test("The sample calls name no dates", () => {
  for (const file of files("../public/samples/", /\.json$/)) assert.doesNotMatch(read(`../public/samples/${file}`), /\b(january|february|april|june|july|august|september|october|november|december|(march|may) \d|20\d\d)\b/i, file);
});
