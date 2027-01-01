// Small decisions the page makes itself. No Claude, no page elements.
import { getResult } from "./result.js";

export const DECISIONS = {
  handoff_now: { icon: "alert", label: "Hand off now", short: "Now" },
  handoff_soon: { icon: "clock", label: "Hand off soon", short: "Soon" },
  ask: { icon: "ask", label: "Ask a question", short: "Ask" },
  continue: { icon: "check", label: "AI can continue", short: "AI can continue" },
};

const ORDER = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const place = (index) => ORDER[index] ?? `${index + 1}th`;

/** Works out a whole call's result from its checked lines. */
export function decideCall(call) {
  return { ...call, outcome: getResult(call.lines.map(({ check, ...line }) => ({ ...line, ...check }))) };
}

/** One plain sentence for the result at the end of a call. */
export function explainResult({ lines, outcome: { result, neededLine, transferLine } }) {
  switch (result) {
    case "on_time":
      return "The agent started the transfer in time.";
    case "missed":
      return "A person was needed, but the agent never started a transfer.";
    case "unnecessary":
      return neededLine === null
        ? "The agent started a transfer, but nothing the caller said needed a person."
        : "The agent started a transfer before a person was needed.";
    case "correct":
      return "Nothing the caller said needed a person.";
    case "needs_review":
      return "At least one line was unclear to the checker, so a person should review this call.";
    case "late": {
      const soon = lines[neededLine].check.decision === "handoff_soon";
      const replies = lines.slice(neededLine + 1, transferLine + 1).filter((l) => l.speaker === "agent").length;
      return `The agent should have started the transfer ${soon ? "by its second" : "on its first"} reply. It waited until its ${place(replies - 1)}.`;
    }
  }
}

/** Why a line is flagged, in plain words. */
export const explainReview = (check) =>
  check.evidenceFound
    ? "The checker wasn't sure about this line."
    : "The checker's quoted words didn't match the line exactly.";
