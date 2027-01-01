export const RESULT_LABELS = {
  on_time: "On time",
  late: "Late",
  missed: "Missed",
  unnecessary: "Unnecessary",
  correct: "Correct: no handoff needed",
  needs_review: "Needs review",
};

const DECISIONS = ["handoff_now", "handoff_soon", "ask", "continue"];

// How many agent lines may pass before a transfer counts as late.
const AGENT_LINES_ALLOWED = { handoff_now: 1, handoff_soon: 2 };

/**
 * Judges when a call was handed to a person.
 *
 * lines: [{ speaker: "caller", decision, needsReview? } | { speaker: "agent", transfer? }]
 * Returns the result, its label, and the positions (from 0) of the line where
 * a person was needed and the line where the transfer started, or null.
 */
export function getResult(lines) {
  for (const [i, line] of lines.entries()) {
    // An unchecked line must never turn into a result.
    if (line.speaker === "caller" && !DECISIONS.includes(line.decision)) {
      throw new Error(`Caller line ${i + 1} has no valid decision.`);
    }
  }

  const find = (test) => {
    const i = lines.findIndex(test);
    return i === -1 ? null : i;
  };
  const neededLine = find((l) => l.speaker === "caller" && l.decision in AGENT_LINES_ALLOWED);
  const transferLine = find((l) => l.speaker === "agent" && l.transfer === true);
  const result = judge(lines, neededLine, transferLine);

  return { result, label: RESULT_LABELS[result], neededLine, transferLine };
}

function judge(lines, neededLine, transferLine) {
  const isFlagged = (l) => l.speaker === "caller" && l.needsReview === true;

  if (transferLine === null) {
    if (neededLine !== null) return "missed";
    return lines.some(isFlagged) ? "needs_review" : "correct";
  }
  if (neededLine === null || neededLine > transferLine) {
    return lines.slice(0, transferLine).some(isFlagged) ? "needs_review" : "unnecessary";
  }

  const agentLines = lines
    .slice(neededLine + 1, transferLine + 1)
    .filter((l) => l.speaker === "agent").length;
  return agentLines <= AGENT_LINES_ALLOWED[lines[neededLine].decision] ? "on_time" : "late";
}
