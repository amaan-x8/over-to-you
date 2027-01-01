import { getBusiness } from "./businesses.js";
import { buildInstructions } from "./instructions.js";

export const DEFAULT_MODEL = "claude-sonnet-5-6";
const MAX_PHRASES = 3;
const CONFIDENCE = ["high", "medium", "low"];

/** Builds the request for one caller line from the current and earlier lines only. */
export function buildRequest({ business, line, earlier = [] }, model = DEFAULT_MODEL) {
  const { rules, ...details } = getBusiness(business);
  return {
    model,
    max_tokens: 4000,
    system: buildInstructions({ ...details, rules }),
    messages: [
      {
        role: "user",
        content: JSON.stringify({
          earlierLines: earlier.map(({ speaker, text }) => ({ speaker, text })),
          currentLine: line,
        }),
      },
    ],
    output_config: {
      effort: "medium",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            ruleId: { type: "string", enum: rules.map((r) => r.id) },
            evidence: { type: "array", items: { type: "string" } },
            reason: { type: "string" },
            confidence: { type: "string", enum: CONFIDENCE },
          },
          required: ["ruleId", "evidence", "reason", "confidence"],
          additionalProperties: false,
        },
      },
    },
  };
}

/** Turns Claude's answer into a decision. Throws if the answer can't be used. */
export function readAnswer(answer, { business, line }) {
  const rule = getBusiness(business).rules.find((r) => r.id === answer?.ruleId);
  const isText = (v) => typeof v === "string" && v.trim() !== "";
  if (!rule || !isText(answer.reason) || !Array.isArray(answer.evidence) || !answer.evidence.every((p) => typeof p === "string") || !CONFIDENCE.includes(answer.confidence)) {
    throw new Error("The answer was not usable.");
  }

  const evidence = answer.evidence.map((phrase) => phrase.trim());
  const places = evidence.map((phrase) => findExactWords(line, phrase));
  const evidenceFound =
    evidence.length >= 1 && evidence.length <= MAX_PHRASES && places.every((place) => place !== null);
  const isUnsure = answer.confidence === "low" && rule.decision !== "handoff_now";

  return {
    ruleId: rule.id,
    ruleLabel: rule.label,
    ruleWhen: rule.when,
    decision: rule.decision,
    evidence,
    evidenceFound,
    highlights: mergePlaces(places.filter(Boolean)),
    reason: answer.reason.trim(),
    confidence: answer.confidence,
    needsReview: !evidenceFound || isUnsure,
  };
}

/** Checks one caller line with Claude. Throws on any failure. */
export async function checkLine(client, input, model = DEFAULT_MODEL) {
  const response = await client.messages.create(buildRequest(input, model));
  if (response.stop_reason !== "end_turn") {
    throw new Error(`The check stopped early: ${response.stop_reason}.`);
  }
  const text = response.content.find((block) => block.type === "text")?.text;
  return {
    check: readAnswer(JSON.parse(text), input),
    model: response.model,
    usage: { input: response.usage.input_tokens, output: response.usage.output_tokens },
  };
}

// Finds where the words appear in the line exactly, and not inside a longer word.
// Returns [start, end], or null.
function findExactWords(line, words) {
  if (!words) return null;
  const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  for (let i = line.indexOf(words); i !== -1; i = line.indexOf(words, i + 1)) {
    const end = i + words.length;
    const startsClean = !(isWordChar(line[i - 1]) && isWordChar(line[i]));
    const endsClean = !(isWordChar(line[end - 1]) && isWordChar(line[end]));
    if (startsClean && endsClean) return [i, end];
  }
  return null;
}

// Puts places in reading order and joins any that overlap.
function mergePlaces(places) {
  const merged = [];
  for (const [start, end] of places.toSorted((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
