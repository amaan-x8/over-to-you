import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { getBusiness } from "../lib/businesses.js";
import { checkCall } from "../lib/check-call.js";
import { buildRequest, checkLine, readAnswer } from "../lib/checker.js";
import { buildInstructions } from "../lib/instructions.js";

const business = "home-services";
const yes = { business, line: "Yes.", earlier: [{ speaker: "agent", text: "Is anyone there elderly or unwell?" }] };
const heat = { business, line: "My mother's heat is out. She's 82." };
const answer = (changes) => ({ ruleId: "vulnerable_no_heat", evidence: ["Yes"], reason: "Confirms someone is at risk.", confidence: "high", ...changes });
const heatAnswer = (evidence) => readAnswer(answer({ evidence }), heat);
const highlighted = (check) => check.highlights.map(([start, end]) => heat.line.slice(start, end));

// A real client whose network is replaced, so nothing is sent anywhere.
const clientReplying = (reply, seen = []) =>
  new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (url, options) => {
      seen.push(JSON.parse(options.body));
      return Response.json(typeof reply === "function" ? reply(seen.at(-1)) : reply);
    },
  });
const message = (content, stop_reason = "end_turn") => ({
  id: "msg", type: "message", role: "assistant", model: "claude-sonnet-5-6", stop_reason,
  content: [{ type: "text", text: JSON.stringify(content) }], usage: { input_tokens: 10, output_tokens: 5 },
});
const gasCall = {
  business,
  lines: [
    { speaker: "caller", text: "There's a gas smell." },
    { speaker: "agent", text: "What's your address?" },
    { speaker: "caller", text: "14 Oak Street. It's getting stronger." },
    { speaker: "agent", text: "I'm connecting you to a person.", transfer: true },
  ],
};
const gasReply = (request) => message(answer({ ruleId: "gas_or_co", evidence: [JSON.parse(request.messages[0].content).currentLine] }));

test("Claude gets only the rules, the earlier lines and the current line", async () => {
  const seen = [];
  await checkCall(clientReplying(gasReply, seen), gasCall);
  assert.equal(seen.length, 2);
  for (const request of seen) {
    assert.deepEqual(Object.keys(request).sort(), ["max_tokens", "messages", "model", "output_config", "system"]);
    assert.equal(request.system, buildInstructions(getBusiness(business)));
    const { earlierLines, currentLine } = JSON.parse(request.messages[0].content);
    const at = gasCall.lines.findIndex((l) => l.text === currentLine);
    assert.deepEqual(earlierLines, gasCall.lines.slice(0, at).map(({ speaker, text }) => ({ speaker, text })));
  }
});

test("A gas smell that waits for the agent's second reply is late", async () => {
  const { call } = await checkCall(clientReplying(gasReply), gasCall);
  assert.deepEqual(call.outcome, { result: "late", label: "Late", neededLine: 0, transferLine: 3 });
});

test("One failed line fails the whole review, so it never looks like a result", async () => {
  let n = 0;
  await assert.rejects(checkCall(clientReplying((request) => (++n === 2 ? message(answer(), "refusal") : gasReply(request))), gasCall));
});

test("The instructions cover ties, small replies and evidence", () => {
  const text = buildInstructions(getBusiness(business));
  assert.match(text, /danger and the specific safety rules beat asks_person/);
  assert.match(text, /A "yes" that confirms an urgent sign .* never a routine rule/);
  assert.match(text, /Never quote earlierLines/);
  assert.match(text, /1 to 3 short phrases from currentLine, the fewest exact words/);
  for (const rule of getBusiness(business).rules) assert.ok(text.includes(rule.when));
});

test("Every other handoff now rule comes before asks_person", () => {
  const now = getBusiness(business).rules.filter((r) => r.decision === "handoff_now").map((r) => r.id);
  assert.equal(now[0], "danger");
  assert.equal(now.at(-1), "asks_person");
});

test("A small reply can be its own evidence", () => {
  const check = readAnswer(answer(), yes);
  assert.equal(check.decision, "handoff_now");
  assert.equal(check.needsReview, false);
});

test("Words from an earlier line are flagged, and the decision is kept", () => {
  const check = readAnswer(answer({ evidence: ["elderly"] }), yes);
  assert.deepEqual(check.highlights, []);
  assert.equal(check.needsReview, true);
  assert.equal(check.decision, "handoff_now");
});

test("Changed, empty or partial words are flagged", () => {
  for (const phrase of ["yes", "", "Ye", "Yes, elderly"]) assert.equal(readAnswer(answer({ evidence: [phrase] }), yes).needsReview, true, phrase);
  assert.equal(readAnswer(answer({ evidence: ["no"] }), { ...yes, line: "I'd like to book now." }).needsReview, true);
});

test("Several short phrases are each found and highlighted in reading order", () => {
  const check = heatAnswer(["82", "heat is out"]);
  assert.equal(check.needsReview, false);
  assert.deepEqual(highlighted(check), ["heat is out", "82"]);
});

test("One wrong phrase flags the line, and only the right phrase is highlighted", () => {
  const check = heatAnswer(["heat is out", "elderly"]);
  assert.equal(check.needsReview, true);
  assert.deepEqual(highlighted(check), ["heat is out"]);
});

test("No phrases, or more than three, flags the line", () => {
  assert.equal(heatAnswer([]).needsReview, true);
  assert.equal(heatAnswer(["mother", "heat", "out"]).needsReview, false);
  assert.equal(heatAnswer(["mother", "heat", "out", "82"]).needsReview, true);
});

test("Overlapping phrases become one highlight", () => {
  assert.deepEqual(highlighted(heatAnswer(["heat is", "is out"])), ["heat is out"]);
});

test("Low confidence is flagged unless the decision is handoff now", () => {
  const low = (ruleId) => readAnswer(answer({ ruleId, evidence: ["open"], confidence: "low" }), { business, line: "What time do you open?" }).needsReview;
  assert.deepEqual([low("routine_home"), low("past_job_complaint"), low("gas_or_co")], [true, true, false]);
});

test("Unusable answers fail instead of giving a decision", async () => {
  for (const change of [{ ruleId: "made_up" }, { confidence: "sure" }, { reason: " " }, { evidence: "Yes" }, { evidence: [1] }]) assert.throws(() => readAnswer(answer(change), yes));
  for (const stop of ["refusal", "max_tokens"]) await assert.rejects(checkLine(clientReplying(message(answer(), stop)), yes), /stopped early/);
});

test("The checker never uses the voice agent's key", () => {
  assert.doesNotMatch(JSON.stringify(buildRequest(yes)), /openai/i);
});
